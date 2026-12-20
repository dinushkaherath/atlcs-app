import {api,holdWork,sendUploadPart} from '../api.js';
import {esc,heading,empty,linkButton,icon,iconButton,notice,confirmAction,showDialog,openShareLink,addFieldClear,initialProfile,get,put} from '../ui.js';
import {jsonRequest,protectInput,protectDialog} from './forms.js';
import {openAlbumViewer,sizeLabel,durationLabel,dayFormat,displayCopy,wantsDisplay,previewCopy,thumbQuery} from './album-viewer.js';
import {photoLibrary,fetchFile,canShareFiles,shareFiles,shareLimit} from './save-to-photos.js';
import {cancelUploads,follow,startUpload} from './uploads.js';

// Each album's uploads outlive its page: leaving asks to continue in the background or cancel, and coming back shows the same queue.
const albumUploads=new Map();

// Shared albums: staff create an album and choose who can view, add or manage it. Members upload
// original photos and videos; a small preview is made on the uploader's device for the grid.
const accept='image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm';
const types=accept.split(',');
const roleNames={viewer:'Can view',contributor:'Can add photos',manager:'Manager',owner:'Owner'};
const roleNotes={viewer:'Can view and download',contributor:'Can also add photos and videos and remove their own',manager:'Can also change the album, remove anything and choose who has access'};
const audienceNames={members:'Only people added to the album',community:'Everyone with ACS community access'};
const base=id=>'albums/'+id;
// Tile sizes from largest to smallest; the choice is kept on this device.
const densityNames=['Large','Medium','Small'];
const densityKey='album-density';
// Sort by when items were added or when they were taken; the choice is kept on this device.
const sortNames={added:'Newest added','added-asc':'Oldest added',taken:'Newest taken','taken-asc':'Oldest taken'};
const sortKey='album-sort';
// 'rows' shows each photo whole, in rows of equal height; 'square' crops every tile to a square.
const layoutKey='album-layout';
// A tile's shape in the rows layout. Very tall or wide pictures are held to these limits and cropped a little.
const tileRatio=item=>item.width&&item.height?Math.min(2.4,Math.max(.56,item.width/item.height)):1;
const itemURL=(album,item,query='')=>'/api/albums/'+album+'/items/'+item+query;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
// Some systems give dropped files no type (often .mov); the name says what they are.
const extensionTypes={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',gif:'image/gif',mp4:'video/mp4',m4v:'video/mp4',mov:'video/quicktime',webm:'video/webm'};
const withType=file=>{
  if(file.type)return file;
  const type=extensionTypes[file.name.split('.').pop().toLowerCase()];
  return type?new File([file],file.name,{type,lastModified:file.lastModified}):file;
};
// Every file inside dropped folders, any depth, leaving out hidden files such as .DS_Store.
async function filesFromEntries(entries){
  const found=[];
  async function walk(entry){
    if(entry.name.startsWith('.'))return;
    if(entry.isFile){found.push(await new Promise((resolve,reject)=>entry.file(resolve,reject)).catch(()=>null));return;}
    if(!entry.isDirectory)return;
    const reader=entry.createReader();
    // Each read returns up to about 100 entries; keep reading until it returns none.
    for(;;){
      const batch=await new Promise(resolve=>reader.readEntries(resolve,()=>resolve([])));
      if(!batch.length)break;
      for(const child of batch)await walk(child);
    }
  }
  for(const entry of entries)await walk(entry);
  return found.filter(Boolean);
}

export function renderAlbums(view,part=''){
  const [id,item]=part.split('/');
  if(!initialProfile?.email){
    view.innerHTML=heading('Shared albums')+empty('Sign in to see the albums shared with you.',linkButton('Open Profile','#profile','primary','profile'));
    return;
  }
  return id?albumPage(view,id,item):albumList(view);
}

function dialogShell(title,body,{className='action-dialog'}={}){
  const dialog=document.createElement('dialog');
  dialog.className=className;
  dialog.innerHTML='<h2>'+esc(title)+'</h2>'+body;
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  return dialog;
}

async function albumList(view){
  view.classList.add('gallery-page');
  view.innerHTML='<header class="gallery-header"><div class="gallery-title"><a href="#more" class="icon-button compact-action" aria-label="Back to More" title="Back to More">'+icon('back')+'</a>'+heading('Shared albums')+'</div><div class="gallery-heading-actions" data-create></div></header>'+
    '<p class="muted gallery-status" role="status">Loading albums…</p><div class="album-list" data-albums></div>';
  const status=view.querySelector('[role=status]'),list=view.querySelector('[data-albums]');
  let data;
  try{data=await api('albums');}
  catch(error){status.textContent=error.message;return;}
  if(!view.isConnected)return;
  if(data.canCreate){
    view.querySelector('[data-create]').innerHTML='<button type="button" class="button primary gallery-contribute">'+icon('plus')+'<span>New album</span></button>';
    view.querySelector('[data-create] button').onclick=event=>createAlbum(view,event.currentTarget);
  }
  status.textContent='';
  if(!data.albums.length){
    status.classList.add('gallery-empty');
    status.textContent=data.canCreate?'No albums yet. Create one, then add the people who can upload to it.':'No albums have been shared with you yet. When someone on staff adds you to an album, it appears here.';
    return;
  }
  list.innerHTML=data.albums.map(album=>{
    const cover=album.cover?'<img loading="lazy" decoding="async" alt="" src="'+esc(itemURL(album.id,album.cover.id,'?size=thumb'))+'">':'<span class="album-cover-empty">'+icon('photo')+'</span>';
    const details=[album.items+' '+(album.items===1?'item':'items'),album.audience==='community'?'Community':'',album.canUpload?'You can add':'View only'].filter(Boolean);
    return '<a class="album-card" href="#albums/'+esc(album.id)+'"><span class="album-cover">'+cover+'</span><span class="album-card-text"><strong>'+esc(album.title)+'</strong><small>'+esc(details.join(' · '))+'</small>'+(album.ownerName?'<small class="muted">By '+esc(album.ownerName)+'</small>':'')+'</span></a>';
  }).join('');
  for(const image of list.querySelectorAll('img'))image.onerror=()=>image.replaceWith(Object.assign(document.createElement('span'),{className:'album-cover-empty',innerHTML:icon('photo')}));
}

function albumForm(album={}){
  return '<form class="stack" method="dialog"><label class="field">Album name<input name="title" maxlength="120" required value="'+esc(album.title??'')+'" placeholder="Fall retreat 2026"></label>'+
    '<label class="field">Description (optional)<textarea name="description" rows="3" maxlength="1000">'+esc(album.description??'')+'</textarea></label>'+
    '<fieldset class="stack album-audience"><legend>Who can view</legend>'+Object.entries(audienceNames).map(([value,label])=>
      '<label class="check-label"><input type="radio" name="audience" value="'+value+'" '+((album.audience??'members')===value?'checked':'')+'>'+esc(label)+'</label>').join('')+
    '<small class="muted">Only people you add as able to add photos (or managers) can upload, whichever you choose.</small></fieldset>'+
    '<p role="status" class="muted"></p><div class="form-actions"><button type="button" class="button outline" data-cancel>Cancel</button><button type="submit" class="button primary">'+(album.id?'Save':'Create album')+'</button></div></form>';
}

function createAlbum(view,opener){
  const dialog=dialogShell('New shared album',albumForm());
  const form=dialog.querySelector('form'),guard=protectInput(form),status=form.querySelector('[role=status]'),save=form.querySelector('[type=submit]');
  protectDialog(dialog,guard,{closeButton:form.querySelector('[data-cancel]')});
  form.onsubmit=async event=>{
    event.preventDefault();
    if(save.disabled)return;
    save.disabled=true;status.textContent='Creating…';
    try{
      const values=Object.fromEntries(new FormData(form));
      const {id}=await api('albums',jsonRequest('POST',values));
      guard.saved();dialog.close();
      sessionStorage.setItem('acs-album-new',id);
      location.hash='#albums/'+id;
    }catch(error){status.textContent=error.message;}
    finally{save.disabled=false;}
  };
  dialog.addEventListener('close',()=>{if(opener.isConnected)opener.focus({preventScroll:true});},{once:true});
  view.append(dialog);showDialog(dialog);form.elements.title.focus();
}

// Previews: a JPEG of a photo, or of a video's first moments (previewSide pixels on the long side), and for large photos
// the display copy. Failure only means no preview.
async function makePreview(file){
  let blob=null;
  const draw=async(source,width,height)=>{blob=await previewCopy(source,width,height);};
  let width,height,duration=null,display=null;
  if(file.type.startsWith('image/')){
    const bitmap=await createImageBitmap(file,{imageOrientation:'from-image'});
    width=bitmap.width;height=bitmap.height;await draw(bitmap,width,height);
    if(wantsDisplay(file.type))display=await displayCopy(bitmap,width,height).catch(()=>null);
    bitmap.close?.();
  }else{
    const url=URL.createObjectURL(file),video=document.createElement('video');
    try{
      video.muted=true;video.playsInline=true;video.preload='auto';video.src=url;
      await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('timeout')),10000);
        video.onloadeddata=()=>{clearTimeout(timer);resolve();};video.onerror=()=>{clearTimeout(timer);reject(new Error('unreadable'));};});
      await new Promise(resolve=>{const timer=setTimeout(resolve,4000);video.onseeked=()=>{clearTimeout(timer);resolve();};video.currentTime=Math.min(0.5,(video.duration||1)/2);});
      width=video.videoWidth;height=video.videoHeight;
      if(Number.isFinite(video.duration)&&video.duration>0)duration=Math.round(video.duration*1000);
      if(!width||!height)throw new Error('no frame');
      await draw(video,width,height);
    }finally{video.removeAttribute('src');video.load();URL.revokeObjectURL(url);}
  }
  return {blob,width,height,duration,display};
}

