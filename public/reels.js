import {bindGlimmerCamera} from './features/glimmer-camera.js';
import {bindGlimmerTags,tagFields,glimmerTagText} from './features/glimmer-tags.js';
import {api} from './api.js';
import {showDialog,confirmAction,esc,heading,icon,linkButton,notice,showAvatar,iconButton} from './ui.js';
import {bindForm,jsonRequest,protectDialog,protectInput} from './features/forms.js';
import {follow,startUpload} from './features/uploads.js';

const photoTypes='image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif';
const videoTypes='video/mp4,video/webm,video/quicktime';
const validFileTypes=new Set((photoTypes+','+videoTypes).split(','));
// Keep in step with reelSizeLimit in worker/glimmers.js.
const maxFileSize=60*1024*1024;
let draft=null;
// A glimmer being shared keeps uploading after the composer is left (features/uploads.js); `composer` is the one on screen.
let sharing=null,composer=null;
async function compressPhoto(file){
  if(!file.type.startsWith('image/')||file.type==='image/gif')return file;
  try{const bitmap=await createImageBitmap(file);const ratio=Math.min(1,1920/Math.max(bitmap.width,bitmap.height));const canvas=document.createElement('canvas');canvas.width=Math.round(bitmap.width*ratio);canvas.height=Math.round(bitmap.height*ratio);canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.85));return blob?new File([blob],'glimmer.jpg',{type:'image/jpeg'}):file;}catch{return file;}
}
async function compressMedia(file,status){
  if(file.type.startsWith('image/'))return compressPhoto(file);
  if(file.size<=maxFileSize)return file;
  if(!window.MediaRecorder)return file;
  const video=document.createElement('video');const url=URL.createObjectURL(file);video.src=url;video.muted=true;video.playsInline=true;
  try{await new Promise((resolve,reject)=>{video.onloadedmetadata=resolve;video.onerror=reject;});if(!Number.isFinite(video.duration)||video.duration>120)return file;const canvas=document.createElement('canvas');const ratio=Math.min(1,1920/Math.max(video.videoWidth,video.videoHeight));canvas.width=Math.round(video.videoWidth*ratio);canvas.height=Math.round(video.videoHeight*ratio);const stream=canvas.captureStream?.(30);if(!stream)return file;const audioContext=new AudioContext();const source=audioContext.createMediaElementSource(video);const destination=audioContext.createMediaStreamDestination();source.connect(destination);destination.stream.getAudioTracks().forEach(t=>stream.addTrack(t));const mime=['video/mp4','video/webm;codecs=vp8,opus','video/webm'].find(t=>MediaRecorder.isTypeSupported(t));if(!mime){audioContext.close();return file;}const recorder=new MediaRecorder(stream,{mimeType:mime,videoBitsPerSecond:Math.min(8000000,Math.floor(maxFileSize*7/video.duration)),audioBitsPerSecond:96000});const chunks=[];recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};const done=new Promise((resolve,reject)=>{recorder.onstop=resolve;recorder.onerror=reject;});const ctx=canvas.getContext('2d');let timer;try{await audioContext.resume();await video.play();recorder.start();timer=setInterval(()=>{ctx.drawImage(video,0,0,canvas.width,canvas.height);status.textContent='Compressing video… '+Math.round(video.currentTime/video.duration*100)+'%';},33);await new Promise((resolve,reject)=>{video.onended=resolve;video.onerror=reject;});recorder.stop();await done;const type=mime.split(';')[0];return new File(chunks,type==='video/mp4'?'glimmer.mp4':'glimmer.webm',{type});}finally{clearInterval(timer);if(recorder.state!=='inactive')recorder.stop();stream.getTracks().forEach(t=>t.stop());audioContext.close();}}catch{return file;}finally{video.pause();URL.revokeObjectURL(url);}
}
function uploadGlimmer(body,progress,signal){return new Promise((resolve,reject)=>{const xhr=new XMLHttpRequest();xhr.open('POST','/api/glimmers');xhr.timeout=600000;signal.addEventListener('abort',()=>{xhr.abort();reject(signal.reason);},{once:true});xhr.ontimeout=()=>reject(new Error('Upload timed out. Your draft is still available; check Glimmers before trying again.'));xhr.upload.onprogress=e=>{if(e.lengthComputable)progress('Sharing glimmer',Math.round(e.loaded/e.total*100));};xhr.onerror=()=>reject(new Error('Upload failed. Your draft is still available.'));xhr.onload=()=>{try{const data=JSON.parse(xhr.responseText);if(xhr.status<200||xhr.status>=300)throw new Error(data.error||'Upload failed.');resolve(data);}catch(e){reject(e);}};xhr.send(body);});}


