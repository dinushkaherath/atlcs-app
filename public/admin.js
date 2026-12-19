import {groupedTools,groupFor,bindAdminDashboard,bindAdminDraft,addEditorPreview,restoreAdminFilters,createAdminPalette,decorateAdminEditor} from './features/admin-workspace.js';
import {bindAssetLibrary,pickHomeAssets,retainManagementOriginal} from './features/asset-library.js';
import {renderAdminInbox} from './features/admin-messages.js';
import {itemDirection} from './features/navigation.js';
import {trackUsage} from './app-usage.js';
import {bindAppUsage} from './features/app-usage-admin.js';
import {bindMediaAnalytics} from './features/media-analytics-admin.js';
import {eventsView} from './features/events.js';
import {bindAnnouncementLinks} from './features/announcements.js';
import {bindMediaCollections} from './features/manage-collections.js';
import {bindMoreEditor,moreEditor} from './features/manage-more.js';
import {bindScriptureSchedule,scriptureScheduleEditor} from './features/scripture-schedule.js';
import {bindUserDirectory} from './features/manage-users.js';
import {mediaSortOptions,sortMedia} from './features/media-order.js';
import {thumbnailData,homePhotoPreview} from './features/image-upload.js';
import {youtubeChannelLookup,youtubeId,youtubePlaylistId} from './youtube.js';
import {keyboardShortcutsEnabled,showDialog,bindSearchEnter,addPasswordToggle,addFieldClear,adminEditButtonsKey,promptAction,confirmAction,esc,get,heading,linkButton,empty,icon,notice,put,recordingDateLabel,iconButton} from './ui.js';
import {api,holdWork,requestJSON} from './api.js';
import {jsonRequest,bindForm,hasUnsavedInput,protectInput} from './features/forms.js';
export async function uploadRecording(kind,file,onProgress,signal,staged) {
  const {key,partSize}=await api('admin/media-uploads',{...jsonRequest('POST',{kind,name:file.name,size:file.size}),signal});
  staged.push(key);
  const parts=[];
  for (let start=0;start<file.size;start+=partSize) {
    const end=Math.min(file.size,start+partSize);
    const url='/api/admin/media-uploads/'+key+'?part='+(parts.length+1);
    const request={method:'PUT',body:file.slice(start,end),cache:'no-store',signal};
    let uploaded;
    for(let attempt=0;attempt<3;attempt++){
      signal.throwIfAborted();
      try{uploaded=await requestJSON(url,request,300000);break;}
      catch(error){
        const transient=[408,429,500,502,503,504].includes(error.status)||
          /^The (request timed out|app service could not be reached|app service returned an unreadable response)/.test(error.message);
        if(signal.aborted||!transient||attempt===2)throw error;
        await new Promise((resolve,reject)=>{
          const cancel=()=>{clearTimeout(timer);reject(signal.reason);};
          const timer=setTimeout(()=>{signal.removeEventListener('abort',cancel);resolve();},350*2**attempt);
          signal.addEventListener('abort',cancel,{once:true});
        });
      }
    }
    parts.push(uploaded.etag);
    onProgress(end-start);
  }
  return {key,parts};
}
const maxHomePhotos=24;
const releaseFormat=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});
const releaseZone=Intl.DateTimeFormat().resolvedOptions().timeZone;
const upcoming=item=>item?.releaseAt>Date.now();
function localDateTime(timestamp) {
  if (!timestamp) return '';
  const date=new Date(timestamp);
  return new Date(timestamp-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
}
function releaseField(timestamp) {
  return '<label class="field"><span>Release date and time (optional)</span><input name="releaseAt" type="datetime-local" value="'+
    esc(localDateTime(timestamp))+'"><small class="muted">Leave blank to publish now. Times are in '+esc(releaseZone)+'.</small></label>';
}
function releaseInput(data) {
  if (!data.has('releaseAt')) return {};
  const value=data.get('releaseAt');
  if (!value) return {releaseAt:null};
  const releaseAt=new Date(value).getTime();
  if (!Number.isFinite(releaseAt)||localDateTime(releaseAt)!==value||releaseAt<=Date.now()) {
    throw new Error('Choose a release date and time in the future.');
  }
  return {releaseAt};
}
const recordingSource=(kind,label,value='')=>'<label class="field"><span>'+label+' URL</span><input name="'+kind+'" type="'+
  (value.startsWith('/api/media/content/')?'text':'url')+'" inputmode="url" placeholder="https://…" maxlength="1800" value="'+esc(value)+'"></label>';
export function collectionField(names=[],current='ACS Media',allowStandalone=false) {
  const values=[...new Set(['ACS Media',...names,current].filter(Boolean))].sort((a,b)=>a.localeCompare(b));
  const selected=allowStandalone?current:current||'ACS Media';
  return '<select data-collection-choice aria-label="Choose series">'+values.map(name=>'<option value="'+esc(name)+'"'+(name===selected?' selected':'')+'>'+esc(name)+'</option>').join('')+
    (allowStandalone?'<option value=""'+(selected===''?' selected':'')+'>No series</option>':'')+
    '<option value="" data-new-series>+ New series…</option></select><input name="collection" maxlength="60" value="'+esc(selected)+'" aria-label="New series name" placeholder="New series name" hidden>';
}
function bindCollectionFields(root) {
  for (const select of root.querySelectorAll('[data-collection-choice]')) {
    const input=select.nextElementSibling;
    select.onchange=()=>{
      const adding=select.selectedOptions[0]?.hasAttribute('data-new-series');
      input.hidden=!adding;input.required=adding;input.value=select.value;
      if(adding)input.focus();
    };
  }
}
const mediaFields=(m={},names=[])=>
  '<div class="form-grid"><label class="field"><span>Title</span><input name="title" maxlength="110" required value="'+esc(m.title)+'"></label>'+
  '<label class="field"><span>Series</span>'+collectionField(names,m.collection,true)+'</label>'+
  '<label class="field"><span>Recording date (optional)</span><input name="recordedOn" type="date" value="'+esc(m.recordedOn??'')+'"></label>'+
  (!m.id||upcoming(m)?releaseField(m.releaseAt):'')+
  '<label class="field wide"><span>Description</span><textarea name="description" rows="3" maxlength="600">'+esc(m.subtitle)+'</textarea></label>'+
  '<label class="field"><span>Video file</span><input name="videoFile" type="file" accept=".mp4,.m4v,.mov,.webm,video/mp4,video/quicktime,video/webm"></label>'+
  '<label class="field"><span>Audio file</span><input name="audioFile" type="file" accept=".mp3,.m4a,.aac,.wav,.flac,.ogg,.oga,.opus,.weba,audio/mpeg,audio/mp4,audio/aac,audio/wav,audio/flac,audio/ogg,audio/webm"></label>'+
  '<details class="wide recording-links"><summary>Media and artwork URLs</summary><div class="form-grid">'+
  recordingSource('video','Video / YouTube',m.video)+recordingSource('audio','Audio',m.audio)+
  recordingSource('companionVideo','Downloadable video for a YouTube link',m.companionVideo)+
  '<label class="field wide"><span>Artwork URL</span><input name="art" type="url" placeholder="https://…" maxlength="1800" value="'+esc(m.art?.startsWith('data:')?'':m.art)+'"></label></div></details>'+
  '<label class="field"><span>Duration in seconds (optional)</span><input name="duration" type="number" min="0" max="86400" value="'+esc(m.duration||'')+'"></label>'+
  '<label class="check-label"><input name="reel" type="checkbox" '+(m.reel?'checked':'')+'> Show this video in Glimmers</label></div>';
function mediaItem(m,manual=false,index=0,total=0) {
  const reorder=manual?'<button type="button" class="icon-button" data-move-up="'+esc(m.id)+'" aria-label="Move '+esc(m.title)+' up" title="Move up" '+(index===0?'disabled':'')+'>'+icon('chevron-up')+'</button><button type="button" class="icon-button" data-move-down="'+esc(m.id)+'" aria-label="Move '+esc(m.title)+' down" title="Move down" '+(index===total-1?'disabled':'')+'>'+icon('chevron-down')+'</button>':'';
  return '<article class="list-row admin-media-row selectable-media-row"><label class="check-label"><input type="checkbox" data-media-select value="'+esc(m.id)+'" aria-label="Select '+esc(m.title)+'"></label><span class="row-icon">'+icon(m.video?'video':'headphones')+'</span><div><h3>'+esc(m.title)+'</h3><p class="muted">'+esc([m.collection,recordingDateLabel(m.recordedOn),m.reel?'Glimmer':''].filter(Boolean).join(' · '))+'</p>'+
    '<span class="admin-status-badge" data-state="'+(upcoming(m)?'scheduled':'published')+'">'+(upcoming(m)?'Scheduled':'Published')+'</span>'+(upcoming(m)?'<p class="muted">Scheduled for '+esc(releaseFormat.format(m.releaseAt))+'</p>':'')+'</div>'+
    '<div class="admin-row-actions">'+reorder+[
      ['edit','Edit recording','edit'],['transcript','Edit transcript','transcript'],['documents','Manage documents','folder']
    ].map(([action,label,glyph])=>iconButton(glyph,label,{attributes:'data-'+action+'="'+esc(m.id)+'"'})).join('')+'<details class="admin-row-menu"><summary class="icon-button" aria-label="More recording actions">'+icon('ellipsis')+'</summary><div><button class="button outline danger" type="button" data-remove="'+esc(m.id)+'">'+icon('trash')+'Remove recording</button></div></details></div></article>';
}

function mediaLibrary(media) {
  const names=[...new Set(media.items.map(m=>m.collection).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
  const options=names.map(name=>'<option value="'+esc(name)+'">'+esc(name)+'</option>').join('');
  return '<section class="block" data-media-library><div class="section-head"><h2>Media library</h2></div>'+
    '<p class="muted">Use Manage documents beside a recording to attach outlines or other PDFs.</p>'+
    '<label class="field">Search recordings and series<input type="search" data-library-search autocomplete="off"></label><div class="form-actions" data-matching-series></div>'+
    '<div class="media-library-controls"><label class="field"><span>Filter by series</span><select data-collection-filter><option value="">All series</option>'+options+'</select></label>'+
    '<label class="field"><span>Series order</span><select data-collection-sort disabled>'+[...mediaSortOptions,['manual','Manual order']].map(([value,title])=>'<option value="'+value+'">'+title+'</option>').join('')+'</select></label>'+
    '<button class="button outline" type="button" data-reorder-series hidden>Reorder recordings</button></div>'+
    '<p class="muted" data-manual-sort-help hidden>Use the up and down arrows beside each recording to set the order everyone sees.</p>'+
    '<form class="panel admin-form" data-cover-form hidden><h3>Series picture</h3><div data-cover-preview></div>'+
    '<label class="field"><span>Upload picture</span><input name="picture" type="file" accept="image/jpeg,image/png,image/webp"></label>'+
    '<label class="field"><span>Or HTTPS image URL</span><input name="art" type="url" maxlength="1800"></label>'+
    '<div class="form-actions"><button class="button primary" type="submit">Save series picture</button><button class="button outline" type="button" data-clear-cover>Use default picture</button></div><p role="status"></p></form>'+
    '<details class="panel admin-form"><summary>Add to collections</summary><form class="stack" data-library-membership>'+
    '<label class="field">Add<select name="source"><option value="recordings">Selected recordings</option><option value="series" disabled>Entire series</option></select></label>'+
    '<fieldset><legend>Destination collections</legend><div class="stack" data-destinations></div></fieldset>'+
    '<button class="button primary" type="submit">Add to collections</button><p role="status"></p></form></details>'+
    '<details class="panel admin-form"><summary>Bulk edit media</summary><form data-bulk-form><p class="muted">Select recordings below or choose an entire series. Only checked fields will change.</p>'+
    '<label class="check-label"><input type="checkbox" name="whole" disabled>Apply to every recording in the selected series</label>'+
    '<div class="form-grid">'+[
      ['collection','Move to series',collectionField(names)],
      ['description','Description','<textarea name="description" maxlength="600" rows="2"></textarea>'],
      ['recordedOn','Recording date','<input name="recordedOn" type="date">'],
      ['art','Recording artwork URL','<input name="art" type="url" maxlength="1800">'],
      ['reel','Show in Glimmers','<select name="reel"><option value="false">No</option><option value="true">Yes (video only)</option></select>']
    ].map(([key,label,field])=>'<div><label class="check-label"><input type="checkbox" name="apply_'+key+'">'+label+'</label><label class="field"><span>'+label+'</span>'+field+'</label></div>').join('')+'</div>'+
    '<p class="muted">Blank description, date or recording artwork clears that field. Titles, files, transcripts and release schedules are not changed.</p><button class="button primary" type="submit">Apply bulk changes</button><p role="status"></p></form></details>'+
    '<div class="form-actions"><label class="check-label"><input type="checkbox" data-select-all>Select all shown</label><span data-selection-count role="status"></span><button type="button" class="button outline" data-generate-thumbnails>Generate missing video thumbnails</button><p role="status" data-thumbnail-status></p><button type="button" class="button outline" data-refresh-formats>Identify YouTube Shorts</button><p role="status" data-format-status></p></div><div class="admin-table-heading admin-media-table-heading" aria-hidden="true"><span>Select</span><span>Recording / status</span><span>Actions</span></div><div class="stack" data-media-list></div><button class="button outline" type="button" data-library-more hidden>Show more recordings</button></section>';
}
function bindHomePhotos(form) {
  const fields=form.querySelector('fieldset');
  const picker=form.elements.photos;
  const libraryPicker=form.querySelector('[data-home-asset-picker]');
  const mode=form.elements.mode;
  const list=form.querySelector('ol');
  const status=form.querySelector('[role=status]');
  const original={id:'original',src:'/assets/acs-intro.jpg',label:'Original club photo'};
  const maxPhotoBytes=10*1024*1024;
  const maxUploadBytes=30*1024*1024;
  let photos=[],revision;
  const changes=protectInput(form,{snapshot:()=>[mode.value,photos.map(photo=>[photo.id??photo.src,photo.centerLine??null,photo.displayHours??null])]});
  const releasePreviews=()=>{
    for(const photo of photos)if(photo.file)URL.revokeObjectURL(photo.src);
  };
  function render(){
    list.innerHTML=photos.map((photo,index)=>{
      const label=photo.label??(photo.id==='original'?'Original club photo':'Photo '+(index+1));
      return `<li class="home-photo-draft" data-photo-row="${index}" tabindex="-1"><div class="home-photo-alignment" style="--center-line:${photo.centerLine??50}%"><img src="${esc(photo.src)}" alt="" loading="lazy" decoding="async"><span aria-hidden="true"></span></div>
        <div><strong>${esc(label)}</strong><label class="field">Horizontal center line<input type="range" min="0" max="100" step="1" value="${photo.centerLine??50}" data-center-line aria-label="Horizontal center line for ${esc(label)}"><output>${photo.centerLine==null?'Default':photo.centerLine+'%'}</output></label>
        <div class="home-photo-hours">
          <label class="field">Show from<input type="time" data-display-start value="${esc(photo.displayHours?.start??'')}" aria-label="Show ${esc(label)} from"></label>
          <label class="field">Show until<input type="time" data-display-end value="${esc(photo.displayHours?.end??'')}" aria-label="Show ${esc(label)} until"></label>
        </div><button type="button" class="button text-button" data-clear-display-hours aria-label="Clear display hours for ${esc(label)}"${photo.displayHours?'':' hidden'}>Clear hours</button><div class="form-actions">
          ${iconButton('chevron-up','Move '+label+' up',{attributes:'data-photo-action="up"'+(index===0?' disabled':'')})}
          ${iconButton('chevron-down','Move '+label+' down',{attributes:'data-photo-action="down"'+(index===photos.length-1?' disabled':'')})}
          ${iconButton('trash','Remove '+label,{danger:true,attributes:'data-photo-action="remove"'+(photos.length===1?' disabled':'')})}
        </div></div></li>`;
    }).join('');
    picker.disabled=libraryPicker.disabled=photos.length>=maxHomePhotos;
  }
  function useSettings(settings){
    releasePreviews();
    ({photos,revision}=settings);
    void fillHomeDisplayCopies(settings.photos);
    mode.value=settings.mode;
    render();
    changes.saved();
  }
  async function load(){
    fields.disabled=true;
    status.textContent='Loading Home photos…';
    try{
      const settings=await api('admin/home-photos');
      if(!form.isConnected)return;
      useSettings(settings);
      status.textContent='';fields.disabled=false;
    }catch(error){if(form.isConnected)status.textContent=error.message;}
  }
  list.oninput=event=>{
    const row=event.target.closest('[data-photo-row]');
    if(!row)return;
    const photo=photos[Number(row.dataset.photoRow)];
    if(event.target.matches('[data-display-start],[data-display-end]')){
      const start=row.querySelector('[data-display-start]').value;
      const end=row.querySelector('[data-display-end]').value;
      photo.displayHours=start||end?{start,end}:null;
      row.querySelector('[data-clear-display-hours]').hidden=!photo.displayHours;
      status.textContent='';
      return;
    }
    const slider=event.target.closest('[data-center-line]');
    if(!slider)return;
    const value=Number(slider.value);
    photo.centerLine=value;
    row.querySelector('.home-photo-alignment').style.setProperty('--center-line',value+'%');
    row.querySelector('output').textContent=value+'%';
    status.textContent='';
  };
  list.onclick=event=>{
    const clearHours=event.target.closest('[data-clear-display-hours]');
    if(clearHours){
      const index=Number(clearHours.closest('[data-photo-row]').dataset.photoRow);
      photos[index].displayHours=null;
      render();
      list.children[index].focus();
      status.textContent='';
      return;
    }
    const guide=event.target.closest('.home-photo-alignment');
    if(guide){
      if(fields.disabled)return;
      const bounds=guide.getBoundingClientRect();
      const slider=guide.closest('[data-photo-row]').querySelector('[data-center-line]');
      slider.value=Math.round((event.clientY-bounds.top)/bounds.height*100);
      slider.dispatchEvent(new Event('input',{bubbles:true}));
      return;
    }
    const button=event.target.closest('[data-photo-action]');
    if(!button)return;
    const index=Number(button.closest('[data-photo-row]').dataset.photoRow);
    const action=button.dataset.photoAction;
    const next=action==='up'?index-1:action==='down'?index+1:index;
    const [photo]=photos.splice(index,1);
    if(action!=='remove')photos.splice(next,0,photo);
    else if(photo.file)URL.revokeObjectURL(photo.src);
    render();
    const row=list.children[Math.min(next,photos.length-1)];
    (row.querySelector('[data-photo-action="'+action+'"]:enabled')??row.querySelector('button:enabled')??picker).focus();
    status.textContent='';
  };
  libraryPicker.onclick=()=>pickHomeAssets(libraryPicker,{
    limit:maxHomePhotos-photos.length,excludedIds:photos.map(photo=>photo.id).filter(Boolean),
    excludedAssets:photos.map(photo=>photo.assetId).filter(Boolean),
    onSelect:assets=>{
      photos.push(...assets.map(asset=>({assetId:asset.id,src:'/api/admin/assets/'+encodeURIComponent(asset.id),label:asset.title})));
      render();status.textContent='';
    }
  });
  picker.onchange=()=>{
    const files=[...picker.files];picker.value='';
    if(!files.length)return;
    if(files.length+photos.length>maxHomePhotos){status.textContent='Choose up to '+maxHomePhotos+' Home photos.';return;}
    if(files.some(file=>!file.size||!['image/jpeg','image/png','image/webp'].includes(file.type))){
      status.textContent='Choose a JPEG, PNG or WebP photo.';return;
    }
    if(files.some(file=>file.size>maxPhotoBytes)){status.textContent='Each Home photo must be 10 MB or smaller.';return;}
    const pending=photos.flatMap(photo=>photo.file?[photo.file]:[]);
    const total=[...pending,...files].reduce((size,file)=>size+file.size,0);
    if(total>maxUploadBytes){status.textContent='Upload up to 30 MB of new Home photos per save.';return;}
    photos.push(...files.map(file=>({file,src:URL.createObjectURL(file),label:file.name})));
    render();status.textContent='';
  };
  form.querySelector('[data-original-photo]').onclick=()=>{
    if(photos.some(photo=>photo.id===original.id))return;
    if(photos.length>=maxHomePhotos){status.textContent='Remove a photo before adding the original.';return;}
    photos.push({...original});render();status.textContent='';
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    if(fields.disabled)return;
    const incomplete=photos.findIndex(({displayHours:h})=>h&&(!h.start||!h.end||h.start===h.end));
    if(incomplete!==-1){
      status.textContent='Set two different times or clear both time fields.';
      const row=list.children[incomplete];
      const start=row.querySelector('[data-display-start]');
      (start.value?row.querySelector('[data-display-end]'):start).focus();
      return;
    }
    fields.disabled=true;status.textContent='Saving Home photos…';
    try{
      const body=new FormData();
      const next=await Promise.all(photos.map(async (photo,index)=>{
        const entry=photo.id?{id:photo.id}:photo.assetId?{assetId:photo.assetId}:{file:'photo-'+index};
        if(photo.centerLine!=null)entry.centerLine=photo.centerLine;
        if(photo.displayHours!==undefined)entry.displayHours=photo.displayHours;
        if(photo.id!=='original'&&!photo.preview){
          const image=list.children[index].querySelector('img');
          try{
            await image.decode();
            entry.preview=homePhotoPreview(image);
          }catch(error){if(photo.file)throw error;}
        }
        if(photo.id||photo.assetId)return entry;
        body.append(entry.file,photo.file);
        return entry;
      }));
      body.append('settings',JSON.stringify({mode:mode.value,revision,photos:next}));
      useSettings(await requestJSON('/api/admin/home-photos',{method:'PUT',body},120000));
      status.textContent='Home photos saved.';
    }catch(error){status.textContent=error.message;}
    finally{fields.disabled=false;}
  };
  const ready=load();
  async function focusPhoto(id){
    await ready;
    if(!form.isConnected||form.closest('[hidden]')||fields.disabled)return;
    const row=list.children[photos.findIndex(photo=>photo.id===id)];
    if(row)row.focus();
    else notice('This photo is no longer in the Home photo list.');
  }
  return {focusPhoto,releasePreviews};
}

function bindAnnouncements(area,announcements,showSection) {
  const form=area.querySelector('[data-announcement-form]');
  const list=area.querySelector('[data-managed-announcements] .stack');
  const label=form.querySelector('h2');
  const status=form.querySelector('[role=status]');
  const submit=form.querySelector('[type=submit]');
  const cancel=form.querySelector('[data-cancel-announcement-edit]');
  const release=form.elements.releaseAt;
  const changes=protectInput(form);
  let editing=null;
  const manager=area.querySelector('[data-managed-announcements]');
  const controls=document.createElement('div');controls.className='admin-list-toolbar';
  controls.innerHTML='<label class="field">Search announcements<input type="search" autocomplete="off"></label><label class="field">Status<select data-announcement-filter><option value="all">All</option><option value="published">Published</option><option value="scheduled">Scheduled</option></select></label><label class="field">Sort<select data-announcement-sort><option value="newest">Newest</option><option value="oldest">Oldest</option><option value="title">Title</option></select></label>';
  manager.querySelector('.section-head').after(controls);
  const filter=controls.querySelector('[data-announcement-filter]'),sort=controls.querySelector('[data-announcement-sort]'),search=controls.querySelector('input');
  const count=document.createElement('p');count.className='admin-list-count';count.setAttribute('role','status');controls.after(count);
  const tableHeading=document.createElement('div');tableHeading.className='admin-table-heading';tableHeading.setAttribute('aria-hidden','true');tableHeading.innerHTML='<span>Announcement / status</span><span>Actions</span>';list.before(tableHeading);
  const more=document.createElement('button');more.type='button';more.className='button outline';more.textContent='Load more announcements';list.after(more);
  restoreAdminFilters(controls,'announcements',['[data-announcement-filter]','[data-announcement-sort]']);addFieldClear(search);
  let limit=50;
  function renderList() {
    const query=search.value.trim().toLowerCase();
    const filtered=announcements.filter(item=>(filter.value==='all'||(upcoming(item)?'scheduled':'published')===filter.value)&&(!query||(item.title+' '+item.body).toLowerCase().includes(query)));
    filtered.sort((a,b)=>sort.value==='title'?a.title.localeCompare(b.title):sort.value==='oldest'?a.created-b.created:b.created-a.created);
    list.innerHTML=filtered.length?filtered.slice(0,limit).map(item=>{
      const scheduled=upcoming(item);
      const detail=scheduled?'Scheduled for '+releaseFormat.format(item.releaseAt):'Published '+releaseFormat.format(item.created);
      return '<article class="list-row admin-media-row"><span class="row-icon">'+icon('calendar')+'</span><div><h3>'+esc(item.title)+'</h3>'+
        '<span class="admin-status-badge" data-state="'+(scheduled?'scheduled':'published')+'">'+(scheduled?'Scheduled':'Published')+'</span><p class="muted">'+esc(detail)+(item.showPopup?' · Pop-up enabled':'')+'</p></div><div class="admin-row-actions">'+
        '<button class="icon-button" type="button" data-edit-announcement="'+esc(item.id)+'" aria-label="Edit announcement" title="Edit announcement">'+icon('edit')+'</button>'+
        '<details class="admin-row-menu"><summary class="icon-button" aria-label="More announcement actions">'+icon('ellipsis')+'</summary><div><button class="button outline danger" type="button" data-remove-announcement="'+esc(item.id)+'" aria-label="Delete announcement">'+icon('trash')+'Delete</button></div></details></div></article>';
    }).join(''):empty('No matching announcements.');
    count.textContent='Showing '+Math.min(limit,filtered.length)+' of '+filtered.length+' announcements.';
    more.hidden=filtered.length<=limit;
  }
  for(const node of [filter,sort,search])node.addEventListener(node===search?'input':'change',()=>{limit=50;renderList();});
  more.onclick=()=>{limit+=50;renderList();};
  const draft=bindAdminDraft(form,'announcement',['title','body','showPopup','releaseAt'],{active:()=>!editing,onRestore:()=>updateButton()});
  addEditorPreview(form,{title:'Announcement preview',fields:[['title','Title'],['body','Message'],['showPopup','Pop-up'],['releaseAt','Scheduled release']]});
  decorateAdminEditor(form,changes);
  function updateButton() {
    submit.textContent=editing?(upcoming(editing)&&!release.value?'Publish now':'Save changes'):
      release.value?'Schedule announcement':'Publish announcement';
  }
  function select(item,focus=false) {
    editing=item??null;
    form.elements.title.value=item?.title??'';
    form.elements.body.value=item?.body??'';
    form.elements.showPopup.checked=Boolean(item?.showPopup);
    const scheduled=upcoming(item);
    release.disabled=Boolean(item)&&!scheduled;
    release.closest('label').hidden=release.disabled;
    release.value=localDateTime(scheduled?item.releaseAt:null);
    label.textContent=editing?'Edit announcement':'Publish an announcement';
    status.textContent='';
    cancel.hidden=false;
    updateButton();
    changes.saved();
    draft.reset();
    if (focus) {showSection('announcement-editor');form.elements.title.focus();}
  }
  async function editAnnouncement(item){
    if(submit.disabled)return;
    if(editing?.id===item.id){showSection('announcement-editor');form.elements.title.focus();return;}
    if(await changes.discard()){if(!editing&&changes.dirty())draft.clear();select(item,true);}
  }
  async function refresh() {
    ({announcements}=await api('admin/announcements?view=all'));
    renderList();
  }
  renderList();
  bindAnnouncementLinks(form);
  release.addEventListener('input',updateButton);
  cancel.hidden=false;cancel.addEventListener('click',async()=>{if(await changes.discard()){if(!editing)draft.clear();select(null);showSection('announcements');}});
  list.addEventListener('click',async event=>{
    const edit=event.target.closest('[data-edit-announcement]');
    const remove=event.target.closest('[data-remove-announcement]');
    if (submit.disabled||(!edit&&!remove)) return;
    const item=announcements.find(row=>row.id===(edit?.dataset.editAnnouncement??remove.dataset.removeAnnouncement));
    if (!item) return;
    if (edit) {
      await editAnnouncement(item);
      return;
    }
    if (!await confirmAction('Delete “'+item.title+'”?',{label:'Delete announcement',danger:true})) return;
    if (editing?.id===item.id&&!await changes.discard()) return;
    remove.disabled=true;
    try {
      await api('admin/announcements/'+item.id,{method:'DELETE'});
      if (editing?.id===item.id) select();
      await refresh();
      notice('Announcement deleted.');
    } catch(error) {notice(error.message);remove.disabled=false;}
  });
  bindForm(form,async data=>{
    const body={title:data.get('title'),body:data.get('body'),showPopup:data.has('showPopup')};
    // Release controls display minutes. Preserve the exact timestamp on an ordinary edit.
    if (!editing||data.get('releaseAt')!==localDateTime(editing.releaseAt)) Object.assign(body,releaseInput(data));
    const editingPublished=editing&&!upcoming(editing);
    const {id,scheduled,releaseAt}=await api('admin/announcements'+(editing?'/'+editing.id:''),
      jsonRequest(editing?'PUT':'POST',body));
    if(!editing)draft.clear();
    select();
    await refresh();
    if (scheduled) status.textContent='Announcement scheduled for '+releaseFormat.format(releaseAt)+'.';
    else status.innerHTML=(editingPublished?'Announcement updated.':'Announcement published.')+
      ' <a class="inline-link" href="#announcements/'+esc(id)+'">View announcement</a>';
  },{lockFields:true});
  return id=>{
    const item=announcements.find(row=>row.id===id);
    if(item)return editAnnouncement(item);
    showSection('announcements');
    notice('This announcement is no longer available.');
  };
}
function bindReadingSchedule(form) {
  const changes=protectInput(form);
  const presets=form.querySelector('datalist');
  async function refreshPlans(){
    try{
      const {plans}=await api('reading-plans');
      presets.innerHTML=['Get Rooted',...plans.map(plan=>plan.name)].map(name=>'<option value="'+esc(name)+'"></option>').join('');
    }catch{/* A plan can still be entered by name. */}
  }
  void refreshPlans();
  bindForm(form,async data=>{
    const file=data.get('schedule');
    if (!file?.size||file.size>64*1024) throw new Error('Choose a CSV file up to 64 KB.');
    const {count,name='Get Rooted'}=await api('admin/reading-schedule',jsonRequest('PUT',{csv:await file.text(),name:data.get('name')}));
    if (form.elements.schedule.files[0]===file) {form.reset();changes.saved();}
    form.querySelector('[role=status]').textContent='Imported '+count+' '+(count===1?'date':'dates')+' into '+name+'.';
    void refreshPlans();
  });
}

function bindFeedbackInbox(section) {
  const list=section.querySelector('[data-feedback-list]');
  const more=section.querySelector('[data-feedback-more]');
  const refresh=section.querySelector('[data-feedback-refresh]');
  const filter=section.querySelector('[data-feedback-filter]');
  const sort=section.querySelector('[data-feedback-sort]');
  restoreAdminFilters(section,'feedback',['[data-feedback-filter]','[data-feedback-sort]']);
  const status=section.querySelector('[role=status]');
  const filters=filter.closest('.stack');
  refresh.insertAdjacentHTML('beforebegin',linkButton('All feedback','#admin/feedback','outline'));
  const back=section.querySelector('a[href="#admin/feedback"]');
  back.hidden=true;
  let offset=0,busy=false,focusId='',requestVersion=0;
  const statusLabels={not_configured:'Email not sent',pending:'Email status unknown',accepted:'Email accepted',failed:'Email not confirmed'};
  function lock(value) {
    busy=value;
    for (const control of [more,refresh,filter,sort,...list.querySelectorAll('button')]) control.disabled=value;
  }
  async function load(reset=false,force=false) {
    if (busy&&!force) return;
    const version=++requestVersion;
    const target=focusId;
    lock(true);
    try {
      const query=new URLSearchParams({offset:String(reset?0:offset),status:filter.value,sort:sort.value});
      if(target)query.set('focus',target);
      const page=await api('admin/feedback?'+query);
      if (version!==requestVersion||!section.isConnected) return;
      if (reset) list.replaceChildren();
      for (const item of page.items) {
        const resolved=item.resolved_at!=null;
        const article=document.createElement(resolved?'details':'article');
        const title=item.category==='bug'?'Bug report':'Improvement suggestion';
        const created=esc(new Date(item.created_at).toLocaleString());
        const email=esc(statusLabels[item.email_status]??'Unknown');
        article.className=resolved?'panel':'panel inbox-entry-active';
        if(resolved&&target) article.open=true;
        const header=resolved
          ?'<summary><strong>'+title+'</strong> <span class="inbox-status">Resolved</span> <span class="muted">'+created+'</span></summary>'
          :'<div class="inbox-entry-heading"><h3>'+title+'</h3><span class="inbox-status">Open</span></div>';
        article.innerHTML=header+'<div class="feedback-entry-body">'+
          '<p class="muted">'+(resolved?'':created+' · ')+email+'</p>'+
          '<p style="white-space:pre-wrap;overflow-wrap:anywhere">'+esc(item.message)+'</p>'+
          (resolved?'<p class="muted">Resolved '+esc(new Date(item.resolved_at).toLocaleString())+'</p>':'')+
          (item.resolution_reply?'<p class="announcement-text"><strong>ACS reply</strong> '+esc(item.resolution_reply)+'</p>':'')+
          (!resolved&&item.can_reply?'<button type="button" class="button outline" data-feedback-reply>Resolve with a private reply</button> ':'')+
          '<button type="button" class="button outline" data-feedback-toggle>'+(resolved?'Reopen':'Mark resolved')+'</button></div>';
        article.addEventListener('click',async event=>{
          const button=event.target.closest('[data-feedback-toggle],[data-feedback-reply]');
          if (!button||busy) return;
          const actionVersion=requestVersion;
          lock(true);
          try {
            const reply=button.hasAttribute('data-feedback-reply')?await promptAction('This reply will be visible to the feedback submitter in ACS.',{inputLabel:'Private reply',label:'Resolve feedback',maxLength:1000,restore:button}):'';
            if(reply===null)return;
            await api('admin/feedback/'+encodeURIComponent(item.id),jsonRequest('PUT',{resolved:!resolved,reply}));
            if(actionVersion!==requestVersion) return;
            lock(false);
            await load(true);
          } catch(error) {if(actionVersion===requestVersion)status.textContent=error.message;}
          finally {if(actionVersion===requestVersion)lock(false);}
        });
        list.append(article);
      }
      if (!list.children.length) list.textContent=target?'This feedback is unavailable.':'No matching feedback.';
      offset=page.nextOffset;
      more.hidden=offset===null;
      status.textContent='';
    } catch(error) {if(version===requestVersion)status.textContent=error.message;}
    finally {if(version===requestVersion)lock(false);}
  }
  refresh.addEventListener('click',()=>load(true));
  more.addEventListener('click',()=>load());
  filter.addEventListener('change',()=>load(true));
  sort.addEventListener('change',()=>load(true));
  return (target='')=>{
    if(target?.openOnly){filter.value='open';target='';}
    focusId=target;
    back.hidden=!target;
    filters.hidden=Boolean(target);
    more.hidden=true;
    list.replaceChildren();
    status.textContent='Loading feedback…';
    return load(true,true);
  };
}

function bindBackupStatus(section) {
  const status=section.querySelector('[role=status]');
  const entries=section.querySelector('ul');
  const refresh=section.querySelector('button');
  const date=value=>new Date(value).toLocaleString();
  async function load(){
    refresh.disabled=true;
    status.textContent='Loading backup status…';
    try{
      const {latest,recent}=await api('admin/backup-status');
      status.textContent=latest?'Last verified backup '+date(latest.finishedAt)+'.':'No successful backup has been reported.';
      entries.replaceChildren(...recent.map(run=>{
        const item=document.createElement('li');
        item.textContent=date(run.finishedAt)+' · '+(run.outcome==='success'?'Verified · '+run.objects+' media objects':'Failed · Review backup runner logs');
        return item;
      }));
    }catch(error){status.textContent=error.message;}
    finally{refresh.disabled=false;}
  }
  refresh.addEventListener('click',load);
  return load;
}

const adminGuideSeenKey='admin-guide-seen';
const adminGuideCopy={
  overview:'Only the tools allowed by your management roles appear here. Use the navigation or tool cards to open a section. Turn on edit buttons to jump directly from public pages to their editors.',
  search:'Use Jump to tool, or press Ctrl or ⌘ K, to find any tool you can use by name or keyword. Enter opens the highlighted tool.',
  users:'Search for a person by name or email and filter by community access. Open an account to approve or revoke access.',
  events:'Create a draft event, set its schedule, graphic and RSVP questions, then publish when ready. Open an occurrence to review RSVPs and attendance, feature it on Home, or archive it.',
  announcements:'Review published and scheduled announcements. Open one to edit it, manage its release, or remove it.',
  'announcement-editor':'Write a title and message, optionally insert an app link, and choose whether to publish now or schedule the release.',
  assets:'Browse original photos, videos and other retained uploads. Administrators can select media for the public Gallery.',
  media:'Find a recording or series, update details and artwork, attach PDFs and transcripts, and add recordings to collections.',
  'media-editor':'Add an audio or video recording from a file or a YouTube link. Set its title, series, recording date and release before saving.',
  'bulk-upload':'Select multiple files or enter YouTube links to add a batch of recordings. Review shared details and upload progress.',
  'youtube-channel':'Import public YouTube videos and playlists into a collection. Review the imported collection and manage its artwork.',
  collections:'Create curated collections, group series and recordings, and arrange their display order. Change collection artwork when needed.',
  'media-analytics':'Review playback, audience and download trends using the available date filters.',
  'home-photos':'Choose a single welcome photo or a carousel. Add photos from the Asset library or upload them, then set their display hours, order and crop.',
  'home-scripture':'Choose a calendar date and Bible passage for the shared daily Scripture. Preview and review bulk schedules before applying changes.',
  'reading-schedule':'Import a preset reading plan from a CSV. Choose the plan name and format daily readings using the example shown.',
  'more-resources':'Add, edit or reorder More tab links. Hide a resource without deleting it by clearing Show in More.',
  reports:'Open the report list to review reported Glimmers. Normal community access is still required for this feature.',
  'admin-messages':'Read and reply to private messages from users, with your name hidden by default.',
  feedback:'Review submitted bug reports and suggestions, filter by status, and resolve reports after addressing them.',
  backups:'Check the most recent verified backup and any reported failures. This is a status view, not a restore tool.'
};
export function renderAdmin(view,onChange) {
  view.innerHTML=heading('Admin Panel')+'<div class="admin-top-actions"><button class="button outline" type="button" data-open-admin-guide hidden>'+icon('book')+' Admin guide</button><button class="button outline admin-refresh" type="button" data-admin-refresh hidden>Refresh admin data</button></div><div data-admin aria-busy="true"><p role="status">Checking access…</p><div class="admin-loading-skeleton"><span></span><span></span><span></span></div></div>';
  const area=view.querySelector('[data-admin]');
  const refresh=view.querySelector('[data-admin-refresh]');
  const guide=view.querySelector('[data-open-admin-guide]');
  let activeSection=get('admin-workspace-last','overview'),activeWork=0,accessSignature,openTarget,homePhotos,channelResult;
  const beginWork=()=>{
    activeWork++;
    refresh.disabled=true;
    // Saves and uploads also hold back app updates and warn before the app is closed or reloaded.
    const release=holdWork('Admin change');
    let ended=false;
    return ()=>{if(ended)return;ended=true;release();refresh.disabled=--activeWork>0;};
  };
  async function open(force=false,access) {
    if (!force&&(activeWork||view.hidden||hasUnsavedInput(area))) {refresh.hidden=false;return;}
    try {
      access??=await api('admin/access');
      if (!area.isConnected) return;
      if (!force&&(activeWork||view.hidden||hasUnsavedInput(area))) {refresh.hidden=false;return;}
      accessSignature=JSON.stringify(access);
      area.removeAttribute('aria-busy');
      refresh.hidden=true;
      if (access.admin||Object.values(access.permissions??{}).some(Boolean)) return await editor(access,force);
      guide.hidden=true;
      homePhotos?.releasePreviews();
      openTarget=null;
      if (!access.setup) {
        area.innerHTML=empty('This profile does not have management access.',linkButton('Profile','#profile'));
        return;
      }
      area.innerHTML='<form class="panel admin-form"><h2>Set up admin access</h2>'+
        '<label class="field"><span>Admin setup key</span><input name="key" type="password" required autocomplete="off"></label>'+
        '<button class="button primary" type="submit">Set up admin access</button><p role="status"></p></form>';
      const setupForm=area.querySelector('form');
      addPasswordToggle(setupForm.elements.key,'admin setup key');
      bindForm(setupForm,async data=>{
        await api('admin/setup',jsonRequest('POST',{key:data.get('key')??''}));
        await open();
      });
    } catch(error) {
      if (!area.isConnected) return;
      if (!force&&(activeWork||view.hidden||hasUnsavedInput(area))) {refresh.hidden=false;return;}
      guide.hidden=true;
      area.removeAttribute('aria-busy');
      homePhotos?.releasePreviews();
      openTarget=null;
      area.innerHTML=empty(error.message,linkButton('Sign in or create an account','#profile','primary'));
    }
  }
  refresh.addEventListener('click',async()=>{
    if (activeWork) return;
    if (!hasUnsavedInput(area)) return open();
    if(await confirmAction('Refresh admin data and discard unsaved changes?',{label:'Discard and refresh',danger:true}))await open(true);
  });
  view.addEventListener('panelbeforehide',event=>{const inbox=area.querySelector('[data-admin-message-inbox]');if(inbox&&hasUnsavedInput(inbox))event.detail.requireConfirmation(()=>confirmAction('Leave this conversation and discard your unsent reply?',{label:'Leave conversation',danger:true}));});
  view.addEventListener('panelhide',()=>{area.querySelector('.admin-account-dialog[open]')?.close();area.querySelector('.home-asset-picker[open]')?.close();});
  view.addEventListener('panelshow',async()=>{
    try {
      const access=await api('admin/access');
      if(view.hidden)return;
      if (JSON.stringify(access)!==accessSignature) await open(true,access);
      else if(!openTarget)await open(false,access);
      else if(/^(series|collections|announcements|home-photos)\//.test(view.dataset.adminTarget)&&!activeWork&&!hasUnsavedInput(area)){
        await open(false,access);
      }else openTarget(true);
    } catch(error) {
      if (error.status===401||error.status===403) await open(true);
    }
  });
  async function editor({admin,permissions},force) {
    const [roleSettings,media,news]=await Promise.all([
      permissions.community&&api('admin/roles'),
      permissions.media&&api('admin/media?all=1'),permissions.announcements&&api('admin/announcements?view=all')
    ]);
    if (!area.isConnected) return;
    if (!force&&(activeWork||view.hidden||hasUnsavedInput(area))) {refresh.hidden=false;return;}
    homePhotos?.releasePreviews();
    area.innerHTML=(permissions.community?'<section class="block admin-users" data-user-directory></section>':'')+(admin?
      '<section class="panel admin-form" data-backup-status><div class="section-head"><h2>Backups</h2><button type="button" class="button outline">Refresh</button></div><p role="status"></p><ul></ul></section>':'')+(permissions.reading?'<form class="panel admin-form" data-reading-schedule-import><div class="section-head"><h2>Import reading plan</h2>'+linkButton('Bible reader','#bible','text-button')+'</div>'+
      '<p>Upload a CSV with one row per date. Use YYYY-MM-DD and chapter references. Separate multiple passages with a semicolon.</p>'+
      '<pre>date,reading\n2027-05-03,John 1\n2027-05-04,John 2-3; Acts 1</pre>'+
      '<p class="muted">Get Rooted updates the dates in the file. Imports for other plans replace the full schedule for that name. Leave a reading blank for a day off.</p>'+
      '<label class="field"><span>Plan name</span><input name="name" list="admin-reading-plan-names" maxlength="80" placeholder="Get Rooted"></label><datalist id="admin-reading-plan-names"><option value="Get Rooted"></option></datalist>'+
      '<label class="field"><span>Reading schedule CSV</span><input type="file" name="schedule" accept=".csv,text/csv" required></label>'+
      '<button class="button primary" type="submit">Import schedule</button><p role="status"></p></form>':'')+(admin?
      '<section class="block" data-feedback-inbox><div class="section-head"><h2>Feedback inbox</h2><button type="button" class="button outline" data-feedback-refresh>Refresh</button></div><p class="muted">Bug reports and suggestions are saved even when email is unavailable.</p><div class="stack"><label class="field"><span>Filter by status</span><select data-feedback-filter><option value="all">All feedback</option><option value="open">Open</option><option value="resolved">Resolved</option></select></label><label class="field"><span>Sort by</span><select data-feedback-sort><option value="open_first">Open first</option><option value="resolved_first">Resolved first</option><option value="newest">Newest first</option><option value="oldest">Oldest first</option></select></label></div><div class="stack" data-feedback-list></div><p role="status"></p><button type="button" class="button outline" data-feedback-more hidden>Load more</button></section>':'')+
      (permissions.events?'<section class="block" data-event-tools><div data-admin-events></div></section>':'')+
      (permissions.resources?moreEditor():'')+(permissions.community?'<section class="panel admin-form" data-glimmer-tools><h2>Glimmer reports</h2><p class="muted">Review reported community content.</p><div class="form-actions">'+linkButton('Review reports','#glimmer-reports','outline')+'</div></section>':'')+
      (permissions.reading?'<section class="panel admin-form" data-home-scripture><h2>Scripture for today</h2>'+scriptureScheduleEditor({admin:true})+'</section>':'')+
      (media?
      '<section class="panel admin-form" data-collection-manager></section>'+
      '<form class="panel admin-form home-photo-editor" data-home-photo-editor><h2>Home photos</h2><fieldset disabled>'+
      '<label class="field">Display mode<select name="mode"><option value="single">Single photo</option><option value="carousel">Photo carousel</option></select></label>'+
      '<p class="muted">Choose up to ' + maxHomePhotos + ' photos. Single mode shows the first eligible photo. Tap the photo or move its horizontal guide to adjust the crop. Original files are kept up to 10 MB per photo and 30 MB per save.</p>'+
      '<p class="muted">Display hours use each viewer’s local time and repeat daily. An end time earlier than the start continues past midnight. Leave both times blank to use the photo when no scheduled photo is due.</p><ol class="stack"></ol>'+
      '<label class="field">Add photos<input name="photos" type="file" accept="image/jpeg,image/png,image/webp" multiple></label>'+
      '<div class="form-actions"><button class="button outline" type="button" data-home-asset-picker>Choose from Asset library</button><button class="button outline" type="button" data-original-photo>Add original photo</button><button class="button primary" type="submit">Save Home photos</button></div>'+
      '</fieldset><p role="status"></p></form>'+
      '<form class="panel admin-form" data-recording-form><h2>Add media</h2><p class="muted">Video supports MP4, M4V, MOV, and WebM. Audio supports MP3, M4A, AAC, WAV, FLAC, Ogg, Opus, and WebM. Upload a file or enter a direct HTTPS media URL or YouTube video link under Media and artwork URLs.</p>'+
      '<div data-media-fields>'+mediaFields({},media.items.map(m=>m.collection))+'</div><div class="form-actions"><button class="button primary" type="submit">Add media</button>'+
      iconButton('x','Cancel edit',{attributes:'data-cancel hidden'})+iconButton('x','Cancel upload',{attributes:'data-cancel-upload hidden'})+'</div><p role="status"></p></form>'+
      '<form class="panel admin-form" data-channel-import><h2>Import YouTube channel</h2><p class="muted">Imported channels are checked automatically about every six hours for new public videos and playlists.</p>'+
      '<label class="field">YouTube channel link, ID, or @handle<input name="channel" maxlength="500" required autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="https://www.youtube.com/@channel"></label>'+
      '<button class="button primary" type="submit">Import channel</button><p role="status"></p><a class="button outline" data-imported-channel hidden>Open collection</a></form>'+
      '<form class="panel admin-form" data-bulk-upload><h2>Bulk upload media</h2><p class="muted">Choose several recordings. Each file becomes a separate media item; filenames provide the initial titles.</p><label class="field">Files<input type="file" name="files" multiple accept=".mp4,.m4v,.mov,.webm,.mp3,.m4a,.aac,.wav,.flac,.ogg,.oga,.opus,.weba"></label><label class="field">YouTube videos or playlists (one per line; optionally URL | Title for videos)<textarea name="youtubeLinks" rows="4" placeholder="https://youtu.be/… or https://www.youtube.com/playlist?list=…"></textarea></label><div data-upload-queue class="stack"></div><label class="field">Series'+collectionField(media.items.map(m=>m.collection))+'</label><label class="field">Recording date (optional)<input name="recordedOn" type="date"></label><label class="field">Shared description (optional)<textarea name="description" maxlength="600" rows="2"></textarea></label>'+releaseField()+'<div class="form-actions"><button class="button primary" type="submit">Upload recordings</button><button class="button outline" type="button" data-bulk-cancel hidden>Stop uploads</button></div><p role="status" aria-live="polite"></p><button type="button" class="button outline" data-bulk-refresh hidden>Refresh media library</button></form>'+mediaLibrary(media)+'':'')+
      (news?
      '<form class="panel block admin-form" data-announcement-form><div class="section-head"><h2>Publish an announcement</h2>'+linkButton('Announcements','#announcements','text-button')+'</div>'+
      '<label class="field"><span>Announcement title</span><input name="title" maxlength="110" required></label>'+
      '<label class="field"><span>Message</span><textarea name="body" maxlength="1200" rows="4" required></textarea></label>'+
      '<div class="form-actions"><button class="button outline" type="button" data-add-announcement-link>'+icon('link')+'Add app link</button></div><label class="check-label"><input type="checkbox" name="showPopup"> Show as pop-up</label><p class="muted">Show once per account on each device when the announcement is published.</p>'+releaseField()+
      '<div class="form-actions"><button class="button primary" type="submit">Publish announcement</button>'+
      iconButton('x','Cancel edit',{attributes:'data-cancel-announcement-edit hidden'})+'</div><p role="status"></p></form>'+
      '<section class="block" data-managed-announcements><div class="section-head"><h2>Manage announcements</h2></div><div class="stack"></div></section>':'');
    if(admin)area.insertAdjacentHTML('beforeend','<section class="block" data-admin-message-inbox></section><section class="block" data-app-usage></section><section class="block" data-media-analytics></section>');
    if(permissions.media||permissions.events)area.insertAdjacentHTML('beforeend','<section class="block" data-asset-library></section>');
    // Move the existing controls rather than recreating them, so switching
    // sections preserves unsaved form values and active uploads.
    const sections=[
      ['users','People','users','Find users, review membership requests, and manage account roles.','[data-user-directory]'],
      ['more-resources','More resources','link','Manage links on the More tab.','[data-more-editor]'],
      ['events','Events','calendar','Manage events, RSVPs, and attendance.','[data-event-tools]'],
      ['announcements','Announcements','trumpet','Manage published and scheduled announcements.','[data-managed-announcements]'],
      ['announcement-editor','Write announcement','edit','Publish or schedule a new announcement.','[data-announcement-form]'],
      ['app-usage','App usage','history','Review page visits, shortcut visibility and task completion.','[data-app-usage]'],
      ['media-analytics','Media analytics','history','View playback, audience and download trends.','[data-media-analytics]'],
      ['assets','Asset library','folder','Browse uploaded photos, videos and member contributions, and curate the Gallery.','[data-asset-library]'],
      ['media','Media library','folder','Reorder and edit recordings, attach documents, or update artwork.','[data-media-library]'],
      ['collections','Collections','folder','Group and reorder series and recordings.','[data-collection-manager]'],
      ['home-photos','Home photos','profile','Manage the welcome photo or carousel.','[data-home-photo-editor]'],
      ['home-scripture','Scripture for today','book','Choose the Scripture passage shown on Home.','[data-home-scripture]'],
      ['reading-schedule','Reading schedules','book','Import Get Rooted and other preset plans.','[data-reading-schedule-import]'],
      ['media-editor','Add media','plus','Upload or edit recordings.','[data-recording-form]'],
      ['bulk-upload','Bulk upload','plus','Upload multiple recordings.','[data-bulk-upload]'],
      ['youtube-channel','Import YouTube channel','video','Create a collection from public YouTube videos and playlists.','[data-channel-import]'],
      ['reports','Glimmer reports','shield','Review reported community content.','[data-glimmer-tools]'],
      ['backups','Backups','shield','Review verified backups and recent failures.','[data-backup-status]'],
      ['admin-messages','Messages to admins','message','Read and respond to private user conversations.','[data-admin-message-inbox]'],
      ['feedback','Feedback','transcript','Read bug reports and suggestions.','[data-feedback-inbox]']
    ].map(([id,label,glyph,description,selector])=>({id,label,glyph,description,node:area.querySelector(selector)})).filter(item=>item.node);
    const shell=document.createElement('div');shell.className='admin-workspace';
    const nav=document.createElement('nav');nav.className='admin-navigation';nav.id='admin-navigation';nav.setAttribute('aria-label','Admin sections');
    const groups=groupedTools(sections);
    const orderedSections=groups.flatMap(group=>group.tools);
    const navigationGroups=new Map(),overviewGroups=new Map();
    const settings=get('admin-workspace-settings',{})??{};
    let favorites=Array.isArray(settings.favorites)?settings.favorites.filter(id=>sections.some(item=>item.id===id)):[],recent=Array.isArray(settings.recent)?settings.recent.filter(id=>sections.some(item=>item.id===id)):[];
    const persistSettings=()=>put('admin-workspace-settings',{...settings,favorites,recent});
    shell.classList.toggle('admin-compact',settings.density==='compact');
    shell.classList.toggle('admin-sidebar-collapsed',Boolean(settings.collapsed));
    const toolbar=document.createElement('header');toolbar.className='admin-workspace-toolbar';
    toolbar.innerHTML='<div class="admin-workspace-crumb"><button type="button" class="icon-button" data-admin-open-nav aria-expanded="false" aria-controls="admin-navigation" aria-label="Open admin navigation">'+icon('menu')+'</button><button type="button" class="icon-button" data-admin-collapse aria-label="Collapse admin sidebar" aria-pressed="false">'+icon('back')+'</button><span data-admin-breadcrumb>Overview</span><span class="admin-status-badge" data-admin-unsaved hidden>Unsaved changes</span></div><div class="admin-workspace-actions"><button type="button" class="icon-button" data-admin-favorite aria-label="Favorite this tool" aria-pressed="false" hidden>'+icon('bookmark')+'</button><button type="button" class="button outline" data-admin-command>'+icon('search')+'<span>Jump to tool</span><kbd>Ctrl/⌘ K</kbd></button><button type="button" class="icon-button" data-admin-help aria-label="Tool help" title="Tool help"><span aria-hidden="true">?</span></button><label class="field admin-density"><span>Density</span><select aria-label="Admin display density"><option value="comfortable">Comfortable</option><option value="compact">Compact</option></select></label></div>';
    const refreshDirty=()=>{const page=area.querySelector('.admin-workspace-page:not([hidden])');toolbar.querySelector('[data-admin-unsaved]').hidden=!page||!hasUnsavedInput(page);};
    for(const event of ['input','change','acs-form-state','click'])shell.addEventListener(event,()=>queueMicrotask(refreshDirty));
    const drawer=toolbar.querySelector('[data-admin-open-nav]'),collapse=toolbar.querySelector('[data-admin-collapse]'),density=toolbar.querySelector('select'),favorite=toolbar.querySelector('[data-admin-favorite]');
    const setDrawer=open=>{shell.classList.toggle('admin-drawer-open',open);drawer.setAttribute('aria-expanded',String(open));drawer.setAttribute('aria-label',open?'Close admin navigation':'Open admin navigation');};
    drawer.onclick=()=>setDrawer(!shell.classList.contains('admin-drawer-open'));
    shell.addEventListener('acs-admin-navigation',()=>setDrawer(true));
    collapse.setAttribute('aria-pressed',String(Boolean(settings.collapsed)));
    collapse.onclick=()=>{settings.collapsed=!settings.collapsed;shell.classList.toggle('admin-sidebar-collapsed',settings.collapsed);collapse.setAttribute('aria-pressed',String(settings.collapsed));persistSettings();};
    density.value=settings.density==='compact'?'compact':'comfortable';
    density.onchange=()=>{settings.density=density.value;shell.classList.toggle('admin-compact',density.value==='compact');persistSettings();};
    const favoritesNav=document.createElement('div');favoritesNav.className='admin-nav-shortcuts';nav.append(favoritesNav);

    const makeGroup=(host,group,kind)=>{
      const wrapper=document.createElement('section');wrapper.className='admin-'+kind+'-group';
      const label=document.createElement('h3');label.textContent=group.label;wrapper.append(label);
      const items=document.createElement('div');items.className='admin-'+kind+'-group-items';wrapper.append(items);host.append(wrapper);
      return {wrapper,items};
    };
    for(const group of groups)navigationGroups.set(group.id,makeGroup(nav,group,'nav'));

    const content=document.createElement('div');content.className='admin-workspace-content';
    // Jump to tool (Ctrl/⌘ K) is the one admin search.
    content.append(toolbar);
    const overview=document.createElement('section');overview.className='admin-overview';
    overview.innerHTML='<h2>Overview</h2><section class="panel admin-guide-invitation" data-admin-guide-invitation><h3>New to the Admin Panel?</h3><p class="muted">Take a guided tour of the tools available to your account. Nothing will be changed or published.</p><div class="form-actions"><button class="button primary" type="button" data-start-admin-guide>Start tour</button><button class="button outline" type="button" data-dismiss-admin-guide>Not now</button></div></section><label class="check-label"><input type="checkbox" name="showEditButtons">Show edit buttons throughout the app</label>'+
      '<div data-admin-dashboard></div><section class="admin-dashboard-block" data-admin-personal><h3>Favorites and recent tools</h3><div class="admin-personal-tools"></div></section><section class="admin-dashboard-block" data-admin-system-links><h3>System management</h3><div data-finance-admin-link hidden></div><div data-giving-admin-link hidden></div><div data-shop-admin-link hidden></div></section><h3 data-all-tools-heading>All tools</h3><div class="admin-overview-grid"></div><p class="muted" role="status" data-tool-search-status></p>';
    const updateSystemLinks=()=>{
      let group=navigationGroups.get('system');
      if(!group&&(permissions.finance||permissions.shop)){group=makeGroup(nav,{id:'system',label:'System'},'nav');navigationGroups.set('system',group);}
      if(!group)return;
      group.items.querySelectorAll('[data-admin-external]').forEach(link=>link.remove());
      for(const link of overview.querySelectorAll('[data-admin-system-links] div:not([hidden]) a[href]')){const clone=link.cloneNode(true);clone.className='admin-favorite-nav';clone.dataset.adminExternal='';group.items.append(clone);}
      group.wrapper.hidden=!group.items.children.length;
    };
    if(permissions.shop||permissions.finance)api('shop/availability').then(info=>{const node=overview.querySelector('[data-shop-admin-link]');if(info.enabled&&info.canManage&&node?.isConnected){node.hidden=false;node.innerHTML=linkButton('Shop management',permissions.shop?'#shop/manage':'#shop/fulfillment','outline','folder');updateSystemLinks();}}).catch(()=>{});
    if(permissions.finance)api('finance/availability').then(info=>{const node=overview.querySelector('[data-finance-admin-link]');if(node?.isConnected){node.hidden=false;node.innerHTML=linkButton('Annual budget','#finance/budget','outline','checklist')+' '+(info.enabled?linkButton('Finance dashboard','#finance','outline','history'):linkButton('Payment readiness','#finance/readiness','outline','shield')+'<p class="muted">Payment management is currently disabled.</p>');updateSystemLinks();}}).catch(()=>{});
    if(permissions.finance)api('giving').then(info=>{const node=overview.querySelector('[data-giving-admin-link]');if(info.enabled&&info.canManage&&node?.isConnected){node.hidden=false;node.innerHTML=linkButton('Giving management','#giving/manage','outline','heart');updateSystemLinks();}}).catch(()=>{});
    const editButtons=overview.querySelector('[name=showEditButtons]');
    editButtons.onchange=()=>{
      if(!put(adminEditButtonsKey,editButtons.checked)){
        editButtons.checked=get(adminEditButtonsKey,false);
        notice('This device could not save your edit button preference.');
      }
    };
    const grid=overview.querySelector('.admin-overview-grid');
    const cards=new Map();
    for(const group of groups)overviewGroups.set(group.id,makeGroup(grid,group,'tool'));
    const pages=[{id:'overview',label:'Overview',glyph:'home',node:overview},...orderedSections];
    function openTool(id,target,selector){
      showSection(id,target);
      const item=pages.find(item=>item.id===activeSection);
      if(!item)return;
      setDrawer(false);
      focusSection(item);
      if(selector){
        let changedList=false;
        const deadline=Date.now()+4500;
        const activate=()=>{if(!item.node.isConnected||activeSection!==item.id)return;
          const action=item.node.querySelector(selector);
          if(action&&!action.hidden&&!action.disabled){action.click();return;}
          if(selector==='[data-create-event]'&&action?.hidden&&!changedList){const active=item.node.querySelector('[data-event-view=active]');if(active&&active.getAttribute('aria-pressed')==='false'){changedList=true;active.click();}}
          if(Date.now()<deadline)setTimeout(activate,70);
        };activate();
      }
    }
    const dashboard=bindAdminDashboard(overview.querySelector('[data-admin-dashboard]'),sections,openTool);
    const uploadAttention=document.createElement('button');uploadAttention.type='button';uploadAttention.className='admin-metric admin-metric-attention';uploadAttention.hidden=true;
    uploadAttention.setAttribute('aria-label','Review uploads needing attention');uploadAttention.onclick=()=>openTool('bulk-upload');
    overview.querySelector('[data-admin-dashboard]').prepend(uploadAttention);
    function updateUploadAttention(){
      const failed=Number(area.querySelector('[data-bulk-upload]')?.dataset.failedUploads??0);
      uploadAttention.hidden=failed===0;
      uploadAttention.innerHTML='<span class="admin-metric-icon">'+icon('folder')+'</span><strong>'+failed+'</strong><span>Uploads needing attention on this device</span>';
    }
    shell.addEventListener('acs-admin-upload-attention',updateUploadAttention);
    const palette=createAdminPalette(pages.map(item=>({...item,description:item.description??'Management overview'})),openTool,()=>[...overview.querySelectorAll('[data-admin-system-links] div:not([hidden]) a[href]')].map(link=>({label:link.textContent.trim(),description:'System management',glyph:'shield',href:link.getAttribute('href')})));
    shell.append(palette.dialog);
    toolbar.querySelector('[data-admin-command]').onclick=palette.open;
    toolbar.querySelector('[data-admin-help]').onclick=()=>{
      const item=pages.find(item=>item.id===activeSection);
      const dialog=document.createElement('dialog');dialog.className='action-dialog';dialog.setAttribute('aria-label',(item?.label??'Admin')+' help');
      dialog.innerHTML='<div class="stack"><h2>'+esc(item?.label??'Admin')+'</h2><p>'+esc(adminGuideCopy[activeSection]??item?.description??'Use the navigation to choose a management tool.')+'</p><form method="dialog"><button type="submit" class="button primary">Got it</button></form></div>';
      dialog.addEventListener('close',()=>dialog.remove(),{once:true});document.body.append(dialog);showDialog(dialog);
    };
    shell.addEventListener('acs-admin-command',()=>palette.open());
    function renderPersonal(){
      const personal=overview.querySelector('.admin-personal-tools');
      personal.replaceChildren();favoritesNav.replaceChildren();
      for(const [label,ids] of [['Favorites',favorites],['Recently used',recent]]){
        if(!ids.length)continue;
        const group=document.createElement('div');group.className='admin-personal-group';
        const title=document.createElement('strong');title.textContent=label;group.append(title);
        const items=document.createElement('div');items.className='admin-quick-actions';group.append(items);personal.append(group);
        for(const id of ids){
          const item=sections.find(item=>item.id===id);if(!item)continue;
          const btn=document.createElement('button');btn.type='button';btn.className='button outline';btn.innerHTML=icon(item.glyph)+esc(item.label);btn.onclick=()=>openTool(id);items.append(btn);
        }
      }
      if(!personal.children.length)personal.innerHTML='<p class="muted">Use the bookmark button in a tool to favorite it. Recently used tools will appear here.</p>';
      if(favorites.length){
        const heading=document.createElement('h3');heading.textContent='Favorites';favoritesNav.append(heading);
        for(const id of favorites){const item=sections.find(item=>item.id===id);if(!item)continue;
          const btn=document.createElement('button');btn.type='button';btn.className='admin-favorite-nav';btn.title=item.label;btn.setAttribute('aria-label','Favorite: '+item.label);btn.innerHTML=icon(item.glyph)+'<span>'+esc(item.label)+'</span>';btn.onclick=()=>openTool(id);favoritesNav.append(btn);}
      }
    }
    favorite.onclick=()=>{
      if(activeSection==='overview')return;
      const id=activeSection;favorites=favorites.includes(id)?favorites.filter(value=>value!==id):[...favorites,id].slice(-12);
      persistSettings();renderPersonal();favorite.setAttribute('aria-pressed',String(favorites.includes(id)));
      favorite.setAttribute('aria-label',favorites.includes(id)?'Remove from favorites':'Favorite this tool');
    };

    const buttons=new Map();
    const loadBackups=admin?bindBackupStatus(area.querySelector('[data-backup-status]')):null;
    const loadMore=permissions.resources?bindMoreEditor(area.querySelector('[data-more-editor]'),beginWork):null;
    const loadFeedback=admin?bindFeedbackInbox(area.querySelector('[data-feedback-inbox]')):null;
    const loadUsers=permissions.community?bindUserDirectory(area.querySelector('[data-user-directory]'),roleSettings?.roleLabels??{},{admin,assignableRoles:roleSettings?.assignableRoles??[],roleDescriptions:roleSettings?.roleDescriptions??{},beginWork}):null;
    const loadUsage=admin?bindAppUsage(area.querySelector('[data-app-usage]')):null;
    const loadAnalytics=admin?bindMediaAnalytics(area.querySelector('[data-media-analytics]')):null;
    const assetsNode=area.querySelector('[data-asset-library]');
    const loadAssets=assetsNode?bindAssetLibrary(assetsNode):null;
    let editEvent,measuredSection;
    function showSection(id,target,{remember=true}={}) {
      activeSection=pages.some(item=>item.id===id)?id:'overview';
      if(activeSection!==measuredSection){trackUsage('admin-'+activeSection);measuredSection=activeSection;}
      const current=pages.find(item=>item.id===activeSection);
      toolbar.querySelector('[data-admin-breadcrumb]').textContent=activeSection==='overview'?'Overview':(groupFor(activeSection)?.[1]??'Tools')+' / '+current.label;
      favorite.hidden=activeSection==='overview';
      favorite.setAttribute('aria-pressed',String(favorites.includes(activeSection)));
      favorite.setAttribute('aria-label',favorites.includes(activeSection)?'Remove from favorites':'Favorite this tool');
      if(remember){put('admin-workspace-last',activeSection);if(activeSection!=='overview'){recent=[activeSection,...recent.filter(id=>id!==activeSection)].slice(0,6);persistSettings();renderPersonal();}}
      if(activeSection==='overview')void dashboard();

      if(activeSection==='overview')editButtons.checked=get(adminEditButtonsKey,false);
      if(activeSection==='assets')void loadAssets();
      if(activeSection==='app-usage')void loadUsage?.();
      if(activeSection==='media-analytics')void loadAnalytics();
      if(activeSection==='backups')void loadBackups();
      if(activeSection==='more-resources')void loadMore(target);
      if(activeSection==='admin-messages'){const node=area.querySelector('[data-admin-message-inbox]');if((target!==undefined&&node.dataset.thread!==(target??''))||!node.hasChildNodes()){node.dataset.thread=target??'';void renderAdminInbox(node,target);}}
      if(activeSection==='feedback')void loadFeedback(target);
      if(activeSection==='events'){
        if(!editEvent)editEvent=eventsView(area.querySelector('[data-admin-events]'),{management:true,panel:view,eventId:target});
        else if(target)void editEvent(target);
      }
      for (const item of pages) {
        item.node.hidden=item.id!==activeSection;
        if (item.id===activeSection) buttons.get(item.id).setAttribute('aria-current','true');
        else buttons.get(item.id).removeAttribute('aria-current');
      }
      if(activeSection==='users')loadUsers(target);
      for(const [id,button] of buttons)button.tabIndex=id===activeSection?0:-1;
      queueMicrotask(refreshDirty);
      updateUploadAttention();
    }
    function focusSection(item){
      // Focus a stable section container, not a control that an async load may replace.
      item.node.focus({preventScroll:true});
      item.node.scrollIntoView({block:'start',inline:'nearest'});
    }
    nav.addEventListener('focusin',event=>{
      if(!event.target.matches('.admin-nav-button'))return;
      for(const button of buttons.values())button.tabIndex=button===event.target?0:-1;
    });
    nav.addEventListener('focusout',event=>{
      if(nav.contains(event.relatedTarget))return;
      for(const [id,button] of buttons)button.tabIndex=id===activeSection?0:-1;
    });
    nav.addEventListener('keydown',event=>{
      if(event.defaultPrevented||event.isComposing||event.altKey||event.metaKey||event.ctrlKey||event.shiftKey)return;
      if(event.key.length===1&&!keyboardShortcutsEnabled())return;
      const direction=event.key==='Home'?'first':event.key==='End'?'last':itemDirection(event.key);
      if(!direction||!event.target.matches('.admin-nav-button'))return;
      const list=[...buttons.values()].filter(button=>!button.hidden);
      const index=list.indexOf(event.target);
      const next=direction==='first'?0:direction==='last'?list.length-1:
        Math.max(0,Math.min(list.length-1,index+(['right','down'].includes(direction)?1:-1)));
      event.preventDefault();
      list[next].focus({preventScroll:true});
      list[next].scrollIntoView({block:'nearest',inline:'nearest'});
    });
    for (const item of pages) {
      item.node.classList.add('admin-workspace-page');
      item.node.id='admin-section-'+item.id;
      item.node.tabIndex=-1;
      item.node.setAttribute('aria-label',item.label);
      const button=document.createElement('button');button.type='button';button.className='admin-nav-button';
      button.innerHTML=icon(item.glyph)+'<span>'+esc(item.label)+'</span>';
      button.setAttribute('aria-label',item.label);button.title=item.label;
      button.setAttribute('aria-controls',item.node.id);buttons.set(item.id,button);
      button.addEventListener('click',event=>{showSection(item.id);setDrawer(false);focusSection(item);});
      if(item.id==='overview')nav.prepend(button);else navigationGroups.get(groupFor(item.id)[0]).items.append(button);content.append(item.node);
      if (item.id!=='overview') {
        const card=document.createElement('button');card.type='button';card.className='admin-overview-card';
        card.innerHTML=icon(item.glyph)+'<span><strong>'+esc(item.label)+'</strong><small>'+esc(item.description)+'</small></span>'+icon('next');
        card.addEventListener('click',()=>openTool(item.id));
        cards.set(item.id,card);overviewGroups.get(groupFor(item.id)[0]).items.append(card);
      }
    }
    for (const [listId,editorId,label] of [['media','media-editor','Add media'],['media','youtube-channel','Import YouTube channel'],['announcements','announcement-editor','Write announcement']]) {
      const list=sections.find(item=>item.id===listId)?.node;
      if (!list) continue;
      const action=document.createElement('button');action.type='button';action.className='button outline';action.textContent=label;
      action.addEventListener('click',()=>openTool(editorId));list.querySelector('.section-head')?.append(action);
    }
    shell.prepend(nav,content);area.replaceChildren(shell);
    renderPersonal();
    showSection(activeSection,null,{remember:false});
    if (permissions.reading) bindReadingSchedule(area.querySelector('[data-reading-schedule-import]'));
    const selectAnnouncement=news&&bindAnnouncements(area,news.announcements,showSection);
    let mediaEditors,selectCollection,scripture;
    if (media) {
      mediaEditors=bindMedia(media,showSection);
      selectCollection=bindMediaCollections(area.querySelector('[data-collection-manager]'),media,onChange,area.querySelector('[data-library-membership]'),mediaEditors.collectionEntries);
      homePhotos=bindHomePhotos(area.querySelector('[data-home-photo-editor]'));
    }
    if (permissions.reading) scripture=bindScriptureSchedule(area.querySelector('[data-home-scripture]'),{admin:true});
    const invitation=overview.querySelector('[data-admin-guide-invitation]');
    function dismissGuide(){
      put(adminGuideSeenKey,true);
      invitation.hidden=true;
    }
    invitation.hidden=Boolean(get(adminGuideSeenKey,false));
    invitation.querySelector('[data-dismiss-admin-guide]').onclick=dismissGuide;
    guide.hidden=false;
    function startAdminGuide(){
      if(activeWork||hasUnsavedInput(area)){
        notice('Finish or cancel your current edits before starting the Admin guide.');
        return;
      }
      const originalSection=activeSection,originalNavScroll=nav.scrollLeft,originalNavTop=nav.scrollTop;
      const steps=[
        {id:'overview',title:'Welcome to the Admin Panel',glyph:'shield',copy:adminGuideCopy.overview},
        {id:'overview',target:'search',title:'Find admin tools',glyph:'search',copy:adminGuideCopy.search},
        ...sections.map(({id,label,glyph})=>({
          id,title:label,glyph,
          copy:id==='users'&&admin?adminGuideCopy.users+' Administrators can also assign management roles, view their permissions and review management history.':adminGuideCopy[id]
        }))
      ];
      let endWork;
      document.dispatchEvent(new CustomEvent('acs-admin-tour',{detail:{
        opener:guide,steps,
        async present(step){
          if(!area.isConnected||view.hidden)return null;
          endWork??=beginWork();
          shell.classList.add('admin-tour-active');
          dismissGuide();
          setDrawer(true);
          showSection(step.id,null,{remember:false});
          const target=step.target==='search'?toolbar.querySelector('[data-admin-command]'):buttons.get(step.id);
          await new Promise(resolve=>requestAnimationFrame(resolve));
          if(!target?.isConnected||view.hidden)return null;
          if(step.target!=='search'&&matchMedia('(min-width:901px)').matches){
            target.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
            shell.scrollIntoView({block:'start',inline:'nearest',behavior:'instant'});
          }else target.scrollIntoView({block:'start',inline:'nearest',behavior:'instant'});
          return target;
        },
        onFinish(restore){
          endWork?.();
          shell.classList.remove('admin-tour-active');
          if(restore&&area.isConnected&&!view.hidden){
            setDrawer(false);
            showSection(originalSection,null,{remember:false});
            nav.scrollLeft=originalNavScroll;
            nav.scrollTop=originalNavTop;
          }
        }
      }}));
    }
    guide.onclick=startAdminGuide;
    invitation.querySelector('[data-start-admin-guide]').onclick=startAdminGuide;
    openTarget=(revisit=false)=>{
      const [kind,id,index]=view.dataset.adminTarget?.split('/')??[];
      if (admin) {
        if (kind==='app-usage'||kind==='media-analytics')showSection(kind);
        if (kind==='feedback') showSection(kind,id);
        if (kind==='messages') showSection('admin-messages',id??'');
      }
      if (permissions.resources&&kind==='more-resources') showSection(kind,id?{revision:id,index}:null);
      if (permissions.community&&kind==='membership') showSection('users',{id,pending:true});
      if (permissions.community&&(kind==='users'||kind==='roles')) showSection('users',{id,administrators:kind==='roles'&&!id});
      if (kind==='events'&&permissions.events) showSection('events',id);
      if (kind==='recordings'&&media&&id) void mediaEditors.selectRecording(id,revisit);
      if (kind==='announcements'&&news) selectAnnouncement(id);
      if (kind==='home-scripture'&&permissions.reading){showSection(kind);void scripture.openToday();}
      if (kind==='home-photos'&&media){
        showSection(kind);
        if(id)void homePhotos.focusPhoto(id);
      }
      if (kind==='series') mediaEditors?.selectSeries(id);
      if (kind==='collections'&&media){showSection('collections');void selectCollection(id);}
    };
    openTarget();
  }
  function bindMedia(media,showSection) {
    const {items,collectionArtwork=[],collectionSort=[]}=media;
    bindCollectionFields(area);
    const channelForm=area.querySelector('[data-channel-import]');
    const channelStatus=channelForm.querySelector('[role=status]'),channelLink=channelForm.querySelector('[data-imported-channel]');
    const channelChanges=protectInput(channelForm);
    function showChannelResult(){
      const {id,title,alreadyImported,series,standalone,recordings,skipped}=channelResult;
      channelLink.href='#collections/'+id;
      channelLink.hidden=false;
      channelStatus.textContent=alreadyImported?'“'+title+'” is already in Media.':
        'Imported “'+title+'” with '+recordings+' '+(recordings===1?'recording':'recordings')+', '+series+' playlist series, and '+standalone+' standalone '+(standalone===1?'video.':'videos.')+
        (skipped?' Skipped '+skipped+' unavailable '+(skipped===1?'video.':'videos.'):'');
    }
    if(channelResult)showChannelResult();
    bindForm(channelForm,async data=>{
      const url=data.get('channel').trim();
      if(!youtubeChannelLookup(url))throw new Error('Enter a YouTube channel link, channel ID, or @handle.');
      const endWork=beginWork();
      channelResult=null;
      channelLink.hidden=true;
      channelStatus.textContent='Reading the channel and its playlists…';
      try {
        channelResult=await requestJSON('/api/admin/youtube-channel',{...jsonRequest('POST',{url}),cache:'no-store'},300000);
        channelForm.reset();
        channelChanges.saved();
        showChannelResult();
        await onChange();
      } finally {endWork();}
      await open();
    },{lockFields:true});
    const batch=area.querySelector('[data-bulk-upload]');
    const picker=batch.elements.files,queue=batch.querySelector('[data-upload-queue]');
    const batchSubmit=batch.querySelector('[type=submit]'),batchCancel=batch.querySelector('[data-bulk-cancel]'),batchStatus=batch.querySelector('[role=status]'),batchRefresh=batch.querySelector('[data-bulk-refresh]');
    let jobs=[],busy=false,controller;
    const batchChanges=protectInput(batch);
    const savedYoutube=new Set();
    function kindOf(file){const ext=file.name.split('.').pop().toLowerCase();return ['mp4','m4v','mov'].includes(ext)||ext==='webm'&&!file.type.startsWith('audio/')?'video':['mp3','m4a','aac','wav','flac','ogg','oga','opus','weba','webm'].includes(ext)?'audio':'';}
    picker.addEventListener('change',()=>{
      if(busy)return;
      batchSubmit.disabled=false;batchRefresh.hidden=true;
      jobs=[...picker.files].map(file=>({file,kind:kindOf(file),title:file.name.replace(/\.[^.]+$/,'').slice(0,110),done:false}));
      queue.replaceChildren();
      for(const job of jobs){
        const label=document.createElement('label');label.className='field';
        const name=document.createElement('span');name.textContent=job.file.name+' · '+(job.file.size/1048576).toFixed(1)+' MB';
        const input=document.createElement('input');input.value=job.title;input.maxLength=110;input.required=true;input.setAttribute('aria-label','Title for '+job.file.name);input.oninput=()=>{job.title=input.value;};
        const progress=document.createElement('small');progress.className='muted';progress.textContent=job.kind?'Ready':'Unsupported format';job.status=progress;job.input=input;
        label.append(name,input,progress);queue.append(label);
      }
      batchStatus.textContent=jobs.length?jobs.length+' files selected.':'';
    });
    batchCancel.onclick=()=>controller?.abort();
    batchRefresh.onclick=async()=>{await onChange();await open();};
    batch.addEventListener('submit',async event=>{
      event.preventDefault();if(busy)return;
      const urls=batch.elements.youtubeLinks.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(line=>{const [url,...title]=line.split('|');return {url:url.trim(),title:title.join('|').trim().slice(0,110)};});
      if(urls.some(({url})=>youtubeChannelLookup(url))){batchStatus.textContent='Use Import YouTube channel to add a channel.';return;}
      if(urls.some(({url})=>!youtubeId(url)&&!youtubePlaylistId(url))){batchStatus.textContent='Enter valid YouTube video or playlist links, one per line.';return;}
      const existing=new Set(jobs.filter(job=>job.youtube).map(job=>job.youtube));
      for(const {url,title} of urls){const playlist=youtubePlaylistId(url),id=playlist?'playlist:'+playlist:youtubeId(url);if(existing.has(id)||savedYoutube.has(id))continue;existing.add(id);
        const job={youtube:id,url,playlist:playlist?url:null,kind:'video',title:playlist?'YouTube playlist (series title will be retrieved)':title||'YouTube video '+id,done:false};
        const label=document.createElement('label');label.className='field';const input=document.createElement('input');input.value=job.title;input.maxLength=110;input.setAttribute('aria-label','Title for YouTube video '+id);input.oninput=()=>{job.title=input.value;};const progress=document.createElement('small');progress.textContent='Ready';job.status=progress;job.input=input;label.append(input,progress);queue.append(label);jobs.push(job);
      }
      const remaining=jobs.filter(job=>!job.done);
      if(!remaining.length){batchStatus.textContent='Choose additional files to upload.';return;}
      if(remaining.some(job=>!job.kind||(!job.youtube&&!job.file?.size)||!job.title.trim())){batchStatus.textContent='All files must have a supported format, nonempty content and a title.';return;}
      const data=new FormData(batch);let release;
      try{release=releaseInput(data);}catch(error){batchStatus.textContent=error.message;return;}
      const shared={collection:data.get('collection'),recordedOn:data.get('recordedOn')||null,description:data.get('description'),...release};
      const endWork=beginWork();
      busy=true;controller=new AbortController();batchCancel.hidden=false;batchRefresh.hidden=true;
      const controls=[...batch.querySelectorAll('input,textarea,select,[type=submit]')];controls.forEach(control=>control.disabled=true);
      const observer=new MutationObserver(()=>{if(!batch.isConnected)controller.abort();});observer.observe(view.parentNode??document.body,{childList:true,subtree:true});
      let failed=0;
      try{
        for(const [index,job] of remaining.entries()){
          if(controller.signal.aborted)break;
          const staged=[];let saved=false,uploaded=0;
          batchStatus.textContent='Uploading '+(index+1)+' of '+remaining.length+'…';
          try{
            if(job.playlist){
              job.status.textContent='Reading playlist…';
              const info=await requestJSON('/api/admin/youtube-playlist?url='+encodeURIComponent(job.playlist),{cache:'no-store',signal:controller.signal},300000);
              const existingIds=new Set(info.existing);let count=0;
              for(const video of info.videos){
                controller.signal.throwIfAborted();
                const key=info.title+'\n'+video.id;
                if(!existingIds.has(video.id)&&!savedYoutube.has(key)){
                  await requestJSON('/api/admin/media',{...jsonRequest('POST',{...shared,collection:info.title,title:video.title,video:video.url??'https://www.youtube.com/watch?v='+video.id,youtubeFormatChecked:Boolean(video.url)}),cache:'no-store'},300000);
                  savedYoutube.add(key);
                }
                job.status.textContent=++count+' / '+info.videos.length+' videos saved';
              }
              if(!info.videos.length)throw new Error('No accessible videos in this playlist.');
              job.input.value=info.title;job.title=info.title;job.done=true;saved=true;savedYoutube.add(job.youtube);
              job.status.textContent='Saved '+count+' videos in '+info.title+(info.skipped?' · '+info.skipped+' unavailable skipped':'');continue;
            }
            if(job.youtube){
              await requestJSON('/api/admin/media',{...jsonRequest('POST',{...shared,title:job.title.trim(),video:job.url}),cache:'no-store'},300000);
              savedYoutube.add(job.youtube);saved=true;job.done=true;job.status.textContent='Saved';continue;
            }
            const upload=await uploadRecording(job.kind,job.file,bytes=>{uploaded+=bytes;job.status.textContent=Math.floor(uploaded/job.file.size*100)+'% uploaded';},controller.signal,staged);
            if(controller.signal.aborted)throw new Error('Upload stopped.');
            const body={...shared,title:job.title.trim(),uploads:{[job.kind]:upload}};
            if(job.kind==='video'){const art=await captureRecordingThumbnail(job.file).catch(()=>null);if(art)body.art=art;}
            if(controller.signal.aborted)throw new Error('Upload stopped.');
            job.status.textContent='Saving…';
            await requestJSON('/api/admin/media',{...jsonRequest('POST',body),cache:'no-store'},300000);
            saved=true;job.done=true;job.status.textContent='Saved';
          }catch(error){failed++;job.status.textContent=error.message||'Upload failed.';}
          finally{if(!saved)await Promise.allSettled(staged.map(key=>api('admin/media-uploads/'+key,{method:'DELETE'})));}
        }
      }finally{
        observer.disconnect();busy=false;batchCancel.hidden=true;controls.forEach(control=>control.disabled=false);jobs.filter(job=>job.done).forEach(job=>job.input.disabled=true);
        const completed=jobs.filter(job=>job.done).length;
        batch.dataset.failedUploads=String(controller.signal.aborted?jobs.length-completed:failed);
        batch.dispatchEvent(new Event('acs-admin-upload-attention',{bubbles:true}));
        if(completed===jobs.length)batchChanges.saved();
        batchStatus.textContent=completed+' of '+jobs.length+' saved.'+(controller.signal.aborted?' Stopped.':failed?' Some files failed; retry remaining files.':'');
        batchSubmit.disabled=completed===jobs.length&&!batch.elements.youtubeLinks.value.trim();batchRefresh.hidden=completed===0;
        endWork();
        if(view.hidden)notice('Bulk upload: '+batchStatus.textContent);
        if(completed)await onChange();
        if(completed===jobs.length){
          if(!view.hidden)notice(batchStatus.textContent);
          await open();
        }
      }
    });

    const form=area.querySelector('[data-recording-form]');
    const fields=form.querySelector('[data-media-fields]');
    const title=form.querySelector('h2');
    const submit=form.querySelector('[type=submit]');
    const cancel=form.querySelector('[data-cancel]');
    let editing='';
    const changes=protectInput(form);
    const mediaDraft=bindAdminDraft(form,'recording',['title','collection','newCollection','recordedOn','releaseAt','description','duration','reel'],{active:()=>!editing,onRestore:()=>{const choice=form.querySelector('[data-collection-choice]'),value=form.elements.collection.value;const option=[...choice.options].find(option=>option.value===value&&!option.hasAttribute('data-new-series'));if(option){choice.value=value;form.elements.collection.hidden=true;}else{choice.selectedIndex=choice.options.length-1;form.elements.collection.hidden=false;}updateMediaButton();}});
    addEditorPreview(form,{title:'Recording preview',fields:[['title','Title'],['collection','Series'],['recordedOn','Recording date'],['description','Description'],['releaseAt','Scheduled release'],['reel','Show in Glimmers']]});
    decorateAdminEditor(form,changes);
    function updateMediaButton() {
      submit.textContent=editing?'Save changes':form.elements.releaseAt?.value?'Schedule media':'Add media';
    }
    fields.addEventListener('input',event=>{
      if (event.target.name==='releaseAt') updateMediaButton();
    });
    async function select(m) {
      if (submit.disabled||!await changes.discard()) return;
      if(!editing&&changes.dirty())mediaDraft.clear();
      editing=m?.id??'';
      title.textContent=editing?'Edit media':'Add media';
      cancel.hidden=false;
      fields.innerHTML=mediaFields(m,items.map(item=>item.collection));
      bindCollectionFields(fields);
      updateMediaButton();
      changes.saved();
      mediaDraft.reset();
      showSection('media-editor');
      fields.querySelector('[name=title]').focus();
    }
    cancel.hidden=false;cancel.addEventListener('click',async()=>{if(submit.disabled||!await changes.discard())return;if(!editing)mediaDraft.clear();editing='';fields.innerHTML=mediaFields({},items.map(item=>item.collection));bindCollectionFields(fields);title.textContent='Add media';updateMediaButton();changes.saved();mediaDraft.reset();showSection('media');});
    const cancelUpload=form.querySelector('[data-cancel-upload]');
    bindForm(form,async data=>{
      const endWork=beginWork();
      try {
        const files=new Map();
        for (const kind of ['video','audio']) {
          const file=data.get(kind+'File');
          if (file.size) files.set(kind,file);
          data.delete(kind+'File');
        }
        const method=editing?'PUT':'POST';
        const path='admin/media'+(editing?'/'+editing:'');
        const body={...Object.fromEntries(data),...releaseInput(data),reel:data.has('reel')};
        if(body.collection==='')body.collection=null;
        const videoFile=files.get('video');
        if(videoFile||(body.video&&!youtubeId(body.video)&&(!editing||items.find(m=>m.id===editing)?.video!==body.video))){
          const thumb=await captureRecordingThumbnail(videoFile||body.video).catch(()=>null);
          if(thumb)body.art=thumb;
        }
        let result;
        if (files.size) {
          const status=form.querySelector('[role=status]');
          const controller=new AbortController();
          const staged=[];
          const total=[...files.values()].reduce((size,file)=>size+file.size,0);
          let uploaded=0,published=false;
          const observer=new MutationObserver(()=>{if (!form.isConnected) controller.abort();});
          observer.observe(view.parentNode??document.body,{childList:true,subtree:true});
          status.textContent='Uploading recording…';
          cancelUpload.hidden=false;
          cancelUpload.onclick=()=>controller.abort();
          try {
            body.uploads={};
            for (const [kind,file] of files) {
              body.uploads[kind]=await uploadRecording(kind,file,bytes=>{
                uploaded+=bytes;
                status.textContent='Uploading recording… '+Math.floor(uploaded/total*100)+'%';
              },controller.signal,staged);
            }
            cancelUpload.hidden=true;
            status.textContent='Saving recording…';
            result=await requestJSON('/api/'+path,{...jsonRequest(method,body),cache:'no-store'},300000);
            published=true;
          } catch(error) {
            if (controller.signal.aborted) throw new Error('Upload canceled.');
            throw error;
          } finally {
            observer.disconnect();
            cancelUpload.hidden=true;
            if (!published) await Promise.allSettled(staged.map(key=>api('admin/media-uploads/'+key,{method:'DELETE'})));
          }
        } else result=await api(path,jsonRequest(method,body));
        const message=result.scheduled?'Media release scheduled.':editing?'Media updated.':'Media added.';
        if (!editing) {mediaDraft.clear();form.reset();mediaDraft.reset();}
        else for (const kind of files.keys()) form.elements[kind+'File'].value='';
        changes.saved();
        updateMediaButton();
        form.querySelector('[role=status]').textContent=message;
        notice(message);
        await onChange();
        await open();
      } finally {endWork();}
    });
    const library=area.querySelector('[data-media-library]');
    restoreAdminFilters(library,'media',['[data-collection-filter]']);
    const filter=library.querySelector('[data-collection-filter]'),sort=library.querySelector('[data-collection-sort]'),manualHelp=library.querySelector('[data-manual-sort-help]'),list=library.querySelector('[data-media-list]');
    const formats=library.querySelector('[data-refresh-formats]');
    formats.onclick=async()=>{
      const status=library.querySelector('[data-format-status]');
      const endWork=beginWork();
      formats.disabled=true;
      let next='',changed=0;
      try{
        do{
          status.textContent='Checking YouTube recordings…';
          const result=await api('admin/youtube-formats?after='+encodeURIComponent(next),{method:'POST'});
          for(const update of result.changed){
            const item=items.find(item=>item.id===update.id);
            if(item)item.video=update.video;
          }
          changed+=result.changed.length;
          next=result.next;
        }while(next&&library.isConnected);
        status.textContent=changed+' recordings moved to YouTube Shorts.';
        if(changed)await onChange();
      }catch(error){status.textContent=error.message;}
      finally{formats.disabled=false;endWork();}
    };
    const reorder=library.querySelector('[data-reorder-series]');
    const sortModes=new Map(collectionSort.map(entry=>[entry.collection,entry.mode]));
    let sortMode='newest',sortBusy=false;
    const cover=library.querySelector('[data-cover-form]'),bulk=library.querySelector('[data-bulk-form]');
    const all=library.querySelector('[data-select-all]'),count=library.querySelector('[data-selection-count]');
    const search=library.querySelector('[data-library-search]'),more=library.querySelector('[data-library-more]');
    const source=library.querySelector('[data-library-membership] [name=source]');
    const bulkActions=document.createElement('div');bulkActions.className='form-actions admin-bulk-actions';bulkActions.hidden=true;
    bulkActions.innerHTML='<button type="button" class="button outline" data-bulk-collections>Add selected to collections</button><button type="button" class="button outline" data-open-bulk>Edit selected</button><button type="button" class="button outline" data-clear-selection>Clear selection</button>';
    list.before(bulkActions);
    bulkActions.querySelector('[data-bulk-collections]').onclick=()=>{source.value='recordings';source.closest('details').open=true;source.scrollIntoView({block:'center'});source.focus({preventScroll:true});};
    bulkActions.querySelector('[data-open-bulk]').onclick=()=>{bulk.elements.whole.checked=false;bulk.closest('details').open=true;bulk.scrollIntoView({block:'start'});bulk.querySelector('input:not(:disabled)')?.focus({preventScroll:true});};
    bulkActions.querySelector('[data-clear-selection]').onclick=()=>{chosen.clear();for(const input of list.querySelectorAll('[data-media-select]'))input.checked=false;updateCount();};

    const seriesMatches=library.querySelector('[data-matching-series]');
    const seriesNames=[...filter.options].map(option=>option.value).filter(Boolean);
    const chosen=new Set();
    const selected=()=>[...chosen];
    let rowLimit=50;
    addFieldClear(search);
    const visible=()=>items.filter(m=>!filter.value||m.collection===filter.value);
    const searchTerms=()=>search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    function orderedVisible(terms=searchTerms()){
      return sortMedia(visible().filter(item=>{
        const text=(item.title+' '+item.collection).toLowerCase();
        return terms.every(term=>text.includes(term));
      }),sortMode);
    }
    function updateCount(){
      const shown=[...list.querySelectorAll('[data-media-select]')],checked=shown.filter(input=>input.checked).length;
      bulkActions.hidden=!chosen.size;
      count.textContent=chosen.size+' selected · '+shown.length+' of '+orderedVisible().length+' shown';
      all.checked=shown.length>0&&checked===shown.length;
      all.indeterminate=checked>0&&checked<shown.length;
    }
    function renderRows(focusId,direction){
      const draft=list.querySelector('[data-transcript-editor]');
      const terms=searchTerms();
      const ordered=orderedVisible(terms);
      const matches=terms.length&&!filter.value?seriesNames.filter(name=>terms.every(term=>name.toLowerCase().includes(term))):[];
      seriesMatches.innerHTML=matches.slice(0,rowLimit).map(name=>'<button class="button outline" type="button" data-choose-series="'+esc(name)+'">Select series · '+esc(name)+'</button>').join('');
      const manual=Boolean(filter.value)&&sortMode==='manual'&&!search.value.trim();
      list.innerHTML=ordered.slice(0,rowLimit).map((item,index)=>mediaItem(item,manual,index,ordered.length)).join('')||
        empty(items.length?'No recordings match this search or series.':'The media library is empty.');
      more.hidden=ordered.length<=rowLimit;
      manualHelp.hidden=!manual;
      for (const input of list.querySelectorAll('[data-media-select]')) input.checked=chosen.has(input.value);
      if(draft){
        const row=[...list.querySelectorAll('[data-transcript]')].find(button=>button.dataset.transcript===draft.dataset.transcriptEditor)?.closest('article');
        (row??list.lastElementChild)?.after(draft);
        if(!draft.isConnected)list.append(draft);
      }
      updateCount();bindRows();
      if(focusId){
        const button=list.querySelector('[data-move-'+direction+'="'+focusId+'"]:not(:disabled)')??
          list.querySelector('[data-move-'+(direction==='up'?'down':'up')+'="'+focusId+'"]:not(:disabled)');
        button?.focus();
      }
    }
    function renderLibrary(){
      sortMode=filter.value?(sortModes.get(filter.value)||'newest'):'newest';
      sort.disabled=!filter.value;sort.value=sortMode;manualHelp.hidden=!filter.value||sortMode!=='manual';
      reorder.hidden=!filter.value||sortMode==='manual';
      source.options[1].disabled=!filter.value;
      source.options[1].textContent=filter.value?'Entire series · '+filter.value:'Entire series';
      if(!filter.value)source.value='recordings';
      cover.hidden=!filter.value;bulk.elements.whole.disabled=!filter.value;bulk.elements.whole.checked=false;
      cover.reset();cover.querySelector('[role=status]').textContent='';
      const custom=collectionArtwork.find(c=>c.collection===filter.value)?.art;
      const image=custom||visible()[0]?.art||'assets/acs-intro.jpg';
      cover.querySelector('[data-cover-preview]').innerHTML='<img alt="Series picture" src="'+esc(image)+'" class="collection-cover-preview">'+(custom?'':'<p class="muted">Using default recording artwork.</p>');
      renderRows();
    }
    library.querySelector('[data-generate-thumbnails]').onclick=async event=>{
      const button=event.currentTarget,status=library.querySelector('[data-thumbnail-status]');
      const targets=orderedVisible().filter(m=>m.video&&!m.art?.startsWith('data:image/jpeg;base64,'));
      const endWork=beginWork();
      button.disabled=true;let done=0,failed=0;
      try{for(const item of targets){if(!button.isConnected)break;status.textContent=`Generating ${done+failed+1} of ${targets.length}…`;try{const art=await captureRecordingThumbnail(item.video);if(!art)throw Error('Frame unavailable');await api('admin/media-thumbnail/'+item.id,jsonRequest('PUT',{video:item.video,art}));item.art=art;done++;}catch{failed++;}}status.textContent=`${done} generated; ${failed} unavailable.`;if(done){await onChange();renderLibrary();}}
      finally{button.disabled=false;endWork();}
    };
    function changeSeries(){
      chosen.clear();rowLimit=50;
      renderLibrary();
    }
    seriesMatches.onclick=event=>{
      const button=event.target.closest('[data-choose-series]');
      if(!button||sortBusy)return;
      filter.value=button.dataset.chooseSeries;
      search.value='';
      search.dispatchEvent(new Event('input'));
      changeSeries();
      source.value='series';
      source.closest('details').open=true;
      source.focus();
    };
    filter.addEventListener('change',changeSeries);
    search.addEventListener('input',()=>{rowLimit=50;renderRows();});
    bindSearchEnter(search,()=>{
      const first=list.querySelector('[data-media-select]');
      return seriesMatches.querySelector('[data-choose-series]')??first;
    });
    more.onclick=()=>{
      const firstNew=rowLimit;rowLimit+=50;renderRows();
      list.querySelectorAll('[data-media-select]')[firstNew]?.focus();
    };
    async function saveOrder(mode,items,focusId,direction){
      const collection=filter.value;if(!collection||sortBusy)return;
      sortBusy=filter.disabled=sort.disabled=true;
      reorder.disabled=true;
      list.querySelectorAll('[data-move-up],[data-move-down]').forEach(button=>button.disabled=true);
      try{
        await api('admin/media-collections',jsonRequest('PUT',{collection,sortMode:mode,...(items?{order:items.map(item=>item.id)}:{})}));
        items?.forEach((item,i)=>item.sortOrder=i+1);
        sortModes.set(collection,mode);sortMode=mode;
        notice('Series order updated.');
        await onChange();
      }catch(error){notice(error.message);}
      finally{
        sortBusy=filter.disabled=sort.disabled=false;
        reorder.disabled=false;
        reorder.hidden=sortMode==='manual';
        sort.value=sortMode;manualHelp.hidden=sortMode!=='manual';
        renderRows(focusId,direction);
      }
    }
    sort.addEventListener('change',()=>saveOrder(sort.value));
    reorder.addEventListener('click',async()=>{
      if(search.value){search.value='';search.dispatchEvent(new Event('input'));}
      await saveOrder('manual');
      if(!view.hidden&&activeSection==='media'&&reorder.hidden){
        (list.querySelector('[data-move-up]:not(:disabled),[data-move-down]:not(:disabled)')??sort).focus();
      }
    });
    async function moveItem(id,direction){
      const collection=filter.value;if(!collection||sortMode!=='manual')return;
      const ordered=orderedVisible(),index=ordered.findIndex(item=>item.id===id),next=index+direction;
      if(index<0||next<0||next>=ordered.length)return;
      if(next>=rowLimit)rowLimit+=50;
      [ordered[index],ordered[next]]=[ordered[next],ordered[index]];
      await saveOrder('manual',ordered,id,direction<0?'up':'down');
    }
    function selectInput(input){
      source.value='recordings';
      if(input.checked)chosen.add(input.value);
      else chosen.delete(input.value);
    }
    list.addEventListener('change',event=>{
      if(event.target.matches('[data-media-select]')){selectInput(event.target);updateCount();}
    });
    all.addEventListener('change',()=>{
      list.querySelectorAll('[data-media-select]').forEach(input=>{input.checked=all.checked;selectInput(input);});
      updateCount();
    });
    bindForm(cover,async data=>{
      const collection=filter.value,file=data.get('picture'),art=String(data.get('art')||'').trim();
      if (!collection) throw new Error('Choose a series.');
      if (file.size&&art) throw new Error('Choose a file or a URL, not both.');
      const body=file.size?{collection,image:await thumbnailData(file)}:{collection,art};
      if(file.size)await retainManagementOriginal(file,'artwork',collection);
      await api('admin/media-collections',jsonRequest('PUT',body));notice('Series picture saved.');await onChange();await open();
    });
    cover.querySelector('[data-clear-cover]').addEventListener('click',async event=>{
      const button=event.currentTarget,collection=filter.value;
      if (!collection||!await confirmAction('Restore default artwork for '+collection+'?')) return;
      button.disabled=true;
      try {await api('admin/media-collections',jsonRequest('PUT',{collection,clear:true}));notice('Series picture reset.');await onChange();await open();}
      catch(error){cover.querySelector('[role=status]').textContent=error.message;}finally{button.disabled=false;}
    });
    bindForm(bulk,async data=>{
      const collection=filter.value,whole=data.has('whole'),ids=selected(),changes={};
      for (const key of ['collection','description','recordedOn','art','reel']) if(data.has('apply_'+key)) changes[key]=key==='reel'?data.get(key)==='true':data.get(key);
      if (!Object.keys(changes).length) throw new Error('Choose at least one field to change.');
      if (!whole&&!ids.length) throw new Error('Select recordings first.');
      if (whole&&!collection) throw new Error('Choose a series first.');
      if (!await confirmAction('Apply these changes to '+(whole?'every recording in '+collection:ids.length+' selected recordings')+'?')) return;
      const result=await api('admin/media-bulk',jsonRequest('PUT',{...(collection?{collection}:{}),...(whole?{}:{ids}),changes}));
      notice(result.count+' recordings updated.');await onChange();await open();
    });
    function bindRows(){
    list.querySelectorAll('[data-move-up]').forEach(button=>button.addEventListener('click',()=>moveItem(button.dataset.moveUp,-1)));
    list.querySelectorAll('[data-move-down]').forEach(button=>button.addEventListener('click',()=>moveItem(button.dataset.moveDown,1)));
    list.querySelectorAll('[data-edit]').forEach(button=>button.addEventListener('click',()=>select(items.find(m=>m.id===button.dataset.edit))));
    list.querySelectorAll('[data-documents]').forEach(button=>button.onclick=()=>{
      const id=button.dataset.documents;
      const item=items.find(m=>m.id===id);
      const dialog=document.createElement('dialog');
      dialog.className='action-dialog';
      dialog.setAttribute('aria-label','Recording documents');
      dialog.innerHTML='<h2>Documents</h2><p>'+esc(item.title)+'</p><div class="stack" data-documents-list></div>'+
        '<form class="stack"><label class="field">Attach PDF (up to 10 MB)<input name="file" type="file" accept=".pdf,application/pdf" required></label>'+
        '<button class="button primary" type="submit">Upload PDF</button><p role="status"></p></form>'+
        '<button class="button outline" type="button" data-close>Done</button>';
      const form=dialog.querySelector('form'),status=form.querySelector('[role=status]');
      const target=dialog.querySelector('[data-documents-list]');
      const guard=protectInput(form);
      const path='media-documents/'+id;
      let busy=false;
      async function refresh(){
        const {items:documents}=await api(path);
        target.innerHTML=documents.map(doc=>'<div class="form-actions"><a target="_blank" rel="noopener" href="/api/'+path+'/'+esc(doc.id)+'">'+esc(doc.name)+'</a>'+
          iconButton('trash','Remove '+doc.name,{danger:true,attributes:'data-delete-document="'+esc(doc.id)+'"'})+'</div>').join('')||'<p class="muted">No documents attached.</p>';
        target.querySelectorAll('[data-delete-document]').forEach(remove=>remove.onclick=async()=>{
          if(busy||!await confirmAction('Remove this document?',{label:'Remove document',danger:true}))return;
          busy=true;remove.disabled=true;
          try{await api(path+'/'+remove.dataset.deleteDocument,{method:'DELETE'});await refresh();}
          catch(error){status.textContent=error.message;}finally{busy=false;remove.disabled=false;}
        });
      }
      async function close(){if(!busy&&await guard.discard())dialog.close();}
      dialog.querySelector('[data-close]').onclick=close;
      dialog.addEventListener('cancel',event=>{event.preventDefault();void close();});
      dialog.addEventListener('close',()=>{dialog.remove();if(button.isConnected)button.focus({preventScroll:true});},{once:true});
      bindForm(form,async data=>{
        if(busy)return;
        busy=true;
        try{
          status.textContent='Uploading PDF…';
          await requestJSON('/api/'+path,{method:'POST',body:data,cache:'no-store'},120000);
          form.reset();guard.saved();status.textContent='PDF attached.';
          await refresh();
        }finally{busy=false;}
      },{lockFields:true});
      document.body.append(dialog);showDialog(dialog);
      refresh().catch(error=>status.textContent=error.message);
    });
    list.querySelectorAll('[data-transcript]').forEach(button=>button.addEventListener('click',async()=>{
      const id=button.dataset.transcript;
      const previous=area.querySelector('[data-transcript-editor]');
      if (previous?.dataset.transcriptEditor===id) {previous.elements.body.focus();return;}
      if (previous&&hasUnsavedInput(previous)&&!await confirmAction('Discard this transcript edit?',{label:'Discard changes',danger:true})) return;
      try{
        const {body}=await api('transcripts/'+id);
        if(!button.isConnected)return;
        previous?.remove();
        const editor=document.createElement('form');
        editor.className='panel block';
        editor.dataset.transcriptEditor=id;
        editor.innerHTML='<h3>Edit transcript</h3><label class="field"><span>Transcript or excerpt (up to 5,000 characters)</span><textarea name="body" maxlength="5000" rows="12"></textarea></label><button class="button primary" type="submit">Save transcript</button><p role="status"></p>';
        editor.elements.body.value=body;
        button.closest('article').after(editor);
        protectInput(editor);
        bindForm(editor,async data=>{await api('transcripts/'+id,jsonRequest('PUT',{body:data.get('body')}));notice('Transcript saved.');editor.remove();},{lockFields:true});
        editor.elements.body.focus();
      }catch(e){notice(e.message);}
    }));
    list.querySelectorAll('[data-remove]').forEach(button=>button.addEventListener('click',async()=>{
      const item=items.find(m=>m.id===button.dataset.remove);
      if (submit.disabled||!item||!await confirmAction('Remove “'+item.title+'” from ACS Media?',{label:'Remove recording',danger:true})) return;
      button.disabled=true;
      try {
        await api('admin/media/'+item.id,{method:'DELETE'});
        notice('Media removed.');
        await onChange();
        await open();
      } catch(error){notice(error.message);button.disabled=false;}
    }));
    }
    renderLibrary();
    async function selectRecording(id,revisit){
      if(editing===id&&changes.dirty()){showSection('media-editor');form.elements.title.focus();return;}
      let item=items.find(row=>row.id===id);
      if(!item||revisit){
        const current=()=>form.isConnected&&!view.hidden&&view.dataset.adminTarget==='recordings/'+id;
        try{
          const result=await api('admin/media/'+encodeURIComponent(id));
          if(!current())return;
          if(item)Object.assign(item,result.item);
          else{item=result.item;items.push(item);}
        }catch(error){
          if(current()){showSection('media');notice(error.message);}
          return;
        }
      }
      await select(item);
    }
    function selectSeries(encoded){
      if(!encoded||sortBusy)return;
      const choice=[...filter.options].find(option=>option.value&&encodeURIComponent(option.value)===encoded);
      showSection('media');
      if(!choice){notice('This series is no longer available.');return;}
      if(filter.value!==choice.value){
        filter.value=choice.value;
        search.value='';
        changeSeries();
      }
    }
    function collectionEntries(){
      if(source.value==='series'&&filter.value)return [{kind:'series',value:filter.value}];
      return selected().map(value=>({kind:'recording',value}));
    }
    return {selectSeries,selectRecording,collectionEntries};
  }
  return open();
}

// Capture a representative frame before upload; unsupported formats retain the existing cover.
async function captureRecordingThumbnail(source){
  const video=document.createElement('video');const object=typeof source!=='string';const url=object?URL.createObjectURL(source):source;
  video.muted=true;video.playsInline=true;video.preload='metadata';if(!object)video.crossOrigin='anonymous';
  const wait=(event,action)=>new Promise((resolve,reject)=>{const cleanup=()=>{clearTimeout(timer);video.removeEventListener(event,done);video.removeEventListener('error',fail);};const done=()=>{cleanup();resolve();};const fail=()=>{cleanup();reject(Error('Video frame unavailable'));};const timer=setTimeout(fail,8000);video.addEventListener(event,done,{once:true});video.addEventListener('error',fail,{once:true});action();});
  try{await wait('loadedmetadata',()=>{video.src=url;});const seek=Number.isFinite(video.duration)?Math.min(10,video.duration*.15):0;
    if(seek>0)await wait('seeked',()=>{video.currentTime=seek;});else if(video.readyState<2)await wait('loadeddata',()=>{});
    if(!video.videoWidth||!video.videoHeight)return null;const canvas=document.createElement('canvas');const scale=Math.min(1,480/Math.max(video.videoWidth,video.videoHeight));canvas.width=Math.max(1,Math.round(video.videoWidth*scale));canvas.height=Math.max(1,Math.round(video.videoHeight*scale));canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);const data=canvas.toDataURL('image/jpeg',.7);return data.length<=180000?data:null;
  }finally{video.removeAttribute('src');video.load();if(object)URL.revokeObjectURL(url);}
}
// Home shows 1280 or 2560 px copies instead of multi-megabyte originals. A media manager's browser
// makes any that are missing, one photo at a time, from the original it downloads once.
const fillingHomeCopies=new Set();
async function fillHomeDisplayCopies(list){
  for(const photo of list??[]){
    if(!photo.src?.startsWith('/api/home-photos/')||fillingHomeCopies.has(photo.id))continue;
    fillingHomeCopies.add(photo.id);
    try{
      const {missing}=await requestJSON('/api/admin/home-photos/'+encodeURIComponent(photo.id));
      if(!missing?.length)continue;
      const original=await fetch(photo.src,{credentials:'same-origin'});
      if(!original.ok)continue;
      const bitmap=await createImageBitmap(await original.blob());
      for(const width of missing){
        const scale=Math.min(1,width/bitmap.width),canvas=document.createElement('canvas');
        canvas.width=Math.round(bitmap.width*scale);canvas.height=Math.round(bitmap.height*scale);
        canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);
        const blob=await new Promise(done=>canvas.toBlob(done,'image/jpeg',0.85));
        if(blob)await fetch('/api/admin/home-photos/'+encodeURIComponent(photo.id)+'?width='+width,
          {method:'PUT',body:blob,headers:{'Content-Type':'image/jpeg'},credentials:'same-origin'});
      }
      bitmap.close?.();
    }catch{/* Home keeps showing the original until a later visit fills the copy. */}
    finally{fillingHomeCopies.delete(photo.id);}
  }
}
