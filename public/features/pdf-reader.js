import {showDialog,esc,get,icon,iconButton,put} from '../ui.js';

const pdfAssets=new URL('../assets/pdfjs/5.7.284/',import.meta.url);
const zoomLevels=[1,1.25,1.5,2,2.5,3];
const minZoom=zoomLevels[0],maxZoom=zoomLevels.at(-1);
const fraction=value=>Number.isFinite(value)?Math.max(0,Math.min(1,value)):0;
const clampZoom=value=>Number.isFinite(value)?Math.min(maxZoom,Math.max(minZoom,value)):minZoom;

function touchPair(event,viewport){
  const touches=Array.from(event.touches).filter(touch=>viewport.contains(touch.target));
  if(touches.length!==2)return null;
  const [first,second]=touches;
  return {
    x:(first.clientX+second.clientX)/2,
    y:(first.clientY+second.clientY)/2,
    distance:Math.hypot(first.clientX-second.clientX,first.clientY-second.clientY)
  };
}
const topOfPage={x:0,y:0};

export function savedPdfPlace(key){
  const place=get('pdf-place/'+key,null);
  return Number.isSafeInteger(place?.page)&&place.page>0?place:null;
}

export function mountPdfReader(reader,{source,original=source,key,title,back,actions=''}){
  reader.innerHTML=`
    <header class="pdf-top">
      ${back}
      <h1 class="pdf-title" title="${esc(title)}">${esc(title)}</h1>
      <div class="pdf-file-actions">
        ${actions}
        <a class="icon-button compact-action" href="${esc(original)}" target="_blank" rel="noopener noreferrer"
          aria-label="Open original PDF in a new tab" title="Open original PDF in a new tab">${icon('link')}</a>
      </div>
    </header>
    <div class="pdf-scroll" role="region" aria-label="PDF page" tabindex="0">
      <p class="pdf-status" role="status">Loading PDF…</p>
      <div class="pdf-paper" hidden></div>
    </div>
    <div class="pdf-bottom">
      <form class="pdf-page-controls" aria-label="PDF page navigation" hidden>
        ${iconButton('back','Previous page',{attributes:'data-pdf-previous disabled'})}
        <input aria-label="Page number" inputmode="numeric" type="text" autocomplete="off" enterkeyhint="go" disabled>
        <span data-pdf-total></span>
        ${iconButton('next','Next page',{attributes:'data-pdf-next disabled'})}
      </form>
      <div class="pdf-zoom-controls" role="group" aria-label="PDF zoom" hidden>
        ${iconButton('minus','Zoom out',{attributes:'data-pdf-zoom-out disabled'})}
        <button type="button" class="button text-button pdf-fit" title="Fit to width" data-pdf-fit>100%</button>
        ${iconButton('plus','Zoom in',{attributes:'data-pdf-zoom-in disabled'})}
      </div>
    </div>`;

  const viewport=reader.querySelector('.pdf-scroll'),paper=reader.querySelector('.pdf-paper');
  const status=reader.querySelector('.pdf-status'),form=reader.querySelector('form'),input=form.querySelector('input');
  const previous=form.querySelector('[data-pdf-previous]'),next=form.querySelector('[data-pdf-next]');
  const zoomControls=reader.querySelector('.pdf-zoom-controls'),zoomOut=zoomControls.querySelector('[data-pdf-zoom-out]');
  const zoomIn=zoomControls.querySelector('[data-pdf-zoom-in]'),fit=zoomControls.querySelector('[data-pdf-fit]');
  const saved=savedPdfPlace(key);
  const events=new AbortController(),options={signal:events.signal};
  let zoom=clampZoom(saved?.zoom);
  let documentTask,pdf,pdfjs,renderTask,textLayer,displayed,target,request=0,frame=0,rendering=false;

  let pinch,pinchFrame=0;

  const travel=()=>({
    x:Math.max(0,viewport.scrollWidth-viewport.clientWidth),
    y:Math.max(0,viewport.scrollHeight-viewport.clientHeight)
  });
  function currentPlace(){
    const range=travel();
    return {x:fraction(viewport.scrollLeft/(range.x||1)),y:fraction(viewport.scrollTop/(range.y||1))};
  }
  function save(){
    if(displayed&&!pinch)put('pdf-place/'+key,{page:displayed.page,zoom:displayed.zoom,...currentPlace()});
  }
  function updateControls(){
    input.value=target.page;
    previous.disabled=target.page===1;
    next.disabled=target.page===pdf.numPages;
    zoomOut.disabled=zoom===minZoom;
    zoomIn.disabled=zoom===maxZoom;
    fit.textContent=Math.round(zoom*100)+'%';
    fit.setAttribute('aria-label','Fit to width. Current zoom '+fit.textContent);
  }

  async function showPage(page,place){
    if(pinch)finishPinch(false);
    const pending=++request;
    target={page,place};
    rendering=true;
    renderTask?.cancel();
    updateControls();
    status.hidden=Boolean(displayed);
    status.textContent='Loading page '+page+'…';
    try{
      const pdfPage=await pdf.getPage(page);
      if(events.signal.aborted||request!==pending)return;
      const atSize=pdfPage.getViewport({scale:1});
      const available=Math.min(850,Math.max(1,viewport.clientWidth-16));
      const pageViewport=pdfPage.getViewport({scale:available*zoom/atSize.width});
      // Bound the backing canvas on high-density devices and large pages.
      const density=Math.min(window.devicePixelRatio||1,2,4096/Math.max(pageViewport.width,pageViewport.height));
      const canvas=document.createElement('canvas');
      canvas.setAttribute('aria-hidden','true');
      canvas.width=Math.ceil(pageViewport.width*density);
      canvas.height=Math.ceil(pageViewport.height*density);
      renderTask=pdfPage.render({canvas,viewport:pageViewport,transform:[density,0,0,density,0,0]});
      await renderTask.promise;
      if(events.signal.aborted||request!==pending)return;

      textLayer?.cancel();
      const text=document.createElement('div');
      text.className='pdf-text-layer';
      paper.style.width=pageViewport.width+'px';
      paper.style.height=pageViewport.height+'px';
      paper.style.setProperty('--total-scale-factor',pageViewport.scale*pdfPage.userUnit);
      paper.replaceChildren(canvas,text);
      paper.hidden=false;
      status.hidden=true;
      viewport.setAttribute('aria-label','PDF page '+page+' of '+pdf.numPages);
      textLayer=new pdfjs.TextLayer({textContentSource:pdfPage.streamTextContent(),container:text,viewport:pageViewport});
      void textLayer.render().catch(()=>{});
      const range=travel();
      viewport.scrollTo(fraction(place.x)*range.x,fraction(place.y)*range.y);
      displayed={page,zoom};
      save();
    }catch{
      if(events.signal.aborted||request!==pending)return;
      status.textContent='Page '+page+' could not be displayed. Try opening the original PDF.';
      status.hidden=false;
    }finally{
      if(request===pending)rendering=false;
    }
  }

  function move(page){
    if(Number.isSafeInteger(page)&&page>=1&&page<=pdf.numPages&&page!==target.page)void showPage(page,topOfPage);
    else updateControls();
  }
  function rescale(level){
    if(!pdf||zoom===level)return;
    if(pinch)finishPinch(false);
    zoom=level;
    void showPage(target.page,rendering||displayed?.page!==target.page?target.place:currentPlace());
  }

  function startPinch(event){
    const pair=touchPair(event,viewport);
    if(pinch&&!pair){finishPinch(true);return;}
    if(pinch||!pair?.distance||!displayed||rendering)return;
    const box=paper.getBoundingClientRect();
    pinch={
      pair,distance:pair.distance,zoom,
      x:fraction((pair.x-box.left)/box.width),y:fraction((pair.y-box.top)/box.height),
      width:box.width,height:box.height,left:viewport.scrollLeft,top:viewport.scrollTop,
      textScale:parseFloat(paper.style.getPropertyValue('--total-scale-factor'))
    };
    paper.dataset.pdfPinching='';
  }

  function previewPinch(){
    pinchFrame=0;
    const {pair,distance,x,y,width,height}=pinch;
    zoom=clampZoom(Math.round(pinch.zoom*pair.distance/distance*100)/100);
    const scale=zoom/pinch.zoom;
    paper.style.width=width*scale+'px';
    paper.style.height=height*scale+'px';
    const box=paper.getBoundingClientRect();
    viewport.scrollTo(viewport.scrollLeft+box.left+x*box.width-pair.x,
      viewport.scrollTop+box.top+y*box.height-pair.y);
    updateControls();
  }

  function finishPinch(commit){
    if(!pinch)return;
    if(pinchFrame){
      cancelAnimationFrame(pinchFrame);
      pinchFrame=0;
      if(commit)previewPinch();
    }
    const start=pinch;
    pinch=null;
    delete paper.dataset.pdfPinching;
    if(!commit){
      zoom=start.zoom;
      paper.style.width=start.width+'px';
      paper.style.height=start.height+'px';
      viewport.scrollTo(start.left,start.top);
      updateControls();
      return;
    }
    if(zoom!==start.zoom){
      // Retain the scaled canvas while the final high-resolution page renders.
      paper.style.setProperty('--total-scale-factor',start.textScale*zoom/start.zoom);
      displayed.zoom=zoom;
      void showPage(displayed.page,currentPlace());
    }
    save();
  }

  viewport.addEventListener('touchstart',startPinch,{...options,passive:true});
  viewport.addEventListener('touchmove',event=>{
    const pair=touchPair(event,viewport);
    if(!pinch||!pair)return;
    pinch.pair=pair;
    if(!pinchFrame)pinchFrame=requestAnimationFrame(previewPinch);
  },{...options,passive:true});
  viewport.addEventListener('touchend',event=>{
    if(pinch&&!touchPair(event,viewport))finishPinch(true);
  },options);
  viewport.addEventListener('touchcancel',()=>finishPinch(false),options);
  form.addEventListener('submit',event=>{
    event.preventDefault();
    if(pdf)move(Number(input.value));
    input.blur();
  },options);
  input.addEventListener('change',()=>{if(pdf)move(Number(input.value));},options);
  previous.onclick=()=>move(target.page-1);
  next.onclick=()=>move(target.page+1);
  zoomOut.onclick=()=>rescale(zoomLevels.findLast(level=>level<zoom)??minZoom);
  zoomIn.onclick=()=>rescale(zoomLevels.find(level=>level>zoom)??maxZoom);
  fit.onclick=()=>rescale(minZoom);
  viewport.addEventListener('keydown',event=>{
    if(event.target!==viewport||!pdf||travel().x>0)return;
    if(event.key==='ArrowLeft'||event.key==='ArrowRight'){
      event.preventDefault();
      move(target.page+(event.key==='ArrowLeft'?-1:1));
    }
  },options);
  viewport.addEventListener('scroll',()=>{
    cancelAnimationFrame(frame);
    frame=requestAnimationFrame(save);
  },{...options,passive:true});
  window.addEventListener('pagehide',save,options);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)save();},options);

  let width=viewport.clientWidth;
  const resize=new ResizeObserver(()=>{
    if(width===viewport.clientWidth)return;
    width=viewport.clientWidth;
    if(pdf&&width&&!pinch)void showPage(target.page,rendering||displayed?.page!==target.page?target.place:currentPlace());
  });
  resize.observe(viewport);

  async function open(){
    try{
      pdfjs=await import('../assets/pdfjs/5.7.284/pdf.min.mjs');
      if(events.signal.aborted)return;
      pdfjs.GlobalWorkerOptions.workerSrc=new URL('pdf.worker.min.mjs',pdfAssets).href;
      documentTask=pdfjs.getDocument({
        url:source,disableRange:true,isEvalSupported:false,
        cMapUrl:new URL('cmaps/',pdfAssets).href,cMapPacked:true,
        standardFontDataUrl:new URL('standard_fonts/',pdfAssets).href,
        wasmUrl:new URL('wasm/',pdfAssets).href,iccUrl:new URL('iccs/',pdfAssets).href
      });
      pdf=await documentTask.promise;
      if(events.signal.aborted)return;
      form.querySelector('[data-pdf-total]').textContent='/ '+pdf.numPages;
      input.size=String(pdf.numPages).length;
      input.disabled=false;
      form.hidden=zoomControls.hidden=false;
      const resume=saved&&saved.page<=pdf.numPages?saved:null;
      await showPage(resume?.page??1,resume??topOfPage);
    }catch{
      if(!events.signal.aborted)status.textContent='This PDF could not be loaded. Try opening the original PDF.';
    }
  }
  void open();

  return ()=>{
    if(events.signal.aborted)return;
    finishPinch(false);
    save();
    events.abort();
    resize.disconnect();
    cancelAnimationFrame(frame);
    renderTask?.cancel();
    textLayer?.cancel();
    void documentTask?.destroy().catch(()=>{});
  };
}

