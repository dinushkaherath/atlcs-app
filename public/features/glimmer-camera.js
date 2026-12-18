// All capture stays local until the user explicitly shares the composer draft.
const holdDelay=350,maxDuration=60000,maxZoom=10,minZoom=.5,lockDistance=64;
const stopTracks=stream=>stream?.getTracks().forEach(track=>track.stop());
const opposite=facing=>facing==='user'?'environment':'user';
const cameraConstraints=(facing,exact=false)=>({facingMode:{[exact?'exact':'ideal']:facing},width:{ideal:1920},height:{ideal:1080},frameRate:{ideal:30}});
const facingOf=(stream,fallback)=>stream?.getVideoTracks()[0]?.getSettings?.().facingMode||fallback;
const usable=stream=>stream?.getVideoTracks().some(track=>track.readyState==='live'&&!track.muted);
const mediaMime=()=>['video/mp4','video/webm;codecs=vp8,opus','video/webm'].find(type=>MediaRecorder.isTypeSupported?.(type));

export function supportsDualCamera({userAgent='',platform='',maxTouchPoints=0}=navigator){
  return !(/iPhone|iPad|iPod/.test(userAgent)||(platform==='MacIntel'&&maxTouchPoints>1));
}

export function bindGlimmerCamera(area,{onCapture,onStatus}){
  const stage=area.querySelector('[data-camera-stage]'),canvas=stage.querySelector('canvas');
  let video=stage.querySelector('[data-camera-primary]'),insetVideo=stage.querySelector('[data-camera-secondary]');
  const shutter=stage.querySelector('[data-shutter]');
  const flip=stage.querySelector('[data-camera-flip]'),dual=stage.querySelector('[data-camera-dual]');
  const dualAllowed=supportsDualCamera();
  dual.hidden=!dualAllowed;
  dual.disabled=!dualAllowed;
  const hint=stage.querySelector('[data-camera-hint]'),fallback=area.querySelector('[data-camera-fallback]');
  const retry=area.querySelector('[data-camera-retry]'),album=area.querySelector('[name=album]');
  const gallery=album.closest('.camera-gallery'),actions=stage.querySelector('.camera-actions');
  const zoomLabel=stage.querySelector('[data-camera-zoom]'),ctx=canvas.getContext('2d',{alpha:false});
  let stream,insetStream,audioTracks=[],recorder,captureStream,recordedChunks=[],startTime,recordTimer,frame,holdTimer,pointer,keyboardHold;
  let generation=0,active=false,disposed=false,switching=false,zoom=1,hardwareZoom=false,zoomPending,facing='environment';
  let lockedRecording=false,finalizing=false,discardRecording=false,preparingPhoto=false,preparingMedia=false;
  let drawn=false,lossTimer;
  const supportsRecorder=()=>typeof MediaRecorder!=='undefined';
  const busy=()=>Boolean(finalizing||preparingPhoto||preparingMedia);
  function resetControls(){
    shutter.disabled=(!drawn||!stream||busy()||switching)&&!recorder;
    stage.classList.toggle('is-recording',Boolean(recorder));
    stage.classList.toggle('is-locked',Boolean(recorder&&lockedRecording));
    shutter.setAttribute('aria-label',recorder&&lockedRecording?'Stop locked recording':supportsRecorder()?'Take photo; hold to record video':'Take photo');
    album.disabled=Boolean(recorder)||busy();
    flip.disabled=!drawn||!stream||busy()||switching||Boolean(recorder&&!captureStream);
    dual.disabled=!dualAllowed||!drawn||!stream||busy()||switching||Boolean(recorder&&!captureStream);
    dual.setAttribute('aria-pressed',String(Boolean(insetStream)));
    dual.setAttribute('aria-label',insetStream?'Turn off dual camera':'Enable dual camera');
  }
  function showFallback(message){
    stage.hidden=true;stage.after(gallery);fallback.hidden=false;retry.hidden=false;onStatus(message);
  }
  function drawCover(source,x,y,w,h,mirror,scale=1){
    const sw=source.videoWidth,sh=source.videoHeight;
    if(source.readyState<2||!sw||!sh)return false;
    const cropW=Math.min(sw,sh*w/h)/scale,cropH=Math.min(sh,sw*h/w)/scale;
    if(mirror){
      ctx.save();
      ctx.translate(x+w,y);
      ctx.scale(-1,1);
    }
    ctx.drawImage(source,(sw-cropW)/2,(sh-cropH)/2,cropW,cropH,mirror?0:x,mirror?0:y,w,h);
    if(mirror)ctx.restore();
    return true;
  }
  function draw(){
    if(!active||!ctx)return;
    if(usable(stream)&&video.readyState>=2&&video.videoWidth&&video.videoHeight){
      // Never resize the encoder surface during a shot, including lens changes.
      if(!recorder){
        // Crop to the full-screen preview's shape so photos and videos match what was shown, without upscaling.
        const sw=video.videoWidth,sh=video.videoHeight;
        const shape=stage.clientWidth&&stage.clientHeight?stage.clientWidth/stage.clientHeight:sw/sh;
        const cropW=Math.min(sw,sh*shape),cropH=cropW/shape;
        const ratio=Math.min(1,1920/Math.max(cropW,cropH));
        const width=Math.max(2,Math.round(cropW*ratio/2)*2),height=Math.max(2,Math.round(cropH*ratio/2)*2);
        if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
      }
      if(drawCover(video,0,0,canvas.width,canvas.height,facing==='user',hardwareZoom?1:Math.max(1,zoom/actualZoom()))){
        if(usable(insetStream)&&insetVideo.readyState>=2){
          const w=Math.round(canvas.width*.30),h=Math.round(canvas.height*.30);
          const x=canvas.width-w-Math.round(canvas.width*.04),y=Math.round(canvas.height*.06),r=Math.max(4,Math.round(w*.09));
          ctx.save();ctx.beginPath();
          if(ctx.roundRect)ctx.roundRect(x,y,w,h,r);else ctx.rect(x,y,w,h);
          ctx.clip();drawCover(insetVideo,x,y,w,h,opposite(facing)==='user');ctx.restore();
          ctx.save();ctx.strokeStyle='white';ctx.lineWidth=Math.max(2,canvas.width*.006);
          ctx.beginPath();if(ctx.roundRect)ctx.roundRect(x,y,w,h,r);else ctx.rect(x,y,w,h);
          ctx.stroke();ctx.restore();
        }
        if(!drawn){drawn=true;resetControls();}
      }
    }
    if(recorder)hint.textContent='Recording · '+Math.floor((performance.now()-startTime)/1000)+'s'+(lockedRecording?' · Tap shutter to stop':pointer?.held?' · Slide right to lock':'');
    frame=requestAnimationFrame(draw);
  }
  function zoomRange(track=stream?.getVideoTracks()[0]){
    const range=track?.getCapabilities?.().zoom;
    return range&&Number.isFinite(range.min)&&Number.isFinite(range.max)&&range.min>0&&range.max>=range.min?range:null;
  }
  function actualZoom(track=stream?.getVideoTracks()[0]){
    const value=track?.getSettings?.().zoom;
    return Number.isFinite(value)&&value>0?value:1;
  }
  function setZoom(value){
    const track=stream?.getVideoTracks()[0],caps=zoomRange(track);
    if(!track||hardwareZoom&&!caps)return;
    const min=caps?Math.max(minZoom,caps.min):1;
    const limit=hardwareZoom?Math.min(maxZoom,caps.max):Math.max(min,maxZoom);
    zoom=Math.max(min,Math.min(limit,value));
    // Use real camera zoom below 1×; the canvas can crop above 1×
    // but cannot invent a wider field of view than the camera provides.
    const target=hardwareZoom?zoom:caps?Math.max(caps.min,Math.min(caps.max,1,zoom)):1;
    const updateLabel=()=>{
      const actual=actualZoom(track);
      zoomLabel.textContent=(hardwareZoom?actual:Math.max(actual,zoom)).toFixed(1)+'×';
    };
    if(!caps||Math.abs(actualZoom(track)-target)<.01&&zoomPending?.track!==track){updateLabel();return;}
    if(zoomPending?.track===track){zoomPending.target=target;updateLabel();return;}
    const pending=zoomPending={track,target};
    const apply=async()=>{
      const requested=pending.target;
      try{await track.applyConstraints({advanced:[{zoom:requested}]});}
      catch{if(zoomPending===pending&&stream?.getVideoTracks()[0]===track)onStatus('Camera zoom is unavailable on this device.');}
      if(zoomPending!==pending||stream?.getVideoTracks()[0]!==track)return;
      if(requested!==pending.target){void apply();return;}
      zoomPending=undefined;
      if(Math.abs(actualZoom(track)-requested)>.05&&zoom<1)onStatus('Ultra-wide zoom is unavailable on this camera.');
      updateLabel();
    };
    updateLabel();void apply();
  }
  function resetLensZoom(value=1){
    zoomPending=undefined;
    zoom=value;
    zoomLabel.textContent=actualZoom().toFixed(1)+'×';
    setZoom(value);
  }
  function clearInset(){
    const old=insetStream;insetStream=undefined;insetVideo.srcObject=null;stopTracks(old);resetControls();
  }
  function stop({discard=true}={}){
    ++generation;active=false;switching=false;drawn=false;
    clearTimeout(holdTimer);clearTimeout(lossTimer);pointer=null;keyboardHold=null;lockedRecording=false;zoomPending=undefined;cancelAnimationFrame(frame);
    if(recorder){
      discardRecording=discard;
      if(recorder.state!=='inactive')recorder.stop();
    }
    clearTimeout(recordTimer);
    clearInset();stopTracks(stream);audioTracks.forEach(track=>track.stop());audioTracks=[];
    stream=undefined;video.srcObject=null;
    resetControls();
  }
  async function attach(element,incoming,token){
    if(token!==generation||disposed||!area.isConnected){stopTracks(incoming);return false;}
    element.srcObject=incoming;element.muted=true;await element.play();
    if(token!==generation||disposed){stopTracks(incoming);if(element.srcObject===incoming)element.srcObject=null;return false;}
    return true;
  }
  function watch(incoming){
    const track=incoming.getVideoTracks()[0];
    if(!track)return;
    const verify=()=>{
      clearTimeout(lossTimer);
      lossTimer=setTimeout(()=>{
        if(!active||switching)return;
        if(insetStream&&(!usable(stream)||!usable(insetStream))){
          // Some phones allow a second request but suspend the first camera.
          // Keep one working source and don't claim dual mode is active.
          if(!usable(stream)&&usable(insetStream)){
            [stream,insetStream]=[insetStream,stream];
            [video,insetVideo]=[insetVideo,video];
            facing=facingOf(stream,opposite(facing));resetLensZoom(zoom);
          }
          clearInset();
          if(usable(stream))onStatus('Dual camera unavailable; using one camera.');
          else void switchLens(facing,{recovery:true});
        }else if(stream===incoming&&!usable(stream)){
          if(recorder)finishRecording();
          else{stop();showFallback('Camera disconnected. Try again or choose a file.');}
        }
      },350);
    };
    track.addEventListener('ended',verify,{once:true});
    track.addEventListener('mute',verify);
  }
  async function open(){
    if(disposed||active||recorder||switching||busy()||document.hidden||area.hidden)return;
    active=true;const token=++generation;
    // Keep the camera chrome in its final position while permission is pending.
    // Clear any previous frame rather than showing a stale capture on reopen.
    stage.hidden=false;actions.prepend(gallery);fallback.hidden=true;retry.hidden=true;
    ctx?.clearRect(0,0,canvas.width,canvas.height);
    zoomLabel.textContent='1.0×';
    hint.textContent=supportsRecorder()?'Tap for photo · Hold for video':'Tap for photo';
    resetControls();onStatus('Opening camera…');
    if(!navigator.mediaDevices?.getUserMedia||!ctx){showFallback('Use your device camera or choose a file.');return;}
    let incoming;
    try{
      const options={video:cameraConstraints(facing),audio:true};
      try{incoming=await navigator.mediaDevices.getUserMedia(options);}
      catch{
        if(token!==generation)return;
        incoming=await navigator.mediaDevices.getUserMedia({...options,audio:false});
      }
      if(token!==generation||disposed||!area.isConnected){stopTracks(incoming);return;}
      const microphone=incoming.getAudioTracks();audioTracks=microphone;
      // Keep the mic independent of either lens so flipping does not cut audio.
      stream=new MediaStream(incoming.getVideoTracks());
      if(!await attach(video,stream,token)){microphone.forEach(track=>track.stop());return;}
      facing=facingOf(stream,facing);
      hardwareZoom=false;resetLensZoom();
      fallback.hidden=supportsRecorder();
      hint.textContent=supportsRecorder()?'Tap for photo · Hold for video':'Tap for photo';
      onStatus(!supportsRecorder()?'Use the device video option to record.':audioTracks.length?'':'Microphone unavailable · Videos will be silent.');
      watch(stream);resetControls();draw();
    }catch{
      stopTracks(incoming);
      if(token===generation){stop();showFallback('Camera unavailable. Allow camera access, or use the device camera or library.');}
    }
  }
  async function switchLens(target,{recovery=false}={}){
    if(!active||switching||busy()||disposed||recorder&&!captureStream)return;
    const token=generation,prior=facing;
    switching=true;resetControls();
    onStatus('Switching camera…');
    const old=stream;stream=undefined;video.srcObject=null;stopTracks(old);
    let incoming;
    try{
      try{incoming=await navigator.mediaDevices.getUserMedia({video:cameraConstraints(target,!recovery),audio:false});}
      catch{
        if(token!==generation)return;
        if(recovery)throw new Error('Camera unavailable');
        incoming=await navigator.mediaDevices.getUserMedia({video:cameraConstraints(prior),audio:false});
        target=prior;
      }
      if(token!==generation||disposed){stopTracks(incoming);return;}
      stream=incoming;
      if(!await attach(video,stream,token))return;
      facing=facingOf(stream,target);resetLensZoom(zoom);watch(stream);
      onStatus((target===prior||facing===prior)&&!recovery?'Other camera unavailable on this device.':recorder?(lockedRecording?'Recording locked · Tap shutter to stop':'Drag up/down to zoom · Slide right to lock'):'');
    }catch{
      stopTracks(incoming);
      if(token===generation){
        // A failed lens switch must not corrupt an already-recorded clip.
        stream=undefined;
        if(recorder){onStatus('Camera unavailable. Finishing the recorded clip.');finishRecording();}else{stop();showFallback('Camera unavailable. Try again or choose a file.');}
      }
    }finally{if(token===generation){switching=false;resetControls();}}
  }
  async function toggleDual(){
    if(!dualAllowed||dual.disabled)return;
    if(insetStream){clearInset();onStatus(recorder?'Recording · Single camera':'');return;}
    const token=generation;
    const target=opposite(facing);
    switching=true;resetControls();onStatus('Opening second camera…');
    let incoming;
    try{
      incoming=await navigator.mediaDevices.getUserMedia({video:cameraConstraints(target,true),audio:false});
      if(token!==generation||disposed){stopTracks(incoming);return;}
      const first=stream?.getVideoTracks()[0]?.getSettings?.(),second=incoming.getVideoTracks()[0]?.getSettings?.();
      if(first?.deviceId&&second?.deviceId&&first.deviceId===second.deviceId||first?.facingMode&&second?.facingMode&&first.facingMode===second.facingMode)throw new Error('Same camera');
      insetStream=incoming;
      if(!await attach(insetVideo,insetStream,token))return;
      // Allow a browser that grants the request but pauses the first lens to settle.
      await new Promise(resolve=>setTimeout(resolve,350));
      if(token!==generation||disposed)return;
      if(!usable(stream)||!usable(insetStream))throw new Error('Concurrent cameras unavailable');
      watch(insetStream);onStatus('Dual camera on · Flip to swap the views');
    }catch{
      stopTracks(incoming);
      if(token===generation){
        clearInset();onStatus('Dual camera unavailable on this device.');
        if(!usable(stream)){
          switching=false;
          await switchLens(facing,{recovery:true});
        }
      }
    }finally{if(token===generation){switching=false;resetControls();}}
  }
  function flipCamera(){
    if(flip.disabled)return;
    if(insetStream){
      [stream,insetStream]=[insetStream,stream];
      [video,insetVideo]=[insetVideo,video];
      facing=facingOf(stream,opposite(facing));resetLensZoom(zoom);
      onStatus('Dual camera on · Views swapped');
    }else void switchLens(opposite(facing));
  }
  // A second finger can operate either camera button while the shutter
  // owns the primary pointer. Handle non-primary touch without relying
  // on browser-generated compatibility clicks.
  function bindCameraButton(button,action){
    let secondaryPointer,secondaryClickAt=-Infinity;
    button.addEventListener('pointerdown',event=>{
      if(event.pointerType==='touch'&&!event.isPrimary&&!button.disabled){
        event.preventDefault();secondaryPointer=event.pointerId;button.setPointerCapture(event.pointerId);
      }
    });
    button.addEventListener('pointerup',event=>{
      if(event.pointerId!==secondaryPointer)return;
      secondaryPointer=undefined;event.preventDefault();secondaryClickAt=performance.now();action();
    });
    for(const type of ['lostpointercapture','pointercancel'])button.addEventListener(type,event=>{
      if(event.pointerId===secondaryPointer)secondaryPointer=undefined;
    });
    button.addEventListener('click',event=>{
      if(event.detail&&performance.now()-secondaryClickAt<400)return;
      action();
    });
  }
  bindCameraButton(flip,flipCamera);
  bindCameraButton(dual,()=>void toggleDual());
  async function photo(){
    if(!stream||shutter.disabled||!drawn||recorder||busy()||switching)return;
    preparingPhoto=true;resetControls();const token=generation;
    try{
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.92));
      if(token!==generation)return;
      if(!blob){onStatus('Could not take photo. Try again.');return;}
      await onCapture(new File([blob],'glimmer.jpg',{type:'image/jpeg'}));
    }catch{if(token===generation)onStatus('Could not take photo. Try again.');}
    finally{preparingPhoto=false;resetControls();if(!area.hidden&&!active)void open();}
  }
  function startRecording(){
    if(!stream||!supportsRecorder()||shutter.disabled||!drawn||recorder||busy()||switching)return;
    let capture;
    try{capture=canvas.captureStream?.(30);if(!capture?.getVideoTracks().length){stopTracks(capture);capture=undefined;}}catch{}
    if(!capture&&insetStream){onStatus('Dual camera video is not supported. Turn off dual camera or take a photo.');return;}
    hardwareZoom=!capture;
    if(hardwareZoom)resetLensZoom();
    const tracks=capture?.getVideoTracks()??stream.getVideoTracks();
    captureStream=capture;
    let current;
    try{
      const input=new MediaStream([...tracks,...audioTracks.filter(track=>track.readyState==='live')]);
      const mime=mediaMime();
      current=new MediaRecorder(input,{...(mime?{mimeType:mime}:{}),videoBitsPerSecond:5000000,audioBitsPerSecond:128000});
      recordedChunks=[];discardRecording=false;
      current.ondataavailable=event=>{if(event.data.size)recordedChunks.push(event.data);};
      current.onstop=async()=>{
        clearTimeout(recordTimer);stopTracks(capture);
        const chunks=recordedChunks;recordedChunks=[];recorder=null;captureStream=null;lockedRecording=false;
        const discard=discardRecording||disposed;
        finalizing=true;resetControls();hint.textContent='Tap for photo · Hold for video';
        try{
          if(discard)return;
          if(!chunks.length){onStatus('No video recorded. Hold the shutter longer.');return;}
          const type=(current.mimeType||chunks[0].type||'video/webm').split(';')[0];
          await onCapture(new File(chunks,type==='video/mp4'?'glimmer.mp4':'glimmer.webm',{type}));
        }catch{if(!disposed)onStatus('Could not prepare video. Try again.');}
        finally{finalizing=false;resetControls();if(!area.hidden&&!active)void open();}
      };
      current.onerror=()=>{onStatus('Recording failed. Try the device video option.');fallback.hidden=false;finishRecording();};
      current.start(250);recorder=current;lockedRecording=!pointer&&!keyboardHold;startTime=performance.now();
      hint.textContent='Recording · 0s';recordTimer=setTimeout(finishRecording,maxDuration);
      resetControls();
      if(hardwareZoom&&!stream.getVideoTracks()[0]?.getCapabilities?.().zoom)onStatus('Drag zoom and lens switching are unavailable for this recording.');
      else onStatus(lockedRecording?'Recording locked · Tap shutter to stop':'Drag up/down to zoom · Slide right to lock');
    }catch{
      stopTracks(capture);captureStream=null;hardwareZoom=false;
      onStatus('Video recording unavailable. Use the device video option.');fallback.hidden=false;resetControls();
    }
  }
  function finishRecording(){
    clearTimeout(recordTimer);
    if(recorder?.state==='recording'){finalizing=true;resetControls();recorder.stop();}
  }
  shutter.addEventListener('pointerdown',event=>{
    if(!event.isPrimary||event.button!==0||shutter.disabled||pointer||keyboardHold)return;
    event.preventDefault();shutter.setPointerCapture(event.pointerId);
    pointer={id:event.pointerId,x:event.clientX,y:event.clientY,zoom,held:false,lockedAtStart:lockedRecording,moved:false};
    if(recorder){pointer.held=true;return;}
    holdTimer=setTimeout(()=>{if(pointer){pointer.held=true;startRecording();}},holdDelay);
  });
  shutter.addEventListener('pointermove',event=>{
    if(pointer?.id!==event.pointerId||!recorder||finalizing)return;
    const dx=event.clientX-pointer.x,dy=event.clientY-pointer.y;
    if(Math.abs(dx)>8||Math.abs(dy)>8)pointer.moved=true;
    if(!lockedRecording&&dx>=lockDistance){
      lockedRecording=true;resetControls();onStatus('Recording locked · Tap shutter to stop');
    }
    // Keep the fine zoom near 1×, but accelerate longer upward drags
    // so 10× is reachable on a phone without lifting the shutter finger.
    const delta=dy>=-160?-dy/80:2+(-dy-160)*7/160;
    setZoom(pointer.zoom+delta);
  });
  function release(event,cancel=false){
    if(pointer?.id!==event.pointerId)return;
    const {held,lockedAtStart,moved}=pointer;pointer=null;clearTimeout(holdTimer);
    if(held){
      if(!lockedRecording||lockedAtStart&&!moved&&!cancel)finishRecording();
    }else if(!cancel)void photo();
  }
  shutter.addEventListener('pointerup',event=>release(event));
  shutter.addEventListener('pointercancel',event=>release(event,true));
  shutter.addEventListener('lostpointercapture',event=>release(event,true));
  shutter.addEventListener('click',event=>{if(event.detail===0&&!pointer){if(recorder&&lockedRecording)finishRecording();else void photo();}});
  // Space mirrors the shutter's tap/hold behavior for keyboard users.
  shutter.addEventListener('keydown',event=>{
    if(event.code!=='Space')return;
    event.preventDefault();
    if(event.repeat||shutter.disabled||pointer||keyboardHold)return;
    keyboardHold={held:Boolean(recorder)};
    if(!recorder)holdTimer=setTimeout(()=>{if(keyboardHold){keyboardHold.held=true;startRecording();}},holdDelay);
  });
  function releaseKeyboard(cancel=false){
    if(!keyboardHold)return;
    const {held}=keyboardHold;keyboardHold=null;clearTimeout(holdTimer);
    if(held)finishRecording();else if(!cancel)void photo();
  }
  shutter.addEventListener('keyup',event=>{if(event.code==='Space'){event.preventDefault();releaseKeyboard();}});
  shutter.addEventListener('blur',()=>releaseKeyboard(true));
  shutter.addEventListener('contextmenu',event=>event.preventDefault());
  retry.addEventListener('click',()=>{stop();void open();});
  const onVisibility=()=>{if(document.hidden){if(active)stop({discard:false});}else if(!area.hidden)void open();};
  const onPageHide=()=>stop();
  const onPageShow=()=>{if(!area.hidden)void open();};
  document.addEventListener('visibilitychange',onVisibility);
  window.addEventListener('pagehide',onPageHide);
  window.addEventListener('pageshow',onPageShow);
  return {open,stop,isBusy:()=>Boolean(recorder||switching||busy()),isCapturing:()=>Boolean(recorder||busy()),
    setPreparing(value){preparingMedia=value;resetControls();if(!value&&!area.hidden&&!active)void open();},
    dispose(){
      disposed=true;stop();stopTracks(captureStream);
      document.removeEventListener('visibilitychange',onVisibility);
      window.removeEventListener('pagehide',onPageHide);window.removeEventListener('pageshow',onPageShow);
    }};
}
