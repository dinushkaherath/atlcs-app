import {api} from '../api.js';
import {esc,icon,iconButton,notice,confirmAction,showDialog,openShareLink,get,put} from '../ui.js';
import {jsonRequest,protectInput,protectDialog} from './forms.js';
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
export const meaningfulTaken=item=>Boolean(item.takenAt&&(item.camera||item.edited||Math.abs(item.takenAt-item.createdAt)>10*60000));
// A time as the value of a datetime-local field, in this device's time zone, and back.
const localInput=time=>time?new Date(time-new Date(time).getTimezoneOffset()*60000).toISOString().slice(0,16):'';
const fromLocalInput=value=>{const time=value?new Date(value).getTime():NaN;return Number.isFinite(time)?time:null;};
const sameDetails=(a,b)=>a.name===b.name&&(a.takenAt??null)===(b.takenAt??null)&&(a.camera??null)===(b.camera??null);
const url=(album,item,query='')=>'/api/albums/'+album+'/items/'+item+query;
const initial=name=>esc(name.trim()[0]?.toUpperCase()??'?');
const infoKey='album-viewer-info';
const reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
const thumbOf=entry=>entry.thumb||entry.mime.startsWith('image/');
// The preview's address carries its version, so a replaced preview is not served from the browser's cache.
export const thumbQuery=entry=>'?size=thumb'+(entry.thumbVersion?'&v='+entry.thumbVersion:'');
// Photos up to this size are fetched as files: originals are not cached by the browser, so this is what lets the
// next and previous photos load ahead and show at once, and on iPhone and iPad the same file is what Save to Photos shares.
const photoFetchLimit=60*1048576;
const gap=16;
// The viewer's display copy: a JPEG at most this many pixels on its long side, for photos larger than that.
// GIFs (which may move) and PNGs (which may be transparent) keep showing their original.
export const displaySide=2560;
export async function displayCopy(source,width,height){
  const scale=displaySide/Math.max(width,height);
  if(!(scale<1))return null;
  const canvas=document.createElement('canvas');
  canvas.width=Math.round(width*scale);canvas.height=Math.round(height*scale);
  const context=canvas.getContext('2d');
  context.imageSmoothingQuality='high';
  context.drawImage(source,0,0,canvas.width,canvas.height);
  const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.88));
  canvas.width=canvas.height=0;
  return blob;
}
export const wantsDisplay=mime=>mime==='image/jpeg'||mime==='image/webp';
// Grid previews: a JPEG at most this many pixels on its long side, sharp in the larger justified rows on high-density screens.
// Previews made before this size are replaced when their uploader or a manager opens the item.
export const previewSide=960;
export async function previewCopy(source,width,height){
  const scale=Math.min(1,previewSide/Math.max(width,height)),canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
  const context=canvas.getContext('2d');
  context.imageSmoothingQuality='high';
  context.drawImage(source,0,0,canvas.width,canvas.height);
  const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.82));
  canvas.width=canvas.height=0;
  return blob;
}

const mutedKey='album-video-muted';
// Reactions, in the order they are offered. The server keeps the same names.
export const reactions=[['heart','❤️','Love'],['laugh','😂','Haha'],['wow','😮','Wow'],['pray','🙏','Amen'],['like','👍','Like'],['fire','🔥','Fire']];
const emoji=Object.fromEntries(reactions.map(([key,mark])=>[key,mark]));
const discardText='Discard your unsaved caption or comment?';
const ago=new Intl.RelativeTimeFormat(undefined,{numeric:'auto'});
function since(time){
  const minutes=Math.round((Date.now()-time)/60000);
  if(minutes<1)return 'just now';
  if(minutes<60)return ago.format(-minutes,'minute');
  if(minutes<1440)return ago.format(-Math.round(minutes/60),'hour');
  if(minutes<10080)return ago.format(-Math.round(minutes/1440),'day');
  return when.format(time);
}
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