export function bindChatPdfViewer(container,view,{backLabel='Back to chat',selector='[data-chat-pdf]',keyPrefix='chat',title='PDF attachment'}={}){
  let active;
  function close(){
    if(!active)return;
    const {dialog,stop,link}=active;
    active=null;
    stop();
    dialog.close();
    dialog.remove();
    if(link.isConnected)link.focus({preventScroll:true});
  }
  container.addEventListener('click',event=>{
    const link=event.target.closest(selector);
    if(!link||event.defaultPrevented||event.button!==0||event.altKey||event.metaKey||event.ctrlKey||event.shiftKey)return;
    event.preventDefault();
    close();
    const dialog=document.createElement('dialog');
    dialog.className='pdf-dialog';
    dialog.setAttribute('aria-label',link.dataset.pdfTitle||title);
    view.append(dialog);
    const stop=mountPdfReader(dialog,{
      source:link.href,key:keyPrefix+(link.dataset.chatPdf??link.dataset.mediaPdf),title:link.dataset.pdfTitle||title,
      back:'<button class="button pdf-back" type="button" aria-label="'+esc(backLabel)+'" autofocus>'+
        icon('back')+'Back</button>'
    });
    active={dialog,stop,link};
    dialog.querySelector('.pdf-back').onclick=close;
    showDialog(dialog);
    dialog.addEventListener('close',()=>{if(active?.dialog===dialog)close();},{once:true});
  });
  view.addEventListener('panelhide',close,{once:true});
  return {close,remove(link){if(active?.link===link)close();}};
}