function trackOptions(tracks) {
  return '<option value="">Choose an ACS audio track</option>'+tracks.filter(item=>item.audio||item.video).map(item=>
    '<option value="'+esc(item.id)+'">'+esc(item.title)+'</option>'
  ).join('');
}
export function renderReelComposer(view,tracks,onShare,closeHref='#glimmers') {
  view.innerHTML='<section class="story-create"><header class="story-head"><a class="story-circle" href="'+esc(closeHref)+'" aria-label="Close composer">'+icon('x')+'</a><h2>New glimmer</h2><span class="story-circle story-placeholder"></span></header>'+
    '<form class="reel-composer"><div class="story-pick glimmer-camera-pick"><div class="glimmer-camera-stage" data-camera-stage><video data-camera-primary muted playsinline autoplay aria-hidden="true"></video><video data-camera-secondary muted playsinline autoplay aria-hidden="true"></video><canvas aria-label="Camera preview"></canvas><button type="button" class="camera-dual" data-camera-dual aria-label="Enable dual camera" aria-pressed="false" title="Dual camera" disabled>'+icon('dualCamera')+'<span>Dual</span></button><span class="camera-zoom" data-camera-zoom>1.0×</span><div class="camera-controls"><span data-camera-hint>Tap for photo · Hold for video</span><div class="camera-actions"><label class="camera-gallery" title="Upload from device">'+icon('photo')+'<span>Upload</span><input name="album" type="file" accept="'+photoTypes+','+videoTypes+'" aria-label="Choose photo or video"></label><button type="button" class="camera-shutter" data-shutter aria-label="Take photo; hold to record video" disabled></button><button type="button" class="camera-flip" data-camera-flip aria-label="Flip camera" title="Flip camera" disabled>'+icon('cameraFlip')+'</button></div><small class="camera-note">Visible to the ACS community</small></div></div><div class="story-pick-options" data-camera-fallback hidden><label class="story-pick-button">Take photo<input name="photo" type="file" accept="image/*" capture="environment" aria-label="Take a photo"></label><label class="story-pick-button">Record video<input name="video" type="file" accept="video/*" capture="environment" aria-label="Record a video"></label><button type="button" class="story-change" data-camera-retry hidden>Try camera again</button></div><p>Visible to the ACS community · Up to 60 MB</p></div>'+
    '<div class="story-edit" hidden><div class="reel-preview" data-reel-preview></div><button class="button primary danger" type="button" data-change>Discard and start a new glimmer</button>'+
    '<label class="field"><span>Caption (optional)</span><textarea name="caption" rows="3" maxlength="500" placeholder="Add a caption… @mention or #tag"></textarea></label>'+
    tagFields+'<details class="story-composer-options"><summary>Music</summary><label class="field"><span>Music (optional)</span><select name="music"><option value="">No music</option><option value="app">Use ACS audio</option><option value="link">Embed a streaming soundtrack</option></select></label>'+
    '<label class="field" data-app hidden><span>ACS audio track</span><select name="soundtrackMedia" disabled>'+trackOptions(tracks)+'</select></label>'+
    '<label class="field" data-link hidden><span>Spotify, Apple Music, SoundCloud, or YouTube Music link</span><input name="soundtrackUrl" type="url" placeholder="https://…" maxlength="1200" disabled></label>'+
    '</details><p class="muted">Glimmers leave the feed after 24 hours and move to your private archive.</p><button class="story-pick-button" data-submit type="submit">Share glimmer</button></div><p class="story-status" data-status role="status"></p></form></section>';
  const form=view.querySelector('form');
  const preview=view.querySelector('[data-reel-preview]');
  const status=view.querySelector('[data-status]');
  const submit=view.querySelector('[data-submit]');
  let selected;
  let previewUrl;
  if(draft)form.elements.caption.value=draft.fields.caption;
  const tags=bindGlimmerTags(form,draft?.tags,()=>saveDraft());
  function updateMusic() {
    for (const kind of ['app','link']) {
      const label=form.querySelector('[data-'+kind+']');
      const field=label.querySelector('input,select');
      label.hidden=form.elements.music.value!==kind;
      field.disabled=label.hidden;
      field.required=!label.hidden;
    }
  }
  form.elements.music.addEventListener('change',updateMusic);
  view.addEventListener('panelhide',()=>{
    camera.dispose();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  },{once:true});
  const pickArea=form.querySelector('.story-pick');
  const editArea=form.querySelector('.story-edit');
  const discard=form.querySelector('[data-change]');
  const camera=bindGlimmerCamera(pickArea,{onCapture:prepareMedia,onStatus:message=>{status.textContent=message;}});
  protectInput(form,{changed:()=>Boolean(selected||submit.disabled||camera.isBusy()),preserveOnNavigation:true});
  protectInput(pickArea,{changed:()=>camera.isCapturing()});
  discard.addEventListener('click',async()=>{
    if(submit.disabled||!selected)return;
    if(!await confirmAction('Discard this glimmer and its caption, tags and music? This cannot be undone.',{label:'Discard glimmer',danger:true})||!form.isConnected||submit.disabled)return;
    selected=null;
    draft=null;
    if(previewUrl){URL.revokeObjectURL(previewUrl);previewUrl=undefined;}
    preview.replaceChildren();
    form.reset();
    tags.reset();
    updateMusic();
    form.querySelector('.story-composer-options').open=false;
    editArea.hidden=true;
    pickArea.hidden=false;
    status.textContent='';
    void camera.open();
  });
  function selectMedia(file){
      camera.stop();
      selected=file;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl=URL.createObjectURL(file);
      const element=document.createElement(file.type.startsWith('image/')?'img':'video');
      if(element.tagName==='IMG')element.alt='Selected photo';else{element.controls=true;element.playsInline=true;}
      element.src=previewUrl;preview.replaceChildren(element);pickArea.hidden=true;editArea.hidden=false;status.textContent='';
  }
  if(draft){selectMedia(draft.file);for(const [key,value] of Object.entries(draft.fields)){if(form.elements[key]){form.elements[key].value=value;}}updateMusic();if(draft.fields.music)form.querySelector('.story-composer-options').open=true;}
  function saveDraft(){if(selected)draft={file:selected,tags:tags.members(),fields:{caption:form.elements.caption.value,music:form.elements.music.value,soundtrackMedia:form.elements.soundtrackMedia.value,soundtrackUrl:form.elements.soundtrackUrl.value}};}
  form.addEventListener('input',saveDraft);
  let processing=false;
  async function prepareMedia(file){
      if (!file) return;
      if (!validFileTypes.has(file.type)) {status.textContent='Choose a supported photo or video.';return;}
      if(processing||!file.size)return;
      processing=true;camera.setPreparing(true);submit.disabled=true;status.textContent='Preparing media…';
      try{const prepared=await compressMedia(file,status);if(prepared.size>maxFileSize){status.textContent='This file is still larger than 60 MB. Choose a shorter video or smaller photo.';return;}if(!form.isConnected)return;selectMedia(prepared);saveDraft();}finally{processing=false;camera.setPreparing(false);submit.disabled=false;}
  }
  for(const picker of pickArea.querySelectorAll('input[type=file]'))picker.addEventListener('change',()=>{const file=picker.files[0];picker.value='';void prepareMedia(file);});
  if(!draft)void camera.open();
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (submit.disabled) return;
    if (!selected) {status.textContent='Choose a photo or video first.';return;}
    if (form.elements.music.value==='link'&&!streamingEmbed(form.elements.soundtrackUrl.value)?.url) {
      status.textContent='Choose a soundtrack that can play in ACS.';
      return;
    }
    const body=new FormData(form);
    for (const name of ['album','photo','video','music']) body.delete(name);
    body.set('media',selected);
    body.set('tags',JSON.stringify(tags.ids()));
    submit.disabled=true;
    discard.disabled=true;
    saveDraft();
    const share={id:null};
    share.job=startUpload('Sharing glimmer',async({signal,progress})=>{
      progress('Sharing glimmer');
      const {id}=await uploadGlimmer(body,progress,signal);
      share.id=id;draft=null;
      await onShare();
      return 'Glimmer shared.';
    },{scope:'glimmer',route:()=>share.id?'glimmers/'+share.id:'new-glimmer',done:(message,failed)=>{
      // The composer on screen now, if any, opens the new glimmer or offers the draft again.
      const open=composer?.form.isConnected?composer:null;
      if(open){open.submit.disabled=false;open.discard.disabled=false;}
      if(share.id){if(open)location.hash='glimmers/'+share.id;notice('Glimmer shared.');}
      else if(open)open.status.textContent=message;
    }});
    sharing=share;
  });
  composer={form,status,submit,discard};
  follow('glimmer',status,route=>route==='new-glimmer');
  // Back on the composer while the last one is still sharing: no second copy until it ends.
  if(sharing?.job.running){submit.disabled=true;discard.disabled=true;}
  if (!tracks.length) api('media').then(({items})=>{
    if (form.isConnected) form.elements.soundtrackMedia.innerHTML=trackOptions(items);
  }).catch(()=>{});
}