// Date taken and camera from a JPEG's EXIF block. Anything unreadable is skipped.
export async function photoDetails(file){
  if(file.type!=='image/jpeg')return {};
  try{
    const view=new DataView(await file.slice(0,262144).arrayBuffer());
    if(view.getUint16(0)!==0xffd8)return {};
    const ascii=(at,length)=>String.fromCharCode(...new Uint8Array(view.buffer,at,Math.min(length,view.byteLength-at)));
    for(let offset=2;offset+4<=view.byteLength;){
      const marker=view.getUint16(offset),length=view.getUint16(offset+2);
      if((marker&0xff00)!==0xff00||marker===0xffda)break;
      if(marker===0xffe1&&ascii(offset+4,6)==='Exif\0\0')return readTiff(view,offset+10,Math.min(view.byteLength,offset+2+length));
      offset+=2+length;
    }
  }catch{}
  return {};
}
function readTiff(view,start,end){
  const little=view.getUint16(start)===0x4949;
  const u16=at=>view.getUint16(at,little),u32=at=>view.getUint32(at,little);
  const entries=ifd=>{
    const out={},at=start+ifd;
    if(at+2>end)return out;
    for(let i=0,count=u16(at);i<count&&at+2+i*12+12<=end;i++){
      const e=at+2+i*12,type=u16(e+2),n=u32(e+4),width=type===2?1:type===3?2:4;
      out[u16(e)]={type,n,at:n*width>4?start+u32(e+8):e+8};
    }
    return out;
  };
  const text=entry=>{
    if(!entry||entry.type!==2)return '';
    let value='';
    for(let i=0;i<entry.n&&entry.at+i<end;i++){const c=view.getUint8(entry.at+i);if(!c)break;value+=String.fromCharCode(c);}
    return value.trim();
  };
  const first=entries(u32(start+4)),exif=first[0x8769]?entries(u32(first[0x8769].at)):{};
  const raw=text(exif[0x9003])||text(exif[0x9004])||text(first[0x0132]),zone=text(exif[0x9011]);
  const match=/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(raw);
  const taken=match?Date.parse(match[1]+'-'+match[2]+'-'+match[3]+'T'+match[4]+':'+match[5]+':'+match[6]+(/^[+-]\d{2}:\d{2}$/.test(zone)?zone:'')):NaN;
  const make=text(first[0x010f]),model=text(first[0x0110]);
  const camera=model&&make&&model.toLowerCase().startsWith(make.toLowerCase().split(' ')[0])?model:[make,model].filter(Boolean).join(' ');
  return {taken:Number.isFinite(taken)?taken:null,camera:camera.slice(0,80)||null};
}

function sendSimple(path,file,query,signal,progress){
  return new Promise((resolve,reject)=>{
    const request=new XMLHttpRequest();
    request.open('POST','/api/'+path+'?'+query);
    request.setRequestHeader('Content-Type',file.type);
    request.responseType='json';
    request.upload.onprogress=event=>{if(event.lengthComputable)progress(event.loaded/event.total);};
    request.onload=()=>{
      if(request.status>=200&&request.status<300)return resolve(request.response);
      const error=new Error(request.response?.error||'The upload could not be completed.');error.status=request.status;reject(error);
    };
    request.onerror=()=>reject(new Error('The app service could not be reached.'));
    request.ontimeout=()=>reject(new Error('The upload timed out.'));
    signal.addEventListener('abort',()=>request.abort(),{once:true});
    request.onabort=()=>reject(new Error('Upload cancelled.'));
    request.send(file);
  });
}

async function sendLarge(album,file,fields,signal,progress,maxLarge){
  if(file.size>maxLarge)throw new Error('Videos can be up to '+sizeLabel(maxLarge)+'.');
  const key='acs:album-upload:'+[album,file.name,file.size,file.lastModified].join('|');
  let info=null;
  try{
    const saved=JSON.parse(localStorage.getItem(key)??'null');
    if(saved?.id)info=await api(base(album)+'/uploads/'+saved.id,{signal}).catch(()=>null);
  }catch{}
  if(!info||info.size!==file.size){
    info=await api(base(album)+'/uploads',{...jsonRequest('POST',{...fields,size:file.size}),signal});
    try{localStorage.setItem(key,JSON.stringify({id:info.id}));}catch{}
  }
  const total=Math.ceil(file.size/info.partSize),done=new Set(info.done);
  const waiting=Array.from({length:total},(_,i)=>i+1).filter(part=>!done.has(part));
  let sent=[...done].reduce((sum,part)=>sum+Math.min(info.partSize,file.size-(part-1)*info.partSize),0);
  progress(sent/file.size);
  async function worker(){
    while(waiting.length){
      if(signal.aborted)throw new Error('Upload cancelled.');
      const part=waiting.shift(),start=(part-1)*info.partSize,blob=file.slice(start,Math.min(file.size,start+info.partSize));
      for(let attempt=0;;attempt++){
        try{await sendUploadPart(base(album)+'/uploads/'+info.id+'?part='+part,blob,signal);break;}
        catch(error){
          if(signal.aborted||error.status&&error.status<500&&error.status!==429||attempt>=4)throw error;
          await pause(1000*2**attempt);
        }
      }
      sent+=blob.size;progress(sent/file.size);
    }
  }
  await Promise.all(Array.from({length:Math.min(3,waiting.length)},worker));
  const result=await api(base(album)+'/uploads/'+info.id+'/complete',{...jsonRequest('POST',{}),signal});
  try{localStorage.removeItem(key);}catch{}
  return result;
}

// Opening an album link without access: ask the owner and managers to be let in.
async function accessPage(view,id,startItem){
  const back=linkButton('Back to Shared albums','#albums','outline','back');
  const unavailable=()=>{view.innerHTML=heading('Shared albums')+empty('This album is unavailable. It may have been deleted, or you no longer have access.',back);};
  let state;
  try{state=await api(base(id)+'/access');}
  catch(error){if(!view.isConnected)return;if(error.status===404)unavailable();else view.innerHTML=heading('Shared albums')+empty(error.message,back);return;}
  if(!view.isConnected)return;
  if(state.status==='member'){albumPage(view,id,startItem);return;}
  let timer=0;
  const stop=()=>{clearInterval(timer);document.removeEventListener('visibilitychange',check);};
  // While a request waits, look again now and then, and open the album once someone lets them in.
  async function check(){
    if(document.hidden||!view.isConnected)return;
    try{
      const next=await api(base(id)+'/access');
      if(!view.isConnected)return;
      if(next.status==='member'){stop();notice('You now have access to this album.');albumPage(view,id,startItem);}
      else if(next.status!==state.status){state=next;draw();}
    }catch{}
  }
  function draw(){
    const when=time=>dayFormat.format(time)+', '+new Date(time).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});
    const canAsk=state.status==='none'||(state.status==='declined'&&Date.now()>=state.retryAt);
    view.innerHTML=heading('Shared albums')+'<section class="album-access-request" aria-live="polite">'+
      '<span class="album-access-icon" aria-hidden="true">'+icon('lock')+'</span>'+
      (state.status==='pending'?'<h2>Request sent</h2><p>The album’s owner and managers have been asked. You will get a notification when they let you in, and this page opens the album.</p>'+
        '<p class="muted">Asked '+esc(when(state.requestedAt))+'.</p><div class="form-actions"><button type="button" class="button outline" data-withdraw>Withdraw request</button>'+back+'</div>':
       !canAsk?'<h2>Your request was declined</h2><p>You can ask again after '+esc(when(state.retryAt))+'.</p><div class="form-actions">'+back+'</div>':
        '<h2>You need access to this album</h2><p>Ask the album’s owner and managers to let you see it. They will see your name and email address.</p>'+
        '<form class="stack" data-ask><label class="field">Message (optional)<textarea name="message" rows="2" maxlength="300" placeholder="Hi, I was at the retreat too."></textarea></label>'+
        '<p role="status" class="muted"></p><div class="form-actions"><button type="submit" class="button primary">'+icon('personPlus')+'Request access</button>'+back+'</div></form>')+
      '</section>';
    const form=view.querySelector('[data-ask]');
    if(form)form.onsubmit=async event=>{
      event.preventDefault();
      const button=form.querySelector('[type=submit]'),status=form.querySelector('[role=status]');
      if(button.disabled)return;
      button.disabled=true;status.textContent='Sending…';
      try{state=await api(base(id)+'/access',jsonRequest('POST',{message:form.elements.message.value}));draw();}
      catch(error){status.textContent=error.message;button.disabled=false;}
    };
    view.querySelector('[data-withdraw]')?.addEventListener('click',async event=>{
      event.currentTarget.disabled=true;
      try{state={...state,...await api(base(id)+'/access',{method:'DELETE'})};notice('Request withdrawn.');draw();}
      catch(error){notice(error.message);draw();}
    });
  }
  draw();
  timer=setInterval(check,30000);
  document.addEventListener('visibilitychange',check);
  view.addEventListener('panelhide',stop,{once:true});
}