export function openAlbumViewer(host,{album,items,index,opener,onCaption,onRemove,onCover,onRoute,onSocial,onPreview,onDetails}){
  const library=photoLibrary();
  const dialog=document.createElement('dialog');
  dialog.className='album-viewer';
  dialog.setAttribute('aria-label','Shared album item');
  dialog.innerHTML=`<header class="album-viewer-bar">
      ${iconButton('x','Close',{attributes:'data-close'})}
      <div class="album-viewer-heading"><strong data-title></strong><span data-position aria-live="polite"></span></div>
      <a class="icon-button" data-download aria-label="${library?'Save to Photos':'Download original'}" title="${library?'Save to Photos':'Download original'}">${icon('download')}</a>
      <button type="button" class="icon-button album-react-button" data-react aria-label="Love" title="Love (L)" aria-pressed="false">${icon('heart')}<span data-react-count></span></button>
      <button type="button" class="icon-button album-react-button" data-comments-jump aria-label="Comments" title="Comments (C)">${icon('message')}<span data-comment-badge></span></button>
      ${iconButton('share','Share link',{attributes:'data-share'})}
      <button type="button" class="icon-button" data-fullscreen aria-label="Full screen" title="Full screen (F)" aria-pressed="false">${icon('fullscreen')}</button>
      <button type="button" class="icon-button" data-info aria-label="Details" title="Details (I)" aria-pressed="true">${icon('info')}</button>
    </header>
    <div class="album-viewer-body">
      <div class="album-viewer-main">
        <div class="album-viewer-stage" data-stage>
          <div class="album-viewer-media" data-media></div>
          <div class="album-viewer-peek" data-peek hidden aria-hidden="true"></div>
          ${iconButton('back','Previous',{attributes:'data-prev'})}
          ${iconButton('next','Next',{attributes:'data-next'})}
          <div class="album-zoom-controls" data-zoom-controls role="group" aria-label="Zoom" hidden>
            ${iconButton('zoomOut','Zoom out',{attributes:'data-zoom-out'})}
            <button type="button" class="album-zoom-level" data-zoom-reset title="Fit to screen (0)" aria-label="Fit to screen">100%</button>
            ${iconButton('zoom','Zoom in',{attributes:'data-zoom-in'})}
          </div>
          <p class="album-viewer-hint" data-hint hidden></p>
          <div class="album-tag-bar" data-tag-bar hidden><span>Drag a box around a face, or tap one.</span>
            <button type="button" class="button outline" data-tag-whole>Tag without a face</button>
            <button type="button" class="button primary" data-tag-done>Done</button></div>
          <form class="album-tag-picker" data-tag-picker hidden autocomplete="off">
            <label class="field"><span data-picker-label>Who is this?</span><input type="search" name="q" placeholder="Type a name" enterkeyhint="search" autocomplete="off"></label>
            <ul class="album-tag-results" data-tag-results role="listbox" aria-label="People"></ul>
            <div class="album-tag-picker-actions"><button type="button" class="button outline" data-picker-cancel>Cancel</button></div>
          </form>
        </div>
        <nav class="album-viewer-strip" data-strip aria-label="All photos and videos in this album"></nav>
      </div>
      <aside class="album-viewer-info" data-panel aria-label="Details"></aside>
    </div>`;
  const find=selector=>dialog.querySelector(selector);
  const stage=find('[data-stage]'),media=find('[data-media]'),peek=find('[data-peek]'),panel=find('[data-panel]'),strip=find('[data-strip]'),body=find('.album-viewer-body');
  let current=index,guard=null,closing=false,zoom=null,player=null,sliding=false,stripCount=-1,direction=0,hintShown=Boolean(get('album-viewer-hint',false));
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
        .then(file=>{record.file=file;record.url??=URL.createObjectURL(file);return file;},error=>{if(files.get(entry.id)===record)files.delete(entry.id);throw error;});
      // Preloads that are dropped or fail are not errors; whoever waits on the file handles its failure.
      record.promise.catch(()=>{});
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
  // Once the name, date taken or camera has been changed, the details first recorded are listed beneath, as a backup.
  function originalDetails(entry){
    const original=entry.original;
    if(!entry.edited||!original||sameDetails(original,entry))return entry.edited?`<p class="muted album-viewer-edited">Details edited by ${esc(entry.edited.by)} · ${esc(when.format(entry.edited.at))}</p>`:'';
    const rows=[['File name',original.name],['Taken',original.takenAt?when.format(original.takenAt):'Not recorded'],['Camera',original.camera||'Not recorded']];
    return `<details class="album-viewer-original"><summary>Original details</summary>
        <dl class="album-viewer-details">${rows.map(([label,value])=>`<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>
        <p class="muted">Edited by ${esc(entry.edited.by)} · ${esc(when.format(entry.edited.at))}. The original file is unchanged; Download original keeps its own embedded details.</p>
      </details>`;
  }
  // Edit the file name, date taken and camera. The details first recorded stay on the server and can be restored.
  function editDetails(entry,opener){
    const original=entry.original??{name:entry.name,takenAt:entry.takenAt,camera:entry.camera};
    const hint=(value,blank)=>`<small class="muted">Original: ${esc(value||blank)}</small>`;
    const edit=document.createElement('dialog');
    edit.className='action-dialog album-details-dialog';
    edit.innerHTML=`<h2>Edit details</h2><form class="stack" method="dialog">
        <label class="field">File name<input name="name" maxlength="160" required value="${esc(entry.name)}" autocomplete="off">${hint(original.name,'')}</label>
        <label class="field">Date taken<input name="takenAt" type="datetime-local" value="${esc(localInput(entry.takenAt))}">${hint(original.takenAt?when.format(original.takenAt):'','Not recorded')}</label>
        <label class="field">Camera<input name="camera" maxlength="80" value="${esc(entry.camera??'')}" placeholder="Apple iPhone 15" autocomplete="off">${hint(original.camera,'Not recorded')}</label>
        <p class="muted">Changes the details shown in the album. The original file, and the details first recorded, are kept.</p>
        ${entry.edited?`<button type="button" class="button outline" data-restore>${icon('undo')}Restore original details</button>`:''}
        <p role="status" class="muted"></p>
        <div class="form-actions"><button type="button" class="button outline" data-cancel>Cancel</button><button type="submit" class="button primary">Save</button></div></form>`;
    edit.addEventListener('close',()=>{edit.remove();if(opener?.isConnected)opener.focus({preventScroll:true});},{once:true});
    dialog.append(edit);showDialog(edit);
    const form=edit.querySelector('form'),status=form.querySelector('[role=status]'),save=form.querySelector('[type=submit]');
    const editGuard=protectInput(form);
    protectDialog(edit,editGuard,{closeButton:form.querySelector('[data-cancel]')});
    const apply=updated=>{
      Object.assign(entry,{name:updated.name,takenAt:updated.takenAt,camera:updated.camera,original:updated.original,edited:updated.edited});
      editGuard.saved();edit.close();
      if(item()?.id===entry.id){find('[data-title]').textContent=entry.caption||entry.name;drawPanel(entry);}
      onDetails?.(entry);
    };
    form.onsubmit=async event=>{
      event.preventDefault();
      if(save.disabled)return;
      const name=form.elements.name.value.trim();
      if(!name){status.textContent='Enter a file name.';return;}
      const takenAt=fromLocalInput(form.elements.takenAt.value);
      if(form.elements.takenAt.value&&takenAt===null){status.textContent='Enter a valid date taken.';return;}
      save.disabled=true;status.textContent='Saving…';
      try{
        const {item:updated}=await api('albums/'+album.id+'/items/'+entry.id,jsonRequest('PUT',{name,takenAt,camera:form.elements.camera.value}));
        apply(updated);notice('Details saved.');
      }catch(error){status.textContent=error.message;}
      finally{save.disabled=false;}
    };
    form.querySelector('[data-restore]')?.addEventListener('click',async event=>{
      const button=event.currentTarget;
      if(!await confirmAction('Put back the file name, date taken and camera this item had when it was added?',{label:'Restore'}))return;
      button.disabled=true;status.textContent='Restoring…';
      try{
        const {item:updated}=await api('albums/'+album.id+'/items/'+entry.id,jsonRequest('PUT',{restore:true}));
        apply(updated);notice('Original details restored.');
      }catch(error){status.textContent=error.message;}
      finally{button.disabled=false;}
    });
    form.elements.name.focus();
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
      <section class="album-tags" data-tags aria-labelledby="album-tags-title">
        <div class="album-tags-head"><h3 class="album-tags-title" id="album-tags-title">People</h3>
          ${entry.mime.startsWith('image/')?`<button type="button" class="icon-button" data-show-faces aria-pressed="${showFaces}" aria-label="Show face tags" title="Show face tags (T)">${icon('users')}</button>`:''}</div>
        <ul class="album-tag-list" data-tag-list><li class="muted">Loading…</li></ul>
        <button type="button" class="button outline album-tag-start" data-tag-start>${icon('personPlus')}<span>Tag people</span></button>
      </section>
      <section class="album-social" data-social aria-label="Reactions and comments">
        <div class="album-reactions" role="group" aria-label="React">${reactions.map(([key,mark,name])=>
          `<button type="button" class="album-reaction" data-reaction="${key}" aria-pressed="false" aria-label="${name}" title="${name}"><span aria-hidden="true">${mark}</span><small data-count></small></button>`).join('')}</div>
        <p class="album-reacted muted" data-reacted hidden></p>
        <h3 class="album-comments-title" id="album-comments-title" tabindex="-1">Comments <span data-comment-total></span></h3>
        <p class="muted album-comments-earlier" data-earlier hidden></p>
        <ol class="album-comments" data-comments aria-labelledby="album-comments-title"><li class="muted">Loading comments…</li></ol>
        <form class="album-comment-form" data-comment>
          <label class="field"><span class="sr-only">Add a comment</span><textarea name="body" rows="1" maxlength="1000" placeholder="Add a comment" enterkeyhint="send"></textarea></label>
          <button type="submit" class="icon-button primary" aria-label="Post comment" title="Post comment (Ctrl+Enter)" disabled>${icon('next')}</button>
        </form>
      </section>
      <section class="album-viewer-facts">
        ${editable?`<div class="album-viewer-facts-head"><h3>Details</h3><button type="button" class="button outline" data-edit-details>${icon('edit')}Edit details</button></div>`:''}
        <dl class="album-viewer-details">${details(entry).map(([label,value])=>`<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>
        ${originalDetails(entry)}
      </section>
      <section class="album-viewer-actions">
        ${library?`<button type="button" class="button primary album-save-photos" data-save-photos>${icon('download')}<span>Save to Photos</span></button><progress max="1" value="0" hidden data-save-progress></progress>`:''}
        <a class="button outline" href="${esc(url(album.id,entry.id,'?download=1'))}" download="${esc(entry.name)}">${icon('download')}${library?'Download to Files':'Download original'}</a>
        ${canCover?`<button type="button" class="button outline" data-cover>${icon('photo')}Use as album cover</button>`:''}
        ${entry.canRemove?`<button type="button" class="button outline danger" data-remove>${icon('trash')}Remove from album</button>`:''}
      </section>
      <p class="muted album-viewer-album">In “${esc(album.title)}”</p>`;
    const form=panel.querySelector('[data-caption]');
    let captionGuard=null;
    const commentGuard=bindComments(entry);
    guard={dirty:()=>Boolean(captionGuard?.dirty()||commentGuard.dirty()),discard:async()=>!guard.dirty()||await confirmAction(discardText,{label:'Discard changes',danger:true})};
    if(form){
      const field=form.elements.caption,actions=form.querySelector('.album-viewer-caption-actions');
      captionGuard=protectInput(form);
      field.oninput=()=>{actions.hidden=!captionGuard.dirty();};
      form.querySelector('[data-caption-cancel]').onclick=()=>{field.value=entry.caption;actions.hidden=true;};
      form.onsubmit=async event=>{
        event.preventDefault();
        const save=form.querySelector('[type=submit]');
        if(save.disabled)return;
        save.disabled=true;
        try{
          const {caption}=await api('albums/'+album.id+'/items/'+entry.id,jsonRequest('PUT',{caption:field.value}));
          entry.caption=caption;field.value=caption;captionGuard.saved();actions.hidden=true;onCaption?.(entry);notice('Caption saved.');
        }catch(error){notice(error.message);}
        finally{save.disabled=false;}
      };
    }
    panel.querySelector('[data-cover]')?.addEventListener('click',()=>onCover(entry));
    panel.querySelector('[data-edit-details]')?.addEventListener('click',event=>editDetails(entry,event.currentTarget));
    bindTags(entry);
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

  // Reactions and comments for the open item. The latest state per item is kept while the viewer is open,
  // so moving back to an item shows it at once while it refreshes.
  const social=new Map();
  const socialURL=(entry,path)=>'albums/'+album.id+'/items/'+entry.id+'/'+path;
  function syncBar(entry){
    if(item()?.id!==entry.id)return;
    const state=social.get(entry.id),mine=state?.mine??null,total=state?.total??entry.reactions??0,comments=state?.commentCount??entry.comments??0;
    const react=find('[data-react]');
    react.setAttribute('aria-pressed',String(mine==='heart'));
    react.classList.toggle('is-reacted',Boolean(mine));
    react.innerHTML=(mine&&mine!=='heart'?`<span class="album-react-emoji" aria-hidden="true">${emoji[mine]}</span>`:icon('heart'))+`<span data-react-count>${total||''}</span>`;
    react.setAttribute('aria-label',mine?'Remove your reaction ('+total+')':'Love'+(total?' ('+total+')':''));
    find('[data-comment-badge]').textContent=comments||'';
    find('[data-comments-jump]').setAttribute('aria-label','Comments'+(comments?' ('+comments+')':''));
  }
  function drawSocial(entry){
    const state=social.get(entry.id),section=panel.querySelector('[data-social]');
    syncBar(entry);
    if(!state||!section||item()?.id!==entry.id)return;
    entry.reactions=state.total;entry.comments=state.commentCount;entry.tags=state.tags.length;onSocial?.(entry);
    drawTags(entry);
    for(const button of section.querySelectorAll('[data-reaction]')){
      const key=button.dataset.reaction,count=state.counts[key]||0;
      button.setAttribute('aria-pressed',String(state.mine===key));
      button.querySelector('[data-count]').textContent=count||'';
      button.setAttribute('aria-label',button.title+(count?' ('+count+')':''));
    }
    const reacted=section.querySelector('[data-reacted]');
    reacted.hidden=!state.people.length;
    const names=state.people.map(person=>person.mine?'You':person.name);
    reacted.textContent=names.length?(names.length<=3?names.join(', '):names.slice(0,2).join(', ')+' and '+(state.total-2)+' others')+' reacted':'';
    reacted.title=state.people.map(person=>(person.mine?'You':person.name)+' '+emoji[person.reaction]).join('\n');
    section.querySelector('[data-comment-total]').textContent=state.commentCount?'· '+state.commentCount:'';
    const earlier=section.querySelector('[data-earlier]');
    earlier.hidden=!state.earlier;earlier.textContent=state.earlier?state.earlier+' earlier comments are not shown.':'';
    const listElement=section.querySelector('[data-comments]');
    listElement.innerHTML=state.comments.length?state.comments.map(comment=>`<li class="album-comment" data-comment-id="${esc(comment.id)}">
        <span class="library-share-avatar" aria-hidden="true">${initial(comment.author)}</span>
        <div><p class="album-comment-head"><strong>${esc(comment.mine?'You':comment.author)}</strong> <time datetime="${new Date(comment.createdAt).toISOString()}" title="${esc(when.format(comment.createdAt))}">${esc(since(comment.createdAt))}</time></p>
          <p class="album-comment-body">${esc(comment.body)}</p></div>
        ${comment.canDelete?iconButton('trash','Delete comment',{attributes:'data-delete-comment'}):''}</li>`).join(''):
      '<li class="muted album-comments-empty">No comments yet.</li>';
  }
  async function loadSocial(entry){
    try{
      const state=await api(socialURL(entry,'social'));
      social.set(entry.id,state);drawSocial(entry);
    }catch(error){
      const listElement=item()?.id===entry.id&&panel.querySelector('[data-comments]');
      if(listElement&&!social.has(entry.id))listElement.innerHTML=`<li class="muted">${esc(error.message||'Comments could not load.')}</li>`;
    }
  }
  let reacting=false;
  async function react(entry,key){
    if(reacting)return;
    const state=social.get(entry.id),next=state?.mine===key?null:key;
    reacting=true;
    try{
      const updated=await api(socialURL(entry,'reaction'),jsonRequest('PUT',{reaction:next}));
      social.set(entry.id,updated);drawSocial(entry);
    }catch(error){notice(error.message);}
    finally{reacting=false;}
  }
  function bindComments(entry){
    const section=panel.querySelector('[data-social]'),form=section.querySelector('[data-comment]'),field=form.elements.body,send=form.querySelector('[type=submit]');
    const commentGuard=protectInput(form);
    const fit=()=>{field.style.height='auto';field.style.height=Math.min(field.scrollHeight,160)+'px';};
    field.addEventListener('input',()=>{send.disabled=!field.value.trim();fit();});
    field.addEventListener('keydown',event=>{
      if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)){event.preventDefault();form.requestSubmit();}
    });
    let posting=false;
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      const text=field.value.trim();
      if(!text||posting)return;
      posting=true;send.disabled=true;field.setAttribute('aria-busy','true');
      try{
        const state=await api(socialURL(entry,'comments'),jsonRequest('POST',{body:text}));
        field.value='';fit();commentGuard.saved();
        social.set(entry.id,state);drawSocial(entry);
        section.querySelector('.album-comment:last-child')?.scrollIntoView({block:'nearest',behavior:reduced()?'auto':'smooth'});
      }catch(error){notice(error.message);}
      finally{posting=false;field.removeAttribute('aria-busy');send.disabled=!field.value.trim();}
    });
    section.addEventListener('click',async event=>{
      const reaction=event.target.closest('[data-reaction]');
      if(reaction){void react(entry,reaction.dataset.reaction);return;}
      const remove=event.target.closest('[data-delete-comment]');
      if(!remove)return;
      const id=remove.closest('[data-comment-id]').dataset.commentId;
      if(!await confirmAction('Delete this comment? It is removed for everyone.',{label:'Delete',danger:true}))return;
      try{
        const state=await api(socialURL(entry,'comments')+'?comment='+encodeURIComponent(id),{method:'DELETE'});
        social.set(entry.id,state);drawSocial(entry);notice('Comment deleted.');
      }catch(error){notice(error.message);}
    });
    if(social.has(entry.id))drawSocial(entry);else syncBar(entry);
    void loadSocial(entry);
    return commentGuard;
  }
  // People tagged in the open item. A tag can mark a face with a box (fractions of the picture) or just say who is in it.
  // In tagging mode the photo stops zooming and swiping: a drag draws a box, a tap places one, then a person is chosen.
  let tagging=false,showFaces=false,highlight=null,highlightTimer=0,pendingBox=null,pickerBox=undefined;
  const picker=find('[data-tag-picker]'),tagBar=find('[data-tag-bar]'),results=find('[data-tag-results]');
  const tagsURL=entry=>socialURL(entry,'tags');
  function drawTags(entry){
    const state=social.get(entry.id),listElement=panel.querySelector('[data-tag-list]');
    if(!listElement||item()?.id!==entry.id)return;
    const tags=state?.tags??[];
    listElement.innerHTML=tags.length?tags.map(tag=>`<li class="album-tag" data-tag-user="${esc(tag.userId)}">
        <button type="button" class="album-tag-name" data-highlight${tag.box?'':' data-whole'}>${esc(tag.me?'You':tag.name)}${tag.box?'':'<small> · in this '+(entry.mime.startsWith('video/')?'video':'photo')+'</small>'}</button>
        ${tag.canRemove?iconButton('x','Remove tag for '+(tag.me?'you':tag.name),{attributes:'data-untag'}):''}</li>`).join(''):
      '<li class="muted album-tags-empty">No one tagged yet.</li>';
    drawFaces(entry);
  }
  function drawFaces(entry=item()){
    const layer=media.querySelector('[data-faces]');
    if(!layer||!entry)return;
    const tags=(social.get(entry.id)?.tags??[]).filter(tag=>tag.box);
    const shown=tagging||showFaces?tags:tags.filter(tag=>tag.userId===highlight);
    const percent=value=>(value*100).toFixed(3)+'%';
    const boxHTML=(box,label,extra='')=>`<div class="album-face${extra}" style="left:${percent(box.x)};top:${percent(box.y)};width:${percent(box.w)};height:${percent(box.h)}">${label?`<span>${esc(label)}</span>`:''}</div>`;
    layer.innerHTML=shown.map(tag=>boxHTML(tag.box,tag.me?'You':tag.name,tag.userId===highlight?' is-highlighted':'')).join('')+
      (pendingBox?boxHTML(pendingBox,'',' is-pending'):'');
    dialog.classList.toggle('album-viewer-tagging',tagging);
    if(tagging)layer.dataset.gestureOff='';else delete layer.dataset.gestureOff;
  }
  function highlightTag(user,{hold=false}={}){
    clearTimeout(highlightTimer);
    highlight=user;drawFaces();
    if(hold&&user)highlightTimer=setTimeout(()=>{highlight=null;drawFaces();},3000);
  }
  function setTagging(on){
    // Hiding the bar or picker that holds the focus would lose it, and the viewer's keys with it.
    const refocus=!on&&(tagBar.contains(document.activeElement)||picker.contains(document.activeElement));
    tagging=on;pendingBox=null;
    tagBar.hidden=!on;
    find('[data-hint]').hidden=true;
    // On phones the button is in the details below the photo: bring the photo back into view to draw on it.
    if(on){zoom?.reset();dialog.classList.remove('album-viewer-immersive');if(!wide())body.scrollTo({top:0,behavior:reduced()?'auto':'smooth'});}
    else closePicker();
    const start=panel.querySelector('[data-tag-start] span');
    if(start)start.textContent=on?'Done tagging':'Tag people';
    drawFaces();
    if(refocus)(panel.querySelector('[data-tag-start]')??find('[data-close]')).focus({preventScroll:true});
  }
  function openPicker(box){
    pickerBox=box;
    find('[data-picker-label]').textContent=box?'Who is this?':'Who is in this '+(item()?.mime.startsWith('video/')?'video':'photo')+'?';
    picker.hidden=false;picker.elements.q.value='';results.innerHTML='<li class="muted">Type a name.</li>';
    picker.elements.q.focus();
  }
  function closePicker(){
    if(picker.contains(document.activeElement))(tagging?find('[data-tag-done]'):panel.querySelector('[data-tag-start]')??find('[data-close]')).focus({preventScroll:true});
    picker.hidden=true;pickerBox=undefined;pendingBox=null;results.replaceChildren();drawFaces();
  }
  let searchTimer=0,searchToken=0;
  picker.elements.q.addEventListener('input',()=>{
    clearTimeout(searchTimer);
    const text=picker.elements.q.value.trim(),token=++searchToken;
    if(!text){results.innerHTML='<li class="muted">Type a name.</li>';return;}
    searchTimer=setTimeout(async()=>{
      try{
        const {people}=await api('albums/'+album.id+'/people?tag=1&q='+encodeURIComponent(text));
        if(token!==searchToken||picker.hidden)return;
        const tagged=new Set((social.get(item()?.id)?.tags??[]).map(tag=>tag.userId));
        results.innerHTML=people.length?people.map(person=>`<li><button type="button" role="option" data-pick="${esc(person.userId)}">
            <span class="library-share-avatar" aria-hidden="true">${initial(person.name)}</span><span>${esc(person.name)}${person.me?' (you)':''}</span>
            ${tagged.has(person.userId)?'<small>Tagged · move here</small>':''}</button></li>`).join(''):
          '<li class="muted">No one with that name can open this album.</li>';
      }catch(error){if(token===searchToken)results.innerHTML=`<li class="muted">${esc(error.message)}</li>`;}
    },200);
  });
  picker.addEventListener('submit',event=>{event.preventDefault();results.querySelector('[data-pick]')?.click();});
  picker.addEventListener('keydown',event=>{
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closePicker();}
    else if(event.key==='ArrowDown'&&event.target===picker.elements.q){event.preventDefault();results.querySelector('[data-pick]')?.focus();}
  });
  find('[data-picker-cancel]').onclick=()=>closePicker();
  let saving=false;
  results.addEventListener('click',async event=>{
    const button=event.target.closest('[data-pick]'),entry=item();
    if(!button||!entry||saving)return;
    saving=true;
    try{
      const state=await api(tagsURL(entry),jsonRequest('POST',{userId:button.dataset.pick,box:pickerBox??null}));
      social.set(entry.id,state);
      closePicker();drawSocial(entry);
      notice('Tagged.');
    }catch(error){notice(error.message);}
    finally{saving=false;}
  });
  find('[data-tag-whole]').onclick=()=>{pendingBox=null;drawFaces();openPicker(null);};
  find('[data-tag-done]').onclick=()=>setTagging(false);
  // Drawing a box on the photo in tagging mode.
  media.addEventListener('pointerdown',event=>{
    const layer=event.target.closest?.('[data-faces]');
    if(!tagging||!layer||event.button!==0)return;
    event.preventDefault();event.stopPropagation();
    const rect=layer.getBoundingClientRect();
    const at=e=>({x:Math.min(1,Math.max(0,(e.clientX-rect.left)/rect.width)),y:Math.min(1,Math.max(0,(e.clientY-rect.top)/rect.height))});
    const start=at(event);
    layer.setPointerCapture?.(event.pointerId);
    closePicker();
    const move=e=>{const p=at(e);pendingBox={x:Math.min(start.x,p.x),y:Math.min(start.y,p.y),w:Math.abs(p.x-start.x),h:Math.abs(p.y-start.y)};drawFaces();};
    const up=e=>{
      layer.removeEventListener('pointermove',move);layer.removeEventListener('pointerup',up);layer.removeEventListener('pointercancel',up);
      if(e.type==='pointercancel'){pendingBox=null;drawFaces();return;}
      // A tap (or a tiny drag) places a square box around that spot, about a face's size.
      if(!pendingBox||pendingBox.w*rect.width<12||pendingBox.h*rect.height<12){
        const side=Math.min(rect.width,rect.height)*.18,w=side/rect.width,h=side/rect.height;
        pendingBox={x:Math.min(1-w,Math.max(0,start.x-w/2)),y:Math.min(1-h,Math.max(0,start.y-h/2)),w,h};
      }
      drawFaces();openPicker(pendingBox);
    };
    layer.addEventListener('pointermove',move);layer.addEventListener('pointerup',up);layer.addEventListener('pointercancel',up);
  });
  function bindTags(entry){
    const section=panel.querySelector('[data-tags]');
    if(!section)return;
    section.querySelector('[data-tag-start]').onclick=()=>{
      if(!entry.mime.startsWith('image/')){openPicker(null);return;}
      setTagging(!tagging);
    };
    section.querySelector('[data-show-faces]')?.addEventListener('click',()=>toggleFaces());
    section.addEventListener('pointerover',event=>{const tag=event.target.closest('[data-tag-user]');if(tag&&hover())highlightTag(tag.dataset.tagUser);});
    section.addEventListener('pointerout',event=>{const tag=event.target.closest('[data-tag-user]');if(tag&&hover()&&!tag.contains(event.relatedTarget))highlightTag(null);});
    section.addEventListener('focusin',event=>{const tag=event.target.closest('[data-tag-user]');if(tag)highlightTag(tag.dataset.tagUser);});
    section.addEventListener('focusout',event=>{if(!section.contains(event.relatedTarget))highlightTag(null);});
    section.addEventListener('click',async event=>{
      const name=event.target.closest('[data-highlight]');
      if(name&&!hover()){highlightTag(name.closest('[data-tag-user]').dataset.tagUser,{hold:true});return;}
      const remove=event.target.closest('[data-untag]');
      if(!remove)return;
      const user=remove.closest('[data-tag-user]').dataset.tagUser;
      try{
        const state=await api(tagsURL(entry)+'?user='+encodeURIComponent(user),{method:'DELETE'});
        social.set(entry.id,state);drawSocial(entry);notice('Tag removed.');
      }catch(error){notice(error.message);}
    });
    if(social.has(entry.id))drawTags(entry);
  }
  function toggleFaces(){
    if(!item()?.mime.startsWith('image/'))return;
    showFaces=!showFaces;
    panel.querySelector('[data-show-faces]')?.setAttribute('aria-pressed',String(showFaces));
    drawFaces();
  }
  // On computers the comment box takes the focus; on phones the comments scroll into view without opening the keyboard.
  function jumpToComments(){
    dialog.classList.remove('album-viewer-immersive');
    if(wide()&&!showInfo){showInfo=true;put(infoKey,true);syncInfo();}
    const title=panel.querySelector('.album-comments-title'),field=panel.querySelector('[data-comment] textarea');
    if(hover())field?.focus();
    else title?.scrollIntoView({behavior:reduced()?'auto':'smooth',block:'start'});
  }
  // Draws the item and resolves once something of it is on screen, so a peek laid over it can go.
  function drawMedia(entry){
    for(const video of media.querySelectorAll('video')){video.pause();video.removeAttribute('src');video.load();}
    player?.destroy();player=null;
    zoom?.destroy();zoom=null;
    media.style.transform='';media.style.opacity='';media.classList.remove('album-media-spring');
    dialog.classList.remove('album-viewer-zoomed');
    if(tagging||!picker.hidden)setTagging(false);
    highlight=null;
    const image=entry.mime.startsWith('image/');
    find('[data-zoom-controls]').hidden=!image||!hover();
    const ready=image?drawPhoto(entry):drawVideo(entry);
    if(direction&&!reduced()){
      media.classList.remove('album-slide-next','album-slide-prev');void media.offsetWidth;
      media.classList.add(direction>0?'album-slide-next':'album-slide-prev');
    }
    direction=0;
    return ready;
  }
  // Photos added before display copies existed get one the first time their uploader or a manager opens them.
  const backfilled=new Set(),refreshed=new Set();
  // A preview smaller than the current preview size is made again from the picture on screen.
  function refreshPreview(entry,image,preview){
    if(refreshed.has(entry.id)||!(entry.mine||album.canManage)||!preview?.naturalWidth)return;
    const width=image.naturalWidth,height=image.naturalHeight,want=Math.min(previewSide,Math.max(width,height));
    if(Math.max(preview.naturalWidth,preview.naturalHeight)>=want*.95)return;
    refreshed.add(entry.id);
    setTimeout(async()=>{
      try{
        const blob=await previewCopy(image,width,height);
        const response=await fetch(url(album.id,entry.id,'/thumb'),{method:'PUT',body:blob,headers:{'Content-Type':'image/jpeg'}});
        if(response.ok){const {version}=await response.json().catch(()=>({}));entry.thumb=true;entry.thumbVersion=version??entry.thumbVersion;onPreview?.(entry);}
      }catch{}
    },1200);
  }
  function backfill(entry,image){
    if(entry.display||backfilled.has(entry.id)||!(entry.mine||album.canManage)||!wantsDisplay(entry.mime))return;
    const width=image.naturalWidth,height=image.naturalHeight;
    if(Math.max(width,height)<=displaySide)return;
    backfilled.add(entry.id);
    setTimeout(async()=>{
      try{
        const blob=await displayCopy(image,width,height);
        if(!blob)return;
        const response=await fetch(url(album.id,entry.id,'/display'),{method:'PUT',body:blob,headers:{'Content-Type':'image/jpeg'}});
        if(response.ok)entry.display=true;
      }catch{}
    },800);
  }
  const gestures=()=>({
    onSwipeDrag:(dx,done)=>drag(dx,done),
    onSwipe:step=>{void move(step);},
    onDismissDrag:(dy,done)=>dismissDrag(dy,done),
    onDismiss:()=>{void close();},
    onSwipeUp:()=>revealInfo()
  });
  function drawPhoto(entry){
    const original=url(album.id,entry.id),preview=thumbOf(entry)?url(album.id,entry.id,thumbQuery(entry)):'';
    // With a display copy the viewer shows it (sharp at screen size and quick to load), and fetches the original only
    // when a zoom shows more detail than the copy has. Without one, the original is shown, fetched as a file.
    const display=entry.display?url(album.id,entry.id,'?size=display'):'';
    const record=display?null:entry.size<=photoFetchLimit?fileFor(entry):null;
    const cached=record?.file?record.url:'';
    // On iPhone and iPad the original is still fetched in the background, so Save to Photos can share it on the tap.
    if(display&&library&&entry.size<=photoFetchLimit)fileFor(entry,{progress:()=>syncSave(entry)});
    media.innerHTML=`<div class="album-zoom-frame" data-frame><div class="album-zoom-layer" data-layer>
        ${preview&&!cached?`<img class="album-viewer-preview" alt="" src="${esc(preview)}">`:''}
        <img class="album-viewer-full${cached?' is-ready':''}" alt="${esc(entry.caption||entry.name)}" ${cached?`src="${esc(cached)}"`:display?`src="${esc(display)}"`:record?'':`src="${esc(original)}"`} decoding="async" draggable="false">
        <div class="album-faces-layer" data-faces></div></div></div>
      ${cached?'':`<p class="album-viewer-loading" role="status">${display?'Loading…':'Loading full quality…'}</p>`}`;
    const frame=media.querySelector('[data-frame]'),layer=media.querySelector('[data-layer]');
    const full=media.querySelector('.album-viewer-full');
    let loading=media.querySelector('.album-viewer-loading'),upgraded=!display;
    // The display copy's width in pixels, to compare with what the zoom asks for.
    const displayWidth=()=>full.naturalWidth&&full.src.includes('size=display')?full.naturalWidth:
      entry.width&&entry.height?entry.width*Math.min(1,displaySide/Math.max(entry.width,entry.height)):displaySide;
    function upgrade(){
      if(upgraded)return;
      upgraded=true;
      const pill=document.createElement('p');
      pill.className='album-viewer-loading';pill.setAttribute('role','status');pill.textContent='Loading full resolution…';
      media.append(pill);
      const fail=()=>{pill.textContent='Full resolution could not load. Try Download original.';setTimeout(()=>pill.remove(),3000);};
      const swap=async source=>{
        const image=new Image();image.src=source;
        try{await image.decode();}catch{if(!image.naturalWidth){fail();return;}}
        if(item()?.id!==entry.id||!full.isConnected){pill.remove();return;}
        full.src=source;pill.remove();
      };
      if(entry.size<=photoFetchLimit){
        const job=fileFor(entry,{progress:value=>{if(value<1)pill.textContent='Loading full resolution… '+Math.round(value*100)+'%';syncSave(entry);}});
        job.promise.then(()=>swap(job.url),()=>{if(pill.isConnected)void swap(original);});
      }else void swap(original);
    }
    drawFaces(entry);
    zoom=zoomStage(frame,layer,{width:entry.width,height:entry.height,...gestures(),
      onChange:(scale,max)=>{
        find('[data-zoom-reset]').textContent=Math.round(scale*100)+'%';
        find('[data-zoom-out]').disabled=scale<=1.01;find('[data-zoom-in]').disabled=scale>=max-.01;
        dialog.classList.toggle('album-viewer-zoomed',scale>1.01);
        if(!upgraded&&zoom&&scale*zoom.fitWidth*(devicePixelRatio||1)>displayWidth()*1.1)upgrade();
      },
      onTap:()=>toggleChrome()});
    const previewImage=media.querySelector('.album-viewer-preview');
    if(previewImage&&!entry.width)previewImage.onload=()=>zoom?.setSize(previewImage.naturalWidth,previewImage.naturalHeight);
    let shown,sharpened;
    const visible=new Promise(resolve=>{shown=resolve;});
    // The sharp picture is on screen (or could not load): a slide's peek can then be removed unseen.
    visible.sharp=new Promise(resolve=>{sharpened=resolve;});
    const done=()=>{
      if(previewImage?.complete)refreshPreview(entry,full,previewImage);
      // The display copy is smaller than the original; the zoom limits follow the original's own size.
      if(!entry.width||!full.src.includes('size=display'))zoom?.setSize(entry.width||full.naturalWidth,entry.height||full.naturalHeight);
      full.classList.add('is-ready');loading?.remove();loading=null;shown();sharpened();
      setTimeout(()=>media.querySelector('.album-viewer-preview')?.remove(),250);
      if(!display)backfill(entry,full);
    };
    full.onload=()=>{full.decode?.().catch(()=>{}).finally(done)??done();};
    full.onerror=()=>{
      // A display copy that fails falls back to the original.
      if(full.src.includes('size=display')){upgraded=true;full.src=original;return;}
      if(loading)loading.textContent='The original could not load. Try Download original.';shown();sharpened();
    };
    if(previewImage){previewImage.addEventListener('load',shown,{once:true});previewImage.addEventListener('error',shown,{once:true});}
    if(record&&!cached){
      const progress=value=>{if(loading?.isConnected&&value<1)loading.textContent='Loading full quality… '+Math.round(value*100)+'%';};
      record.listeners.add(progress);
      record.promise.then(()=>{
        record.listeners.delete(progress);
        if(item()?.id!==entry.id||!full.isConnected)return;
        full.src=record.url;syncSave(entry);
      },()=>{record.listeners.delete(progress);if(full.isConnected)full.src=original;});
    }else if(full.complete&&full.naturalWidth)done();
    if(!hintShown){
      hintShown=true;put('album-viewer-hint',true);
      const hint=find('[data-hint]');
      hint.textContent=hover()?'Double-click or pinch the trackpad to zoom':'Pinch or double-tap to zoom · Swipe down to close';
      hint.hidden=false;setTimeout(()=>{hint.hidden=true;},3500);
    }
    return visible;
  }
  // Videos get their own controls so the same swipes work over them: sideways to move, down to close.
  // A tap shows or hides the controls on touch screens; a click plays or pauses with a mouse.
  function drawVideo(entry){
    const original=url(album.id,entry.id),preview=thumbOf(entry)?url(album.id,entry.id,thumbQuery(entry)):'';
    const pip=Boolean(document.pictureInPictureEnabled);
    find('[data-hint]').hidden=true;
    media.innerHTML=`<div class="album-video" data-video-box>
        <div class="album-zoom-frame album-video-frame" data-frame><div class="album-video-layer" data-layer>
          <video playsinline preload="auto" ${preview?`poster="${esc(preview)}"`:''} src="${esc(original)}" aria-label="${esc(entry.caption||entry.name)}"></video></div></div>
        <span class="album-video-spinner" data-spinner hidden aria-hidden="true"></span>
        <button type="button" class="album-video-big" data-big aria-label="Play">${icon('play')}</button>
        <p class="album-viewer-loading album-video-error" data-error role="status" hidden></p>
        <div class="album-video-controls" data-controls>
          ${iconButton('play','Play (K)',{attributes:'data-play'})}
          <span class="album-video-time" data-time>0:00</span>
          <input type="range" min="0" max="1000" step="1" value="0" aria-label="Position in video" data-seek>
          <span class="album-video-time" data-length>${entry.duration?durationLabel(entry.duration):''}</span>
          ${iconButton('volume','Mute (M)',{attributes:'data-mute'})}
          ${pip?iconButton('pip','Picture in picture',{attributes:'data-pip'}):''}
        </div>
      </div>`;
    const box=media.querySelector('[data-video-box]'),video=media.querySelector('video'),seek=media.querySelector('[data-seek]');
    const playButton=media.querySelector('[data-play]'),big=media.querySelector('[data-big]'),muteButton=media.querySelector('[data-mute]');
    const spinner=media.querySelector('[data-spinner]'),error=media.querySelector('[data-error]');
    video.muted=get(mutedKey,false)===true;
    let idleTimer=0,spinTimer=0,seeking=false;
    const listening=new AbortController(),on=(target,type,fn)=>target.addEventListener(type,fn,{signal:listening.signal});
    const length=()=>Number.isFinite(video.duration)&&video.duration>0?video.duration:(entry.duration||0)/1000;
    const clock=seconds=>durationLabel(Math.max(0,seconds)*1000);
    function wake(){
      box.classList.remove('is-idle');clearTimeout(idleTimer);
      if(!video.paused)idleTimer=setTimeout(()=>{if(!box.contains(document.activeElement)||document.activeElement===video)box.classList.add('is-idle');},2600);
    }
    function syncPlay(){
      const paused=video.paused;
      box.classList.toggle('is-paused',paused);
      playButton.innerHTML=icon(paused?'play':'pause');
      playButton.setAttribute('aria-label',paused?'Play (K)':'Pause (K)');playButton.title=playButton.getAttribute('aria-label');
      big.innerHTML=icon(paused?'play':'pause');big.setAttribute('aria-label',paused?'Play':'Pause');
      wake();
    }
    function syncMute(){
      const silent=video.muted||video.volume===0;
      muteButton.innerHTML=icon(silent?'mute':'volume');
      muteButton.setAttribute('aria-label',silent?'Unmute (M)':'Mute (M)');muteButton.title=muteButton.getAttribute('aria-label');
    }
    function syncTime(){
      const total=length();
      media.querySelector('[data-time]').textContent=clock(video.currentTime);
      if(total)media.querySelector('[data-length]').textContent=clock(total);
      if(!seeking&&total)seek.value=String(Math.round(video.currentTime/total*1000));
      seek.style.setProperty('--seek',(Number(seek.value)/10)+'%');
      let buffered=0;
      for(let i=0;i<video.buffered.length;i++)if(video.buffered.start(i)<=video.currentTime+.5)buffered=Math.max(buffered,video.buffered.end(i));
      seek.style.setProperty('--buffered',(total?Math.min(100,buffered/total*100):0)+'%');
    }
    const spin=show=>{clearTimeout(spinTimer);if(show)spinTimer=setTimeout(()=>{spinner.hidden=false;},350);else spinner.hidden=true;};
    const toggle=()=>{if(video.paused)void video.play().catch(()=>{});else video.pause();};
    const skip=seconds=>{const total=length();video.currentTime=Math.min(total||Infinity,Math.max(0,video.currentTime+seconds));wake();};
    on(video,'play',syncPlay);on(video,'pause',syncPlay);on(video,'ended',syncPlay);
    on(video,'timeupdate',syncTime);on(video,'progress',syncTime);on(video,'durationchange',syncTime);on(video,'loadedmetadata',syncTime);
    on(video,'volumechange',()=>{syncMute();put(mutedKey,video.muted);});
    on(video,'waiting',()=>spin(true));on(video,'seeking',()=>spin(true));
    for(const type of ['playing','canplay','seeked','pause'])on(video,type,()=>spin(false));
    on(video,'error',()=>{
      spin(false);box.classList.add('has-error');
      error.textContent=entry.mime==='video/quicktime'?'This video cannot play in this browser. Download it to watch.':'This video could not play. Try Download original.';
      error.hidden=false;
    });
    on(seek,'input',()=>{seeking=true;const total=length();if(total){video.currentTime=Number(seek.value)/1000*total;media.querySelector('[data-time]').textContent=clock(video.currentTime);}seek.style.setProperty('--seek',(Number(seek.value)/10)+'%');wake();});
    on(seek,'change',()=>{seeking=false;});
    on(playButton,'click',toggle);on(big,'click',toggle);
    on(muteButton,'click',()=>{video.muted=!video.muted;if(!video.muted&&video.volume===0)video.volume=1;});
    media.querySelector('[data-pip]')?.addEventListener('click',()=>{
      if(document.pictureInPictureElement===video)void document.exitPictureInPicture().catch(()=>{});
      else void video.requestPictureInPicture().catch(()=>notice('Picture in picture is not available for this video.'));
    },{signal:listening.signal});
    on(box,'pointermove',event=>{if(event.pointerType==='mouse')wake();});
    on(box,'focusin',wake);
    zoom=zoomStage(media.querySelector('[data-frame]'),media.querySelector('[data-layer]'),{zoomable:false,...gestures(),
      onTap:({mouse})=>{if(mouse){toggle();return;}if(box.classList.contains('is-idle')||dialog.classList.contains('album-viewer-immersive')){wake();dialog.classList.remove('album-viewer-immersive');}else toggleChrome();}});
    syncPlay();syncMute();syncTime();spin(true);
    // Opening or moving to a video plays it; if the browser will not allow that, the big play button stays.
    void video.play().catch(()=>{spin(false);syncPlay();});
    player={toggle,skip,mute:()=>muteButton.click(),destroy(){listening.abort();clearTimeout(idleTimer);clearTimeout(spinTimer);if(document.pictureInPictureElement===video)void document.exitPictureInPicture().catch(()=>{});}};
    return new Promise(resolve=>{
      if(video.readyState>=2)resolve();
      for(const type of ['loadeddata','error'])video.addEventListener(type,()=>resolve(),{once:true});
      if(preview){const poster=new Image();poster.onload=poster.onerror=()=>resolve();poster.src=preview;}
    });
  }
  // The next or previous item, laid beside the current one while a finger drags and while the slide finishes.
  function setPeek(entry,step){
    if(!entry){clearPeek();return;}
    if(peek.dataset.id!==entry.id){
      peek.dataset.id=entry.id;
      const record=files.get(entry.id),source=entry.display?url(album.id,entry.id,'?size=display'):record?.file?record.url:thumbOf(entry)?url(album.id,entry.id,thumbQuery(entry)):'';
      peek.innerHTML=source?`<img alt="" src="${esc(source)}" decoding="async">`:`<span>${icon(entry.mime.startsWith('video/')?'video':'photo')}</span>`;
      if(entry.mime.startsWith('video/'))peek.insertAdjacentHTML('beforeend',`<i>${icon('play')}</i>`);
    }
    peek.dataset.step=String(step);
    peek.hidden=false;
  }
  function clearPeek(){peek.hidden=true;peek.replaceChildren();delete peek.dataset.id;delete peek.dataset.step;peek.style.transform='';peek.classList.remove('album-media-spring');}
  // While a finger drags sideways the picture follows it with the next one beside it; letting go
  // slides on to that one when the drag went far enough, or springs back.
  function drag(dx,done){
    if(sliding)return;
    const width=stage.clientWidth+gap;
    if(done){
      const step=Number(peek.dataset.step||0);
      media.classList.add('album-media-spring');media.style.transform='';
      if(step){peek.classList.add('album-media-spring');peek.style.transform='translateX('+step*width+'px)';setTimeout(()=>{if(!sliding)clearPeek();},240);}
      return;
    }
    const step=dx<0?1:-1,neighbour=dx?list()[current+step]:null;
    media.classList.remove('album-media-spring');peek.classList.remove('album-media-spring');
    media.style.transform='translateX('+(neighbour?dx:dx/3)+'px)';
    if(neighbour){setPeek(neighbour,step);peek.style.transform='translateX('+(step*width+dx)+'px)';}
    else clearPeek();
  }
  function dismissDrag(dy,done){
    media.classList.toggle('album-media-spring',done);
    media.style.transform=done?'':'translateY('+dy+'px) scale('+Math.max(.85,1-dy/1500)+')';
    dialog.style.setProperty('--dismiss',done?'1':String(Math.max(.25,1-dy/400)));
  }
  // One step slides the current item out and the next one in; a longer jump from the strip just fades across.
  // Presses that arrive during a slide are kept and run after it, one step at a time.
  let queued=0;
  async function move(step){
    if(sliding){if(Math.abs(step)===1)queued=Math.max(-5,Math.min(5,queued+step));return;}
    const next=current+step,entry=list()[next];
    if(!entry){drag(0,true);return;}
    if(Math.abs(step)!==1||reduced()){direction=step;await show(next);return;}
    if(guard?.dirty()&&!await guard.discard()){drag(0,true);return;}
    guard=null;
    sliding=true;
    const width=stage.clientWidth+gap;
    setPeek(entry,step);
    if(!peek.style.transform)peek.style.transform='translateX('+step*width+'px)';
    void peek.offsetWidth;
    media.classList.add('album-media-spring');peek.classList.add('album-media-spring');
    media.style.transform='translateX('+(-step*width)+'px)';peek.style.transform='translateX(0)';
    await wait(220);
    media.style.visibility='hidden';
    // Under the peek the picture appears without its fade, so removing the peek changes nothing on screen.
    media.classList.add('album-media-instant');
    const shown=await show(next);
    media.style.visibility='';
    sliding=false;
    if(!shown){media.classList.remove('album-media-instant');queued=0;clearPeek();drag(0,true);return;}
    if(queued){const step=Math.sign(queued);queued-=step;media.classList.remove('album-media-instant');clearPeek();void move(step);return;}
    queued=0;
    // The peek (the same picture, already sharp) stays over the new item until its sharp picture has drawn,
    // not just the blurred preview, so the swap cannot be seen. A slow picture shows its preview after 700 ms.
    await Promise.race([shown.sharp,wait(700)]);
    await new Promise(requestAnimationFrame);
    if(!sliding){media.classList.remove('album-media-instant');clearPeek();}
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
  // In full screen a tap brings the bar back for a few seconds.
  let chromeTimer=0;
  function toggleChrome(){
    clearTimeout(chromeTimer);
    const hidden=dialog.classList.toggle('album-viewer-immersive');
    if(!hidden&&dialog.classList.contains('album-viewer-fullscreen'))chromeTimer=setTimeout(()=>{
      if(dialog.classList.contains('album-viewer-fullscreen')&&!dialog.querySelector('.album-viewer-bar:focus-within'))dialog.classList.add('album-viewer-immersive');
    },3500);
  }
  // Neighbouring photos load ahead (their display copies, which the browser keeps, or else the originals as files),
  // so moving to them is instant; video posters load for the peek.
  function preload(){
    for(const offset of [1,-1,2]){
      const neighbour=list()[current+offset];
      if(!neighbour)continue;
      if(neighbour.display){const image=new Image();image.decoding='async';image.src=url(album.id,neighbour.id,'?size=display');}
      else if(neighbour.mime.startsWith('image/')&&neighbour.size<=photoFetchLimit)fileFor(neighbour);
      else if(thumbOf(neighbour)&&offset!==2)new Image().src=url(album.id,neighbour.id,thumbQuery(neighbour));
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
        (thumbOf(entry)?`<img alt="" loading="lazy" decoding="async" src="${esc(url(album.id,entry.id,thumbQuery(entry)))}">`:`<span>${icon('video')}</span>`)+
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
    if(guard&&!await guard.discard()){direction=0;drag(0,true);return null;}
    const entries=list();
    if(!entries[next]){direction=0;return null;}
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
    const ready=drawMedia(entry);drawPanel(entry);syncInfo();drawStrip();
    // Neighbours load once this item is on screen, so they do not slow it down.
    void Promise.race([ready,wait(1500)]).then(()=>{if(item()?.id===entry.id&&!closing)preload();});
    if(!wide())body.scrollTo({top:0});
    onRoute?.(entry);
    if(next>=entries.length-3)album.loadMore?.();
    return {ready,sharp:ready.sharp??ready};
  }
  async function close(){
    if(closing)return;
    if(guard&&!await guard.discard()){dismissDrag(0,true);return;}
    closing=true;
    if(document.fullscreenElement===dialog)await document.exitFullscreen().catch(()=>{});
    dialog.close();
  }
  async function toggleFullscreen(){
    const on=!dialog.classList.contains('album-viewer-fullscreen');
    dialog.classList.toggle('album-viewer-fullscreen',on);
    // Touch screens start full screen with the bar hidden (a tap shows it); leaving it shows everything again.
    clearTimeout(chromeTimer);
    dialog.classList.toggle('album-viewer-immersive',on&&!hover());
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
  find('[data-react]').onclick=()=>{const entry=item();if(entry)void react(entry,'heart');};
  find('[data-comments-jump]').onclick=()=>jumpToComments();
  find('[data-share]').onclick=event=>openShareLink('#albums/'+album.id+'/'+item().id,item().caption||album.title,event.currentTarget);
  find('[data-info]').onclick=()=>{
    if(!wide()){revealInfo();return;}
    showInfo=!showInfo;put(infoKey,showInfo);syncInfo();
  };
  dialog.addEventListener('cancel',event=>{
    event.preventDefault();
    // Escape first closes the tag picker and leaves tagging, then a zoom, then full screen, then the viewer.
    if(!picker.hidden){closePicker();return;}
    if(tagging){setTagging(false);return;}
    if(zoom?.zoomed){zoom.reset();return;}
    if(dialog.classList.contains('album-viewer-fullscreen')){void toggleFullscreen();return;}
    void close();
  });
  // Sideways trackpad scrolling belongs to the viewer: only the thumbnail strip scrolls sideways. Without this,
  // the momentum tail that arrives while the next photo is drawn (when the picture is briefly hidden and
  // misses wheel events) reached the page, which shifted or started the browser's back and forward swipe.
  dialog.addEventListener('wheel',event=>{
    if(event.defaultPrevented||event.ctrlKey||Math.abs(event.deltaX)<=Math.abs(event.deltaY))return;
    if(event.target.closest?.('[data-strip],textarea,input'))return;
    event.preventDefault();
  },{passive:false,signal:listening.signal});
  dialog.addEventListener('keydown',event=>{
    if(event.target.closest('.album-details-dialog'))return;
    if(event.target.closest('textarea,input,select')||event.altKey||event.ctrlKey||event.metaKey)return;
    const inVideo=event.target.closest('video');
    const arrows={ArrowLeft:[60,0],ArrowRight:[-60,0],ArrowUp:[0,60],ArrowDown:[0,-60]};
    if(arrows[event.key]&&zoom?.zoomed&&!inVideo){event.preventDefault();zoom.pan(...arrows[event.key]);return;}
    if(player&&!event.target.closest('[data-panel],[data-strip],[data-controls],a')&&(event.key===' '||event.key==='k'||event.key==='K')){event.preventDefault();player.toggle();return;}
    if(player&&(event.key==='j'||event.key==='J')){event.preventDefault();player.skip(-10);return;}
    if(player&&(event.key==='l'||event.key==='L')){event.preventDefault();player.skip(10);return;}
    if(player&&(event.key==='m'||event.key==='M')){event.preventDefault();player.mute();return;}
    if(event.key==='ArrowLeft'&&!inVideo){event.preventDefault();void move(-1);}
    else if(event.key==='ArrowRight'&&!inVideo){event.preventDefault();void move(1);}
    else if(event.key==='Home'&&!inVideo){event.preventDefault();void move(-current);}
    else if(event.key==='End'&&!inVideo){event.preventDefault();void move(list().length-1-current);}
    else if((event.key==='+'||event.key==='=')&&zoom){event.preventDefault();zoom.zoomIn();}
    else if(event.key==='-'&&zoom){event.preventDefault();zoom.zoomOut();}
    else if(event.key==='0'&&zoom){event.preventDefault();zoom.reset();}
    else if(event.key==='i'||event.key==='I'){event.preventDefault();find('[data-info]').click();}
    else if((event.key==='l'||event.key==='L')&&!player){event.preventDefault();find('[data-react]').click();}
    else if(event.key==='c'||event.key==='C'){event.preventDefault();jumpToComments();}
    else if((event.key==='t'||event.key==='T')&&!inVideo){event.preventDefault();toggleFaces();}
    else if(event.key==='f'||event.key==='F'){event.preventDefault();void toggleFullscreen();}
  });
  dialog.addEventListener('close',()=>{
    for(const video of media.querySelectorAll('video')){video.pause();video.removeAttribute('src');video.load();}
    player?.destroy();zoom?.destroy();listening.abort();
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