function streamingEmbed(address) {
  let url;
  try {url=new URL(address);} catch {return;}
  if (url.protocol!=='https:') return;
  const host=url.hostname;
  if (host==='open.spotify.com') {
    const track=url.pathname.match(/\/(track|album|playlist|episode)\/([A-Za-z0-9]+)\/?$/);
    return {name:'Spotify',url:track?'https://open.spotify.com/embed/'+track[1]+'/'+track[2]:'',height:152};
  }
  if (host==='music.apple.com') return {name:'Apple Music',url:'https://embed.music.apple.com'+url.pathname+url.search,height:170};
  if (host==='soundcloud.com'||host==='www.soundcloud.com') {
    return {name:'SoundCloud',url:'https://w.soundcloud.com/player/?url='+encodeURIComponent(url.href),height:166};
  }
  if (host==='music.youtube.com') {
    const id=url.searchParams.get('v')??'';
    return {name:'YouTube Music',url:/^[\w-]{11}$/.test(id)?'https://www.youtube-nocookie.com/embed/'+id:'',height:214};
  }
}
export function reelSoundtrack(soundtrack) {
  if (!soundtrack) return '';
  if (soundtrack.track) {
    return '<section class="panel reel-soundtrack"><h3>Soundtrack</h3><p>'+esc(soundtrack.title)+'</p>'+
      '<audio controls loop preload="none" src="'+esc(soundtrack.track)+'" data-reel-track aria-label="Glimmer soundtrack"></audio></section>';
  }
  const embed=streamingEmbed(soundtrack.link);
  if (!embed?.url) return '<section class="panel reel-soundtrack"><h3>Soundtrack</h3><p>Playback unavailable in ACS.</p></section>';
  return '<details class="panel reel-soundtrack"><summary>'+esc('Soundtrack · '+embed.name)+'</summary>'+
    '<div data-streaming-embed data-url="'+esc(embed.url)+'" data-name="'+esc(embed.name)+'" data-height="'+embed.height+'"></div></details>';
}
export function taggedCaption(tags){
  return tags?.length?' · With '+tags.map(tag=>tag.name).join(', '):'';
}
export function wireCommunityReel(area,item,reload) {
  const comments=area.querySelector('[data-glimmer-comments]');
  if (comments) wireSocial(area.querySelector('.glimmer-overlay'),item,area.querySelector('[data-glimmer-like]'),comments);
  const edit=area.querySelector('[data-edit-reel]');
  if(edit)edit.onclick=()=>{
    const dialog=document.createElement('dialog');
    dialog.className='verse-dialog';
    dialog.setAttribute('aria-label','Edit Glimmer');
    dialog.innerHTML=`<form class="v2-form"><h2>Edit Glimmer</h2>
      <label class="field">Caption<textarea name="caption" maxlength="500" rows="3">${esc(item.caption)}</textarea></label>
      ${tagFields}<p role="status" data-edit-status></p><div class="form-actions">${iconButton('x','Cancel',{attributes:'data-close'})}
      <button type="submit" class="button primary">Save Glimmer</button></div></form>`;
    const form=dialog.querySelector('form');
    const tags=bindGlimmerTags(form,item.tags);
    const guard=protectInput(form,{extra:tags.ids});
    protectDialog(dialog,guard,{closeButton:form.querySelector('[data-close]')});
    bindForm(form,async data=>{
      try{
        const caption=data.get('caption');
        const saved=await api('glimmers/'+item.id,jsonRequest('PATCH',{caption,tags:tags.ids(),revision:item.tagRevision}));
        Object.assign(item,{caption,tags:tags.members(),tagRevision:saved.revision});
        const captionBox=area.querySelector('.reel-caption');
        captionBox.innerHTML=glimmerTagText(caption,item.tags)+esc(taggedCaption(item.tags));
        guard.saved();dialog.close();void reload();
      }catch(error){form.querySelector('[data-edit-status]').textContent=error.message;}
    });
    dialog.addEventListener('close',()=>{dialog.remove();if(edit.isConnected)edit.focus({preventScroll:true});},{once:true});
    document.body.append(dialog);showDialog(dialog);
  };
  const remove=area.querySelector('[data-remove-reel]');
  if(remove)reelActionDialog(remove,'Delete Glimmer','Delete',async()=>{
    const hash=location.hash;
    await api('glimmers/'+item.id,{method:'DELETE'});
    if (location.hash===hash) location.hash='glimmers/browse';
    void reload();
    notice('Glimmer removed.');
  },'<p>Remove this Glimmer for everyone?</p>',{danger:true});
  const report=area.querySelector('[data-report-reel]');
  if(report)reelActionDialog(report,'Report Glimmer','Send report',async form=>{
    await api('glimmers/'+item.id+'/report',reelWrite({reason:form.elements.reason.value}));
    notice('Report sent.');
  },'<label class="field">Why are you reporting this Glimmer?<textarea name="reason" rows="3" maxlength="500" required></textarea></label>');
  const activity=area.querySelector('[data-glimmer-activity]');
  if(activity)wireActivity(activity,item);
  const target=area.querySelector('[data-streaming-embed]');
  target?.closest('details').addEventListener('toggle',event=>{
    if (!event.currentTarget.open||target.firstElementChild) return;
    const frame=document.createElement('iframe');
    frame.title=target.dataset.name+' soundtrack';
    frame.src=target.dataset.url;
    frame.height=target.dataset.height;
    frame.allow='autoplay; encrypted-media; picture-in-picture';
    frame.referrerPolicy='strict-origin-when-cross-origin';
    target.append(frame);
  });
}