function albumPage(view,id,startItem){
  view.classList.add('gallery-page','album-page');
  view.innerHTML='<p class="muted gallery-status" role="status">Loading album…</p>';
  let album=null,next=null,type='all',person='',controller,selecting=false,viewer=null,moreObserver=null;
  let density=Math.min(2,Math.max(0,Number(get(densityKey,1))||0));
  let layout=get(layoutKey,'rows')==='square'?'square':'rows';
  let sort=sortNames[get(sortKey,'added')]?get(sortKey,'added'):'added';
  // The date the grid is grouped and ordered by: when taken (or added, when the photo has no date) or when added.
  const dateOf=item=>sort.startsWith('taken')?(item.takenAt||item.createdAt):item.createdAt;
  // True when a belongs before b in the chosen order (ties go by id, like the server).
  const goesBefore=(a,b)=>{
    const x=dateOf(a),y=dateOf(b),ascending=sort.endsWith('-asc');
    return x!==y?(ascending?x<y:x>y):(ascending?a.id<b.id:a.id>b.id);
  };
  const items=new Map(),selected=new Set();
  if(!albumUploads.has(id))albumUploads.set(id,{entries:[],queue:[],uploading:new Set(),abort:new AbortController(),failed:0,finished:0,job:null});
  const S=albumUploads.get(id);
  const thumbnailObserver=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){const player=entry.target;if(player.dataset.src){player.src=player.dataset.src;delete player.dataset.src;}thumbnailObserver.unobserve(player);}},{rootMargin:'180px'}):null;

  function drawShell(){
    const people=album.people.filter(p=>p.role!=='viewer');
    view.innerHTML='<header class="gallery-header"><div class="gallery-title"><a href="#albums" class="icon-button compact-action" aria-label="Back to Shared albums" title="Back to Shared albums">'+icon('back')+'</a>'+heading(album.title)+'</div>'+
      '<div class="gallery-heading-actions">'+iconButton('share','Share album link',{attributes:'data-share'})+
      iconButton(album.canManage?'personPlus':'users',album.canManage?'People and access':'Who can add photos',{attributes:'data-people'})+
      (album.canManage?iconButton('settings','Album settings',{attributes:'data-settings'}):'')+'</div></header>'+
      '<section class="album-hero"><span class="album-hero-cover" data-hero-cover aria-hidden="true">'+icon('photo')+'</span><div class="album-hero-text">'+
      (album.description?'<p class="album-description">'+esc(album.description)+'</p>':'')+
      '<p class="muted album-meta" data-meta></p>'+
      (people.length?'<div class="album-faces" aria-label="'+esc('People who can add photos: '+people.map(p=>p.name).join(', '))+'">'+people.slice(0,6).map(p=>'<span class="library-share-avatar" title="'+esc(p.name)+'">'+esc(p.name.trim()[0]?.toUpperCase()??'?')+'</span>').join('')+(people.length>6?'<span class="library-share-avatar album-faces-more">+'+(people.length-6)+'</span>':'')+'</div>':'')+
      '</div></section>'+(album.canManage?'<section class="album-requests" data-requests hidden aria-label="Access requests"></section>':'')+
      (album.canUpload?'<div class="album-upload"><div class="album-queue" data-queue hidden aria-live="polite"></div></div>':
        '<p class="muted album-view-only">'+icon('lock')+' You can view and download. Ask an album manager if you would like to add photos.</p>')+
      '<div class="gallery-toolbar"><div class="gallery-filters" role="group" aria-label="Show">'+[['all','All'],['image','Photos'],['video','Videos'],...(album.canUpload?[['mine','Mine']]:[])].map(([value,label])=>
        '<button type="button" data-filter="'+value+'" aria-pressed="'+(value===type)+'">'+label+'</button>').join('')+'</div>'+
      '<div class="album-toolbar-end"><span data-person-filter></span><label class="album-sort">'+icon('history')+'<select data-sort aria-label="Sort by">'+Object.entries(sortNames).map(([value,label])=>
        '<option value="'+value+'"'+(value===sort?' selected':'')+'>'+label+'</option>').join('')+'</select></label><div class="album-density" role="group" aria-label="Tile size">'+iconButton('gridLarge','Larger tiles',{attributes:'data-density="-1"'})+iconButton('gridSmall','Smaller tiles',{attributes:'data-density="1"'})+
        '<button type="button" class="icon-button" data-layout-toggle aria-pressed="'+(layout==='square')+'" aria-label="Square tiles" title="Square tiles">'+icon('square')+'</button></div>'+
      '<button type="button" class="button outline album-select-toggle" data-select aria-pressed="false">'+icon('check')+'<span>Select</span></button></div></div>'+
      '<div class="album-selection" data-selection hidden><span data-selected-count>0 selected</span>'+(photoLibrary()?'<button type="button" class="button primary album-save-photos" data-save-selected>'+icon('download')+'<span>Save to Photos</span></button>':'')+'<button type="button" class="button outline" data-download-selected>'+icon('download')+(photoLibrary()?'Files':'Download')+'</button>'+
      (album.canManage?'<button type="button" class="button outline" data-cover-selected>'+icon('photo')+'Use as cover</button>':'')+
      '<button type="button" class="button outline danger" data-remove-selected>'+icon('trash')+'Remove</button></div>'+
      '<p class="muted gallery-status" role="status" data-status></p><div class="album-days" data-grid data-density="'+density+'" data-layout="'+layout+'"></div><button class="button outline gallery-more" type="button" data-more hidden>Load more</button>';
    drawMeta();drawRequests();
    view.querySelector('[data-share]').onclick=event=>openShareLink('#albums/'+album.id,album.title,event.currentTarget);
    view.querySelector('[data-people]').onclick=event=>album.canManage?managePeople(event.currentTarget):showContributors(event.currentTarget,people);
    view.querySelector('[data-settings]')?.addEventListener('click',event=>editSettings(event.currentTarget));
    drawAddButton();bindDrop();
    // The upload area tells the uploads module this album is on screen, so the tray leaves its uploads out.
    const uploads=view.querySelector('.album-upload');
    if(uploads){uploads.dataset.uploadQuiet='';follow('album:'+id,uploads,route=>route==='albums/'+id);}
    for(const button of view.querySelectorAll('[data-filter]'))button.onclick=()=>{
      if(type===button.dataset.filter)return;
      type=button.dataset.filter;
      for(const other of view.querySelectorAll('[data-filter]'))other.setAttribute('aria-pressed',String(other===button));
      void load();
    };
    view.querySelector('[data-sort]').onchange=event=>{sort=event.target.value;put(sortKey,sort);void load();};
    drawPersonFilter();
    view.querySelector('[data-select]').onclick=()=>setSelecting(!selecting);
    view.querySelector('[data-more]').onclick=()=>load(false);
    for(const button of view.querySelectorAll('button[data-density]'))button.onclick=()=>setDensity(density+Number(button.dataset.density));
    view.querySelector('[data-layout-toggle]').onclick=event=>{
      layout=layout==='square'?'rows':'square';put(layoutKey,layout);
      view.querySelector('[data-grid]').dataset.layout=layout;justify();
      event.currentTarget.setAttribute('aria-pressed',String(layout==='square'));
    };
    setDensity(density);
    bindGrid();
    const root=view.querySelector('[data-grid]');
    justifyObserver?.disconnect();justifyObserver?.observe(root);
    tilesObserver?.disconnect();tilesObserver?.observe(root,{childList:true,subtree:true});
    // More items load as the end of the grid comes near; the button stays for when that cannot run.
    if(typeof IntersectionObserver==='function'){
      moreObserver?.disconnect();
      moreObserver=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting)&&next!==null&&!controller?.loading)void load(false);},{rootMargin:'700px'});
      moreObserver.observe(view.querySelector('[data-more]'));
    }
    view.querySelector('[data-download-selected]').onclick=downloadSelected;
    view.querySelector('[data-save-selected]')?.addEventListener('click',()=>{void saveSelected();});
    view.querySelector('[data-remove-selected]').onclick=removeSelected;
    view.querySelector('[data-cover-selected]')?.addEventListener('click',useAsCover);
    drawQueue();
  }
  // Add photos and videos floats in the bottom corner, above the tabs, in the app shell beside the notices.
  let addButton=null;
  function drawAddButton(){
    addButton?.remove();addButton=null;
    document.documentElement.classList.toggle('album-add-on',Boolean(album.canUpload));
    if(!album.canUpload)return;
    const shell=document.querySelector('#notice')?.parentElement??document.body;
    addButton=document.createElement('div');
    addButton.className='album-add-float';
    addButton.innerHTML='<button type="button" class="album-add-button" aria-label="Add photos and videos" title="Add photos and videos">'+icon('plus')+'</button><input type="file" multiple accept="'+accept+'" hidden data-files>';
    const files=addButton.querySelector('[data-files]');
    addButton.querySelector('button').onclick=()=>files.click();
    files.onchange=()=>{addFiles([...files.files]);files.value='';};
    shell.append(addButton);
  }
  // Dropping photos, videos or whole folders anywhere on the album adds them, and so does pasting a picture.
  // Any file drag is caught while the album is open, so a missed drop never opens the file in place of ACS.
  let dropOverlay=null;
  const dropping=new AbortController();
  function bindDrop(){
    let depth=0;
    const hasFiles=event=>[...(event.dataTransfer?.types??[])].includes('Files');
    const hide=()=>{depth=0;dropOverlay?.remove();dropOverlay=null;};
    const show=()=>{
      if(dropOverlay)return;
      const shell=document.querySelector('#notice')?.parentElement??document.body;
      dropOverlay=document.createElement('div');
      dropOverlay.className='album-drop';
      dropOverlay.setAttribute('aria-hidden','true');
      dropOverlay.innerHTML=album.canUpload?'<div class="album-drop-card">'+icon('upload')+'<strong>Drop to add to '+esc(album.title)+'</strong><span>Photos, videos and folders</span></div>':
        '<div class="album-drop-card is-blocked">'+icon('lock')+'<strong>You can view this album</strong><span>Ask an album manager if you would like to add photos.</span></div>';
      shell.append(dropOverlay);
    };
    const options={signal:dropping.signal};
    document.addEventListener('dragenter',event=>{if(!hasFiles(event))return;event.preventDefault();depth++;show();},options);
    document.addEventListener('dragover',event=>{
      if(!hasFiles(event))return;
      event.preventDefault();event.dataTransfer.dropEffect=album.canUpload?'copy':'none';show();
    },options);
    document.addEventListener('dragleave',event=>{
      if(!hasFiles(event))return;
      depth=Math.max(0,depth-1);
      // Safari gives no related target, so leaving the window is told by the pointer reaching its edge.
      const out=event.clientX<=0||event.clientY<=0||event.clientX>=innerWidth||event.clientY>=innerHeight;
      if(!depth||out)hide();
    },options);
    document.addEventListener('drop',event=>{
      if(!hasFiles(event))return;
      event.preventDefault();hide();
      if(!album.canUpload){notice('You can view this album. Ask an album manager if you would like to add photos.');return;}
      // Folder entries must be read during the drop; their files are gathered afterwards.
      const entries=[...event.dataTransfer.items??[]].filter(i=>i.kind==='file').map(i=>i.webkitGetAsEntry?.()).filter(Boolean);
      if(entries.some(e=>e.isDirectory))void filesFromEntries(entries).then(found=>found.length?addFiles(found):notice('No photos or videos were found in that folder.'));
      else addFiles([...event.dataTransfer.files]);
    },options);
    window.addEventListener('blur',hide,options);
    document.addEventListener('paste',event=>{
      if(!album.canUpload||event.target.closest?.('input,textarea,[contenteditable]')||document.querySelector('dialog[open]:not(.album-viewer)'))return;
      const pasted=[...event.clipboardData?.files??[]];
      if(!pasted.length)return;
      event.preventDefault();
      // Pasted screenshots are all called image.png; give each its own name.
      addFiles(pasted.map((file,i)=>/^image\.(png|jpe?g|gif|webp)$/i.test(file.name)?new File([file],'Pasted '+new Date().toISOString().slice(0,19).replace(/[:T]/g,'-')+(pasted.length>1?'-'+(i+1):'')+'.'+file.name.split('.').pop(),{type:file.type,lastModified:Date.now()}):file));
    },options);
  }
  function drawCover(){
    const holder=view.querySelector('[data-hero-cover]');
    if(!holder)return;
    const chosen=(album.cover&&items.get(album.cover))||[...items.values()].find(i=>i.thumb||i.mime.startsWith('image/'));
    const coverId=album.cover||chosen?.id;
    if(!coverId){holder.innerHTML=icon('photo');delete holder.dataset.cover;return;}
    if(holder.dataset.cover===coverId)return;
    holder.dataset.cover=coverId;
    holder.innerHTML='<img alt="" decoding="async" src="'+esc(itemURL(album.id,coverId,'?size=thumb'))+'">';
    holder.querySelector('img').onerror=()=>{holder.innerHTML=icon('photo');};
  }
  function setDensity(value){
    density=Math.min(2,Math.max(0,value));put(densityKey,density);
    const grid=view.querySelector('[data-grid]');
    if(grid)grid.dataset.density=String(density);
    scheduleJustify();
    const [bigger,smaller]=view.querySelectorAll('button[data-density]');
    if(bigger){bigger.disabled=density===0;smaller.disabled=density===2;bigger.title='Larger tiles';smaller.title='Smaller tiles';}
  }
  // Rows layout: each day's tiles are packed into rows that fill the width at a common height, close to the target
  // row height. A row that would be much taller than the target (a single tall photo on a phone) is held to 1.8 times it
  // and its photo cropped to the width. The last row of a day keeps the target height.
  let justifyFrame=0;
  let justifiedWidth=0;
  const justifyObserver=typeof ResizeObserver==='function'?new ResizeObserver(entries=>{
    const width=Math.round(entries.at(-1).contentRect.width);
    if(width!==justifiedWidth){justifiedWidth=width;scheduleJustify();}
  }):null;
  const tilesObserver=typeof MutationObserver==='function'?new MutationObserver(()=>scheduleJustify()):null;
  function scheduleJustify(){if(!justifyFrame)justifyFrame=requestAnimationFrame(()=>{justifyFrame=0;justify();});}
  function justify(){
    const root=view.querySelector('[data-grid]');
    if(!root)return;
    const grids=root.querySelectorAll('.gallery-grid');
    if(layout!=='rows'){for(const tile of root.querySelectorAll('.album-tile'))tile.style.width=tile.style.height='';return;}
    const style=getComputedStyle(root),target=parseFloat(style.getPropertyValue('--row'))||180,gap=parseFloat(style.getPropertyValue('--gap'))||4;
    for(const grid of grids){
      const width=grid.clientWidth-.5,tiles=[...grid.children].filter(tile=>tile.classList.contains('album-tile'));
      if(width<=0)continue;
      let row=[],sum=0;
      const place=(height,last)=>{
        const room=width-gap*(row.length-1);
        row.forEach((tile,i)=>{
          const ratio=Number(tile.style.getPropertyValue('--r'))||1;
          tile.style.height=height+'px';
          tile.style.width=(last?Math.min(room,ratio*height):row.length===1?room:ratio*height)+'px';
          if(!last&&i===row.length-1&&row.length>1){
            const used=row.slice(0,-1).reduce((total,other)=>total+parseFloat(other.style.width),0);
            tile.style.width=Math.max(1,room-used)+'px';
          }
        });
        row=[];sum=0;
      };
      for(const tile of tiles){
        const ratio=Number(tile.style.getPropertyValue('--r'))||1;
        row.push(tile);sum+=ratio;
        const room=width-gap*(row.length-1);
        if(sum*target<room)continue;
        // The row is full. End it here, or before this tile if that comes closer to the target height.
        const height=room/sum,without=row.length>1?(room+gap)/(sum-ratio):Infinity;
        if(without<=target*1.8&&Math.abs(without-target)<Math.abs(height-target)){
          row.pop();sum-=ratio;place(without,false);row.push(tile);sum=ratio;
          if(ratio*target>=width)place(Math.min(width/ratio,target*1.8),false);
        }else place(Math.min(height,target*1.8),false);
      }
      if(row.length)place(target,true);
    }
  }
  // Pinching the grid, or Ctrl and the wheel (a trackpad pinch), changes the tile size.
  // Arrow keys move between tiles the way they are laid out.
  function bindGrid(){
    const grid=view.querySelector('[data-grid]'),touches=new Map();
    let pinch=null,wheel=0,wheelTimer=0;
    grid.addEventListener('pointerdown',event=>{
      if(event.pointerType!=='touch')return;
      touches.set(event.pointerId,{x:event.clientX,y:event.clientY});
      if(touches.size===2){const [a,b]=[...touches.values()];pinch={start:Math.hypot(a.x-b.x,a.y-b.y),done:false};}
    });
    grid.addEventListener('pointermove',event=>{
      if(!touches.has(event.pointerId))return;
      touches.set(event.pointerId,{x:event.clientX,y:event.clientY});
      if(!pinch||pinch.done||touches.size<2)return;
      const [a,b]=[...touches.values()],ratio=Math.hypot(a.x-b.x,a.y-b.y)/Math.max(1,pinch.start);
      if(ratio>1.3||ratio<.77){pinch.done=true;setDensity(density+(ratio>1?-1:1));}
    });
    for(const type of ['pointerup','pointercancel'])grid.addEventListener(type,event=>{touches.delete(event.pointerId);if(touches.size<2)pinch=null;});
    grid.addEventListener('wheel',event=>{
      if(!event.ctrlKey)return;
      event.preventDefault();
      wheel+=event.deltaY;clearTimeout(wheelTimer);wheelTimer=setTimeout(()=>{wheel=0;},250);
      if(Math.abs(wheel)>40){setDensity(density+(wheel>0?1:-1));wheel=wheel>0?-Infinity:Infinity;}
    },{passive:false});
    grid.addEventListener('keydown',event=>{
      const from=event.target.closest('.gallery-thumbnail');
      if(!from||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key)||event.altKey||event.ctrlKey||event.metaKey)return;
      const buttons=[...grid.querySelectorAll('.gallery-thumbnail')],at=buttons.indexOf(from);
      let target;
      if(event.key==='ArrowLeft')target=buttons[at-1];
      else if(event.key==='ArrowRight')target=buttons[at+1];
      else if(event.key==='Home')target=buttons[0];
      else if(event.key==='End')target=buttons.at(-1);
      else{
        // The nearest tile in the next row up or down, crossing into the next day if needed.
        const box=from.getBoundingClientRect(),down=event.key==='ArrowDown',x=box.left+box.width/2;
        let best=Infinity;
        for(const button of buttons){
          const r=button.getBoundingClientRect();
          const gap=down?r.top-box.bottom:box.top-r.bottom;
          if(gap<-2)continue;
          const score=gap*4+Math.abs(r.left+r.width/2-x);
          if(score<best){best=score;target=button;}
        }
      }
      if(!target)return;
      event.preventDefault();target.focus();target.scrollIntoView({block:'nearest'});
    });
  }
  // People who opened the album's link without access and asked to be let in. Managers approve them as viewers
  // or contributors (through the ordinary people change, which tells them) or decline.
  function drawRequests(){
    const box=view.querySelector('[data-requests]');
    if(!box)return;
    const requests=album.requests??[];
    box.hidden=!requests.length;
    if(!requests.length){box.replaceChildren();return;}
    const ago=time=>{const minutes=Math.round((Date.now()-time)/60000);return minutes<1?'just now':minutes<60?minutes+' min ago':minutes<1440?Math.round(minutes/60)+' h ago':dayFormat.format(time);};
    box.innerHTML='<h2>'+icon('personPlus')+(requests.length===1?'1 person asked':requests.length+' people asked')+' to see this album</h2><ul>'+
      requests.map(r=>'<li data-request="'+esc(r.userId)+'"><span class="library-share-avatar" aria-hidden="true">'+esc(r.name.trim()[0]?.toUpperCase()??'?')+'</span>'+
        '<span class="album-request-who"><strong>'+esc(r.name)+'</strong><small>'+esc([r.email,ago(r.createdAt)].filter(Boolean).join(' · '))+'</small>'+
        (r.message?'<q>'+esc(r.message)+'</q>':'')+'</span>'+
        '<span class="album-request-actions"><select aria-label="Access for '+esc(r.name)+'" data-request-role><option value="viewer">'+roleNames.viewer+'</option><option value="contributor">'+roleNames.contributor+'</option></select>'+
        '<button type="button" class="button primary" data-approve>'+icon('check')+'Let in</button><button type="button" class="button outline" data-decline>Decline</button></span></li>').join('')+'</ul>';
  }
  async function answerRequest(row,approve){
    const user=row.dataset.request,person=album.requests.find(r=>r.userId===user);
    row.querySelectorAll('button,select').forEach(control=>{control.disabled=true;});
    try{
      if(approve){
        const role=row.querySelector('[data-request-role]').value;
        const result=await api(base(album.id)+'/people',jsonRequest('PUT',{people:[{userId:user,role}]}));
        album.people=result.people;album.requests=result.requests;
        notice((person?.name??'They')+' can now '+(role==='viewer'?'view':'add photos to')+' this album.');
      }else{
        if(!await confirmAction('Decline '+(person?.name??'this person')+'’s request? They are not told, and can ask again tomorrow.',{label:'Decline'})){
          row.querySelectorAll('button,select').forEach(control=>{control.disabled=false;});return;
        }
        album.requests=(await api(base(album.id)+'/access',jsonRequest('PUT',{userId:user,decline:true}))).requests;
        notice('Request declined.');
      }
      drawRequests();
    }catch(error){notice(error.message);row.querySelectorAll('button,select').forEach(control=>{control.disabled=false;});}
  }
  view.addEventListener('click',event=>{
    const button=event.target.closest('[data-requests] button');
    if(button)void answerRequest(button.closest('[data-request]'),button.matches('[data-approve]'));
  });
  function drawMeta(){
    const meta=view.querySelector('[data-meta]');
    if(!meta||!album.counts)return;
    const c=album.counts;
    meta.textContent=[c.photos+' '+(c.photos===1?'photo':'photos'),c.videos+' '+(c.videos===1?'video':'videos'),
      c.contributors?'from '+c.contributors+' '+(c.contributors===1?'person':'people'):'',album.archived?'Archived in Google Drive':'',album.audience==='community'?'Visible to the ACS community':'Visible to people added',roleNames[album.role]].filter(Boolean).join(' · ');
  }

  // Items in grid order, so the viewer moves the way the grid reads.
  const ordered=()=>[...view.querySelectorAll('.album-tile')].map(tile=>items.get(tile.dataset.item)).filter(Boolean);
  // Opening an item gives it its own address without reloading the page.
  function route(entry){
    const target='#albums/'+id+(entry?'/'+entry.id:'');
    if(location.hash!==target&&location.hash.startsWith('#albums/'+id))history.replaceState(history.state,'',target);
  }
  function openItem(entry,opener){
    if(viewer)return;
    let list=ordered();
    if(!list.some(i=>i.id===entry.id))list=[entry];
    const single=list.length===1&&!items.has(entry.id);
    const handle=openAlbumViewer(view,{
      album:{id:album.id,title:album.title,canManage:album.canManage,get more(){return next!==null&&!single;},loadMore:()=>{if(next!==null&&!single&&!controller?.loading)void load(false);}},
      items:()=>single?[entry]:ordered(),index:list.findIndex(i=>i.id===entry.id),opener,
      onRoute:shown=>{route(shown);if(!shown)viewer=null;},
      onPreview:changed=>{
        const shown=items.get(changed.id);if(shown&&shown!==changed){shown.thumb=true;shown.thumbVersion=changed.thumbVersion;}
        const img=view.querySelector('.album-tile[data-item="'+changed.id+'"] img');if(img)img.src=itemURL(album.id,changed.id,thumbQuery(changed));
      },
      onSocial:changed=>{const shown=items.get(changed.id);if(shown&&shown!==changed){shown.reactions=changed.reactions;shown.comments=changed.comments;shown.tags=changed.tags;}syncSocialBadge(changed);},
      // Edited details update the tile in place; a changed date taken moves it when the album next loads.
      onDetails:changed=>{
        const shown=items.get(changed.id);
        if(shown&&shown!==changed)Object.assign(shown,{name:changed.name,takenAt:changed.takenAt,camera:changed.camera,original:changed.original,edited:changed.edited});
        const button=view.querySelector('.album-tile[data-item="'+changed.id+'"] button');
        if(!button)return;
        button.title=changed.caption||changed.name;
        button.setAttribute('aria-label',tileLabel(shown??changed));
      },
      onCaption:changed=>{const tileButton=view.querySelector('.album-tile[data-item="'+changed.id+'"] button');if(tileButton)tileButton.title=changed.caption||changed.name;},
      onCover:async chosen=>{
        try{const result=await api(base(album.id),jsonRequest('PUT',{cover:chosen.id,revision:album.revision}));album={...album,...result.album};drawCover();notice('Album cover changed.');}
        catch(error){notice(error.message);}
      },
      onRemove:async removed=>{
        await api(base(album.id)+'/items/'+removed.id,{method:'DELETE'});
        removeTile(removed);notice('Removed from the album.');
      }
    });
    viewer=handle;
  }
  function removeTile(removed){
    const article=view.querySelector('.album-tile[data-item="'+removed.id+'"]');
    const day=article?.closest('.album-day');
    article?.remove();items.delete(removed.id);selected.delete(removed.id);
    if(day&&!day.querySelector('.album-tile'))day.remove();
    countDays();drawCover();
    if(album.counts){album.counts[removed.mime.startsWith('video/')?'videos':'photos']--;album.counts.total--;drawMeta();}
    syncSelection();
  }
  // Days in the grid, newest first, like the order items are listed in.
  function daySection(time,beforeTile){
    const date=new Date(time),key=date.toDateString(),root=view.querySelector('[data-grid]');
    let section=[...root.children].find(child=>child.dataset.day===key);
    if(!section){
      const today=new Date().toDateString(),yesterday=new Date(Date.now()-86400000).toDateString();
      section=document.createElement('section');section.className='gallery-month album-day';section.dataset.day=key;
      const label=key===today?'Today':key===yesterday?'Yesterday':dayFormat.format(date);
      section.innerHTML='<header class="album-day-head"><h2>'+esc(label)+' <small data-day-count></small></h2><button type="button" class="button outline album-day-select" data-day-select>'+icon('check')+'<span>Select day</span></button></header><div class="gallery-grid"></div>';
      section.querySelector('[data-day-select]').onclick=()=>{
        const tiles=[...section.querySelectorAll('.album-tile')],all=tiles.every(t=>selected.has(t.dataset.item));
        for(const t of tiles){if(all){selected.delete(t.dataset.item);t.removeAttribute('aria-selected');}else{selected.add(t.dataset.item);t.setAttribute('aria-selected','true');}}
        syncSelection();
      };
      const later=beforeTile?.closest('.album-day');
      if(later)root.insertBefore(section,later);else root.append(section);
    }
    return section.querySelector('.gallery-grid');
  }
  function countDays(){
    for(const section of view.querySelectorAll('.album-day')){
      const tiles=section.querySelectorAll('.album-tile');
      section.querySelector('[data-day-count]').textContent=tiles.length+' '+(tiles.length===1?'item':'items');
      const select=section.querySelector('[data-day-select] span');
      if(select)select.textContent=[...tiles].every(t=>selected.has(t.dataset.item))&&tiles.length?'Clear day':'Select day';
    }
  }

  // place: a new upload goes where the chosen order puts it, or waits for its page when that is not loaded yet.
  // Reaction and comment counts in a tile's corner.
  function socialBadge(item){
    if(!item.reactions&&!item.comments)return '';
    return '<span class="album-social-badge" aria-hidden="true">'+(item.reactions?'<span>'+icon('heart')+item.reactions+'</span>':'')+
      (item.comments?'<span>'+icon('message')+item.comments+'</span>':'')+'</span>';
  }
  function tileLabel(item){
    return (item.mime.startsWith('image/')?'View photo ':'Play video ')+(item.caption||item.name)+(item.duration?', '+durationLabel(item.duration):'')+', added by '+item.uploader+
      (item.reactions?', '+item.reactions+(item.reactions===1?' reaction':' reactions'):'')+(item.comments?', '+item.comments+(item.comments===1?' comment':' comments'):'');
  }
  function syncSocialBadge(item){
    const button=view.querySelector('.album-tile[data-item="'+item.id+'"] button');
    if(!button)return;
    button.querySelector('.album-social-badge')?.remove();
    button.insertAdjacentHTML('beforeend',socialBadge(item));
    button.setAttribute('aria-label',tileLabel(items.get(item.id)??item));
  }
  function tile(item,{place=false}={}){
    if(!view.querySelector('[data-grid]')||items.has(item.id))return;
    let before=null;
    if(place){
      before=[...view.querySelectorAll('.album-tile')].find(other=>{const shown=items.get(other.dataset.item);return shown&&goesBefore(item,shown);})??null;
      if(!before&&next!==null)return;
    }
    const grid=daySection(dateOf(item),before);
    items.set(item.id,item);
    const image=item.mime.startsWith('image/'),url=itemURL(album.id,item.id);
    const label=tileLabel(item);
    const article=document.createElement('article');
    article.className='gallery-tile album-tile';article.dataset.item=item.id;
    article.style.setProperty('--r',tileRatio(item).toFixed(3));
    const preview=item.thumb||image?'<img loading="lazy" decoding="async" alt="" src="'+esc(url+thumbQuery(item))+'">':
      '<video muted playsinline preload="metadata" data-src="'+esc(url)+'#t=0.1" aria-hidden="true"></video>';
    article.innerHTML='<button type="button" class="gallery-thumbnail" aria-label="'+esc(label)+'" title="'+esc(item.caption||item.name)+'">'+preview+
      (image?'':'<span class="gallery-video-badge album-duration" aria-hidden="true">'+icon('play')+(item.duration?'<span>'+durationLabel(item.duration)+'</span>':'')+'</span>')+'<span class="album-check" aria-hidden="true">'+icon('check')+'</span>'+
      '<span class="album-tile-meta" aria-hidden="true"><strong>'+esc(item.uploader)+'</strong>'+(item.caption?'<span>'+esc(item.caption)+'</span>':'')+'</span>'+socialBadge(item)+'</button>';
    if(before&&before.parentElement===grid)grid.insertBefore(article,before);else grid.append(article);
    const button=article.querySelector('button'),video=article.querySelector('video[data-src]');
    if(video){if(thumbnailObserver)thumbnailObserver.observe(video);else{video.src=video.dataset.src;delete video.dataset.src;}}
    const img=article.querySelector('img');
    if(img){
      const shown=()=>img.classList.add('is-loaded');
      if(img.complete&&img.naturalWidth)shown();else img.onload=shown;
      img.onerror=()=>{img.replaceWith(Object.assign(document.createElement('span'),{className:'album-cover-empty',innerHTML:icon(image?'photo':'video')}));};
    }
    button.onclick=()=>{
      if(selecting){toggleSelected(item.id,article);return;}
      openItem(item,button);
    };
  }

  // People tagged in the album: choosing one shows only the photos and videos they are tagged in.
  function drawPersonFilter(){
    const slot=view.querySelector('[data-person-filter]');
    if(!slot)return;
    const tagged=album.tagged??[];
    if(person&&!tagged.some(p=>p.userId===person))tagged.push({userId:person,name:'Chosen person',items:0});
    if(!tagged.length){slot.replaceChildren();return;}
    slot.innerHTML='<label class="album-sort">'+icon('users')+'<select data-person aria-label="People">'+
      '<option value="">Everyone</option>'+tagged.map(p=>'<option value="'+esc(p.userId)+'"'+(p.userId===person?' selected':'')+'>'+
        esc((p.me?'You':p.name)+(p.items?' ('+p.items+')':''))+'</option>').join('')+'</select></label>';
    slot.querySelector('select').onchange=event=>{person=event.target.value;void load();};
  }
  async function load(reset=true){
    controller?.abort();
    const active=controller=new AbortController();
    active.loading=true;
    const status=view.querySelector('[data-status]'),more=view.querySelector('[data-more]');
    if(reset){next=null;items.clear();selected.clear();syncSelection();thumbnailObserver?.disconnect();view.querySelector('[data-grid]')?.replaceChildren();}
    if(status){status.classList.remove('gallery-empty');status.textContent=reset?'Loading…':'';}
    if(more)more.disabled=true;
    try{
      const data=await api(base(id)+'?'+new URLSearchParams({type,sort,offset:reset?0:next??0,...(person?{person}:{})}),{signal:active.signal});
      if(active.signal.aborted||!view.isConnected)return;
      if(data.album){
        const first=!album;
        album=data.album;
        if(first){drawShell();if(sessionStorage.getItem('acs-album-new')===id){sessionStorage.removeItem('acs-album-new');managePeople(view.querySelector('[data-people]'),true);}}
        else drawMeta();
        drawPersonFilter();
      }
      for(const item of data.items)tile(item);
      next=data.next;
      countDays();drawCover();viewer?.itemsChanged?.();
      const statusNow=view.querySelector('[data-status]'),moreNow=view.querySelector('[data-more]');
      moreNow.hidden=next===null;moreNow.disabled=false;
      statusNow.textContent=items.size?'':type==='all'?(album.canUpload?'No photos or videos yet. Add the first ones.':'No photos or videos yet.'):(person?'No photos or videos with this person yet.':'Nothing to show here.');
      statusNow.classList.toggle('gallery-empty',!items.size);
      if(startItem){
        const wanted=startItem;startItem=null;
        if(items.has(wanted))openItem(items.get(wanted),null);
        else api(base(id)+'/items/'+wanted+'?info=1').then(({item})=>openItem(item,null),()=>{route(null);notice('That photo or video is no longer in the album.');});
      }
    }catch(error){
      if(active.signal.aborted)return;
      const target=view.querySelector('[data-status]')??view.querySelector('[role=status]');
      if(!album&&error.status===404){void accessPage(view,id,startItem);return;}
      if(target)target.textContent=error.message;
      const more=view.querySelector('[data-more]');if(more){more.hidden=false;more.disabled=false;more.textContent='Try again';}
    }finally{active.loading=false;}
  }

  // Uploads: three at a time, previews made just before each file is sent.
  function addFiles(files){
    const limitLarge=album.limits.large;
    for(const chosen of files){
      const file=withType(chosen);
      const entry={file,id:crypto.randomUUID(),progress:0,state:'waiting',error:''};
      if(!types.includes(file.type)){entry.state='failed';entry.error='Not a supported photo or video. Use JPEG, PNG, WebP, GIF, MP4, MOV or WebM.';S.failed++;}
      else if(file.size>limitLarge){entry.state='failed';entry.error='Larger than '+sizeLabel(limitLarge)+'.';S.failed++;}
      else if(!file.size){entry.state='failed';entry.error='This file is empty.';S.failed++;}
      if(entry.state==='waiting')S.queue.push(entry);
      S.entries.push(entry);
    }
    drawQueue();pump();
  }
  function pump(){
    if(S.queue.length&&!S.job?.running)startJob();
    while(S.uploading.size<3&&S.queue.length){
      const entry=S.queue.shift();
      S.uploading.add(entry);
      void send(entry).finally(()=>{S.uploading.delete(entry);S.draw?.();pump();});
    }
    S.draw?.();
  }
  // The whole batch is one background upload, so leaving the album asks once and the tray shows overall progress.
  function startJob(){
    S.counted=S.finished;
    S.job=startUpload('Adding to '+album.title,({signal,progress})=>new Promise((resolve,reject)=>{
      S.report=progress;S.finish=resolve;
      signal.addEventListener('abort',()=>{
        S.queue.splice(0).forEach(e=>{e.state='cancelled';});
        S.abort.abort();S.abort=new AbortController();
        reject(signal.reason);S.draw?.();
      },{once:true});
    }),{scope:'album:'+id});
  }
  async function send(entry){
    const {file}=entry,signal=S.abort.signal;
    entry.state='preparing';S.draw?.();
    let preview=null;
    try{preview=await makePreview(file);}catch{}
    const exif=await photoDetails(file);
    const fields={name:file.name,type:file.type,width:preview?.width??'',height:preview?.height??'',taken:exif.taken||file.lastModified||'',
      duration:preview?.duration??'',camera:exif.camera??''};
    entry.state='uploading';S.draw?.();
    const progress=value=>{entry.progress=value;drawQueueSoon();};
    try{
      const result=file.size<=album.limits.simple?await sendSimple(base(album.id)+'/items',file,new URLSearchParams(fields),signal,progress):
        await sendLarge(album.id,file,fields,signal,progress,album.limits.large);
      const item=result.item;
      if(preview?.blob){
        try{
          await fetch(itemURL(album.id,item.id,'/thumb'),{method:'PUT',body:preview.blob,headers:{'Content-Type':'image/jpeg'},signal}).then(async r=>{if(r.ok){item.thumb=true;item.thumbVersion=(await r.json().catch(()=>({}))).version??null;}});
        }catch{}
      }
      if(preview?.display){
        try{
          await fetch(itemURL(album.id,item.id,'/display'),{method:'PUT',body:preview.display,headers:{'Content-Type':'image/jpeg'},signal}).then(r=>{if(r.ok)item.display=true;});
        }catch{}
      }
      entry.state='done';S.finished++;
      S.added?.(item);
    }catch(error){
      entry.state=signal.aborted?'cancelled':'failed';entry.error=error.message;S.failed++;
    }
  }
  const retryable=entry=>types.includes(entry.file.type)&&entry.file.size>0&&entry.file.size<=album.limits.large;
  // A finished upload shows in the album page that is open now.
  S.added=item=>{
    if(!person&&(type==='all'||type==='mine'||item.mime.startsWith(type+'/'))){
      tile(item,{place:true});countDays();drawCover();viewer?.itemsChanged?.();
      const status=view.querySelector('[data-status]');if(status){status.textContent='';status.classList.remove('gallery-empty');}
    }
    if(album.counts){album.counts[item.mime.startsWith('video/')?'videos':'photos']++;drawMeta();}
  };
  S.draw=()=>drawQueue();
  let drawTimer=0;
  function drawQueueSoon(){if(!drawTimer)drawTimer=requestAnimationFrame(()=>{drawTimer=0;S.draw?.();});}
  function drawQueue(){
    const active=S.entries.filter(e=>['waiting','preparing','uploading'].includes(e.state));
    const problems=S.entries.filter(e=>e.state==='failed');
    const totalBytes=S.entries.filter(e=>e.state!=='failed'&&e.state!=='cancelled').reduce((n,e)=>n+e.file.size,0);
    const sentBytes=S.entries.reduce((n,e)=>n+(e.state==='done'?e.file.size:e.state==='uploading'?e.file.size*e.progress:0),0);
    const percent=totalBytes?Math.floor(sentBytes/totalBytes*100):100;
    if(S.job?.running){
      // The tray counts this batch only; the album's own list keeps the running total.
      const added=S.finished-(S.counted??0);
      if(active.length)S.report?.('Adding '+active.length+' of '+(active.length+added)+' to '+album.title,percent);
      else S.finish?.((added?'Added '+added+' '+(added===1?'item':'items')+' to '+album.title+'.':'Nothing added to '+album.title+'.')+
        (problems.length?' '+problems.length+' could not be added.':''));
    }
    const box=view.querySelector('[data-queue]');
    if(!box)return;
    box.hidden=!S.entries.length;
    if(!S.entries.length)return;
    box.innerHTML=(active.length?'<div class="album-queue-head"><strong>Adding '+active.length+' of '+(active.length+S.finished)+'…</strong><button type="button" class="button outline" data-cancel-uploads>Cancel</button></div>'+
        '<progress max="100" value="'+percent+'" aria-label="Upload progress">'+percent+'%</progress><small class="muted">Uploads keep going if you leave this album. Closing ACS stops them.</small>':
        '<div class="album-queue-head"><strong>'+(S.finished?'Added '+S.finished+' '+(S.finished===1?'item':'items')+'.':'Nothing added.')+'</strong><button type="button" class="button outline" data-clear-uploads>Done</button></div>')+
      (problems.length?'<details class="album-queue-problems" open><summary>'+problems.length+' could not be added</summary><ul>'+problems.map(e=>'<li><strong>'+esc(e.file.name)+'</strong>: '+esc(e.error)+'</li>').join('')+'</ul>'+
        (problems.some(retryable)?'<button type="button" class="button outline" data-retry-uploads>'+icon('refresh')+'Try again</button>':'')+'</details>':'');
    box.querySelector('[data-cancel-uploads]')?.addEventListener('click',async()=>{
      if(!await confirmAction('Stop adding the remaining photos and videos? Items already added stay in the album.',{label:'Stop uploads',danger:true}))return;
      cancelUploads('album:'+id);
    });
    box.querySelector('[data-clear-uploads]')?.addEventListener('click',()=>{S.entries.length=0;S.failed=S.finished=0;drawQueue();});
    box.querySelector('[data-retry-uploads]')?.addEventListener('click',()=>{
      const retry=S.entries.filter(e=>e.state==='failed'&&retryable(e));
      for(const e of retry){e.state='waiting';e.progress=0;e.error='';S.failed--;S.queue.push(e);}
      pump();
    });
  }

  function syncSelection(){
    const bar=view.querySelector('[data-selection]');
    if(!bar)return;
    bar.hidden=!selecting;
    bar.querySelector('[data-selected-count]').textContent=selected.size+' selected';
    countDays();
    const chosen=[...selected].map(i=>items.get(i)).filter(Boolean);
    bar.querySelector('[data-download-selected]').disabled=!chosen.length;
    const save=bar.querySelector('[data-save-selected]');
    if(save){
      const key=chosen.map(i=>i.id).sort().join();
      if(prepared&&prepared.key!==key){prepared.abort.abort();prepared=null;}
      save.disabled=!chosen.length||Boolean(prepared&&!prepared.files);
      save.classList.toggle('is-ready',Boolean(prepared?.files));
      save.querySelector('span').textContent=prepared?.files?'Tap to save '+prepared.files.length+' to Photos':prepared?'Preparing '+prepared.done+' of '+chosen.length+'…':'Save to Photos';
    }
    bar.querySelector('[data-remove-selected]').disabled=!chosen.some(i=>i.canRemove);
    const cover=bar.querySelector('[data-cover-selected]');
    if(cover)cover.disabled=chosen.length!==1||!(chosen[0].thumb||chosen[0].mime.startsWith('image/'));
  }
  function setSelecting(value){
    selecting=value;
    const toggle=view.querySelector('[data-select]');
    toggle.setAttribute('aria-pressed',String(value));
    toggle.querySelector('span').textContent=value?'Done':'Select';
    view.querySelector('[data-grid]').classList.toggle('album-selecting',value);
    if(addButton)addButton.hidden=value;
    view.querySelector('[data-grid]').classList.toggle('album-days-selecting',value);
    if(!value){selected.clear();for(const t of view.querySelectorAll('.album-tile[aria-selected]'))t.removeAttribute('aria-selected');}
    syncSelection();
  }
  function toggleSelected(itemId,article){
    if(selected.has(itemId)){selected.delete(itemId);article.removeAttribute('aria-selected');}
    else{selected.add(itemId);article.setAttribute('aria-selected','true');}
    syncSelection();
  }
  // Saving several to Photos: the first tap fetches them, the second opens one share sheet for all.
  let prepared=null;
  async function saveSelected(){
    const chosen=[...selected].map(i=>items.get(i)).filter(Boolean);
    if(!chosen.length)return;
    if(prepared?.files){
      const files=prepared.files;
      prepared=null;syncSelection();
      const result=await shareFiles(files);
      if(result==='failed')notice('The share sheet could not open. Try again, or use Files.');
      return;
    }
    if(prepared)return;
    const total=chosen.reduce((sum,i)=>sum+i.size,0);
    if(chosen.length>50||total>shareLimit){notice('Choose up to 50 items and '+sizeLabel(shareLimit)+' at a time to save to Photos. These come to '+sizeLabel(total)+'.');return;}
    const job={key:chosen.map(i=>i.id).sort().join(),abort:new AbortController(),done:0,files:null};
    prepared=job;syncSelection();
    const release=holdWork('Save to Photos download');
    try{
      const files=new Array(chosen.length);
      let next=0;
      // Two at a time keeps memory and the connection reasonable.
      await Promise.all([0,1].map(async()=>{
        while(next<chosen.length){
          const at=next++,entry=chosen[at];
          files[at]=await fetchFile(itemURL(album.id,entry.id),entry.name,entry.mime,{signal:job.abort.signal});
          job.done++;if(prepared===job)syncSelection();
        }
      }));
      if(prepared!==job)return;
      const usable=files.filter(file=>canShareFiles([file]));
      if(!usable.length){prepared=null;syncSelection();notice('Photos cannot take these files. Use Files instead.');return;}
      if(usable.length<files.length)notice((files.length-usable.length)+' of these cannot go to Photos and were left out.');
      job.files=usable;syncSelection();
    }catch{
      if(prepared===job){prepared=null;syncSelection();notice('Some files could not be loaded. Try again.');}
    }finally{release();}
  }
  async function downloadSelected(){
    const chosen=[...selected].map(i=>items.get(i)).filter(Boolean);
    if(chosen.length>10&&!await confirmAction('Download '+chosen.length+' files? Your browser may ask to allow several downloads.',{label:'Download all'}))return;
    for(const item of chosen){
      const link=document.createElement('a');link.href=itemURL(album.id,item.id,'?download=1');link.download=item.name;
      document.body.append(link);link.click();link.remove();
      await pause(400);
    }
  }
  async function removeSelected(){
    const chosen=[...selected].map(i=>items.get(i)).filter(i=>i?.canRemove);
    if(!chosen.length)return;
    if(!await confirmAction('Remove '+chosen.length+' '+(chosen.length===1?'item':'items')+' from “'+album.title+'”? This deletes them for everyone and cannot be undone.',{label:'Remove',danger:true}))return;
    try{
      const {removed}=await api(base(album.id)+'/remove',jsonRequest('POST',{ids:chosen.map(i=>i.id)}));
      notice(removed+' '+(removed===1?'item':'items')+' removed.');
      for(const item of chosen)removeTile(item);
      setSelecting(false);
    }catch(error){notice(error.message);}
  }
  async function useAsCover(){
    const [itemId]=selected;
    try{
      const result=await api(base(album.id),jsonRequest('PUT',{cover:itemId,revision:album.revision}));
      album={...album,...result.album};drawCover();notice('Album cover changed.');setSelecting(false);
    }catch(error){notice(error.message);}
  }

  // Archiving keeps the originals in the connected Google Drive; previews stay here, so the album works the same.
  function archiveSection(){
    const a=album.archive;
    if(!a)return '';
    const plural=(n,one,many)=>n===1?'1 '+one:n+' '+many;
    let text;
    if(a.archivedAt)text=(a.waiting?'Moving '+plural(a.waiting,'more photo or video','more photos and videos')+' to Google Drive'+(a.moved?'; '+a.moved+' '+(a.moved===1?'is':'are')+' there already.':'.')
      :plural(a.moved,'original is','originals are')+' in Google Drive ('+sizeLabel(a.bytes)+').')+' Photos and videos added later move there too.'+
      (a.failed?' '+plural(a.failed,'file','files')+' could not be moved and '+(a.failed===1?'stays':'stay')+' in ACS storage.':'');
    else text=(a.moved?plural(a.moved,'original is','originals are')+' already in Google Drive. ':'')+
      'Archiving keeps the original photos and videos in the connected Google Drive, in a folder named after the album with an album.csv of captions, dates, tags and comments. Previews stay here, so the album opens the same way and everyone keeps access.';
    const action=!album.canDelete?'':a.archivedAt?'<button type="button" class="button outline" data-archive="off">Stop archiving</button>'
      :a.driveConnected?'<button type="button" class="button outline" data-archive="on">'+icon('upload')+'Archive to Google Drive</button>'
      :'<small class="muted">An administrator needs to connect Google Drive from the Team Library storage panel first.</small>';
    return '<h3>Archive</h3><p class="muted" data-archive-text>'+esc(text)+'</p>'+
      ((action||a.folder)?'<div class="staff-row">'+action+(a.folder?'<a class="button outline" href="'+esc(a.folder)+'" target="_blank" rel="noopener">Open folder in Google Drive</a>':'')+'</div>':'');
  }

  function editSettings(opener){
    const dialog=dialogShell('Album settings',albumForm(album)+(album.archive?'<hr><section class="stack" data-archive-section>'+archiveSection()+'</section>':'')+(album.canDelete?'<hr><section class="stack"><h3>Delete album</h3><p class="muted">Deletes the album and every photo and video in it for everyone.</p><button type="button" class="button outline danger" data-delete>'+icon('trash')+'Delete album</button></section>':''));
    const form=dialog.querySelector('form'),guard=protectInput(form),status=form.querySelector('[role=status]'),save=form.querySelector('[type=submit]');
    protectDialog(dialog,guard,{closeButton:form.querySelector('[data-cancel]')});
    form.onsubmit=async event=>{
      event.preventDefault();
      if(save.disabled)return;
      save.disabled=true;status.textContent='Saving…';
      try{
        const result=await api(base(album.id),jsonRequest('PUT',{...Object.fromEntries(new FormData(form)),revision:album.revision}));
        guard.saved();dialog.close();
        album={...album,...result.album};
        view.querySelector('.page-heading h1').textContent=album.title;
        const description=view.querySelector('.album-description');
        if(description)description.textContent=album.description;
        else if(album.description)view.querySelector('[data-meta]').insertAdjacentHTML('beforebegin','<p class="album-description">'+esc(album.description)+'</p>');
        drawMeta();notice('Album saved.');
      }catch(error){status.textContent=error.message;}
      finally{save.disabled=false;}
    };
    dialog.querySelector('[data-archive-section]')?.addEventListener('click',async event=>{
      const button=event.target.closest('[data-archive]');
      if(!button)return;
      const on=button.dataset.archive==='on';
      if(!await confirmAction(on?'Move the original photos and videos of “'+album.title+'” to Google Drive? It happens in the background over the next while. The album stays here for everyone, with its previews, captions and comments.'
        :'Stop archiving “'+album.title+'”? Photos and videos added from now on stay in ACS storage; files already moved stay in Google Drive.',{label:on?'Archive':'Stop archiving'}))return;
      button.disabled=true;
      try{
        const result=await api(base(album.id)+'/archive',jsonRequest('PUT',{archive:on}));
        album={...album,archive:result.archive,archived:Boolean(result.archive.archivedAt)};
        dialog.querySelector('[data-archive-section]').innerHTML=archiveSection();
        drawMeta();notice(on?'Archiving to Google Drive.':'Archiving stopped.');
      }catch(error){status.textContent=error.message;button.disabled=false;}
    });
    dialog.querySelector('[data-delete]')?.addEventListener('click',async()=>{
      if(!await confirmAction('Delete “'+album.title+'” and all '+(album.counts.total)+' photos and videos in it? Everyone loses access, and this cannot be undone.',{label:'Delete album',danger:true}))return;
      try{await api(base(album.id),{method:'DELETE'});guard.saved();dialog.close();notice('Album deleted.');location.hash='#albums';}
      catch(error){status.textContent=error.message;}
    });
    dialog.addEventListener('close',()=>{if(opener.isConnected)opener.focus({preventScroll:true});},{once:true});
    view.append(dialog);showDialog(dialog);
  }

  function showContributors(opener,people){
    const dialog=dialogShell('Who can add photos','<ul class="album-people">'+(people.map(p=>'<li><span class="library-share-avatar" aria-hidden="true">'+esc(p.name.trim()[0]?.toUpperCase()??'?')+'</span><span><strong>'+esc(p.name)+'</strong><small>'+esc(roleNames[p.role])+'</small></span></li>').join('')||'<li class="muted">Only the album owner.</li>')+'</ul>'+
      '<p class="muted">'+(album.ownerName?'Created by '+esc(album.ownerName)+'. ':'')+'Ask an album manager if you would like to add photos.</p><div class="form-actions"><button type="button" class="button primary" data-close>Done</button></div>');
    dialog.querySelector('[data-close]').onclick=()=>dialog.close();
    dialog.addEventListener('close',()=>{if(opener.isConnected)opener.focus({preventScroll:true});},{once:true});
    view.append(dialog);showDialog(dialog);
  }

  function managePeople(opener,welcome=false){
    const owner=album.role==='owner';
    const roleOptions=(value,{remove=false}={})=>Object.entries(roleNames).filter(([key])=>key!=='owner'&&(owner||key!=='manager'))
      .map(([key,label])=>'<option value="'+key+'" '+(key===value?'selected':'')+'>'+label+'</option>').join('')+(remove?'<option value="">Remove access</option>':'');
    const dialog=dialogShell('People and access',(welcome?'<p class="album-welcome">Your album is ready. Add the people who can upload, then share the link.</p>':'')+
      '<section class="stack"><h3>Add people</h3><div class="library-share-find"><label class="field">Name or email address<input type="search" name="person" autocomplete="off" maxlength="120" placeholder="Start typing a name, or enter an email address"></label>'+
      '<ul class="library-share-results" role="listbox" aria-label="Matching people" hidden></ul></div><div class="album-chosen" hidden></div>'+
      '<details class="album-group-add"><summary>Add everyone in a group</summary><div class="stack"><label class="field">Group<select name="group"><option value="">Loading groups…</option></select></label>'+
      '<label class="field">Access<select name="group-role">'+roleOptions('contributor')+'</select></label><button type="button" class="button outline" data-add-group>'+icon('users')+'Add group members</button></div></details></section>'+
      '<section class="stack"><h3>People with access</h3><p class="muted album-audience-note"></p><ul class="library-share-people album-people" data-people></ul></section>'+
      '<p role="status" class="muted"></p><div class="form-actions"><button type="button" class="button outline" data-share-link>'+icon('share')+'Share link</button><button type="button" class="button primary" data-close>Done</button></div>');
    const find=selector=>dialog.querySelector(selector),status=find('[role=status]');
    let chosen=null,timer,searchId=0,busy=false;
    const drawPeople=()=>{
      find('.album-audience-note').textContent=(album.ownerName?album.ownerName+' owns this album. ':'')+(album.audience==='community'?'Everyone with ACS community access can view it. ':'')+'Only people below who can add photos, and managers, can upload.';
      find('[data-people]').innerHTML=album.people.map(p=>'<li data-person="'+esc(p.userId)+'"><span class="library-share-avatar" aria-hidden="true">'+esc(p.name.trim()[0]?.toUpperCase()??'?')+'</span>'+
        '<span class="library-share-who"><strong>'+esc(p.name)+'</strong><small>'+esc(roleNotes[p.role])+'</small></span>'+
        (owner||p.role!=='manager'?'<select aria-label="Access for '+esc(p.name)+'" data-role>'+roleOptions(p.role,{remove:true})+'</select>':'<span class="muted">'+roleNames[p.role]+'</span>')+'</li>').join('')||
        '<li class="muted">No one has been added yet.</li>';
    };
    async function send(body,message){
      if(busy)return;busy=true;dialog.setAttribute('aria-busy','true');status.textContent='Saving…';
      try{
        const result=await api(base(album.id)+'/people',jsonRequest('PUT',body));
        album.people=result.people;if(result.requests)album.requests=result.requests;drawRequests();drawPeople();status.textContent=typeof message==='function'?message(result):message;
      }catch(error){status.textContent=error.message;drawPeople();}
      finally{busy=false;dialog.removeAttribute('aria-busy');}
    }
    function drawChosen(){
      const box=find('.album-chosen');box.hidden=!chosen;
      if(!chosen)return;
      box.innerHTML='<div class="staff-row staff-between"><strong>'+esc(chosen.name||chosen.email)+'</strong>'+iconButton('x','Choose someone else',{attributes:'data-unchoose'})+'</div>'+
        '<label class="field">Access<select name="role">'+roleOptions('contributor')+'</select></label><label class="check-label"><input type="checkbox" name="notify" checked>Notify them</label>'+
        '<button type="button" class="button primary" data-add>'+icon('personPlus')+'Add</button>';
    }
    async function search(text){
      const current=++searchId,results=find('.library-share-results');
      if(!text.trim()){results.hidden=true;results.innerHTML='';return;}
      try{
        const {people}=await api(base(album.id)+'/people?q='+encodeURIComponent(text.trim()));
        if(current!==searchId)return;
        const known=new Set(album.people.map(p=>p.userId));
        results.innerHTML=people.map((p,i)=>'<li><button type="button" role="option" data-pick="'+i+'" '+(known.has(p.userId)?'disabled':'')+'><strong>'+esc(p.name||p.email)+'</strong>'+
          '<small>'+esc([p.email,known.has(p.userId)?'Already added':''].filter(Boolean).join(' · '))+'</small></button></li>').join('')||
          '<li class="muted">'+(/@/.test(text)?'No account uses that email address.':'No one by that name. Try their email address.')+'</li>';
        results.hidden=false;
        results.onclick=event=>{
          const pick=event.target.closest('[data-pick]');if(!pick)return;
          chosen=people[pick.dataset.pick];results.hidden=true;find('[name=person]').value='';drawChosen();find('.album-chosen select')?.focus();
        };
      }catch(error){if(current===searchId)status.textContent=error.message;}
    }
    dialog.addEventListener('input',event=>{if(event.target.name==='person'){clearTimeout(timer);timer=setTimeout(()=>search(event.target.value),200);}});
    dialog.addEventListener('keydown',event=>{if(event.target.name==='person'&&event.key==='Enter'){event.preventDefault();clearTimeout(timer);void search(event.target.value);}});
    dialog.addEventListener('change',event=>{
      if(!event.target.matches('[data-role]'))return;
      const user=event.target.closest('[data-person]').dataset.person;
      void send({people:[{userId:user,role:event.target.value||null}]},event.target.value?'Access changed.':'Access removed.');
    });
    dialog.addEventListener('click',event=>{
      const target=event.target.closest('button');if(!target)return;
      if(target.matches('[data-unchoose]')){chosen=null;drawChosen();find('[name=person]').focus();}
      else if(target.matches('[data-add]')){
        const box=find('.album-chosen'),person=chosen;
        const body={people:[{userId:person.userId,role:box.querySelector('[name=role]').value}],notify:box.querySelector('[name=notify]').checked};
        chosen=null;drawChosen();void send(body,'Added '+(person.name||person.email)+'.');find('[name=person]').focus();
      }else if(target.matches('[data-add-group]')){
        const group=find('[name=group]').value;
        if(!group){status.textContent='Choose a group.';return;}
        void send({group,role:find('[name=group-role]').value},result=>result.added?'Added '+result.added+' '+(result.added===1?'person':'people')+' from the group.':'Everyone in that group already has access.');
      }else if(target.matches('[data-share-link]'))openShareLink('#albums/'+album.id,album.title,target);
      else if(target.matches('[data-close]'))dialog.close();
    });
    addFieldClear(find('[name=person]'),{label:'Clear search'});
    api(base(album.id)+'/people?groups=1').then(({groups})=>{
      find('[name=group]').innerHTML='<option value="">'+(groups.length?'Choose a group':'You are not in any groups')+'</option>'+groups.map(g=>'<option value="'+esc(g.id)+'">'+esc(g.title)+' ('+g.size+')</option>').join('');
    }).catch(()=>{find('[name=group]').innerHTML='<option value="">Groups unavailable</option>';});
    dialog.addEventListener('close',()=>{clearTimeout(timer);if(opener?.isConnected)opener.focus({preventScroll:true});},{once:true});
    drawPeople();view.append(dialog);showDialog(dialog);find('[name=person]').focus();
  }

  view.addEventListener('panelhide',()=>{addButton?.remove();addButton=null;dropping.abort();dropOverlay?.remove();dropOverlay=null;document.documentElement.classList.remove('album-add-on');controller?.abort();thumbnailObserver?.disconnect();moreObserver?.disconnect();justifyObserver?.disconnect();tilesObserver?.disconnect();cancelAnimationFrame(justifyFrame);view.querySelector('dialog.album-viewer[open]')?.close();},{once:true});
  return load();
}
