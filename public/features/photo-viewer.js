import {showDialog,icon,iconButton} from '../ui.js';

const extensions={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','image/avif':'avif'};
const zoomLevels=[1,1.5,2,3,4];
const maxPixelUpscale=1.5;
const tapSlop=10,doubleTapDelay=320,doubleTapSlop=28;

export function createPhotoViewer(host,{label='Photo',filename='photo',fallback,onClose,move}={}){
  const dialog=document.createElement('dialog');
  dialog.className='photo-viewer';
  dialog.setAttribute('aria-label',label);
  dialog.innerHTML=`
    <div class="dialog-head">
      ${move?`<div class="photo-gallery-controls">
        ${iconButton('back','Previous photo',{attributes:'data-photo-prev'})}
        <span data-photo-count aria-live="polite"></span>
        ${iconButton('next','Next photo',{attributes:'data-photo-next'})}
      </div>`:''}
      ${iconButton('minus','Zoom out',{attributes:'data-photo-zoom-out disabled'})}
      ${iconButton('plus','Zoom in',{attributes:'data-photo-zoom-in disabled'})}
      <a class="icon-button" data-photo-download target="_blank" rel="noopener">${icon('download')}</a>
      ${iconButton('x','Close photo',{attributes:'data-photo-close autofocus'})}
    </div>
    <p class="photo-save-status" data-photo-save-status role="status" hidden></p>
    <div class="photo-stage" tabindex="0" role="region" aria-label="Photo">
      <img alt="" draggable="false" hidden>
      <p role="status" hidden>Photo unavailable.</p>
    </div>`;

  const stage=dialog.querySelector('.photo-stage');
  const image=stage.querySelector('img');
  const error=stage.querySelector('[role=status]');
  const out=dialog.querySelector('[data-photo-zoom-out]');
  const plus=dialog.querySelector('[data-photo-zoom-in]');
  const save=dialog.querySelector('[data-photo-download]');
  const status=dialog.querySelector('[data-photo-save-status]');
  const touches=new Map();
  let zoom=1,maxZoom=1,zoomStops=zoomLevels,filling=false,pinch,press,lastTap,opener,source,preparation,shareData,downloadURL,activeFilename=filename;
  const withExtension=(name,suffix)=>suffix&&!name.toLowerCase().endsWith('.'+suffix)?name+'.'+suffix:name;
  const resize=new ResizeObserver(sizePhoto);

  function sizePhoto(){
    if(image.hidden)return;
    const width=stage.offsetWidth;
    const heightFit=stage.offsetHeight*image.naturalWidth/image.naturalHeight;
    const fitWidth=Math.min(width,heightFit);
    if(!fitWidth)return;
    const fillZoom=Math.max(width,heightFit)/fitWidth;
    // Allow modest enlargement of the source pixels at this screen's density.
    const detailZoom=image.naturalWidth*maxPixelUpscale/((window.devicePixelRatio||1)*fitWidth);
    const limit=Math.max(fillZoom,detailZoom);
    if(limit!==maxZoom){
      maxZoom=limit;
      zoomStops=zoomLevels.filter(level=>level<maxZoom);
      for(let level=zoomLevels.at(-1)*1.5;level<maxZoom;level*=1.5)zoomStops.push(level);
      zoomStops.push(maxZoom);
    }
    zoom=filling?fillZoom:Math.min(zoom,maxZoom);
    image.style.width=fitWidth*zoom+'px';
    if(filling)stage.scrollTo((stage.scrollWidth-stage.clientWidth)/2,(stage.scrollHeight-stage.clientHeight)/2);
    out.disabled=zoom===1;
    plus.disabled=zoom===maxZoom;
  }
  function photoPoint(point){
    const bounds=image.getBoundingClientRect();
    return {x:(point.x-bounds.left)/bounds.width,y:(point.y-bounds.top)/bounds.height};
  }
  function setZoom(value,point,anchor=photoPoint(point)){
    filling=false;
    lastTap=null;
    zoom=Math.max(1,Math.min(maxZoom,value));
    sizePhoto();
    const bounds=image.getBoundingClientRect();
    stage.scrollBy(bounds.left+anchor.x*bounds.width-point.x,bounds.top+anchor.y*bounds.height-point.y);
  }
  function stageCenter(){
    const bounds=stage.getBoundingClientRect();
    return {x:bounds.left+stage.clientWidth/2,y:bounds.top+stage.clientHeight/2};
  }
  out.onclick=()=>setZoom(zoomStops.findLast(level=>level<zoom),stageCenter());
  plus.onclick=()=>setZoom(zoomStops.find(level=>level>zoom),stageCenter());

  function touchSpan(){
    const [first,second]=touches.values();
    return {
      point:{x:(first.x+second.x)/2,y:(first.y+second.y)/2},
      distance:Math.hypot(first.x-second.x,first.y-second.y)
    };
  }
  stage.addEventListener('pointerdown',event=>{
    if(image.hidden||event.button!==0)return;
    if(event.pointerType==='touch'){
      if(touches.size===2)return;
      touches.set(event.pointerId,{x:event.clientX,y:event.clientY});
      if(touches.size===2){
        const {point,distance}=touchSpan();
        pinch={anchor:photoPoint(point),distance:Math.max(1,distance),zoom};
        press=lastTap=null;
      }
    }
    if(event.isPrimary&&!pinch){
      press={id:event.pointerId,x:event.clientX,y:event.clientY,time:event.timeStamp,onPhoto:event.target===image,moved:false};
    }
    if(event.pointerType==='touch'||press)stage.setPointerCapture(event.pointerId);
  });
  stage.addEventListener('pointermove',event=>{
    if(press?.id===event.pointerId&&Math.hypot(event.clientX-press.x,event.clientY-press.y)>tapSlop){
      press.moved=true;
      lastTap=null;
    }
    const previous=touches.get(event.pointerId);
    if(!previous)return;
    touches.set(event.pointerId,{x:event.clientX,y:event.clientY});
    if(pinch){
      const {point,distance}=touchSpan();
      setZoom(pinch.zoom*distance/pinch.distance,point,pinch.anchor);
    }else if(zoom>1)stage.scrollBy(previous.x-event.clientX,previous.y-event.clientY);
  });
  for(const type of ['pointerup','pointercancel','lostpointercapture']){
    stage.addEventListener(type,event=>{
      if(touches.delete(event.pointerId))pinch=null;
      if(press?.id!==event.pointerId)return;
      const {x,y,time,onPhoto,moved}=press;
      press=null;
      const dx=event.clientX-x,dy=event.clientY-y;
      if(type==='pointerup'&&move&&zoom===1&&Math.abs(dx)>55&&Math.abs(dx)>Math.abs(dy)){
        lastTap=null;
        move(dx<0?1:-1);
        return;
      }
      if(type!=='pointerup'||!onPhoto||moved||Math.hypot(dx,dy)>tapSlop||event.timeStamp-time>doubleTapDelay){
        lastTap=null;
        return;
      }
      if(lastTap&&event.timeStamp-lastTap.time<=doubleTapDelay&&
        Math.hypot(x-lastTap.x,y-lastTap.y)<=doubleTapSlop&&event.pointerType===lastTap.type){
        filling=zoom===1&&!filling;
        zoom=1;
        sizePhoto();
        lastTap=null;
      }else lastTap={x,y,time:event.timeStamp,type:event.pointerType};
    });
  }

  function saveLabel(text){
    save.setAttribute('aria-label',text);
    save.title=text;
  }
  function message(text){
    status.textContent=text;
    status.hidden=!text;
  }
  function resetSave(){
    preparation?.abort();
    preparation=null;
    shareData=null;
    if(downloadURL)URL.revokeObjectURL(downloadURL);
    downloadURL=null;
    save.removeAttribute('href');
    save.removeAttribute('aria-disabled');
    saveLabel('Download photo');
    message('');
  }
  async function prepareSave(){
    const url=new URL(image.currentSrc||image.src);
    save.href=url.href;
    const extension=Object.keys(extensions).find(type=>url.href.startsWith('data:'+type))||
      Object.keys(extensions).find(type=>url.pathname.toLowerCase().endsWith('.'+extensions[type]));
    save.download=withExtension(activeFilename,extension?extensions[extension]:null);
    const canShare=navigator.share&&navigator.canShare;
    const remote=/^https?:$/.test(url.protocol)&&url.origin!==location.origin;
    if(!canShare&&!remote)return;
    const pending=new AbortController();
    preparation=pending;
    save.setAttribute('aria-disabled','true');
    saveLabel('Preparing photo');
    try{
      // Prepare the file in advance so the share sheet opens within the tap's user activation.
      const response=await fetch(url,{signal:pending.signal});
      if(!response.ok)return;
      const blob=await response.blob();
      if(pending.signal.aborted)return;
      const suffix=extensions[blob.type];
      if(suffix)save.download=withExtension(activeFilename,suffix);
      if(remote){
        downloadURL=URL.createObjectURL(blob);
        save.href=downloadURL;
      }
      const data={files:[new File([blob],save.download,{type:blob.type})]};
      if(canShare&&navigator.canShare(data))shareData=data;
    }catch{
      // Keep the image link available when fetching or sharing the file is unavailable.
    }finally{
      if(!pending.signal.aborted){
        save.removeAttribute('aria-disabled');
        saveLabel(shareData?'Save to photo library':'Download photo');
      }
    }
  }
  save.onclick=async event=>{
    if(save.getAttribute('aria-disabled')==='true'){
      event.preventDefault();
      return;
    }
    if(!shareData)return;
    event.preventDefault();
    const data=shareData,pending=preparation;
    save.setAttribute('aria-disabled','true');
    message('Choose Save Image in the share sheet.');
    try{
      await navigator.share(data);
      if(preparation===pending)message('');
    }catch(err){
      if(preparation!==pending)return;
      if(err.name!=='AbortError'){
        shareData=null;
        saveLabel('Download photo');
        message('Touch and hold the photo for save options, or download the file.');
      }else message('');
    }finally{
      if(preparation===pending)save.removeAttribute('aria-disabled');
    }
  };

  let showing=0;
  // With a placeholder (a smaller copy already on screen) the viewer opens at once and switches to
  // the original only after it has fully decoded, so a large photo is never painted in pieces.
  function show(src,alt=label,name=filename,placeholder=null){
    activeFilename=name;
    zoom=1;
    filling=false;
    pinch=press=lastTap=null;
    touches.clear();
    stage.scrollTo(0,0);
    out.disabled=plus.disabled=image.hidden=error.hidden=true;
    resetSave();
    source=src;
    image.alt=alt;
    const request=++showing;
    if(placeholder&&placeholder!==src){
      image.src=placeholder;
      const full=new Image();
      full.src=src;
      const swap=()=>{if(request===showing&&dialog.open)image.src=src;};
      full.decode().then(swap,swap);
    }else image.src=src;
  }
  image.addEventListener('load',()=>{
    if(!dialog.open)return;
    const request=showing;
    // Show the picture once decoded; a still-loading photo is drawn in tiles on some phones.
    (image.decode?image.decode():Promise.resolve()).catch(()=>{}).then(()=>{
      if(!dialog.open||request!==showing)return;
      image.hidden=false;
      sizePhoto();
      if(image.getAttribute('src')===source)void prepareSave();
    });
  });
  image.addEventListener('error',()=>{
    if(!dialog.open)return;
    if(fallback&&source!==fallback)show(fallback,image.alt,activeFilename);
    else error.hidden=false;
  });
  dialog.querySelector('[data-photo-close]').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;
    resize.disconnect();
    resetSave();
    image.removeAttribute('src');
    dialog.remove();
    if(opener?.isConnected)opener.focus({preventScroll:true});
    opener=null;
    onClose?.();
  });
  const prev=dialog.querySelector('[data-photo-prev]');
  const next=dialog.querySelector('[data-photo-next]');
  if(move){
    prev.onclick=()=>move(-1);
    next.onclick=()=>move(1);
    dialog.addEventListener('keydown',event=>{
      if(zoom!==1||!['ArrowLeft','ArrowRight'].includes(event.key))return;
      event.preventDefault();
      move(event.key==='ArrowLeft'?-1:1);
    });
  }
  return {
    get openState(){return dialog.open;},
    open(src,button,alt,name,placeholder){
      opener=button;
      if(!dialog.open){
        host.append(dialog);
        showDialog(dialog);
        resize.observe(stage,{box:'border-box'});
      }
      show(src,alt,name,placeholder);
    },
    show,
    setPosition(index,total){
      prev.disabled=index===0;
      next.disabled=index===total-1;
      dialog.querySelector('[data-photo-count]').textContent=(index+1)+' / '+total;
    },
    close(){
      if(dialog.open)dialog.close();
      resize.disconnect();
      resetSave();
    }
  };
}

export function originalProfilePhoto(src){
  const url=new URL(src,location.href);
  if(url.origin===location.origin&&url.pathname.startsWith('/api/'))url.searchParams.set('original','1');
  return url.href;
}

export function bindPhotoPreviews(root,panel=root){
  let viewer,lifetime;
  root.addEventListener('click',event=>{
    const button=event.target.closest('[data-view-photo]');
    const image=button?.querySelector('img');
    const src=image?.currentSrc||image?.getAttribute('src');
    if(!src)return;
    viewer??=createPhotoViewer(panel,{onClose:()=>lifetime?.abort()});
    lifetime?.abort();
    lifetime=new AbortController();
    panel.addEventListener('panelhide',viewer.close,{once:true,signal:lifetime.signal});
    viewer.open(button.dataset.viewPhoto==='profile'?originalProfilePhoto(src):src,button,image.alt||button.getAttribute('aria-label'));
  });
}