const reelWrite=data=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});

function createReelDialog(container,title,body) {
  const dialog=document.createElement('dialog');
  dialog.className='glimmer-dialog';
  dialog.setAttribute('aria-label',title);
  dialog.innerHTML='<header class="dialog-head"><h2>'+esc(title)+'</h2><form method="dialog">'+iconButton('x','Close',{type:'submit'})+'</form></header><div class="dialog-content">'+body+'</div>';
  container.append(dialog);
  return dialog;
}

function reelDialog(opener,title,body) {
  const dialog=createReelDialog(opener.closest('.glimmer-overlay'),title,body);
  dialog.addEventListener('close',()=>{dialog.remove();if(opener.isConnected)opener.focus({preventScroll:true});},{once:true});
  showDialog(dialog);
  return dialog;
}

function reelActionDialog(opener,title,label,submit,content,{danger=false}={}) {
  opener.addEventListener('click',()=>{
    const dialog=reelDialog(opener,title,'<form class="v2-form">'+content+'<button class="button primary'+(danger?' danger':'')+'" type="submit">'+esc(label)+'</button><p role="status"></p></form>');
    const form=dialog.querySelector('.v2-form');
    const button=form.querySelector('button'),status=form.querySelector('[role=status]');
    protectDialog(dialog,protectInput(form));
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      if(button.disabled)return;
      button.disabled=true;status.textContent='';
      try{await submit(form);if(dialog.open)dialog.close();}
      catch(error){status.textContent=error.message;button.disabled=false;}
    });
  });
}

