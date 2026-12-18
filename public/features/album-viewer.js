import {api} from '../api.js';
import {esc,icon,iconButton,notice,confirmAction,showDialog,openShareLink,get,put} from '../ui.js';
import {jsonRequest,protectInput} from './forms.js';
import {zoomStage} from './zoom-stage.js';
import {photoLibrary,fetchFile,canShareFiles,shareFiles,shareLimit} from './save-to-photos.js';

// One photo or video from a shared album, with its details beside it (below it on phones).
// Photos zoom with pinches, double taps, the trackpad, Ctrl and the wheel, or the + and − keys.
// Swipes, arrows, the keyboard and the strip of thumbnails move through the items in grid order.
const when=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});
const day=new Intl.DateTimeFormat(undefined,{weekday:'long',month:'long',day:'numeric',year:'numeric'});
const kinds={'image/jpeg':'JPEG','image/png':'PNG','image/webp':'WebP','image/gif':'GIF','video/mp4':'MP4','video/quicktime':'MOV','video/webm':'WebM'};
export const sizeLabel=bytes=>bytes>=1073741824?(bytes/1073741824).toFixed(1)+' GB':bytes>=1048576?(bytes/1048576).toFixed(bytes>=104857600?0:1)+' MB':Math.max(1,Math.round(bytes/1024))+' KB';
export const durationLabel=ms=>{
  const total=Math.round(ms/1000),h=Math.floor(total/3600),m=Math.floor(total/3600?total%3600/60:total/60),s=String(total%60).padStart(2,'0');
  return h?h+':'+String(m).padStart(2,'0')+':'+s:m+':'+s;
};
// A file's own date is often just when it was chosen; show it only when it says something.
export const meaningfulTaken=item=>Boolean(item.takenAt&&(item.camera||Math.abs(item.takenAt-item.createdAt)>10*60000));
const url=(album,item,query='')=>'/api/albums/'+album+'/items/'+item+query;
const initial=name=>esc(name.trim()[0]?.toUpperCase()??'?');
const infoKey='album-viewer-info';
const reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
const thumbOf=entry=>entry.thumb||entry.mime.startsWith('image/');
// Photos up to this size are fetched as files on iPhone and iPad, so one download both shows them and saves them.
const photoFetchLimit=60*1048576;

