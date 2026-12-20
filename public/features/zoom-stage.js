// Zoom and pan for one picture, drawn with transforms so pinching stays smooth.
// The frame clips; the layer holds the picture (and its preview) at the fitted size,
// and is moved and scaled. With the picture at fit size, drags become swipes:
// sideways to move between items, down to close and up for the details.
// With zoomable false (videos) only those swipes and taps remain, and a tap is reported at once.
const tapSlop=10,tapTime=300,doubleSlop=30,axisSlop=8;
const reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
// One two-finger sideways swipe moves one item. A trackpad keeps sending wheel events for a second or
// so after the fingers lift, and each item gets a new stage, so the swipe is tracked here across
// stages: a new swipe starts only once the wheel has been quiet for a moment.
const wheelQuiet=220,wheelDistance=90;
const wheel={sum:0,last:0,done:false};

export function zoomStage(frame,layer,{width,height,zoomable=true,onChange,onSwipeDrag,onSwipe,onDismissDrag,onDismiss,onSwipeUp,onTap}={}){
  let natural={width:width||0,height:height||0},fit={x:0,y:0,w:0,h:0},box={w:0,h:0};
  let scale=1,tx=0,ty=0,maxScale=4,frameId=0,inertia=0;
  // The layer is laid out at fit size × base and scaled by scale/base. While a gesture runs only the transform
  // changes (smooth); once it rests, base catches up with scale, so the browser draws the picture again at the
  // size it is shown instead of enlarging the bitmap it drew at fit size (which looked blurry when zoomed).
  let base=1,sharpTimer=0;
  const pointers=new Map();
  let gesture=null,lastTap=null,tapTimer=0,safariStart=null;

  function measure(){
    box={w:frame.clientWidth,h:frame.clientHeight};
    if(!zoomable)return false;
    if(!natural.width||!natural.height||!box.w||!box.h)return false;
    const ratio=Math.min(box.w/natural.width,box.h/natural.height);
    const w=natural.width*ratio,h=natural.height*ratio;
    fit={x:(box.w-w)/2,y:(box.h-h)/2,w,h};
    // At least 2×, up to twice the original's own pixels, never past 12×.
    maxScale=Math.max(2,Math.min(12,natural.width*2/w));
    layer.style.left=fit.x+'px';layer.style.top=fit.y+'px';
    base=Math.min(base,sharpest());layout();
    return true;
  }
  // The allowed translation: centered while smaller than the frame, edge to edge when larger.
  function bounds(s=scale){
    const w=fit.w*s,h=fit.h*s;
    const x=w<=box.w?[(box.w-w)/2-fit.x,(box.w-w)/2-fit.x]:[box.w-w-fit.x,-fit.x];
    const y=h<=box.h?[(box.h-h)/2-fit.y,(box.h-h)/2-fit.y]:[box.h-h-fit.y,-fit.y];
    return {x,y};
  }
  const clampTo=(value,[low,high])=>Math.min(high,Math.max(low,value));
  // Past the edge, a drag moves a third as far, like a rubber band.
  const rubber=(value,[low,high])=>value<low?low-(low-value)/3:value>high?high+(value-high)/3:value;
  // Past the original's own pixels a larger layout adds no detail, only memory.
  const sharpest=()=>Math.max(1,natural.width/(fit.w*(devicePixelRatio||1)));
  function layout(){
    layer.style.width=fit.w*base+'px';layer.style.height=fit.h*base+'px';
    layer.style.transform='translate('+tx+'px,'+ty+'px) scale('+scale/base+')';
  }
  function paint(animate=false){
    if(!zoomable)return;
    layer.classList.toggle('zoom-animate',animate&&!reduced());
    layout();
    frame.classList.toggle('is-zoomed',scale>1.01);
    onChange?.(scale,maxScale);
    clearTimeout(sharpTimer);
    sharpTimer=setTimeout(sharpen,animate?320:160);
  }
  function sharpen(){
    if(!fit.w||gesture&&gesture.kind!=='press'||inertia||safariStart){if(fit.w)sharpTimer=setTimeout(sharpen,160);return;}
    const next=Math.min(scale,sharpest());
    if(Math.abs(next-base)<.01)return;
    base=next;
    layer.classList.remove('zoom-animate');
    layout();
  }
  function settle(animate=true){
    scale=Math.min(maxScale,Math.max(1,scale));
    const {x,y}=bounds();
    tx=clampTo(tx,x);ty=clampTo(ty,y);
    paint(animate);
  }
  // Keep the picture point under (px,py) where it is while the scale changes.
  function zoomAt(next,px,py,{animate=false,clamp=true}={}){
    const target=Math.min(maxScale*(clamp?1:1.15),Math.max(clamp?1:.8,next));
    const u=(px-fit.x-tx)/scale,v=(py-fit.y-ty)/scale;
    scale=target;tx=px-fit.x-u*scale;ty=py-fit.y-v*scale;
    if(clamp)settle(animate);else paint(false);
  }
  const local=event=>{const r=frame.getBoundingClientRect();return {x:event.clientX-r.left,y:event.clientY-r.top};};
  const center=()=>({x:box.w/2,y:box.h/2});
  function stopInertia(){cancelAnimationFrame(inertia);inertia=0;}

  function pinchState(){
    const [a,b]=[...pointers.values()];
    return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))};
  }
  frame.addEventListener('pointerdown',event=>{
    if(event.button!==0||event.target.closest(zoomable?'button,a,video,input':'button,a,input'))return;
    stopInertia();
    const point=local(event);
    pointers.set(event.pointerId,point);
    frame.setPointerCapture?.(event.pointerId);
    if(pointers.size===2&&!zoomable){
      if(gesture?.kind==='swipe')onSwipeDrag?.(0,true);
      if(gesture?.kind==='dismiss')onDismissDrag?.(0,true);
      gesture={kind:'done',samples:[]};
    }else if(pointers.size===2){
      const p=pinchState();
      if(gesture?.kind==='swipe')onSwipeDrag?.(0,true);
      if(gesture?.kind==='dismiss')onDismissDrag?.(0,true);
      gesture={kind:'pinch',start:p,scale,u:(p.x-fit.x-tx)/scale,v:(p.y-fit.y-ty)/scale};
      lastTap=null;clearTimeout(tapTimer);
    }else if(pointers.size===1){
      gesture={kind:'press',x:point.x,y:point.y,tx,ty,time:event.timeStamp,samples:[{x:point.x,y:point.y,t:event.timeStamp}],mouse:event.pointerType==='mouse'};
    }
  });
  frame.addEventListener('pointermove',event=>{
    if(!pointers.has(event.pointerId)||!gesture)return;
    const point=local(event);
    pointers.set(event.pointerId,point);
    if(gesture.kind==='pinch'&&pointers.size===2){
      const p=pinchState();
      scale=Math.min(maxScale*1.15,Math.max(.8,gesture.scale*p.distance/gesture.start.distance));
      tx=p.x-fit.x-gesture.u*scale;ty=p.y-fit.y-gesture.v*scale;
      paint(false);return;
    }
    if(gesture.kind==='pinch')return;
    const dx=point.x-gesture.x,dy=point.y-gesture.y;
    gesture.samples.push({x:point.x,y:point.y,t:event.timeStamp});
    if(gesture.samples.length>6)gesture.samples.shift();
    if(gesture.kind==='press'){
      if(Math.hypot(dx,dy)<axisSlop)return;
      lastTap=null;
      if(scale>1.01)gesture.kind='pan';
      else if(Math.abs(dx)>Math.abs(dy))gesture.kind='swipe';
      else gesture.kind=dy>0?'dismiss':'up';
      frame.classList.add('is-dragging');
    }
    if(gesture.kind==='pan'){
      const {x,y}=bounds();
      tx=rubber(gesture.tx+dx,x);ty=rubber(gesture.ty+dy,y);paint(false);
    }else if(gesture.kind==='swipe')onSwipeDrag?.(dx,false);
    else if(gesture.kind==='dismiss')onDismissDrag?.(Math.max(0,dy),false);
  });
  function velocity(){
    const s=gesture?.samples;
    if(!s||s.length<2)return {x:0,y:0};
    const first=s[0],last=s.at(-1),t=Math.max(1,last.t-first.t);
    return {x:(last.x-first.x)/t,y:(last.y-first.y)/t};
  }
  function glide(v){
    // Momentum after a pan: slows by about 5% a frame and stops at the edges.
    let vx=v.x*16,vy=v.y*16;
    const step=()=>{
      vx*=.94;vy*=.94;
      const {x,y}=bounds();
      tx=clampTo(tx+vx,x);ty=clampTo(ty+vy,y);paint(false);
      inertia=Math.abs(vx)+Math.abs(vy)>.5?requestAnimationFrame(step):0;
    };
    if(!reduced()&&Math.hypot(vx,vy)>2)inertia=requestAnimationFrame(step);
  }
  function release(event){
    if(!pointers.delete(event.pointerId))return;
    if(!gesture)return;
    if(gesture.kind==='pinch'){
      if(pointers.size<2){
        // Lifting one finger of a pinch settles the zoom; the other finger may go on panning.
        settle(true);
        const rest=[...pointers.values()][0];
        gesture=rest?{kind:scale>1.01?'pan':'done',x:rest.x,y:rest.y,tx,ty,samples:[]}:null;
      }
      return;
    }
    if(pointers.size)return;
    const point=local(event),dx=point.x-gesture.x,dy=point.y-gesture.y,v=velocity(),kind=gesture.kind;
    frame.classList.remove('is-dragging');
    if(event.type!=='pointerup'){
      if(kind==='swipe')onSwipeDrag?.(0,true);
      if(kind==='dismiss')onDismissDrag?.(0,true);
      settle(true);gesture=null;return;
    }
    if(kind==='pan'){settle(true);glide(v);}
    else if(kind==='swipe'){
      // A drag far enough or a quick flick moves on, unless the finger was heading back when it let go.
      const back=Math.sign(v.x)!==Math.sign(dx)&&Math.abs(v.x)>.3;
      if(!back&&(Math.abs(dx)>box.w*.2||Math.abs(v.x)>.45))onSwipe?.(dx<0?1:-1);else onSwipeDrag?.(0,true);
    }else if(kind==='dismiss'){
      if(v.y>-.3&&(dy>box.h*.18||v.y>.6))onDismiss?.();else onDismissDrag?.(0,true);
    }else if(kind==='up'){
      if(-dy>40||v.y<-.4)onSwipeUp?.();
    }else if(kind==='press'&&!zoomable){
      if(event.timeStamp-gesture.time<500)onTap?.({mouse:gesture.mouse});
    }else if(kind==='press'&&event.timeStamp-gesture.time<tapTime){
      // Two taps close together zoom in where tapped, or back out.
      if(lastTap&&event.timeStamp-lastTap.time<tapTime&&Math.hypot(point.x-lastTap.x,point.y-lastTap.y)<doubleSlop){
        clearTimeout(tapTimer);lastTap=null;
        if(scale>1.01){scale=1;settle(true);}
        else zoomAt(Math.min(maxScale,2.5),point.x,point.y,{animate:true});
      }else{
        lastTap={x:point.x,y:point.y,time:event.timeStamp};
        const mouse=gesture.mouse;
        clearTimeout(tapTimer);
        tapTimer=setTimeout(()=>{lastTap=null;if(!mouse)onTap?.({mouse:false});},tapTime);
      }
    }
    gesture=null;
  }
  for(const type of ['pointerup','pointercancel','lostpointercapture'])frame.addEventListener(type,release);

  // Trackpad pinch and Ctrl-wheel zoom; two-finger scrolling pans, or moves between items when not zoomed.
  frame.addEventListener('wheel',event=>{
    if(!fit.w&&zoomable)return;
    if(!zoomable&&(event.ctrlKey||event.metaKey||Math.abs(event.deltaX)<=Math.abs(event.deltaY)))return;
    event.preventDefault();stopInertia();
    const point=local(event);
    const unit=event.deltaMode===1?16:event.deltaMode===2?box.h:1;
    if(event.ctrlKey||event.metaKey){zoomAt(scale*Math.exp(-event.deltaY*unit*.01),point.x,point.y);return;}
    if(scale>1.01){
      const {x,y}=bounds();
      tx=clampTo(tx-event.deltaX*unit,x);ty=clampTo(ty-event.deltaY*unit,y);paint(false);return;
    }
    if(Math.abs(event.deltaX)>Math.abs(event.deltaY)){
      const now=performance.now();
      if(now-wheel.last>wheelQuiet){wheel.sum=0;wheel.done=false;}
      wheel.last=now;
      if(wheel.done)return;
      wheel.sum+=event.deltaX*unit;
      if(Math.abs(wheel.sum)>wheelDistance){wheel.done=true;onSwipe?.(wheel.sum>0?1:-1);}
    }
  },{passive:false});
  // Safari on a Mac reports trackpad pinches as gesture events instead of wheel events.
  frame.addEventListener('gesturestart',event=>{if(!zoomable)return;event.preventDefault();safariStart={scale,...local(event)};});
  frame.addEventListener('gesturechange',event=>{if(!safariStart)return;event.preventDefault();zoomAt(safariStart.scale*event.scale,safariStart.x,safariStart.y);});
  frame.addEventListener('gestureend',event=>{event.preventDefault();safariStart=null;});

  const resize=new ResizeObserver(()=>{if(measure())settle(false);});
  resize.observe(frame);

  return {
    setSize(w,h){if(!w||!h||(w===natural.width&&h===natural.height))return;natural={width:w,height:h};if(measure())settle(false);},
    reset(animate=true){stopInertia();scale=1;tx=0;ty=0;if(measure())settle(animate);},
    zoomIn(){if(measure())zoomAt(scale*1.6,center().x,center().y,{animate:true});},
    zoomOut(){if(measure())zoomAt(scale/1.6,center().x,center().y,{animate:true});},
    pan(dx,dy){if(scale<=1.01)return false;const {x,y}=bounds();tx=clampTo(tx+dx,x);ty=clampTo(ty+dy,y);paint(true);return true;},
    get zoomed(){return scale>1.01;},
    // CSS pixels across the picture at fit size, for working out how much detail the current zoom shows.
    get fitWidth(){return fit.w;},
    destroy(){resize.disconnect();stopInertia();clearTimeout(sharpTimer);clearTimeout(tapTimer);}
  };
}