function wireActivity(opener,item) {
  opener.addEventListener('click',()=>{
    const kinds=[['views','Viewers'],['reactions','Hearts']];
    const dialog=reelDialog(opener,'Glimmer activity','<p role="status">Loading activity…</p>'+kinds.map(([kind,title])=>
      '<section data-activity="'+kind+'" hidden><h3>'+title+'</h3><ul class="glimmer-activity-list"></ul><button class="button outline" type="button" hidden>Load more</button></section>').join(''));
    const status=dialog.querySelector('[role=status]');
    const controller=new AbortController();
    dialog.addEventListener('close',()=>controller.abort(),{once:true});
    const request=path=>api('glimmers/'+item.id+'/activity'+path,{signal:controller.signal});
    function add(kind,page,append=false) {
      const section=dialog.querySelector('[data-activity="'+kind+'"]');
      const list=section.querySelector('ul'),more=section.querySelector('button');
      section.hidden=false;
      if(!append&&!page.entries.length)list.innerHTML='<li class="muted">'+(kind==='views'?'No views yet.':'No hearts yet.')+'</li>';
      for(const {name,at,emoji,avatar} of page.entries) {
        const row=document.createElement('li');
        const photo=document.createElement('span'),label=document.createElement('span');
        photo.className='glimmer-activity-avatar';photo.setAttribute('aria-hidden','true');
        showAvatar(photo,{name,...avatar});
        label.textContent=name+(emoji?' '+emoji:'');
        row.append(photo,label);
        if(Number.isFinite(at)){
          const time=document.createElement('time'),date=new Date(at);
          time.dateTime=date.toISOString();time.textContent=date.toLocaleString();
          row.append(time);
        }
        list.append(row);
      }
      more.hidden=page.nextOffset===null;
      more.onclick=async()=>{
        more.disabled=true;status.textContent='';
        try{
          const data=await request('?list='+kind+'&'+kind+'Offset='+page.nextOffset);
          if(dialog.isConnected)add(kind,data[kind],true);
        }catch(error){if(dialog.isConnected)status.textContent=error.message;}
        finally{more.disabled=false;}
      };
    }
    request('').then(data=>{
      if(!dialog.isConnected)return;
      status.textContent='';
      for(const [kind] of kinds)add(kind,data[kind]);
    }).catch(error=>{if(dialog.isConnected)status.textContent=error.message;});
  });
}

