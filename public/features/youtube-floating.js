import {icon} from '../ui.js';

const edgeGap=12;
const hideDistance=40;
const clamp=(value,min,max)=>Math.min(Math.max(min,max),Math.max(min,value));

export function bindYoutubeFloating(stage,onChange){
  const handle=stage.querySelector('[data-youtube-drag]');
  const restore=document.createElement('button');
  restore.type='button';
  restore.className='icon-button youtube-float-tab';
  restore.setAttribute('aria-label','Restore minimized YouTube player');
  restore.title='Restore minimized YouTube player';
  restore.hidden=true;
  stage.after(restore);

  let side,top=false,tucked=false,drag,position,suppressClick=false;
  const currentSide=()=>side??(matchMedia('(max-width: 760px)').matches&&document.documentElement.dataset.hand==='left'?'left':'right');
  const bounds=()=>window.ACSViewport?.bounds({includePlayer:true})??{left:0,right:window.innerWidth,top:0,bottom:window.innerHeight};
  function setCorner(nextSide,nextTop){
    side=nextSide;
    top=nextTop;
    for(const element of [stage,restore]){
      element.dataset.floatingSide=side;
      element.toggleAttribute('data-floating-top',top);
    }
    restore.innerHTML=icon(side==='left'?'next':'back');
  }
  function place(){
    stage.style.removeProperty('transform');
    if(!position||!stage.classList.contains('youtube-mini'))return;
    const rect=stage.getBoundingClientRect(),b=bounds();
    const x=clamp(position.x,b.left+edgeGap,b.right-edgeGap-rect.width);
    const y=clamp(position.y,b.top+edgeGap,b.bottom-edgeGap-rect.height);
    stage.style.transform='translate('+(x-rect.left)+'px,'+(y-rect.top)+'px)';
  }
  function clearDrag(){
    if(!drag)return;
    const {pointer}=drag;
    drag=null;
    if(stage.hasPointerCapture(pointer))stage.releasePointerCapture(pointer);
    place();
  }
  function tuck(nextSide=currentSide(),nextTop=top){
    setCorner(nextSide,nextTop);
    tucked=true;
    onChange();
    if(!restore.hidden)restore.focus({preventScroll:true});
  }
  function placement(event){
    const {rect,startX,startY}=drag;
    const x=rect.left+event.clientX-startX,y=rect.top+event.clientY-startY;
    const b=bounds();
    return {x:clamp(x,b.left+edgeGap,b.right-edgeGap-rect.width),
      y:clamp(y,b.top+edgeGap,b.bottom-edgeGap-rect.height),
      side:x+rect.width/2<(b.left+b.right)/2?'left':'right',
      top:y+rect.height/2<(b.top+b.bottom)/2,
      tucked:x<b.left-hideDistance||x+rect.width>b.right+hideDistance};
  }
  stage.addEventListener('pointerdown',event=>{
    if(!stage.classList.contains('youtube-mini')||event.button!==0||!event.isPrimary)return;
    suppressClick=false;
    drag={pointer:event.pointerId,startX:event.clientX,startY:event.clientY,rect:stage.getBoundingClientRect(),moved:false};
  });
  window.addEventListener('pointermove',event=>{
    if(drag?.pointer!==event.pointerId)return;
    if(!drag.moved&&Math.hypot(event.clientX-drag.startX,event.clientY-drag.startY)<=6)return;
    if(!drag.moved){drag.moved=true;stage.setPointerCapture(event.pointerId);}
    const next=placement(event);
    position={x:next.x,y:next.y};
    place();
  });
  window.addEventListener('pointerup',event=>{
    if(drag?.pointer!==event.pointerId)return;
    const next=drag.moved?placement(event):null;
    suppressClick=Boolean(next);
    if(next){position={x:next.x,y:next.y};setCorner(next.side,next.top);}
    clearDrag();
    if(next?.tucked)tuck(next.side,next.top);
    if(next)setTimeout(()=>{suppressClick=false;},0);
  });
  stage.addEventListener('lostpointercapture',clearDrag);
  window.addEventListener('pointercancel',clearDrag);
  stage.addEventListener('click',event=>{
    if(suppressClick){event.preventDefault();event.stopImmediatePropagation();suppressClick=false;}
  },true);
  handle.addEventListener('click',()=>tuck());
  handle.addEventListener('keydown',event=>{
    const delta={ArrowLeft:[-32,0],ArrowRight:[32,0],ArrowUp:[0,-32],ArrowDown:[0,32]}[event.key];
    if(!delta)return;
    event.preventDefault();
    const rect=stage.getBoundingClientRect();
    position={x:rect.left+delta[0],y:rect.top+delta[1]};
    place();
    const actual=stage.getBoundingClientRect();position={x:actual.left,y:actual.top};
  });
  restore.addEventListener('click',()=>{
    tucked=false;
    onChange();
    if(!handle.hidden)handle.focus({preventScroll:true});
  });
  return {
    get tucked(){return tucked;},
    get restoreVisible(){return !restore.hidden;},
    reset(){tucked=false;clearDrag();},
    place,
    render(allowed){
      handle.hidden=!allowed||tucked;
      restore.hidden=!allowed||!tucked;
      if(handle.hidden)clearDrag();
    }
  };
}
