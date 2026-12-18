import {api} from '../api.js';
import {esc,icon,iconButton,notice,confirmAction,showDialog,openShareLink,get,put} from '../ui.js';
import {jsonRequest,protectInput} from './forms.js';
import {createPhotoViewer} from './photo-viewer.js';

// One photo or video from a shared album, with its details beside it (below it on phones).
// Arrows, swipes and the keyboard move through the items in grid order.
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

export function openAlbumViewer(host,{album,items,index,opener,onCaption,onRemove,onCover,onRoute}){
  const dialog=document.createElement('dialog');
  dialog.className='album-viewer';
  dialog.setAttribute('aria-label','Shared album item');
  dialog.innerHTML=`<header class="album-viewer-bar">
      ${iconButton('x','Close',{attributes:'data-close'})}
      <div class="album-viewer-heading"><strong data-title></strong><span data-position aria-live="polite"></span></div>
      ${iconButton('zoom','Full screen and zoom',{attributes:'data-zoom'})}
      <a class="icon-button" data-download aria-label="Download original" title="Download original">${icon('download')}</a>
      ${iconButton('share','Share link',{attributes:'data-share'})}
      <button type="button" class="icon-button" data-info aria-label="Details" title="Details (I)" aria-pressed="true">${icon('menu')}</button>
    </header>
    <div class="album-viewer-body">
      <div class="album-viewer-stage" data-stage>
        ${iconButton('back','Previous',{attributes:'data-prev'})}
        <div class="album-viewer-media" data-media></div>
        ${iconButton('next','Next',{attributes:'data-next'})}
      </div>
      <aside class="album-viewer-info" data-panel aria-label="Details"></aside>
    </div>`;
  const find=selector=>dialog.querySelector(selector);
  const stage=find('[data-stage]'),media=find('[data-media]'),panel=find('[data-panel]');
  const zoomViewer=createPhotoViewer(host,{label:'Full-screen photo',filename:'acs-album-photo'});
  let current=index,guard=null,closing=false,zoomed=false;
  const list=()=>items();
  const item=()=>list()[current];
  const wide=()=>matchMedia('(min-width:900px)').matches;
  let showInfo=get(infoKey,true)!==false;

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
        <a class="button outline" href="${esc(url(album.id,entry.id,'?download=1'))}" download="${esc(entry.name)}">${icon('download')}Download original</a>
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
    const image=entry.mime.startsWith('image/'),original=url(album.id,entry.id),preview=entry.thumb||image?url(album.id,entry.id,'?size=thumb'):'';
    for(const video of media.querySelectorAll('video'))video.pause();
    if(image){
      // The small preview shows at once; the original replaces it when it has loaded.
      media.innerHTML=`<img class="album-viewer-preview" alt="" src="${esc(preview)}"><img class="album-viewer-full" alt="${esc(entry.caption||entry.name)}" src="${esc(original)}" decoding="async" hidden>
        <p class="album-viewer-loading" role="status">Loading full quality…</p>`;
      const full=media.querySelector('.album-viewer-full'),loading=media.querySelector('.album-viewer-loading');
      const ready=()=>{full.hidden=false;media.querySelector('.album-viewer-preview')?.remove();loading.remove();};
      if(full.complete&&full.naturalWidth)ready();else{full.onload=ready;full.onerror=()=>{loading.textContent='The original could not load. Try Download original.';};}
      full.ondblclick=()=>openZoom(entry);
    }else{
      media.innerHTML=`<video controls playsinline preload="metadata" ${preview?`poster="${esc(preview)}"`:''} src="${esc(original)}" aria-label="${esc(entry.caption||entry.name)}"></video>`;
    }
  }
  function preload(){
    for(const offset of [-1,1]){
      const neighbour=list()[current+offset];
      if(neighbour?.mime.startsWith('image/'))new Image().src=url(album.id,neighbour.id);
    }
  }
  function syncInfo(){
    dialog.classList.toggle('album-viewer-hide-info',!showInfo);
    find('[data-info]').setAttribute('aria-pressed',String(showInfo));
  }
  async function show(next){
    if(guard&&!await guard.discard('Discard your caption changes?'))return;
    const entries=list();
    if(!entries[next])return;
    current=next;
    const entry=entries[next];
    find('[data-title]').textContent=entry.caption||entry.name;
    find('[data-position]').textContent=(next+1)+' of '+entries.length+(album.more?'+':'');
    find('[data-prev]').disabled=next===0;
    find('[data-next]').disabled=next===entries.length-1;
    find('[data-zoom]').hidden=!entry.mime.startsWith('image/');
    const download=find('[data-download]');
    download.href=url(album.id,entry.id,'?download=1');download.download=entry.name;
    dialog.setAttribute('aria-label',(entry.mime.startsWith('image/')?'Photo':'Video')+' from '+entry.uploader);
    drawMedia(entry);drawPanel(entry);syncInfo();preload();
    onRoute?.(entry);
    if(next>=entries.length-3)album.loadMore?.();
  }
  function openZoom(entry){
    if(!entry.mime.startsWith('image/'))return;
    zoomed=true;
    zoomViewer.open(url(album.id,entry.id),find('[data-zoom]'),entry.caption||entry.name,entry.name);
  }
  async function close(){
    if(closing)return;
    if(guard&&!await guard.discard('Discard your caption changes?'))return;
    closing=true;dialog.close();
  }
  find('[data-close]').onclick=close;
  find('[data-prev]').onclick=()=>show(current-1);
  find('[data-next]').onclick=()=>show(current+1);
  find('[data-zoom]').onclick=()=>openZoom(item());
  find('[data-share]').onclick=event=>openShareLink('#albums/'+album.id+'/'+item().id,item().caption||album.title,event.currentTarget);
  find('[data-info]').onclick=()=>{
    if(!wide()){panel.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'start'});return;}
    showInfo=!showInfo;put(infoKey,showInfo);syncInfo();
  };
  dialog.addEventListener('cancel',event=>{event.preventDefault();void close();});
  dialog.addEventListener('keydown',event=>{
    if(event.target.closest('textarea,input,select')||event.altKey||event.ctrlKey||event.metaKey)return;
    if(event.key==='ArrowLeft'&&!event.target.closest('video')){event.preventDefault();void show(current-1);}
    else if(event.key==='ArrowRight'&&!event.target.closest('video')){event.preventDefault();void show(current+1);}
    else if(event.key==='i'||event.key==='I'){event.preventDefault();find('[data-info]').click();}
  });
  // Horizontal swipes on the media move between items; vertical ones scroll to the details on phones.
  let start=null;
  stage.addEventListener('pointerdown',event=>{if(event.pointerType!=='mouse'&&!event.target.closest('video,button'))start={x:event.clientX,y:event.clientY,t:Date.now()};});
  stage.addEventListener('pointerup',event=>{
    if(!start)return;
    const dx=event.clientX-start.x,dy=event.clientY-start.y,quick=Date.now()-start.t<700;start=null;
    if(quick&&Math.abs(dx)>50&&Math.abs(dx)>Math.abs(dy)*1.5)void show(current+(dx<0?1:-1));
  });
  stage.addEventListener('pointercancel',()=>{start=null;});
  dialog.addEventListener('close',()=>{
    for(const video of media.querySelectorAll('video')){video.pause();video.removeAttribute('src');video.load();}
    dialog.remove();onRoute?.(null);
    if(zoomed)zoomViewer.close();
    if(opener?.isConnected)opener.focus({preventScroll:true});
  },{once:true});
  host.append(dialog);showDialog(dialog);
  void show(index);
  find('[data-close]').focus({preventScroll:true});
  return {refresh:()=>show(current),get index(){return current;}};
}
export {day as dayFormat};
