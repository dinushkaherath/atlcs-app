import {iconButton,showDialog} from '../ui.js';
import {protectDialog,protectInput} from './forms.js';

const center={x:50,y:50,zoom:100};
const clamp=(value,min,max)=>Math.min(max,Math.max(min,value));
const arrowMotion={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};

export function photoFrameDialog(changePhoto=false){
  const prefix=changePhoto?'profile-frame':'student-frame';
  return `<dialog class="photo-frame-dialog" aria-labelledby="${prefix}-title"><form>
    <header class="photo-frame-header"><h2 id="${prefix}-title">Adjust profile picture</h2>
    ${iconButton('x','Cancel',{attributes:'data-frame-cancel'})}</header>
    <div class="photo-frame-preview" tabindex="0" role="group" aria-label="Photo position" aria-describedby="${prefix}-help">
      <div class="photo-frame-guide"><img alt="" draggable="false"></div></div>
    <p id="${prefix}-help" class="muted">Pinch or use the slider to zoom. Drag or use arrow keys to move the photo.</p>
    <div class="photo-frame-header"><label for="${prefix}-zoom">Zoom</label><span data-zoom-value aria-hidden="true">100%</span></div>
    <div class="photo-frame-controls">${iconButton('minus','Zoom out',{attributes:'data-zoom-step="-10"'})}
    <input id="${prefix}-zoom" data-frame-zoom type="range" min="100" max="300" value="100">
    ${iconButton('plus','Zoom in',{attributes:'data-zoom-step="10"'})}</div>
    ${changePhoto?'<input data-photo-picker type="file" accept="image/jpeg,image/png,image/webp" hidden>':''}
    <div class="form-actions">${changePhoto?'<button class="button outline" data-change-photo type="button">Change photo</button>':''}
    <button class="button outline" type="button" data-reset-frame>Reset crop</button>
    <button class="button primary" type="submit">Apply framing</button></div></form></dialog>`;
}

export function photoFrameEditor(dialog) {
  const crop=dialog.querySelector('.photo-frame-preview');
  const guide=crop.querySelector('.photo-frame-guide');
  const image=crop.querySelector('img');
  const form=dialog.querySelector('form');
  const zoom=dialog.querySelector('[data-frame-zoom]');
  const percentage=dialog.querySelector('[data-zoom-value]');
  const steps=dialog.querySelectorAll('[data-zoom-step]');
  let frame,drag,pinch;
  const pointers=new Map();
  const changes=protectInput(form,{snapshot:()=>frame});
  protectDialog(dialog,changes,{closeButton:dialog.querySelector('[data-frame-cancel]')});

  function zoomedSize() {
    const shortest=Math.min(image.naturalWidth,image.naturalHeight);
    return [image.naturalWidth*frame.zoom/shortest,image.naturalHeight*frame.zoom/shortest];
  }
  function render() {
    const [width,height]=zoomedSize();
    zoom.value=String(frame.zoom);
    percentage.textContent=frame.zoom+'%';
    zoom.setAttribute('aria-valuetext',percentage.textContent);
    for(const button of steps)button.disabled=Number(button.dataset.zoomStep)<0?frame.zoom<=Number(zoom.min):frame.zoom>=Number(zoom.max);
    image.style.width=width+'%';
    image.style.height=height+'%';
    image.style.left=-(width-100)*frame.x/100+'%';
    image.style.top=-(height-100)*frame.y/100+'%';
  }
  function move(dx,dy,start) {
    const [width,height]=zoomedSize();
    const size=guide.clientWidth;
    const overflowX=size*(width/100-1);
    const overflowY=size*(height/100-1);
    if (overflowX>0) frame.x=clamp(start.x-dx/overflowX*100,0,100);
    if (overflowY>0) frame.y=clamp(start.y-dy/overflowY*100,0,100);
    render();
  }
  zoom.addEventListener('input',()=>{
    frame.zoom=zoom.valueAsNumber;
    render();
  });
  for(const button of steps)button.onclick=()=>{
    frame.zoom=clamp(frame.zoom+Number(button.dataset.zoomStep),Number(zoom.min),Number(zoom.max));
    render();
  };
  dialog.querySelector('[data-reset-frame]').onclick=()=>{
    frame={...center};
    render();
  };
  crop.addEventListener('keydown',event=>{
    const direction=arrowMotion[event.key];
    if (!direction) return;
    event.preventDefault();
    move(direction[0]*8,direction[1]*8,frame);
  });
  form.addEventListener('submit',event=>{
    event.preventDefault();
    dialog.close('apply');
  });

  function span() {
    const [a,b]=pointers.values();
    const bounds=guide.getBoundingClientRect();
    return {
      x:((a.x+b.x)/2-bounds.left)/bounds.width*100,
      y:((a.y+b.y)/2-bounds.top)/bounds.height*100,
      distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))
    };
  }
  function startDrag(pointer,point) {
    drag={pointer,...point,start:{...frame}};
  }
  crop.addEventListener('pointerdown',event=>{
    if (!dialog.open||event.button!==0||pointers.size>=2) return;
    if (pointers.size&&(event.pointerType!=='touch'||[...pointers.values()].some(p=>p.type!=='touch'))) return;
    const point={x:event.clientX,y:event.clientY,type:event.pointerType};
    pointers.set(event.pointerId,point);
    crop.setPointerCapture(event.pointerId);
    if (pointers.size===1) startDrag(event.pointerId,point);
    else {
      const {x,y,distance}=span();
      const [width,height]=zoomedSize();
      // Keep the source point under the midpoint of the two fingers.
      pinch={distance,zoom:frame.zoom,
        x:(x+(width-100)*frame.x/100)/width,
        y:(y+(height-100)*frame.y/100)/height};
      drag=null;
    }
  });
  crop.addEventListener('pointermove',event=>{
    const point=pointers.get(event.pointerId);
    if (!point) return;
    point.x=event.clientX;
    point.y=event.clientY;
    if (pinch) {
      const {x,y,distance}=span();
      frame.zoom=clamp(Math.round(pinch.zoom*distance/pinch.distance),Number(zoom.min),Number(zoom.max));
      const [width,height]=zoomedSize();
      if (width>100) frame.x=clamp((pinch.x*width-x)/(width-100)*100,0,100);
      if (height>100) frame.y=clamp((pinch.y*height-y)/(height-100)*100,0,100);
      render();
    } else if (event.pointerId===drag?.pointer) {
      move(point.x-drag.x,point.y-drag.y,drag.start);
    }
  });
  for (const type of ['pointerup','pointercancel','lostpointercapture']) {
    crop.addEventListener(type,event=>{
      if (!pointers.delete(event.pointerId)) return;
      pinch=drag=null;
      // Continue dragging smoothly with the remaining finger.
      if (pointers.size===1) {
        const [pointer,point]=pointers.entries().next().value;
        startDrag(pointer,point);
      }
    });
  }

  return async function open(src,savedFrame=center) {
    image.src=src;
    try {
      await image.decode();
    } catch {
      if (!dialog.isConnected) return null;
      image.removeAttribute('src');
      throw new Error('This photo could not be opened.');
    }
    if (!dialog.isConnected) return null;
    frame={...savedFrame};
    changes.saved();
    render();
    dialog.returnValue='';
    showDialog(dialog);
    return new Promise(resolve=>dialog.addEventListener('close',()=>{
      image.removeAttribute('src');
      pointers.clear();
      pinch=drag=null;
      const {x,y,zoom}=frame;
      changes.saved();
      resolve(dialog.returnValue==='apply'?{x:Math.round(x),y:Math.round(y),zoom}:null);
    },{once:true}));
  };
}