export function shareReelAction() {
  return linkButton('Share a glimmer','#new-glimmer','primary','plus');
}

function wireSocial(overlay,item,heart,opener) {
  const dialog=createReelDialog(overlay,'Comments','<div class="story-comments"></div><p class="story-status" role="status">Loading comments…</p><form class="story-comment"><input name="body" maxlength="500" placeholder="Add a comment…" aria-label="Comment" required><button class="story-circle" aria-label="Send comment" type="submit">↑</button></form>');
  dialog.classList.add('glimmer-comments-sheet');
  const status=dialog.querySelector('.story-status');
  const comments=dialog.querySelector('.story-comments');
  const form=dialog.querySelector('.story-comment');
  const submit=form.querySelector('button');
  const commentChanges=protectInput(form);
  protectDialog(dialog,commentChanges,{onDiscard:()=>{form.reset();commentChanges.saved();}});
  dialog.addEventListener('close',()=>{if(opener.isConnected)opener.focus({preventScroll:true});});
  const heartCount=heart.querySelector('[data-heart-count]');
  const commentCount=opener.querySelector('[data-comment-count]');
  const heartLabel=count=>count?' · '+count+(count===1?' heart':' hearts'):'';
  let busy=false,mine;
  function render(data) {
    if (!dialog.isConnected) return;
    mine=data.mine;
    heart.setAttribute('aria-pressed',String(mine==='❤️'));
    const count=data.reactions.find(r=>r.emoji==='❤️')?.count??0;
    heart.setAttribute('aria-label',(mine==='❤️'?'Remove heart reaction':'React with heart')+heartLabel(count));
    heartCount.hidden=!count;
    heartCount.textContent=count;
    const commentTotal=data.commentCount??data.comments.length;
    commentCount.hidden=!commentTotal;
    commentCount.textContent=commentTotal;
    opener.setAttribute('aria-label','Comments'+(commentTotal?' · '+commentTotal+(commentTotal===1?' comment':' comments'):''));
    const focused=document.activeElement?.dataset.commentHeart;
    comments.innerHTML=data.comments.length?'<ul>'+data.comments.map(c=>{
      const author=esc(c.author);
      const label=(c.hearted?'Remove heart from comment by ':'Heart comment by ')+author+heartLabel(c.heartCount);
      const button=c.id?'<button class="story-circle" type="button" data-comment-heart="'+esc(c.id)+'" aria-label="'+label+'" aria-pressed="'+Boolean(c.hearted)+'">'+icon('heart')+(c.heartCount?'<span aria-hidden="true">'+c.heartCount+'</span>':'')+'</button>':'';
      return '<li><p><strong>'+author+'</strong> '+glimmerTagText(c.body)+'</p>'+button+'</li>';
    }).join('')+'</ul>':'<p class="muted">No comments yet.</p>';
    if(focused)[...comments.querySelectorAll('[data-comment-heart]')].find(button=>button.dataset.commentHeart===focused)?.focus({preventScroll:true});
  }
  async function send(action,data) {
    if (busy) return false;
    busy=true;
    heart.disabled=submit.disabled=true;
    status.textContent=action==='social'&&mine===undefined?'Loading comments…':'';
    try {
      render(await api('glimmers/'+item.id+'/'+action,data?reelWrite(data):undefined));
      status.textContent='';
      return true;
    }
    catch(error){
      if(dialog.isConnected){
        status.textContent=error.message;
        if(action==='reaction')notice(error.message);
      }
      return false;
    }
    finally{
      busy=false;
      heart.disabled=submit.disabled=false;
    }
  }
  heart.addEventListener('click',async()=>{
    if(mine===undefined&&!await send('social'))return;
    void send('reaction',{emoji:'❤️',active:mine!=='❤️'});
  });
  opener.addEventListener('click',()=>{showDialog(dialog);void send('social');});
  comments.addEventListener('click',event=>{
    const button=event.target.closest('[data-comment-heart]');
    if(button)void send('comment-heart',{commentId:button.dataset.commentHeart,active:button.getAttribute('aria-pressed')!=='true'});
  });
  form.addEventListener('submit',async e=>{
    e.preventDefault();
    const body=form.elements.body.value;
    if(await send('comment',{body})&&form.elements.body.value===body){form.reset();commentChanges.saved();}
  });
  send('social');
}