export function openAlbumViewer(host,{album,items,index,opener,onCaption,onRemove,onCover,onRoute}){
  const library=photoLibrary();
  const dialog=document.createElement('dialog');
  dialog.className='album-viewer';
  dialog.setAttribute('aria-label','Shared album item');
  dialog.innerHTML=`<header class="album-viewer-bar">
      ${iconButton('x','Close',{attributes:'data-close'})}
      <div class="album-viewer-heading"><strong data-title></strong><span data-position aria-live="polite"></span></div>
      <a class="icon-button" data-download aria-label="${library?'Save to Photos':'Download original'}" title="${library?'Save to Photos':'Download original'}">${icon('download')}</a>
      ${iconButton('share','Share link',{attributes:'data-share'})}
      <button type="button" class="icon-button" data-fullscreen aria-label="Full screen" title="Full screen (F)" aria-pressed="false">${icon('fullscreen')}</button>
      <button type="button" class="icon-button" data-info aria-label="Details" title="Details (I)" aria-pressed="true">${icon('info')}</button>
    </header>
    <div class="album-viewer-body">
      <div class="album-viewer-main">
        <div class="album-viewer-stage" data-stage>
          <div class="album-viewer-media" data-media></div>
          ${iconButton('back','Previous',{attributes:'data-prev'})}
          ${iconButton('next','Next',{attributes:'data-next'})}
          <div class="album-zoom-controls" data-zoom-controls role="group" aria-label="Zoom" hidden>
            ${iconButton('zoomOut','Zoom out',{attributes:'data-zoom-out'})}
            <button type="button" class="album-zoom-level" data-zoom-reset title="Fit to screen (0)" aria-label="Fit to screen">100%</button>
            ${iconButton('zoom','Zoom in',{attributes:'data-zoom-in'})}
          </div>
          <p class="album-viewer-hint" data-hint hidden></p>
        </div>
        <nav class="album-viewer-strip" data-strip aria-label="All photos and videos in this album"></nav>
      </div>
      <aside class="album-viewer-info" data-panel aria-label="Details"></aside>
    </div>`;
  const find=selector=>dialog.querySelector(selector);
  const stage=find('[data-stage]'),media=find('[data-media]'),panel=find('[data-panel]'),strip=find('[data-strip]'),body=find('.album-viewer-body');
  let current=index,guard=null,closing=false,zoom=null,stripCount=-1,direction=0,hintShown=Boolean(get('album-viewer-hint',false));
  const list=()=>items();
  const item=()=>list()[current];
  const wide=()=>matchMedia('(min-width:900px)').matches;
  const hover=()=>matchMedia('(hover:hover) and (pointer:fine)').matches;
  let showInfo=get(infoKey,true)!==false;
  // Fetched originals for the current item and its neighbours: {file promise, object URL, abort, progress}.
  const files=new Map();
  function fileFor(entry,{progress}={}){
    let record=files.get(entry.id);
    if(!record){
      const abort=new AbortController();
      record={abort,url:null,progress:0,listeners:new Set(),file:null};
      record.promise=fetchFile(url(album.id,entry.id),entry.name,entry.mime,{signal:abort.signal,progress:value=>{record.progress=value;for(const listener of record.listeners)listener(value);}})
        .then(file=>(record.file=file),error=>{files.delete(entry.id);throw error;});
      files.set(entry.id,record);
    }
    files.delete(entry.id);files.set(entry.id,record);
    if(progress)record.listeners.add(progress);
    // Keep at most four, dropping the least recently used that is not on screen.
    for(const [id,old] of files){
      if(files.size<=4)break;
      if(id===item()?.id)continue;
      old.abort.abort();if(old.url)URL.revokeObjectURL(old.url);files.delete(id);
    }
    return record;
  }

  function details(entry){
    const image=entry.mime.startsWith('image/');
    const rows=[];
    if(meaningfulTaken(entry))rows.push(['Taken',when.format(entry.takenAt)]);
    if(entry.camera)rows.push(['Camera',entry.camera]);
    rows.push(['Type',(image?'Photo':'Video')+' · '+(kinds[entry.mime]??entry.mime)]);
    if(entry.duration)rows.push(['Length',durationLabel(entry.duration)]);
    if(entry.width&&entry.height)rows.push(['Dimensions',entry.width+' × '+entry.height+(image?' · '+(entry.width*entry.height/1e6).toFixed(1)+' MP':'')]);
    rows.push(['File size',sizeLabel(entry.size)],['File name',entry.name]);
    return rows;
  }
  function drawPanel(entry){
    const editable=entry.mine||album.canManage;
    const canCover=album.canManage&&(entry.thumb||entry.mime.startsWith('image/'));
    panel.innerHTML=`<section class="album-viewer-caption">
        ${editable?`<form data-caption><label class="field"><span>Caption</span><textarea name="caption" rows="2" maxlength="500" placeholder="Add a caption">${esc(entry.caption)}</textarea></label>
          <div class="album-viewer-caption-actions" hidden><button type="button" class="button outline" data-caption-cancel>Cancel</button><button type="submit" class="button primary">Save caption</button></div></form>`:
          entry.caption?`<p class="album-viewer-caption-text">${esc(entry.caption)}</p>`:''}
      </section>
      <section class="album-viewer-who"><span class="library-share-avatar" aria-hidden="true">${initial(entry.uploader)}</span>
        <span><strong>${esc(entry.uploader)}${entry.mine?' (you)':''}</strong><small>Added ${esc(when.format(entry.createdAt))}</small></span></section>
      <dl class="album-viewer-details">${details(entry).map(([label,value])=>`<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>
      <section class="album-viewer-actions">
        ${library?`<button type="button" class="button primary album-save-photos" data-save-photos>${icon('download')}<span>Save to Photos</span></button><progress max="1" value="0" hidden data-save-progress></progress>`:''}
        <a class="button outline" href="${esc(url(album.id,entry.id,'?download=1'))}" download="${esc(entry.name)}">${icon('download')}${library?'Download to Files':'Download original'}</a>
        ${canCover?`<button type="button" class="button outline" data-cover>${icon('photo')}Use as album cover</button>`:''}
        ${entry.canRemove?`<button type="button" class="button outline danger" data-remove>${icon('trash')}Remove from album</button>`:''}
      </section>
      <p class="muted album-viewer-album">In “${esc(album.title)}”</p>`;
    const form=panel.querySelector('[data-caption]');
    guard=null;
    if(form){
      const field=form.elements.caption,actions=form.querySelector('.album-viewer-caption-actions');
      guard=protectInput(form);
      field.oninput=()=>{actions.hidden=!guard.dirty();};
      form.querySelector('[data-caption-cancel]').onclick=()=>{field.value=entry.caption;actions.hidden=true;};
      form.onsubmit=async event=>{
        event.preventDefault();
        const save=form.querySelector('[type=submit]');
        if(save.disabled)return;
        save.disabled=true;
        try{
          const {caption}=await api('albums/'+album.id+'/items/'+entry.id,jsonRequest('PUT',{caption:field.value}));
          entry.caption=caption;field.value=caption;guard.saved();actions.hidden=true;onCaption?.(entry);notice('Caption saved.');
        }catch(error){notice(error.message);}
        finally{save.disabled=false;}
      };
    }
    panel.querySelector('[data-cover]')?.addEventListener('click',()=>onCover(entry));
    panel.querySelector('[data-save-photos]')?.addEventListener('click',()=>{void saveToPhotos(entry);});
    syncSave(entry);
    panel.querySelector('[data-remove]')?.addEventListener('click',async()=>{
      if(!await confirmAction('Remove “'+(entry.caption||entry.name)+'” from the album? This deletes it for everyone and cannot be undone.',{label:'Remove',danger:true}))return;
      try{
        await onRemove(entry);
        const remaining=list();
        if(!remaining.length){close();return;}
        show(Math.min(current,remaining.length-1));
      }catch(error){notice(error.message);}
    });
  }

  function drawMedia(entry){
    const image=entry.mime.startsWith('image/'),original=url(album.id,entry.id),preview=thumbOf(entry)?url(album.id,entry.id,'?size=thumb'):'';
    for(const video of media.querySelectorAll('video')){video.pause();video.removeAttribute('src');video.load();}
    zoom?.destroy();zoom=null;
    media.style.transform='';media.style.opacity='';
    find('[data-zoom-controls]').hidden=!image||!hover();
    if(image){
      // The small preview shows at once; the original replaces it when it has loaded, in the same zoomable layer.
      media.innerHTML=`<div class="album-zoom-frame" data-frame><div class="album-zoom-layer" data-layer>
          ${preview?`<img class="album-viewer-preview" alt="" src="${esc(preview)}">`:''}
          <img class="album-viewer-full" alt="${esc(entry.caption||entry.name)}" ${library&&entry.size<=photoFetchLimit?'':`src="${esc(original)}"`} decoding="async" draggable="false"></div></div>
        <p class="album-viewer-loading" role="status">Loading full quality…</p>`;
      const frame=media.querySelector('[data-frame]'),layer=media.querySelector('[data-layer]');
      const full=media.querySelector('.album-viewer-full'),loading=media.querySelector('.album-viewer-loading');
      zoom=zoomStage(frame,layer,{width:entry.width,height:entry.height,
        onChange:(scale,max)=>{
          find('[data-zoom-reset]').textContent=Math.round(scale*100)+'%';
          find('[data-zoom-out]').disabled=scale<=1.01;find('[data-zoom-in]').disabled=scale>=max-.01;
          dialog.classList.toggle('album-viewer-zoomed',scale>1.01);
        },
        onSwipeDrag:(dx,done)=>drag(dx,done),
        onSwipe:step=>{void move(step);},
        onDismissDrag:(dy,done)=>dismissDrag(dy,done),
        onDismiss:()=>{void close();},
        onSwipeUp:()=>revealInfo(),
        onTap:()=>toggleChrome()});
      const preload=media.querySelector('.album-viewer-preview');
      if(preload&&!entry.width)preload.onload=()=>zoom?.setSize(preload.naturalWidth,preload.naturalHeight);
      const ready=()=>{
        zoom?.setSize(full.naturalWidth,full.naturalHeight);
        full.classList.add('is-ready');loading.remove();
        setTimeout(()=>media.querySelector('.album-viewer-preview')?.remove(),250);
      };
      full.onload=ready;full.onerror=()=>{loading.textContent='The original could not load. Try Download original.';};
      if(library&&entry.size<=photoFetchLimit){
        const record=fileFor(entry);
        record.promise.then(file=>{
          if(item()?.id!==entry.id||!full.isConnected)return;
          record.url??=URL.createObjectURL(file);full.src=record.url;syncSave(entry);
        },()=>{if(full.isConnected)full.src=original;});
      }else if(full.complete&&full.naturalWidth)ready();
      if(!hintShown){
        hintShown=true;put('album-viewer-hint',true);
        const hint=find('[data-hint]');
        hint.textContent=hover()?'Double-click or pinch the trackpad to zoom':'Pinch or double-tap to zoom · Swipe down to close';
        hint.hidden=false;setTimeout(()=>{hint.hidden=true;},3500);
      }
    }else{
      media.innerHTML=`<video controls playsinline preload="metadata" ${preview?`poster="${esc(preview)}"`:''} src="${esc(original)}" aria-label="${esc(entry.caption||entry.name)}"></video>`;
      dialog.classList.remove('album-viewer-zoomed');
    }
    if(direction&&!reduced()){
      media.classList.remove('album-slide-next','album-slide-prev');void media.offsetWidth;
      media.classList.add(direction>0?'album-slide-next':'album-slide-prev');
    }
    direction=0;
  }
  // While a finger drags sideways the picture follows it; letting go springs back unless it went far enough.
  function drag(dx,done){
    const entries=list();
    const edge=(dx>0&&current===0)||(dx<0&&current===entries.length-1);
    media.classList.toggle('album-media-spring',done);
    media.style.transform=done?'':'translateX('+(edge?dx/3:dx)+'px)';
  }
  function dismissDrag(dy,done){
    media.classList.toggle('album-media-spring',done);
    media.style.transform=done?'':'translateY('+dy+'px) scale('+Math.max(.85,1-dy/1500)+')';
    dialog.style.setProperty('--dismiss',done?'1':String(Math.max(.25,1-dy/400)));
  }
  async function move(step){
    const next=current+step;
    if(!list()[next]){drag(0,true);return;}
    direction=step;
    await show(next);
  }
  // Save to Photos: the share sheet opens on the tap when the file is ready; otherwise the tap
  // fetches it (with progress) and a second tap opens the share sheet.
  function syncSave(entry){
    const button=panel.querySelector('[data-save-photos]'),bar=panel.querySelector('[data-save-progress]');
    if(!button||item()?.id!==entry.id)return;
    const record=files.get(entry.id),video=entry.mime.startsWith('video/');
    const label=button.querySelector('span');
    if(entry.size>shareLimit){label.textContent='Too large to save here';button.disabled=true;bar.hidden=true;return;}
    button.disabled=false;
    if(record?.file){label.textContent=record.pressed?'Tap again to save to Photos':'Save to Photos';bar.hidden=true;button.classList.toggle('is-ready',Boolean(record.pressed));}
    else if(record?.pressed){label.textContent='Preparing '+(video?'video':'photo')+'… '+Math.round(record.progress*100)+'%';bar.hidden=false;bar.value=record.progress;}
    else{label.textContent='Save to Photos';bar.hidden=true;}
  }
  async function saveToPhotos(entry){
    if(entry.size>shareLimit){notice('This file is too large to save to Photos from here. Use Download to Files, then save it from the Files app.');return;}
    const record=fileFor(entry,{progress:()=>syncSave(entry)});
    if(record.file){
      if(!canShareFiles([record.file])){notice('Photos cannot take this kind of file. Use Download to Files instead.');return;}
      record.pressed=false;syncSave(entry);
      const result=await shareFiles([record.file]);
      if(result==='failed')notice('The share sheet could not open. Try again, or use Download to Files.');
      return;
    }
    if(record.pressed)return;
    record.pressed=true;syncSave(entry);
    try{await record.promise;}catch{record.pressed=false;notice('The file could not be loaded. Try again.');}
    syncSave(entry);
  }
  function revealInfo(){
    if(wide()){if(!showInfo){showInfo=true;put(infoKey,true);syncInfo();}return;}
    dialog.classList.remove('album-viewer-immersive');
    panel.scrollIntoView({behavior:reduced()?'auto':'smooth',block:'start'});
  }
  function toggleChrome(){dialog.classList.toggle('album-viewer-immersive');}
  function preload(){
    for(const offset of [-1,1,2]){
      const neighbour=list()[current+offset];
      if(!neighbour?.mime.startsWith('image/'))continue;
      if(library){if(neighbour.size<=photoFetchLimit&&offset!==2)fileFor(neighbour);}
      else new Image().src=url(album.id,neighbour.id);
    }
  }
  // The strip of thumbnails is redrawn only when the list grows or shrinks.
  function drawStrip(){
    const entries=list();
    if(entries.length<2){strip.hidden=true;stripCount=entries.length;return;}
    strip.hidden=false;
    if(stripCount!==entries.length){
      stripCount=entries.length;
      strip.innerHTML=entries.map((entry,i)=>`<button type="button" data-index="${i}" aria-label="${esc((entry.mime.startsWith('image/')?'Photo ':'Video ')+(i+1)+': '+(entry.caption||entry.name))}">`+
        (thumbOf(entry)?`<img alt="" loading="lazy" decoding="async" src="${esc(url(album.id,entry.id,'?size=thumb'))}">`:`<span>${icon('video')}</span>`)+
        (entry.mime.startsWith('video/')?`<i aria-hidden="true">${icon('play')}</i>`:'')+'</button>').join('');
    }
    for(const button of strip.querySelectorAll('[aria-current]'))button.removeAttribute('aria-current');
    const active=strip.children[current];
    if(active){
      active.setAttribute('aria-current','true');
      const left=active.offsetLeft-(strip.clientWidth-active.offsetWidth)/2;
      strip.scrollTo({left,behavior:reduced()?'auto':'smooth'});
    }
  }
  strip.addEventListener('click',event=>{
    const button=event.target.closest('[data-index]');
    if(button)void move(Number(button.dataset.index)-current);
  });
  strip.addEventListener('scroll',()=>{if(strip.scrollLeft+strip.clientWidth>strip.scrollWidth-200)album.loadMore?.();},{passive:true});
  function syncInfo(){
    dialog.classList.toggle('album-viewer-hide-info',!showInfo);
    find('[data-info]').setAttribute('aria-pressed',String(showInfo));
  }
  async function show(next){
    if(guard&&!await guard.discard('Discard your caption changes?')){direction=0;drag(0,true);return;}
    const entries=list();
    if(!entries[next]){direction=0;return;}
    current=next;
    const entry=entries[next];
    find('[data-title]').textContent=entry.caption||entry.name;
    find('[data-position]').textContent=(next+1)+' of '+entries.length+(album.more?'+':'');
    find('[data-prev]').disabled=next===0;
    find('[data-next]').disabled=next===entries.length-1;
    const download=find('[data-download]');
    download.href=url(album.id,entry.id,'?download=1');download.download=entry.name;
    download.onclick=library?event=>{event.preventDefault();void saveToPhotos(entry);}:null;
    dialog.setAttribute('aria-label',(entry.mime.startsWith('image/')?'Photo':'Video')+' from '+entry.uploader);
    drawMedia(entry);drawPanel(entry);syncInfo();drawStrip();preload();
    if(!wide())body.scrollTo({top:0});
    onRoute?.(entry);
    if(next>=entries.length-3)album.loadMore?.();
  }
  async function close(){
    if(closing)return;
    if(guard&&!await guard.discard('Discard your caption changes?')){dismissDrag(0,true);return;}
    closing=true;
    if(document.fullscreenElement===dialog)await document.exitFullscreen().catch(()=>{});
    dialog.close();
  }
  async function toggleFullscreen(){
    const on=!dialog.classList.contains('album-viewer-fullscreen');
    dialog.classList.toggle('album-viewer-fullscreen',on);
    find('[data-fullscreen]').setAttribute('aria-pressed',String(on));
    find('[data-fullscreen]').innerHTML=icon(on?'minimize':'fullscreen');
    try{
      if(on&&dialog.requestFullscreen&&!document.fullscreenElement)await dialog.requestFullscreen();
      else if(!on&&document.fullscreenElement===dialog)await document.exitFullscreen();
    }catch{}
  }
  // Leaving the browser's full screen with Escape also leaves the viewer's.
  const listening=new AbortController();
  document.addEventListener('fullscreenchange',()=>{
    if(!document.fullscreenElement&&dialog.classList.contains('album-viewer-fullscreen'))void toggleFullscreen();
  },{signal:listening.signal});
  find('[data-close]').onclick=()=>{void close();};
  find('[data-prev]').onclick=()=>{void move(-1);};
  find('[data-next]').onclick=()=>{void move(1);};
  find('[data-zoom-in]').onclick=()=>zoom?.zoomIn();
  find('[data-zoom-out]').onclick=()=>zoom?.zoomOut();
  find('[data-zoom-reset]').onclick=()=>zoom?.reset();
  find('[data-fullscreen]').onclick=()=>{void toggleFullscreen();};
  find('[data-share]').onclick=event=>openShareLink('#albums/'+album.id+'/'+item().id,item().caption||album.title,event.currentTarget);
  find('[data-info]').onclick=()=>{
    if(!wide()){revealInfo();return;}
    showInfo=!showInfo;put(infoKey,showInfo);syncInfo();
  };
  dialog.addEventListener('cancel',event=>{
    event.preventDefault();
    // Escape first leaves a zoom, then full screen, then the viewer.
    if(zoom?.zoomed){zoom.reset();return;}
    if(dialog.classList.contains('album-viewer-fullscreen')){void toggleFullscreen();return;}
    void close();
  });
  dialog.addEventListener('keydown',event=>{
    if(event.target.closest('textarea,input,select')||event.altKey||event.ctrlKey||event.metaKey)return;
    const inVideo=event.target.closest('video');
    const arrows={ArrowLeft:[60,0],ArrowRight:[-60,0],ArrowUp:[0,60],ArrowDown:[0,-60]};
    if(arrows[event.key]&&zoom?.zoomed&&!inVideo){event.preventDefault();zoom.pan(...arrows[event.key]);return;}
    if(event.key==='ArrowLeft'&&!inVideo){event.preventDefault();void move(-1);}
    else if(event.key==='ArrowRight'&&!inVideo){event.preventDefault();void move(1);}
    else if(event.key==='Home'&&!inVideo){event.preventDefault();void move(-current);}
    else if(event.key==='End'&&!inVideo){event.preventDefault();void move(list().length-1-current);}
    else if((event.key==='+'||event.key==='=')&&zoom){event.preventDefault();zoom.zoomIn();}
    else if(event.key==='-'&&zoom){event.preventDefault();zoom.zoomOut();}
    else if(event.key==='0'&&zoom){event.preventDefault();zoom.reset();}
    else if(event.key==='i'||event.key==='I'){event.preventDefault();find('[data-info]').click();}
    else if(event.key==='f'||event.key==='F'){event.preventDefault();void toggleFullscreen();}
  });
  dialog.addEventListener('close',()=>{
    for(const video of media.querySelectorAll('video')){video.pause();video.removeAttribute('src');video.load();}
    zoom?.destroy();listening.abort();
    for(const record of files.values()){record.abort.abort();if(record.url)URL.revokeObjectURL(record.url);}
    files.clear();
    dialog.remove();onRoute?.(null);
    if(opener?.isConnected)opener.focus({preventScroll:true});
  },{once:true});
  host.append(dialog);showDialog(dialog);
  void show(index);
  find('[data-close]').focus({preventScroll:true});
  return {refresh:()=>show(current),itemsChanged:()=>{drawStrip();const entries=list();find('[data-position]').textContent=(current+1)+' of '+entries.length+(album.more?'+':'');find('[data-next]').disabled=current===entries.length-1;},get index(){return current;}};
}
export {day as dayFormat};
