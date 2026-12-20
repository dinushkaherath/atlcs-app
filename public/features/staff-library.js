import {rememberFiles} from './team-history.js';
import {api} from '../api.js';
import {get,esc,icon,iconButton,confirmAction,openShareLink,showDialog} from '../ui.js';
import {jsonRequest} from './forms.js';
import {attach,follow,startUpload} from './uploads.js';
import {formDialog} from './staff-ui.js';
import {clashResolver,librarySettingsDialog} from './library-clash.js';
import {bindViewer,downloadFiles,fileUrl} from './library-viewer.js';
import {officeKind} from '../office-import.js';
import {auditDialog,clearInbox,colorDialog,colors,deleteForever,holdDialog,inbox,labelsDialog,makeThumbnail,offline,policyDialog,star,templatesDialog} from './library-organize.js';
import {freeName,numberedName,fullTime,kinds,openMenu,opens,savedName,shortTime,size,typeFilters,typeIcon,typeName,typeOf,validTime} from './library-files.js';

const path='staff/library';
// Asks for the list with the tag of the one already shown; an unchanged list comes back without its items.
async function listFrom(held,query,listen){
  const result=await api(path+query+(held?.tag?(query?'&':'?')+'known='+held.tag:''),listen);
  return result.unchanged?{...result,items:held.items}:result;
}
// The staff Library lives in Coordination. People outside staff, and link visitors, use #files.
let root='#team/coord/library',rootName='Team Library';
const itemTime=row=>[row.trashed_at,row.modified_at,row.created_at].find(validTime);
const href=id=>root+(id?'/'+id:'');
const sortName=(a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true,sensitivity:'base'});
const staffViews={'':['All files','folder'],shared:['Shared with me','users'],mine:['Owned by me','profile'],recent:['Recent','clock'],starred:['Starred','star'],hear:['Media recordings','headphones'],trash:['Trash','trash']};
const sharedViews={'':['Shared with me','users'],recent:['Recent','clock'],starred:['Starred','star']};
let views=staffViews;
const sorts={name:'Name A–Z',reverse:'Name Z–A',date:'Newest first',oldest:'Oldest first',size:'Largest first',smallest:'Smallest first'};
const initials=name=>name.trim().split(/\s+/).slice(0,2).map(word=>[...word][0]??'').join('').toUpperCase();
// Keep the chosen order while moving between folders, and the file a shared link asked for.
let order='name',opening=null;
// The last list, so moving between folders and tabs shows files at once. A live check follows.
let memory=null;

export async function renderLibrary(content,dialogs,{detail,title,active,listen,me,base,shared:sharedMode=false}){
  root=base??'#team/coord/library';rootName=sharedMode?'Shared with me':'Team Library';views=sharedMode?sharedViews:staffViews;
  const guest=!me.user;
  // A link opens what it shares, then continues to that item's own address.
  if(sharedMode&&detail?.startsWith('s/')){
    const linked=await api(path+'?items=1&link='+encodeURIComponent(detail.slice(2)),listen);
    if(!active())return;
    // Visitors who are not signed in only view; the link may let them edit or comment once they sign in.
    const signIn=document.querySelector('[data-sign-in]');
    if(signIn&&linked.signInTo)signIn.textContent=linked.signInTo==='editor'?'Sign in to edit':'Sign in to comment';
    memory={user:me.user,mode:root,data:{maxFile:25_000_000,...linked}};
    location.replace(href(linked.linked));
    return;
  }
  const trash=detail==='trash',hear=detail==='hear',recent=detail==='recent',sharedView=!sharedMode&&detail==='shared';
  const starredView=detail==='starred',mineView=!sharedMode&&detail==='mine';
  const view=trash||hear||recent||sharedView||starredView||mineView?detail:'',parent=view?null:detail||null;
  const known=memory?.user===me.user&&memory.mode===root&&memory.data;
  let data=known&&(!parent||known.items.some(row=>row.id===parent))&&(!hear||known.storage)?known:null;
  // Names come first. The live connection then asks for storage usage.
  data??=hear?await api(path,listen):{maxFile:25_000_000,...await api(path+'?items=1',listen)};
  if(!active())return;
  memory={user:me.user,mode:root,data};
  const linked=parent&&data.items.find(row=>row.id===parent);
  if(linked&&linked.bytes!==null&&!linked.trashed_at){
    // A file link opens the file over the folder that holds it.
    opening=linked.id;
    location.replace(href(linked.parent));
    return;
  }
  const file='<input type="file" multiple hidden><input type="file" multiple hidden data-import accept=".docx,.xlsx,.xlsm,.pptx,.csv,.tsv,.zip"><input type="file" hidden data-folder-pick webkitdirectory multiple>';
  content.innerHTML=title()+`<section class="staff-section library">
    <aside class="library-side">
      <button type="button" class="button library-create" data-create aria-haspopup="menu" aria-expanded="false">${icon('plus')} New</button>${file}
      <nav class="library-views" aria-label="Library views">${Object.entries(views).map(([id,[label,glyph]])=>
        `<a href="${href(id)}" ${id===view?'aria-current="page"':''} ${id?'':'data-target=""'}>${icon(glyph)}<span>${label}</span></a>`).join('')}
        <button type="button" data-activity>${icon('history')}<span>Activity</span></button>
        <button type="button" data-library-settings>${icon('settings')}<span>Settings</span></button>
        ${me.admin&&!sharedMode?`<button type="button" data-rules>${icon('settings')}<span>Library rules</span></button>`:''}</nav>
      <div class="library-storage" data-storage></div>
    </aside>
    <div class="library-main">
    <div class="library-search"><label>${icon('search')}<input type="search" placeholder="${trash?'Search trash':hear?'Search recordings':'Search all files and folders'}" aria-label="${trash?'Search trash':hear?'Search recordings':'Search all files and folders'}"></label>
    <select data-type-filter aria-label="File type">${Object.entries(typeFilters).map(([id,label])=>`<option value="${id}">${label}</option>`).join('')}</select></div>
    <div class="library-bar"><div class="library-place"><nav aria-label="Folder path"></nav><div class="library-title"></div></div>
    <div class="library-columns"><label class="library-check"><input type="checkbox" data-all> <span></span></label>
      <div class="library-heads">${[['name','Name'],['date','Modified'],['size','Size']].map(([id,label])=>`<button type="button" data-sort="${id}">${label}<span aria-hidden="true"></span></button>`).join('')}
      <select data-order aria-label="Sort by">${Object.entries(sorts).map(([id,label])=>`<option value="${id}" ${id===order?'selected':''}>${label}</option>`).join('')}</select></div>
      <div class="staff-row" data-actions role="toolbar" aria-label="Selected items"></div></div></div>
    <div role="status"></div><ul class="library-list"></ul><button type="button" class="button outline library-more" data-show-more hidden></button>
    <div class="library-foot"><small class="muted">${sharedMode?'You see only what has been shared with you. What you can do depends on the access you were given.':
      'Staff can open and edit everything unless a folder is restricted. Use Share to add people outside staff, restrict a folder or make a link. Every change is recorded in Activity.'}</small>
    <details class="library-keys"><summary>Keyboard shortcuts</summary>
    <p>↑ / ↓ move between items. Home / End jump to the first or last. Space toggles selection. Enter opens an item. → opens a folder and ← goes up.</p>
    <p>Click a row to select it, double-click to open it. Shift + ↑ / ↓ extends a range. Shift-click selects a range. Shift-drag across rows to select them. Ctrl/⌘-click toggles individual items. Right-click opens an item’s menu.</p>
    <p>Ctrl/⌘ + A selects all visible items. Esc clears selection. / searches. From search, press ↓ to browse results.</p>
    ${trash?'':('<p>D downloads files. '+(hear?'':'F2 renames one item. M moves items. Delete asks before trashing. Shift + N creates a folder. Drag selected items onto a folder or the folder path to move them.')+'</p>')}</details></div></div></section>`;
  const panel=content.querySelector('.library'),find=s=>panel.querySelector(s);
  const status=find('[role=status]'),list=find('.library-list'),search=find('[type=search]'),picker=find('[type=file]:not([data-import],[data-folder-pick])'),importer=find('[data-import]'),folderPicker=find('[data-folder-pick]'),sort=find('[data-order]'),filter=find('[data-type-filter]'),all=find('[data-all]');
  const preview=bindViewer(list,dialogs,listen.signal),selected=new Set();
  let busy=false,rows=[],anchor,dragIds,byId,editing=[],searching=false,kept=new Set();
  let sizesFor,folderTotals,folderContents,shownFor,shown=300;
  const more=find('[data-show-more]');
  more.onclick=()=>{shown+=300;draw();};
  if(!guest)offline.list(me.user).then(list=>{if(active()){kept=list;draw();}},()=>{});
  // Files whose contents match the search, asked of the Worker a moment after typing stops.
  let found={query:'',matches:new Map(),terms:[]},lookTimer;
  function lookInside(query){
    clearTimeout(lookTimer);
    if(query.length<2||found.query===query||hear||trash)return;
    lookTimer=setTimeout(async()=>{
      try{
        const result=await api(path+'?q='+encodeURIComponent(query),listen);
        if(!active()||search.value.trim().toLowerCase()!==query)return;
        found={query,matches:new Map(result.matches.map(match=>[match.id,match.snippet])),terms:result.terms??[]};
        draw();
      }catch{/* Names still match while contents cannot be searched. */}
    },250);
  }
  // One pass over the escaped text, so a word can never match inside an earlier highlight.
  const marked=(text,terms)=>terms.length?esc(text).replace(new RegExp('('+terms.map(term=>esc(term).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|')+')','gi'),'<mark>$1</mark>'):esc(text);
  const picked=()=>rows.filter(row=>selected.has(row.id));
  function ancestry(id){
    const result=[];
    while(id){
      const row=byId.get(id);
      if(!row||row.trashed_at||row.bytes!==null)return null;
      result.unshift(row);
      id=row.parent;
    }
    return result;
  }
  const place=id=>[rootName,...(ancestry(id)||[]).map(row=>row.name)];
  // Adding at the top of the Library is for staff. Inside a folder it needs editing access.
  const canAdd=()=>!trash&&!hear&&!recent&&!sharedView&&!starredView&&!mineView&&!guest&&(parent?Boolean(byId?.get(parent)?.editable):!sharedMode);
  function actions(){
    const items=picked(),count=items.length,editable=count&&items.every(row=>row.editable);
    all.checked=Boolean(count&&count===rows.length);
    all.indeterminate=Boolean(count&&!all.checked);
    all.disabled=!rows.length;
    all.setAttribute('aria-label','Select all '+rows.length);
    find('.library-check span').textContent=count?count+' selected':rows.length+(rows.length===1?' item':' items');
    // A toolbar like Google Drive's: clear, the count, then icons with their names as tooltips. Less common actions are under More.
    const button=(key,label,glyph,{wide=false,danger=false,menu=false}={})=>iconButton(glyph,label,{danger,attributes:`data-action="${key}"${wide?' data-wide':''}${menu?' aria-haspopup="menu" aria-expanded="false"':''}`});
    const files=items.every(row=>row.bytes!==null),starred=items.every(row=>row.starred);
    const html=count?[
      button('clear','Clear selection','x'),
      !trash&&!hear&&count===1?button('share',guest?'Share link':'Share','share',{wide:true}):'',
      !trash&&files?button('download',count>1?'Download ZIP':'Download','download'):'',
      editable&&!trash?button('move','Move','move'):'',
      editable&&!trash&&count===1?button('rename','Rename','edit',{wide:true}):'',
      !trash&&!guest&&!hear?button(starred?'unstar':'star',starred?'Remove star':'Star','star',{wide:true}):'',
      editable&&!trash?button('trash','Move to trash','trash'):'',
      trash&&editable?button('restore','Restore','undo'):'',
      trash&&editable&&items.every(row=>!row.held_at)?button('delete','Delete forever','trash',{danger:true}):'',
      !trash&&(count===1||!guest&&!hear)?button('more','More actions','ellipsis',{menu:true}):''
    ].join(''):'';
    find('.library-columns').classList.toggle('selecting',Boolean(count));
    const bar=find('[data-actions]');
    if(bar.dataset.html!==html){
      // Keep keyboard focus on the same control when the toolbar changes, such as Star becoming Remove star.
      const had=bar.contains(document.activeElement)&&document.activeElement.dataset.action;
      bar.innerHTML=html;bar.dataset.html=html;
      if(had)(bar.querySelector(`[data-action="${{star:'unstar',unstar:'star'}[had]??had}"]`)??bar.querySelector(`[data-action="${had}"]`)??bar.querySelector('[data-action]'))?.focus({preventScroll:true});
    }
    for(const box of list.querySelectorAll('input'))box.checked=selected.has(box.value);
  }
  function focusRow(index){
    const item=list.children[index];
    item?.querySelector('input')?.focus({preventScroll:true});
    item?.scrollIntoView({block:'nearest'});
  }
  function rangeTo(index,base=[]){
    selected.clear();
    for(const id of base)selected.add(id);
    for(let i=Math.min(anchor,index);i<=Math.max(anchor,index);i++)selected.add(rows[i].id);
  }
  function paintEditing(){
    for(const item of list.children){
      const slot=item.querySelector?.('.library-live');
      if(!slot)continue;
      const people=[...new Map(editing.filter(entry=>entry.file===item.dataset.row&&entry.actor!==me.user).map(entry=>[entry.actor,entry.name])).values()];
      const label=people.length?people.join(', ')+(people.length===1?' is':' are')+' editing now':'';
      if(slot.title===label)continue;
      slot.title=label;
      slot.innerHTML=people.slice(0,3).map(name=>'<b aria-hidden="true">'+esc(initials(name))+'</b>').join('')+(label?'<span>'+esc(people.length===1?people[0].split(' ')[0]+' is editing':people.length+' editing')+'</span>':'');
    }
  }
  async function loadEditing(){
    if(view&&!recent)return;
    try{
      const latest=await api(path+'?editing=1',listen);
      if(active()){editing=latest.editing;paintEditing();}
    }catch{/* The list still works without live names. */}
  }
  function drawStorage(){
    const storage=data.storage,meter=find('[data-storage]');
    const remaining=n=>n>=1e12?String(Math.floor(n/1e10)/100)+' TB':n>=1e9?(Math.floor(n/1e7)/100).toFixed(2)+' GB':size(n);
    meter.hidden=sharedMode;
    if(sharedMode)return;
    if(storage===undefined){meter.textContent='Checking storage…';return;}
    if(!storage){meter.textContent='Storage inventory unavailable. Uploads are paused until usage can be verified.';return;}
    const {used,limit,uploads,media,songbase,database,available,scannedAt,local}=storage;
    const open=meter.querySelector('details:not([data-drive-meter])')?.open;
    const breakdown=[['Library uploads including trash',uploads],['Media recordings and outlines',storage.hear],
      ['Other media and private files',media-storage.hear],['Songbase',songbase],['Compressed ACS files',storage.external],['Database including small ACS files',database]];
    // Files kept in Google Drive have their own bar and budget; they are not part of ACS storage.
    const uploaded=storage.drive??0,linked=storage.driveLinked??0,hearDrive=storage.driveMedia??{files:0,bytes:0,waiting:0,failed:0},albumDrive=storage.driveAlbums??{files:0,bytes:0,waiting:0,failed:0},inDrive=uploaded+linked+hearDrive.bytes+albumDrive.bytes,driveLimit=storage.driveLimit??10e12;
    const driveOpen=meter.querySelector('[data-drive-meter]')?.open;
    const driveBar=inDrive||data.drive?.connected?`<div class="library-storage-drive">
      <progress aria-label="Google Drive storage" max="${driveLimit}" value="${Math.min(inDrive,driveLimit)}"></progress>
      <details data-drive-meter ${driveOpen?'open':''}><summary>${size(inDrive)} of ${size(driveLimit)} used in Google Drive</summary>
      <p>${inDrive>driveLimit?size(inDrive-driveLimit)+' over budget':remaining(driveLimit-inDrive)+' available'}. Not part of the 100 GB above.</p>
      <dl><div class="staff-row staff-between"><dt>Uploaded to Google Drive</dt><dd>${size(uploaded)}</dd></div>
      <div class="staff-row staff-between"><dt>Imported from Google Drive links</dt><dd>${size(linked)}</dd></div>
      <div class="staff-row staff-between"><dt>Media recording videos, for downloads</dt><dd>${size(hearDrive.bytes)}</dd></div>
      <div class="staff-row staff-between"><dt>Archived shared album originals</dt><dd>${size(albumDrive.bytes)}</dd></div></dl>
      ${hearDrive.waiting?`<p>Moving ${hearDrive.waiting===1?'1 more recording video':hearDrive.waiting+' more recording videos'} here from ACS storage. The app plays them from YouTube.</p>`:''}
      ${hearDrive.failed?`<p>${hearDrive.failed===1?'1 recording video':hearDrive.failed+' recording videos'} could not be moved and stay in ACS storage.</p>`:''}
      ${albumDrive.waiting?`<p>Moving ${albumDrive.waiting===1?'1 more photo or video':albumDrive.waiting+' more photos and videos'} of archived albums here from ACS storage.</p>`:''}
      ${albumDrive.failed?`<p>${albumDrive.failed===1?'1 album original':albumDrive.failed+' album originals'} could not be moved and stay in ACS storage.</p>`:''}</details></div>`:'';
    meter.innerHTML=`<progress aria-label="Total ACS storage" max="${limit}" value="${used}"></progress>
      <details ${open?'open':''}><summary>${size(used)} of 100 GB used</summary>
      <p>${used>limit?size(used-limit)+' over budget':remaining(available)+' available'}. Team Library uses ${size(uploads+storage.hear+storage.native)} including media recordings.</p>
      <dl>${breakdown.map(([label,bytes])=>`<div class="staff-row staff-between"><dt>${label}</dt><dd>${size(bytes)}</dd></div>`).join('')}</dl>
      ${driveNote()}
      <small>${local?'Local preview · sample data only':'Cloudflare R2 + D1'} · Inventory ${esc(fullTime(scannedAt))}. ACS files use ${size(storage.native)} total. Media recordings use the original files. Trash still counts.</small></details>${driveBar}`;
    meter.onclick=event=>{
      if(event.target.closest('[data-drive-disconnect]'))disconnectDrive().catch(report);
      if(event.target.closest('[data-drive-folder]'))driveFolderDialog();
      if(event.target.closest('[data-drive-move]'))moveToDrive(event.target.closest('[data-drive-move]')).catch(report);
    };
  }
  // Large files can be kept in Google Drive; administrators connect the account.
  function driveNote(){
    const drive=data.drive,admin=drive&&'email' in drive;
    if(!drive||!drive.connected&&!admin)return '';
    const text=drive.connected
      ?`Files over ${size(data.maxFile)} go to Google Drive${drive.folder?' › '+esc([drive.folder.drive,drive.folder.name].filter((part,index,all)=>part&&all.indexOf(part)===index).join(' › ')):''}${drive.email?' ('+esc(drive.email)+')':''} and do not count here: ${size(data.storage?.drive??0)} uploaded there so far.`
      :`Connect Google Drive to keep files over ${size(data.maxFile)} there instead of here.`;
    const move=admin&&drive.connected&&drive.movable?`<p>${drive.movable===1?'1 file':drive.movable+' files'} over ${size(data.maxFile)} (${size(drive.movable_bytes)}) are still stored here.</p>`:'';
    return `<p class="library-drive">${icon('upload')} ${text}</p>${move}${admin?`<div class="staff-row">${drive.connected
      ?(move?`<button type="button" class="button outline" data-drive-move>Move ${drive.movable===1?'it':'them'} to Google Drive</button>`:'')
        +(drive.full?'<button type="button" class="button outline" data-drive-folder>Choose folder</button>':'<a class="button outline" href="/api/staff/library?drive=connect">Reconnect to use a shared drive</a>')
        +'<button type="button" class="button outline danger" data-drive-disconnect>Disconnect Google Drive</button>'
      :'<a class="button outline" href="/api/staff/library?drive=connect">Connect Google Drive</a>'}</div>`:''}`;
  }
  // Large files can go to a folder in a shared drive instead of the connected account's own Drive.
  function driveFolderDialog(){
    return formDialog(dialogs,'Folder for large files',`<label class="field">Google Drive folder or shared drive link<input name="link" inputmode="url" required maxlength="2000" placeholder="https://drive.google.com/drive/folders/…" autocomplete="off" autocapitalize="none" spellcheck="false" autofocus></label>
      <small class="muted">New files over ${size(data.maxFile)} go here. ${esc(data.drive.email??'The connected account')} must be able to add files to it (Contributor or more in a shared drive). Files already in Drive stay where they are.</small>`,
      form=>run(async()=>{
        const {folder}=await api(path+'?drive=folder',jsonRequest('POST',{link:form.get('link')}));
        data={...data,drive:{...data.drive,folder}};
        drawStorage();
        return 'Large files now go to '+[folder.drive,folder.name].filter((part,index,all)=>part&&all.indexOf(part)===index).join(' › ')+'.';
      }),{label:'Use this folder'});
  }
  // Moves large files already in ACS storage into Drive, one part at a time; they keep their place, name and sharing.
  async function moveToDrive(button){
    const total=data.drive.movable;
    if(!await confirmAction(`Move ${total===1?'1 file':total+' files'} (${size(data.drive.movable_bytes)}) from ACS storage to Google Drive? They stay where they are in the Library, with the same names and sharing.`,{label:'Move'}))return;
    button.setAttribute('aria-disabled','true');
    let step=null,moved=0;
    try{
      for(;;){
        step=await api(path+'?drive=move',jsonRequest('POST',step?{id:step.id,session:step.session,sig:step.sig,offset:step.offset}:{}));
        if(step.none)break;
        status.textContent=`Moving ${step.name} to Google Drive: ${Math.floor(step.offset/step.size*100)}% (${moved+1} of ${total})`;
        if(step.done){moved++;step=null;}
      }
      status.textContent=`Moved ${moved===1?'1 file':moved+' files'} to Google Drive.`;
    }finally{
      button.removeAttribute('aria-disabled');
      inventory=true;stale=true;schedule();
    }
  }
  async function disconnectDrive(){
    if(!await confirmAction('Disconnect Google Drive? New large files will use ACS storage again. Files already in Drive open only after the same Google account is connected again.',{label:'Disconnect',danger:true}))return;
    await api(path+'?drive=disconnect',jsonRequest('POST',{}));
    data={...data,drive:{...data.drive,connected:false}};
    drawStorage();
  }
  function drawPlace(crumbs,query){
    const crumb=(id,name)=>`<a href="${href(id)}" data-target="${id||''}">${esc(name)}</a>`;
    const separator='<span aria-hidden="true">'+icon('chevron')+'</span>';
    const nav=find('.library-place nav'),current=crumbs?.at(-1);
    // Always spell out the full path, ending with the place on screen.
    const trail=[...(view||crumbs?.length||query?[crumb(null,rootName)]:[]),...(query?[]:crumbs||[]).slice(0,-1).map(row=>crumb(row.id,row.name))];
    nav.innerHTML=trail.join(separator)+(trail.length?separator:'');
    nav.hidden=!trail.length;
    const heading=query&&!view?'Search results':view?views[view][0]:!crumbs?'Folder unavailable':current?.name||rootName;
    find('.library-title').innerHTML=`${current&&!query?typeIcon('folder'):''}<h2>${esc(heading)}</h2>${current&&!query?iconButton('ellipsis','Folder actions',{attributes:'data-folder-menu aria-haspopup="menu" aria-expanded="false"'}):''}
      ${hear?'<small class="muted">Published recordings and outlines · Read only</small>':trash?'<small class="muted">Restore an item to use it again, or delete it forever</small>'+(data.items.some(row=>row.trashed_at&&row.editable&&!row.held_at)?'<button type="button" class="button outline danger" data-empty-trash>'+icon('trash')+'<span>Empty trash</span></button>':''):
        sharedView||sharedMode&&!current?'<small class="muted">Items people have shared with you by name or link</small>':current&&!current.editable?'<small class="muted">'+(current.role==='commenter'?'You can comment':'View only')+'</small>':''}`;
  }
  function emptyState(crumbs,query){
    if(!crumbs)return '<strong>Folder unavailable</strong><p>It may have been moved to trash.</p>';
    if(query||filter.value)return '<strong>No matches</strong><p>Try another name or file type.</p>';
    if(trash)return '<strong>Trash is empty</strong>';
    if(hear)return '<strong>No hosted recordings available</strong>';
    if(recent)return '<strong>Nothing here yet</strong><p>Files appear here as staff add and edit them.</p>';
    if(sharedView||sharedMode&&!parent)return '<strong>Nothing shared with you yet</strong><p>Files and folders appear here when someone shares them with you.</p>';
    if(!canAdd())return '<strong>This folder is empty</strong>';
    return '<strong>This folder is empty</strong><p>Drop files here, or create something new.</p><div class="staff-row">'+Object.entries(kinds).map(([kind,[label]])=>
      `<button type="button" class="button outline" data-new="${kind}" aria-label="New ${label.toLowerCase()}">${typeIcon(kind)}${label}</button>`).join('')+'</div>';
  }
  function draw(){
    memory={user:me.user,mode:root,data};
    const anchorRow=rows[anchor]?.id;
    const focused=list.contains(document.activeElement)&&document.activeElement.closest('[data-row]')?.dataset.row;
    const storage=data.storage,items=hear?storage?.files??[]:data.items;
    byId=new Map(items.map(row=>[row.id,row]));
    drawStorage();
    const crumbs=ancestry(parent),query=search.value.trim().toLowerCase(),type=filter.value;
    searching=Boolean(query)&&!view;
    drawPlace(crumbs,query);
    if(searching)lookInside(query);
    const inside=searching&&found.query===query?found.matches:null;
    const reachable=row=>!row.trashed_at&&ancestry(row.parent);
    // In trash, what went there inside a folder is shown by its folder.
    rows=items.filter(row=>(hear||(trash?row.trashed_at&&byId.get(row.parent)?.trashed_at!==row.trashed_at:recent?row.bytes!==null&&reachable(row):starredView?row.starred&&!row.trashed_at:mineView?row.mine&&!row.trashed_at&&(!row.parent||!byId.get(row.parent)?.mine):sharedView?(row.shared_with_me||row.shared_root)&&!row.trashed_at:
      searching?reachable(row):crumbs&&!row.trashed_at&&row.parent===parent&&!(!parent&&!sharedMode&&row.shared_root)))&&
      // A document's own pictures are found by search but left out of lists; they open inside the document.
      (hear||searching||!row.attached)&&
      (row.name.toLowerCase().includes(query)||Boolean(inside?.has(row.id))||(row.labels??[]).some(label=>label.toLowerCase().includes(query)))&&(!type||typeOf(row)===type));
    // Use the whole inventory so search never changes a folder's size. Worked out once per list, not per keystroke.
    if(sizesFor!==items){
      sizesFor=items;folderTotals=new Map();folderContents=new Map();
      for(const file of items){
        if(file.trashed_at||!file.parent)continue;
        if(!file.attached)folderContents.set(file.parent,(folderContents.get(file.parent)||0)+1);
        if(file.bytes!==null)for(const folder of ancestry(file.parent)||[])folderTotals.set(folder.id,(folderTotals.get(folder.id)||0)+file.bytes);
      }
    }
    const totals=folderTotals,contents=folderContents;
    const bytes=row=>row.bytes??totals.get(row.id)??0,time=row=>itemTime(row)||0;
    const by=recent?'date':sort.value;
    const compare={name:sortName,reverse:(a,b)=>sortName(b,a),date:(a,b)=>time(b)-time(a),oldest:(a,b)=>time(a)-time(b),size:(a,b)=>bytes(b)-bytes(a),smallest:(a,b)=>bytes(a)-bytes(b)}[by];
    rows.sort((a,b)=>Number(b.bytes===null)-Number(a.bytes===null)||compare(a,b)||sortName(a,b));
    if(recent)rows.length=Math.min(rows.length,60);
    // Long results (search, trash, your files) draw 300 rows at a time.
    const shape=[view,parent,query,type,by].join('\n');
    if(shape!==shownFor){shownFor=shape;shown=300;}
    const total=rows.length;
    if(rows.length>shown)rows.length=shown;
    more.hidden=total<=rows.length;
    more.textContent='Show '+Math.min(300,total-rows.length)+' more of '+(total-rows.length);
    // Photos get a small preview the first time an editor sees them, a few at a time.
    if(!trash&&!hear)for(const row of rows.filter(row=>typeOf(row)==='image'&&!row.thumbnail&&row.editable&&!row.url&&row.bytes<=20_000_000).slice(0,3))
      makeThumbnail(row.id).then(made=>{if(made){row.thumbnail=1;if(active())draw();}});
    for(const head of panel.querySelectorAll('[data-sort]')){
      const [down,up]={name:['reverse','name'],date:['date','oldest'],size:['size','smallest']}[head.dataset.sort];
      head.disabled=recent;
      head.lastElementChild.textContent=by===up?'↑':by===down?'↓':'';
      head.setAttribute('aria-label','Sort by '+head.firstChild.textContent.toLowerCase()+(by===up?', ascending':by===down?', descending':''));
    }
    sort.hidden=recent;
    // Selection stays through redraws (rename, star, live updates) for the items still shown.
    const visible=new Set(rows.map(row=>row.id)),anchorId=anchorRow;
    for(const id of selected)if(!visible.has(id))selected.delete(id);
    anchor=anchorId&&visible.has(anchorId)?rows.findIndex(row=>row.id===anchorId):null;
    list.innerHTML=rows.map(row=>{
      // A shortcut looks and opens like what it points at.
      const shortcut=row.kind==='shortcut',to=shortcut?byId.get(row.target):row,lost=shortcut&&(!to||to.trashed_at);
      const folder=row.bytes===null,kind=lost?'file':typeOf(to),pdf=kind==='pdf';
      const badge=(row.restricted?'<span class="library-badge" title="Restricted to people added by name">'+icon('lock')+'</span>':
        row.shared?'<span class="library-badge" title="Shared">'+icon('users')+'</span>':'')+
        (row.starred?'<span class="library-badge library-starred" title="Starred">'+icon('star')+'</span>':'')+
        (row.held_at?'<span class="library-badge" title="On hold">'+icon('shield')+'</span>':'')+
        (kept.has(row.id)?'<span class="library-badge" title="Available offline">'+icon('download')+'</span>':'')+
        (row.labels??[]).map(name=>'<span class="library-label">'+esc(name)+'</span>').join('');
      const glyph=kind==='image'&&to?.thumbnail?'<img class="library-thumb" alt="" loading="lazy" src="/api/staff/library/'+to.id+'?thumbnail=1&amp;v='+to.revision+'">':typeIcon(kind);
      const label=(shortcut?'<span class="library-shortcut" title="Shortcut">'+glyph+'</span>':glyph)+'<span>'+esc(row.name)+'</span>'+badge;
      const to_folder=to?.bytes===null;
      const url=lost?'#':to.link??(to_folder||opens(to)?href(to.id):to.url??fileUrl(to.id));
      const attrs=lost?'data-lost':to.link?'target="_blank" rel="noopener noreferrer"':opens(to)?'data-native':pdf?'data-library-pdf data-chat-pdf="'+to.id+'" data-pdf-title="'+esc(to.name)+'"':to_folder?'':'data-preview';
      const who=!row.modified_by?'':row.modified_by_id===me.user?'you':row.modified_by;
      const verb=validTime(row.trashed_at)?'Trashed':validTime(row.modified_at)?'Modified':'Added',when=shortTime(itemTime(row));
      // A folder shows the total size of everything inside it, and how many items it holds directly.
      const count=contents.get(row.id)||0,items=count+(count===1?' item':' items');
      const amount=!folder?size(row.bytes):count?size(bytes(row)):'Empty';
      const snippet=inside?.get(row.id)&&!row.name.toLowerCase().includes(query)?'<small class="library-snippet">'+marked(inside.get(row.id),found.terms)+'</small>':'';
      const where=searching||recent||trash?'<small class="library-where">'+(row.parent&&!ancestry(row.parent)?'In a folder in trash':'In '+esc(place(row.parent).join(' › ')))+'</small>':'';
      return `<li class="library-item" data-row="${row.id}" ${row.color?'data-color="'+row.color+'"':''} draggable="${Boolean(!trash&&row.editable)}" ${folder&&!trash?'data-target="'+row.id+'"':''}>
        <input type="checkbox" value="${row.id}" aria-label="Select ${esc(row.name)}">
        <div>${trash?`<span class="library-link">${label}</span>`:`<a class="library-link" href="${url}" draggable="false" ${attrs}>${label}</a>`}${where}${snippet}
        <small class="library-meta">${trash?verb+' ':''}${when}${who?' by '+esc(who):''} · ${amount}${folder&&count?' · '+items:''}</small></div>
        <span class="library-live"></span>
        <span class="library-when" title="${verb} ${fullTime(itemTime(row))}${who?' by '+esc(who):''}">${when}${who?' <small>'+esc(who)+'</small>':''}</span>
        <span class="library-size" title="${folder?items+' · ':''}${size(bytes(row))}">${amount}</span>
        ${trash?(row.editable?'<button type="button" class="button outline" data-restore>Restore</button>':'')+(row.editable&&!row.held_at?iconButton('trash','Delete “'+row.name+'” forever',{attributes:'data-forever class="danger"'}):''):iconButton('ellipsis','Actions for '+row.name,{attributes:'data-more aria-haspopup="menu" aria-expanded="false"'})}</li>`;
    }).join('')||`<li class="library-empty">${emptyState(crumbs,query)}</li>`;
    find('[data-create]').hidden=!canAdd();
    actions();paintEditing();
    if(focused&&rows.length)focusRow(Math.max(0,rows.findIndex(row=>row.id===focused)));
  }
  async function run(work,refresh=true){
    if(busy)throw new Error('Wait for the current operation to finish.');
    busy=true;
    panel.setAttribute('aria-busy','true');
    status.textContent='Working…';
    try{
      const message=await work();
      if(refresh&&active()){
        data={...data,...await listFrom(data,'?items=1',listen)};
        if(active())draw();
      }
      status.textContent=message||'';
    }catch(error){status.textContent=error.message;throw error;}
    finally{busy=false;panel.removeAttribute('aria-busy');}
  }
  const report=error=>{status.textContent=error.message;};
  // Trash, Restore and Delete forever show their result at once, as the server will save it; a failure puts the list back.
  function applyLocally(action,ids){
    const now=Date.now(),chosen=new Set(ids),before=data;
    const inside=(test)=>{
      const found=new Set(ids);
      for(let grew=true;grew;){
        grew=false;
        for(const row of data.items)if(!found.has(row.id)&&found.has(row.parent)&&test(row)){found.add(row.id);grew=true;}
      }
      return found;
    };
    let items;
    if(action==='delete'){
      const gone=inside(()=>true);
      items=data.items.filter(row=>!gone.has(row.id));
    }else if(action==='trash'){
      const moved=inside(row=>!row.trashed_at);
      items=data.items.map(row=>moved.has(row.id)&&!row.trashed_at?{...row,trashed_at:now,revision:row.revision+1,...(chosen.has(row.id)?{modified_at:now,modified_by_id:me.user}:{})}:row);
    }else if(action==='restore'){
      const times=new Map(ids.map(id=>[id,byId.get(id)?.trashed_at]));
      const back=new Set(ids);
      for(let grew=true;grew;){
        grew=false;
        for(const row of data.items)if(!back.has(row.id)&&back.has(row.parent)&&row.trashed_at&&row.trashed_at===(times.get(row.parent)??byId.get(row.parent)?.trashed_at)){back.add(row.id);times.set(row.id,row.trashed_at);grew=true;}
      }
      items=data.items.map(row=>back.has(row.id)&&row.trashed_at?{...row,trashed_at:null,revision:row.revision+1,...(chosen.has(row.id)?{modified_at:now,modified_by_id:me.user}:{})}:row);
    }else return ()=>{};
    data={...data,items};
    for(const id of ids)selected.delete(id);
    anchor=null;
    draw();actions();
    return ()=>{data=before;if(active()){draw();actions();}};
  }
  const edit=(action,ids,fields={},skipped=0)=>run(async()=>{
    const entries=ids.map(id=>byId.get(id));
    const expected=Object.fromEntries(entries.map(row=>[row.id,row.revision]));
    const undo=action==='trash'||action==='restore'?applyLocally(action,ids):null;
    let result;
    try{result=await api(path,jsonRequest('PUT',{action,ids,expected,...fields}));}
    catch(error){undo?.();throw error;}
    if(undo)invalidate('edit');
    // Undo puts back names that Keep both changed; what Replace sent to trash stays there, to restore from Trash.
    const renamed=fields.names?{names:Object.fromEntries(entries.filter(row=>fields.names[row.id]).map(row=>[row.id,row.name]))}:{};
    const inverse={rename:{action:'rename',name:entries[0].name},move:{action:'move',parent:entries[0].parent,...renamed},
      trash:{action:'restore'},restore:{action:'trash'}};
    const label={rename:'Renamed',move:'Moved',trash:'Trashed',restore:'Restored'}[action];
    const names=entries.length===1?entries[0].name:entries.length+' items';
    const suffix=action==='rename'?' → '+fields.name:action==='move'?' → '+(byId.get(fields.parent)?.name||'Library'):'';
    rememberFiles(me.user,label+' · '+names+suffix,entries,inverse[action],{action,...fields});
    const replaced=result?.replaced?.length;
    return {move:'Moved',rename:'Renamed',trash:'Moved to trash',restore:'Restored'}[action]+' · '+ids.length+
      (replaced?' · '+(replaced===1?'the one it replaced is':replaced+' it replaced are')+' in trash':'')+(skipped?' · '+skipped+' skipped':'');
  },action!=='trash'&&action!=='restore');
  // Deletes at once on screen; the live check then confirms with the saved list.
  async function removeForever(ids){
    const undo=applyLocally('delete',ids);
    let deleted=0;
    try{for(let at=0;at<ids.length;at+=500)deleted+=(await deleteForever(ids.slice(at,at+500))).deleted;}
    catch(error){undo();invalidate('sync');throw error;}
    invalidate('sync');
    return deleted;
  }
  let folderHash;
  // Start a file's download while the pointer is still on it. Reuse it only for a few seconds.
  const ahead=new Map();
  function prepare(row){
    void import('./library-studio.js').then(({warmEditor})=>warmEditor(typeOf(row))).catch(()=>{});
    const ready=ahead.get(row.id);
    if(ready&&Date.now()-ready.at<4000)return;
    const loaded=api(path+'/'+row.id+'?edit=1',listen);
    // Uploads without readable text fail here. Opening one shows its preview instead.
    loaded.catch(()=>{if(ahead.get(row.id)?.loaded===loaded)ahead.delete(row.id);});
    ahead.set(row.id,{at:Date.now(),loaded});
  }
  // Show which file is opening when it takes more than a moment. Back or Esc cancels.
  function openingScreen(row,cancel){
    const dialog=document.createElement('dialog');
    dialog.className='staff-dialog studio-opening';
    dialog.setAttribute('aria-label','Opening '+row.name);
    dialog.innerHTML=`<header>${iconButton('back','Cancel opening')}<span>${typeIcon(typeOf(row))}</span><strong>${esc(row.name)}</strong></header><p role="status">Opening…</p>`;
    let done=false;
    dialog.querySelector('button').onclick=()=>dialog.close();
    dialog.addEventListener('close',()=>{dialog.remove();if(!done)cancel();});
    const timer=setTimeout(()=>{dialogs.append(dialog);showDialog(dialog);},150);
    return ()=>{
      if(done)return;
      done=true;clearTimeout(timer);
      if(dialog.open)dialog.close();
    };
  }
  // Some files with a text name hold something else, so fall back to the ordinary preview.
  function previewFile(row){
    const link=document.createElement('a');
    link.href=fileUrl(row.id);
    return preview(row,link);
  }
  function openFile(row,fresh=false){
    const life=new AbortController(),stop=()=>life.abort();
    listen.signal.addEventListener('abort',stop,{once:true});
    const ready=openingScreen(row,stop);
    let loaded;
    if(!row.version){prepare(row);({loaded}=ahead.get(row.id));ahead.delete(row.id);}
    return import('./library-editors.js').then(async({openEditor})=>{
      if(!active()||life.signal.aborted)return;
      await openEditor(dialogs,row,life.signal,()=>{stale=inventory=true;},row.version?null:{fresh,
        place:()=>place(byId.get(row.id)?.parent??row.parent),
        rename:(name,revision)=>{byId.get(row.id).revision=revision;return edit('rename',[row.id],{name});},
        move:revision=>{byId.get(row.id).revision=revision;return moveDialog([row.id]);},
        copy:()=>copy(byId.get(row.id)),history:()=>showHistory(byId.get(row.id)??row),
        share:opener=>share(byId.get(row.id)??row,opener)},{loaded,ready});
      // While a file is open the address is its link, so a reload or bookmark returns to it.
      if(active()&&!row.version&&dialogs.querySelector('.native-editor[open]')){
        folderHash??=location.hash;
        history.replaceState(history.state,'',href(row.id));
      }
    }).catch(error=>{
      if(life.signal.aborted)return;
      if(error.status===415){ready();return previewFile(row);}
      report(error);
    }).finally(ready);
  }
  // Guests can only copy the link they opened. Everyone else sees who has access.
  const share=(row,opener)=>guest?openShareLink(location.hash,row.name,opener):
    import('./library-share.js').then(({openShareDialog})=>{
      if(active())openShareDialog(dialogs,row,{signal:listen.signal,changed:()=>{stale=inventory=true;}});
    }).catch(report);
  const showHistory=item=>import('./library-history.js').then(({openHistory})=>{
    if(active())return openHistory(dialogs,item,{signal:listen.signal,view:openFile,changed:()=>{stale=inventory=true;}});
  }).catch(report);
  // Names only need to differ between files of the same type (an upload has no kind).
  const namesIn=(folder,kind=null)=>data.items.filter(row=>!row.trashed_at&&row.parent===folder&&row.bytes!==null&&(row.kind??null)===kind).map(row=>row.name);
  // The database keeps names unique per folder and type, ignoring case: a folder, an upload and each kind of Library file.
  const typeKey=row=>row.bytes===null?'folder':row.kind??'upload';
  const sameType=(folder,key)=>data.items.filter(row=>!row.trashed_at&&(row.parent??null)===(folder??null)&&typeKey(row)===key);
  const holder=(folder,name,key,except)=>sameType(folder,key).find(row=>!except?.has(row.id)&&row.name.toLowerCase()===name.toLowerCase());
  const placeName=folder=>folder?'“'+(byId.get(folder)?.name??'that folder')+'”':rootName;
  // Works out what a move or restore does about names already used where items go: asks (or follows the saved choice) for each.
  // Resolves {ids, names, replace, skipped}, or null when the person cancels.
  async function resolveNames(items,where,operation){
    const decide=clashResolver(),moving=new Set(items.map(row=>row.id));
    const plan={ids:[],names:{},replace:false,skipped:0},clashes=[],claimed=new Map();
    const claim=(row,name)=>{
      const key=(where(row)??'')+'/'+typeKey(row);
      if(!claimed.has(key))claimed.set(key,new Set(sameType(where(row),typeKey(row)).filter(item=>!moving.has(item.id)).map(item=>item.name.toLowerCase())));
      const set=claimed.get(key),clash=set.has(name.toLowerCase());
      return {set,clash};
    };
    for(const row of items){
      const existing=holder(where(row),row.name,typeKey(row),moving);
      if(existing){clashes.push({row,existing});continue;}
      const {set,clash}=claim(row,row.name);
      // Two chosen items with one name going to the same folder: the second keeps both.
      if(clash)plan.names[row.id]=numberedName(row.name,set);
      set.add((plan.names[row.id]??row.name).toLowerCase());
      plan.ids.push(row.id);
    }
    for(const [index,{row,existing}] of clashes.entries()){
      const {set}=claim(row,row.name),keepName=numberedName(row.name,set);
      const replaceable=row.bytes!==null&&!existing.attached;
      const choice=await decide({name:row.name,keepName,where:placeName(where(row)),what:row.bytes===null?'this folder':'this '+typeName(typeOf(row)).toLowerCase(),
        operation,replaceable,remaining:clashes.length-index-1});
      if(choice===null)return null;
      if(choice==='skip'){plan.skipped++;continue;}
      plan.ids.push(row.id);
      if(choice==='keep'){plan.names[row.id]=keepName;set.add(keepName.toLowerCase());}
      else plan.replace=true;
    }
    if(!Object.keys(plan.names).length)delete plan.names;
    return plan;
  }
  function openRow(row){
    if(!row)return;
    if(opens(row))return openFile(row);
    list.querySelector('[data-row="'+row.id+'"] .library-link')?.click();
  }
  function nameDialog(row){
    const dialog=formDialog(dialogs,row?'Rename':'New folder',`<label class="field">Name<input name="name" value="${esc(row?.name||'')}" required maxlength="180" autocomplete="off" autofocus></label>
      ${row?'':'<small class="muted">In '+esc(place(parent).join(' › '))+'</small>'}`,
      async form=>{
        // A name already used by the same type asks Keep both, Replace (not for folders) or Skip, or follows the saved choice.
        let name=form.get('name').trim(),replace=false;
        const folder=row?row.parent??null:parent,key=row?typeKey(row):'folder';
        const existing=name&&holder(folder,name,key,row?new Set([row.id]):null);
        if(existing){
          const keepName=numberedName(name,sameType(folder,key).filter(item=>item.id!==row?.id).map(item=>item.name));
          const choice=await clashResolver()({name,keepName,where:placeName(folder),what:row?'this '+(row.bytes===null?'folder':typeName(typeOf(row)).toLowerCase()):'the new folder',
            operation:row?'rename':'create',replaceable:key!=='folder'&&!existing.attached,remaining:0});
          if(choice===null||choice==='skip')throw new Error('“'+name+'” is already used here. Choose another name.');
          if(choice==='keep')name=keepName;else replace=true;
        }
        if(row)return edit('rename',[row.id],{name,...(replace?{replace:true}:{})});
        return run(async()=>{
          const result=await api(path,jsonRequest('POST',{name,parent}));
          search.value='';
          rememberFiles(me.user,'Created folder · '+name,[{id:result.id,revision:0}],{action:'trash'},{action:'restore'},true);
        });
      },{label:row?'Rename':'Create'});
    // Select the name without its extension, so the file type is kept by default.
    const field=dialog.querySelector('[name=name]'),dot=row&&row.bytes!==null&&(!row.kind||row.kind==='text')?row.name.lastIndexOf('.'):-1;
    field.focus();field.setSelectionRange(0,dot>0?dot:field.value.length);
    return dialog;
  }
  // A link has nothing to edit but its name and address, so a dialog replaces the editor.
  function linkDialog(row){
    return formDialog(dialogs,row?'Edit link':'New link',`<label class="field">Web address<input name="url" inputmode="url" value="${esc(row?.link||'')}" required maxlength="4096" placeholder="https://" autocomplete="off" autocapitalize="none" spellcheck="false" autofocus></label>
      ${row?'':'<label class="field">Name (optional)<input name="name" maxlength="180" autocomplete="off"></label><small class="muted">In '+esc(place(parent).join(' › '))+'</small>'}`,
      form=>run(async()=>{
        const url=form.get('url');
        if(row){
          await api(path+'/'+row.id,jsonRequest('PATCH',{revision:byId.get(row.id)?.revision,content:{url}}));
          return 'Link updated';
        }
        // Without a name, use the website's.
        const site=url.trim().replace(/^[a-z]+:\/\//i,'').replace(/^www\./i,'').split(/[/?#]/,1)[0];
        const name=form.get('name').trim()||freeName(site||'Link',namesIn(parent,'link'));
        const result=await api(path,jsonRequest('POST',{name,parent,kind:'link',url}));
        search.value='';filter.value='';
        rememberFiles(me.user,'Created link · '+name,[{id:result.id,revision:0}],{action:'trash'},{action:'restore'},true);
        return 'Created “'+name+'”';
      }),{label:row?'Save':'Create'});
  }
  // Create straight away and name the file in its title, as in other online editors.
  async function createFile(kind){
    if(busy)return;
    if(kind==='link')return linkDialog();
    const type=kinds[kind][0].toLowerCase(),taken=namesIn(parent,kind);
    // Fetch the editor engine while the file is being created. Importing library-editors.js here as well
    // let WebKit hand openFile an unfinished module ("Cannot access 'symbols' before initialization").
    void import('./library-studio.js').then(({warmEditor})=>warmEditor(kind)).catch(()=>{});
    let created;
    await run(async()=>{
      for(let attempt=0;;attempt++){
        const name=freeName(kind==='text'?'Untitled.txt':'Untitled '+type,taken);
        try{
          const result=await api(path,jsonRequest('POST',{name,parent,kind}));
          created={id:result.id,name};
          // The reply holds the new file, so opening it needs no second request.
          if(result.file)ahead.set(result.id,{at:Date.now(),loaded:Promise.resolve(result.file)});
          break;
        }catch(error){if(error.status!==409||attempt>4)throw error;taken.push(name);}
      }
      search.value='';filter.value='';
      rememberFiles(me.user,'Created '+type+' · '+created.name,[{id:created.id,revision:0}],{action:'trash'},{action:'restore'},true);
      // Add the row here and open it. The next live check brings the saved details.
      const now=Date.now(),mine=data.items.find(row=>row.modified_by_id===me.user);
      data={...data,items:[...data.items,{id:created.id,parent,name:created.name,kind,bytes:0,created_at:now,modified_at:null,trashed_at:null,
        revision:0,editable:1,modified_by:mine?.modified_by??null,modified_by_id:me.user}]};
      stale=inventory=true;
      if(active())draw();
    },false);
    if(active()&&byId.has(created.id))await openFile(byId.get(created.id),true);
  }
  const copy=row=>run(async()=>{
    const name=freeName('Copy of '+row.name,namesIn(row.parent,row.kind??null));
    const result=await api(path,jsonRequest('POST',{copy:row.id,name,parent:row.parent}));
    rememberFiles(me.user,'Copied · '+row.name,[{id:result.id,revision:0}],{action:'trash'},{action:'restore'},true);
    return 'Created “'+name+'”';
  });
  function createMenu(button){
    openMenu(button,'Create new',[
      ...Object.entries(kinds).map(([kind,[label,note]])=>({label,note,icon:typeIcon(kind),run:()=>createFile(kind).catch(report)})),'-',
      {label:'From a template…',note:'Agendas, budgets, sign-up forms and the Templates folder',icon:icon('copy'),run:()=>templatesDialog(dialogs,{items:data.items,parent,freeName,namesIn,report,
        created:async result=>{await run(async()=>'Created from a template.');const row=byId?.get(result.id);if(row&&active())void openFile(row);}})},
      {label:'Folder',icon:typeIcon('folder'),run:()=>nameDialog()},
      {label:'Upload files',note:data.drive?.connected?'Up to '+size(data.drive.max)+' each; over '+size(data.maxFile)+' go to Google Drive':data.storage?.available?'Up to '+size(data.maxLarge??data.maxFile)+' each':data.storage===undefined?'Checking storage…':'Paused until storage is verified',icon:icon('share'),run:()=>{if(!busy&&(data.storage?.available||data.drive?.connected))picker.click();}},
      {label:'Upload folder',note:'Keeps the folders inside it',icon:typeIcon('folder'),run:()=>{if(!busy&&(data.storage?.available||data.drive?.connected))folderPicker.click();}},
      {label:'Import and convert',note:'Word, Excel, PowerPoint, CSV, or a ZIP such as a Google Drive export',icon:icon('upload'),run:()=>{if(!busy&&(data.storage?.available||data.drive?.connected))importer.click();}},
      {label:'Import from Google Drive link',note:'A file or folder shared as “Anyone with the link”',icon:icon('link'),run:()=>{if(busy)status.textContent='Wait for the current operation to finish.';else googleDialog();}}
    ],panel);
  }
  function itemMenu(row,anchor){
    const folder=row.bytes===null,native=kinds[row.kind]&&row.kind!=='text',can=row.editable;
    const wrap=work=>()=>Promise.resolve(work()).catch(report);
    openMenu(anchor,'Actions for '+row.name,[
      row.id!==parent?{label:'Open',icon:typeIcon(typeOf(row)),run:()=>folder?location.hash=href(row.id):openRow(row)}:null,
      hear?null:{label:guest?'Share link':'Share…',note:guest?'':row.editable?'People, staff access and links':'See who has access',icon:icon('share'),run:()=>share(row,anchor.opener??anchor)},
      row.link?{label:'Copy web address',icon:icon('link'),run:()=>navigator.clipboard.writeText(row.link).then(()=>{status.textContent='Web address copied.';},()=>{status.textContent='Could not copy the web address.';})}:null,
      can&&row.link?{label:'Edit link',icon:icon('edit'),run:()=>linkDialog(row)}:null,
      row.source?{label:'Open in Google Drive',note:'Where it was imported from',icon:icon('link'),run:()=>window.open(row.source,'_blank','noopener')}:null,
      can&&fromGoogle(row)?{label:'Update from Google Drive',note:'Replaces it with the Google file as it is now',icon:icon('refresh'),run:wrap(()=>updateFromGoogle([row]))}:null,
      can?{label:'Rename',icon:icon('edit'),run:()=>nameDialog(row)}:null,
      can?{label:'Move to…',icon:icon('move'),run:()=>moveDialog([row.id])}:null,
      can&&!folder?{label:'Make a copy',icon:icon('copy'),run:wrap(()=>copy(row))}:null,
      canAdd()&&!folder&&!row.kind&&officeKind(row.name)?{label:'Convert to Library file',note:'Makes an editable copy beside it',icon:typeIcon(officeKind(row.name)),run:wrap(()=>convertRow(row))}:null,
      folder||row.link?null:{label:native?'Save ACS copy':'Download',icon:icon('download'),href:row.url??fileUrl(row.id),download:savedName(row)},
      hear||guest?null:{label:'History',icon:icon('history'),run:()=>showHistory(row)},
      ...(hear||guest?[]:['-',
        {label:row.starred?'Remove star':'Star',icon:icon('star'),run:wrap(()=>act(row.starred?'unstar':'star',[row]))},
        row.kind==='shortcut'||sharedMode?null:{label:'Add shortcut to…',note:'Opens this from another folder',icon:icon('link'),run:()=>shortcutDialog(row)},
        can?{label:'Color…',note:row.color?colors[row.color]:'',icon:icon('highlight'),run:()=>colorDialog(dialogs,[row],refresh)}:null,
        can?{label:'Labels…',note:(row.labels??[]).join(', '),icon:icon('bookmark'),run:()=>labelsDialog(dialogs,[row],knownLabels(),refresh)}:null,
        !folder&&!row.link&&row.kind!=='shortcut'?{label:kept.has(row.id)?'Remove offline copy':'Make available offline',icon:icon('download'),run:wrap(()=>keepOffline(row))}:null,
        !folder&&(me.admin||row.role==='owner')?{label:'Who opened it',icon:icon('eye'),run:wrap(()=>auditDialog(dialogs,row,listen.signal))}:null,
        me.admin?{label:row.held_at?'Release hold':'Place a hold',note:row.held_at?'On hold':'Keep from deletion',icon:icon('shield'),run:()=>holdDialog(dialogs,[row],refresh)}:null]),
      ...(can&&!row.held_at?['-',{label:'Move to trash',icon:icon('trash'),danger:true,run:wrap(()=>act('trash',[row]))}]:[])
    ].filter(Boolean),panel);
  }
  // More in the selection toolbar: the item's own menu for one item, and what applies to all of them for several.
  function selectionMenu(items,button){
    if(!items.length)return;
    if(items.length===1)return itemMenu(items[0],button);
    const can=items.every(row=>row.editable),starred=items.every(row=>row.starred);
    const wrap=work=>()=>Promise.resolve(work()).catch(report);
    openMenu(button,'More actions for '+items.length+' items',[
      {label:starred?'Remove star':'Star',icon:icon('star'),run:wrap(()=>act(starred?'unstar':'star',items))},
      can?{label:'Color…',icon:icon('highlight'),run:()=>colorDialog(dialogs,items,refresh)}:null,
      can?{label:'Labels…',icon:icon('bookmark'),run:()=>labelsDialog(dialogs,items,knownLabels(),refresh)}:null,
      items.some(row=>row.editable&&fromGoogle(row))?{label:'Update from Google Drive',note:items.filter(row=>row.editable&&fromGoogle(row)).length+' made from Google files',icon:icon('refresh'),run:wrap(()=>updateFromGoogle(items.filter(row=>row.editable&&fromGoogle(row))))}:null,
      me.admin?{label:items.every(row=>row.held_at)?'Release hold':'Place a hold',note:'Keep from deletion',icon:icon('shield'),run:()=>holdDialog(dialogs,items,refresh)}:null,
      ...(can&&items.every(row=>!row.held_at)?['-',{label:'Move to trash',icon:icon('trash'),danger:true,run:wrap(()=>act('trash',items))}]:[])
    ].filter(Boolean),panel);
  }
  const refresh=()=>run(async()=>'Saved.');
  const knownLabels=()=>[...new Set(data.items.flatMap(row=>row.labels??[]))].sort();
  async function keepOffline(row){
    const on=!kept.has(row.id);
    status.textContent=on?'Saving “'+row.name+'” on this device…':'Removing the offline copy…';
    kept=await offline.keep(me.user,row,on);
    status.textContent=on?'“'+row.name+'” opens without a connection on this device.':'Offline copy removed.';
    draw();
  }
  // A shortcut goes in a folder of the person's choosing, using the same folder browser as Move.
  const shortcutDialog=row=>moveDialog([row.id],{title:'Add a shortcut to “'+row.name+'”',label:'Add shortcut here',pick:async target=>{
    const name=freeName(row.name,data.items.filter(item=>!item.trashed_at&&item.parent===target&&item.kind==='shortcut').map(item=>item.name));
    await run(async()=>{await api(path,jsonRequest('POST',{name,kind:'shortcut',target:row.id,parent:target}));return 'Shortcut added.';});
  }});
  // Moves items, settling names already used in the destination first. False when the person cancelled.
  async function moveItems(items,target){
    const plan=await resolveNames(items,()=>target,'move');
    if(!plan)return false;
    if(!plan.ids.length){status.textContent='Nothing was moved: '+(plan.skipped===1?'its name is':'their names are')+' already used there.';return true;}
    await edit('move',plan.ids,{parent:target,...(plan.names?{names:plan.names}:{}),...(plan.replace?{replace:true}:{})},plan.skipped);
    return true;
  }
  // Browse folders one level at a time instead of reading one long list of paths.
  function moveDialog(ids,options={}){
    const items=ids.map(id=>byId.get(id)),origin=items[0].parent;
    let target=ancestry(origin)?origin:null;
    const here=()=>items.every(row=>row.parent===target);
    if(options.pick)target=parent;
    return formDialog(dialogs,options.title??'Move '+(items.length===1?'“'+items[0].name+'”':items.length+' items'),
      '<nav class="library-path" aria-label="Destination"></nav><ul class="library-folders"></ul>',
      async()=>{
        if(options.pick)return options.pick(target);
        if(here())throw new Error('Already in this folder. Choose another one.');
        if(!await moveItems(items.filter(row=>row.parent!==target),target))throw new Error('Nothing was moved.');
      },{label:options.label??'Move here',confirmDiscard:()=>true,mount:form=>{
        const trail=form.querySelector('nav'),folders=form.querySelector('ul'),submit=form.querySelector('[type=submit]');
        const show=()=>{
          const crumbs=[{id:'',name:'Team Library'},...ancestry(target)];
          trail.innerHTML=crumbs.map((row,i)=>i===crumbs.length-1?'<strong aria-current="true">'+esc(row.name)+'</strong>':`<button type="button" data-folder="${row.id}">${esc(row.name)}</button><span aria-hidden="true">${icon('chevron')}</span>`).join('');
          const inside=data.items.filter(row=>row.bytes===null&&!row.trashed_at&&row.parent===target).sort(sortName);
          folders.innerHTML=inside.map(row=>`<li><button type="button" data-folder="${row.id}" ${ids.includes(row.id)?'disabled':''}>${typeIcon('folder')}<span>${esc(row.name)}</span>${icon('chevron')}</button></li>`).join('')||'<li class="muted">No folders inside. Choose Move here to use this one.</li>';
          // A disabled submit button would read as a save in progress.
          submit.setAttribute('aria-disabled',String(!options.pick&&here()));
        };
        form.addEventListener('click',event=>{
          const choice=event.target.closest('[data-folder]');
          if(!choice)return;
          target=choice.dataset.folder||null;show();
          (folders.querySelector('button:enabled')??submit).focus({preventScroll:true});
        });
        show();
      }});
  }
  async function act(action,items){
    if(busy)return;
    const ids=items.map(row=>row.id);
    if(action==='clear'){selected.clear();anchor=null;actions();return;}
    if(action==='rename')return nameDialog(items[0]);
    if(action==='move')return moveDialog(ids);
    if(action==='download')return run(()=>downloadFiles(items,listen.signal,text=>{status.textContent=text;}),false);
    if(action==='star'||action==='unstar')return run(async()=>{await star(ids,action==='star');return action==='star'?'Starred.':'Star removed.';});
    if(action==='delete'){
      if(!await confirmAction('Delete '+(items.length===1?'“'+items[0].name+'”':items.length+' items')+' forever? '+(items.some(row=>row.bytes===null)?'Everything inside goes too. ':'')+'This cannot be undone.',{label:'Delete forever',danger:true}))return;
      return run(async()=>{const deleted=await removeForever(ids);return deleted===1?'Deleted forever.':deleted+' items deleted forever.';},false);
    }
    const filled=items.some(row=>row.bytes===null&&data.items.some(child=>child.parent===row.id&&!child.trashed_at));
    if(action==='trash'&&!await confirmAction('Move '+(items.length===1?'“'+items[0].name+'”':items.length+' items')+(filled?' and everything in '+(items.length===1?'it':'them'):'')+' to trash for everyone who can open '+(items.length===1&&!filled?'it':'them')+'?',{label:'Move to trash',danger:true}))return;
    if(action==='restore'){
      const plan=await resolveNames(items,row=>row.parent??null,'restore');
      if(!plan)return;
      if(!plan.ids.length){status.textContent='Nothing was restored: '+(plan.skipped===1?'its name is':'their names are')+' already used.';return;}
      if(active())await edit('restore',plan.ids,{...(plan.names?{names:plan.names}:{}),...(plan.replace?{replace:true}:{})},plan.skipped);
      return;
    }
    if(active())await edit(action,ids);
    if(active()&&action==='trash'&&ids.includes(parent))location.hash=href(items[0].parent);
  }
  // Deletes everything in trash the person can delete; items on hold stay.
  async function emptyTrash(){
    const ids=rows.filter(row=>row.trashed_at&&row.editable&&!row.held_at).map(row=>row.id);
    if(!ids.length)return;
    const kept=rows.length-ids.length;
    if(!await confirmAction(`Delete ${ids.length===1?'1 item':ids.length+' items'} in trash forever, with everything inside them? This cannot be undone.${kept?' '+(kept===1?'1 item stays':kept+' items stay')+' because it is on hold or you cannot edit it.':''}`,{label:'Empty trash',danger:true}))return;
    return run(async()=>{
      const deleted=await removeForever(ids);
      selected.clear();
      return deleted===1?'Deleted forever.':deleted+' items deleted forever.';
    },false);
  }
  // Uploads and imports keep going when the person leaves the Library; leaving asks whether to continue or cancel them.
  // The open Library, wherever it is, refreshes when one ends.
  function background(label,work){
    const job=startUpload(label,work,{scope:'library',done:()=>window.dispatchEvent(new Event('acs-library-uploaded'))});
    attach(job,status);
    return job.promise;
  }
  async function upload(files,destination=parent){
    if(!files.length)return;
    if(files.length>1000){status.textContent='Upload up to 1,000 files at a time.';return;}
    const {maxFile,maxLarge}=data;
    // Names already used by uploads here are settled before anything is sent: Keep both, Replace or Skip.
    const decide=clashResolver(),taken=new Set(sameType(destination,'upload').map(row=>row.name.toLowerCase()));
    const plan=[],clashes=[];
    for(const file of files){
      const existing=holder(destination,file.name,'upload');
      if(existing)clashes.push({file,existing});
      else{const name=numberedName(file.name,taken);taken.add(name.toLowerCase());plan.push({file,name});}
    }
    let skipped=0;
    for(const [index,{file,existing}] of clashes.entries()){
      const keepName=numberedName(file.name,taken);
      const choice=await decide({name:file.name,keepName,where:placeName(destination),what:'this file',operation:'upload',
        replaceable:!existing.attached,remaining:clashes.length-index-1});
      if(choice===null){status.textContent='Upload cancelled.';return;}
      if(choice==='skip'){skipped++;continue;}
      // A replacing upload arrives under a free name, then takes the name as the old file goes to trash, in one write.
      taken.add(keepName.toLowerCase());
      plan.push({file,name:keepName,...(choice==='replace'?{replaces:file.name}:{})});
    }
    if(!plan.length){status.textContent='Nothing was uploaded: '+(skipped===1?'its name is':'their names are')+' already used here.';return;}
    await background(plan.length===1?'Uploading '+plan[0].name:'Uploading '+plan.length+' files',async({signal,progress})=>{
      const failed=[],uploaded=[];
      let replaced=0;
      for(const [index,{file,name,replaces}] of plan.entries()){
        const label='Uploading '+(index+1)+' of '+plan.length+' · '+name;
        progress(label);
        try{
          const {uploadFile}=await import('./library-upload.js');
          const result=await uploadFile(file,{parent:destination,name,signal,maxFile,maxLarge,drive:data.drive,progress:percent=>progress(label,percent)});
          let saved=name;
          if(replaces){
            try{
              await api(path,jsonRequest('PUT',{action:'rename',ids:[result.id],expected:{[result.id]:0},name:replaces,replace:true}));
              saved=replaces;replaced++;
            }catch(error){failed.push('“'+name+'” was uploaded beside the one already here, which was not replaced — '+error.message);}
          }
          uploaded.push({id:result.id,revision:replaces&&saved===replaces?1:0,name:saved});
          if(/^image\//.test(file.type)&&file.size<=20_000_000)void makeThumbnail(result.id,file);
        }catch(error){if(!signal.aborted)failed.push(file.name+' — '+error.message);}
        if(signal.aborted)break;
      }
      if(uploaded.length)rememberFiles(me.user,'Uploaded · '+(uploaded.length===1?uploaded[0].name:uploaded.length+' files'),uploaded,{action:'trash'},{action:'restore'},true);
      if(signal.aborted)throw signal.reason;
      const notes=[replaced?(replaced===1?'1 earlier file is':replaced+' earlier files are')+' in trash':'',skipped?skipped+' skipped':''].filter(Boolean);
      return failed.length?failed.join(' · '):'Upload complete.'+(notes.length?' '+notes.join(' · ')+'.':'');
    });
  }
  follow('library',status,route=>/^(team\/coord\/library|files)(\/|$)/.test(route));
  // Coming back from connecting Google Drive.
  const driveResult=new URLSearchParams(location.search).get('drive');
  if(driveResult){
    status.textContent={connected:'Google Drive is connected. Files over '+size(data.maxFile)+' now go there.',cancelled:'Google Drive was not connected.',
      expired:'That took too long. Choose Connect Google Drive again.',refused:'Google did not allow ACS to add files to Drive. Choose Connect Google Drive and allow it.'}[driveResult]??'';
    history.replaceState(history.state,'',location.pathname+location.hash);
  }
  window.addEventListener('acs-library-uploaded',async()=>{
    if(!active())return;
    try{data={...data,...await listFrom(data,'?items=1',listen)};if(active())draw();}catch{}
  },listen);
  find('[data-create]').onclick=event=>createMenu(event.currentTarget);
  find('[data-activity]').onclick=()=>showHistory(null);
  find('[data-activity]').hidden=guest;
  find('[data-library-settings]').hidden=guest;
  find('[data-library-settings]').onclick=()=>librarySettingsDialog(dialogs,choice=>{status.textContent='When a name is already used: '+choice+'.';});
  const rules=find('[data-rules]');
  if(rules)rules.onclick=()=>policyDialog(dialogs,listen.signal).catch(report);
  // Files shared to ACS from another app, or opened with it, wait to be placed in a folder.
  inbox().then(files=>{
    if(!files.length||!active())return;
    const banner=document.createElement('div');
    banner.className='library-inbox';
    banner.setAttribute('role','region');banner.setAttribute('aria-label','Files shared to ACS');
    banner.innerHTML=`<span>${icon('upload')}<strong>${files.length===1?'“'+esc(files[0].name)+'”':files.length+' files'}</strong> shared to ACS</span>
      <button type="button" class="button primary" data-place>Upload to this folder</button><button type="button" class="button outline" data-discard>Discard</button>`;
    find('.library-main').prepend(banner);
    banner.querySelector('[data-place]').onclick=async()=>{
      if(!canAdd()){status.textContent='Open a folder you can add to, then choose Upload to this folder.';return;}
      banner.remove();await clearInbox();await upload(files);
    };
    banner.querySelector('[data-discard]').onclick=async()=>{banner.remove();await clearInbox();};
  });
  find('.library-title').onclick=event=>{
    if(event.target.closest('[data-empty-trash]'))return emptyTrash().catch(report);
    const button=event.target.closest('[data-folder-menu]');
    if(button)itemMenu(byId.get(parent),button);
  };
  find('.library-heads').onclick=event=>{
    const head=event.target.closest('[data-sort]')?.dataset.sort;
    if(!head)return;
    const [first,second]={name:['name','reverse'],date:['date','oldest'],size:['size','smallest']}[head];
    sort.value=sort.value===first?second:first;
    sort.onchange();
  };
  picker.onchange=()=>{upload([...picker.files]).catch(report);picker.value='';};
  importer.onchange=()=>{bring([...importer.files],true).catch(report);importer.value='';};
  folderPicker.onchange=()=>{bring([...folderPicker.files],false).catch(report);folderPicker.value='';};
  // Names already used in a folder, so imported items get free names. Folders can be reused.
  const usedNames=(folder,kind,rows)=>{
    const found=data.items.filter(row=>!row.trashed_at&&row.parent===folder&&(kind==='folder'?row.bytes===null:row.bytes!==null&&(row.kind??null)===(kind??null)));
    return rows?found:found.map(row=>row.name);
  };
  // Imports a Google Drive file or folder from its link. For a folder, asks whether to include its subfolders.
  function googleDialog(){
    const destination=parent;
    formDialog(dialogs,'Import from Google Drive',`<label class="field">Google Drive, Docs, Sheets or Slides link<input name="link" inputmode="url" required maxlength="4096" placeholder="https://drive.google.com/…" autocomplete="off" autocapitalize="none" spellcheck="false" autofocus></label>
      <label class="staff-check"><input type="checkbox" name="convert" checked> Convert Google Docs, Sheets, Slides and Office files into Library files</label>
      <label class="staff-check"><input type="checkbox" name="skip" checked> Skip files already here, to finish an earlier import</label>
      <small class="muted">The file or folder must be shared in Google Drive as “Anyone with the link”. Photos and videos over 25 MB stay in Google Drive and open from there in the Library. Google Forms cannot be imported. Imported into ${esc(place(destination).join(' › '))}.</small>`,
      async form=>{
        const {describeGoogle}=await import('./library-import.js');
        const found=await describeGoogle(form.get('link'),listen.signal);
        const convert=form.get('convert')==='on',skipExisting=form.get('skip')==='on';
        if(found.type!=='folder'){setTimeout(()=>importGoogle(found,{convert,destination,skipExisting}).catch(report));return;}
        setTimeout(()=>folderChoice(found,convert,destination,skipExisting));
      },{label:'Continue'});
  }
  function folderChoice(found,convert,destination,skipExisting){
    const folders=found.items.filter(item=>item.type==='folder').length,files=found.items.length-folders;
    const count=(n,word)=>n+' '+word+(n===1?'':'s');
    formDialog(dialogs,'Import “'+found.name+'”',`<p>This folder holds ${count(files,'file')} and ${count(folders,'folder')}.</p>
      <fieldset><legend>What to import</legend><div class="stack">
        <label class="staff-check"><input type="radio" name="depth" value="all" ${folders?'checked':''}> Everything, including all subfolders and their contents</label>
        <label class="staff-check"><input type="radio" name="depth" value="top" ${folders?'':'checked'}> Only the files directly in this folder</label></div></fieldset>
      <small class="muted">A folder named “${esc(found.name)}” is made in ${esc(place(destination).join(' › '))}.</small>`,
      async form=>{const recursive=form.get('depth')==='all';setTimeout(()=>importGoogle(found,{convert,destination,recursive,skipExisting}).catch(report));},{label:'Import'});
  }
  async function importGoogle(found,{convert,destination,recursive=false,skipExisting=false}){
    await background('Importing from Google Drive',async({signal,progress})=>{
      const {googleFiles}=await import('./library-import.js');
      const picked=await googleFiles(found,{recursive,signal,progress});
      if(!picked.files.length)return 'Nothing to import.'+(picked.skipped.length?' Not imported: '+picked.skipped.join(' · '):'');
      if(picked.files.length>5000)return 'Choose up to 5,000 files at a time.';
      return importAll(picked.files,convert,destination,picked.skipped,{signal,progress,skipExisting,parallel:6,sources:picked.folders});
    });
  }
  // Imports files, folders and ZIP archives. With `convert`, Office and CSV files become Library files.
  async function bring(files,convert,destination=parent,skipped=[]){
    if(!files.length)return;
    if(files.length>5000){status.textContent='Choose up to 5,000 files at a time.';return;}
    await background(convert?'Importing '+(files.length===1?files[0].name:files.length+' files'):'Uploading '+(files.length===1?files[0].name:files.length+' files'),
      ({signal,progress})=>importAll(files,convert,destination,skipped,{signal,progress}));
  }
  async function importAll(files,convert,destination,skipped,{signal,progress,skipExisting=false,parallel=1,sources=null}){
    const {importFiles}=await import('./library-import.js');
    const result=await importFiles(files,{parent:destination,convert,maxFile:data.maxFile,maxLarge:data.maxLarge,drive:data.drive,names:usedNames,signal,skipExisting,parallel,sources,
      progress:message=>progress(message)});
    // What was made before a cancel stays, and can be undone.
    if(result.created.length)rememberFiles(me.user,(convert?'Imported · ':'Uploaded · ')+(result.created.length===1?result.created[0].name:result.created.length+(result.links?' items':' files')),result.created,{action:'trash'},{action:'restore'},true);
    if(signal.aborted)throw signal.reason;
    const count=(n,word)=>n+' '+word+(n===1?'':'s'),copied=result.created.length-result.links;
    const parts=[(convert?'Imported ':'Uploaded ')+[copied||!result.links?count(copied,'file'):'',result.links?count(result.links,'link'):'',result.folders?count(result.folders,'folder'):''].filter(Boolean).join(', ').replace(/, ([^,]*)$/,' and $1')+'.'];
    if(result.existing)parts.push(count(result.existing,'file')+' already here '+(result.existing===1?'was':'were')+' skipped.');
    if(result.links)parts.push('Photos and videos over 25 MB stay in Google Drive; their links open them there.');
    if(result.notes.length)parts.push('Changed to fit: '+result.notes.join(' · '));
    const failed=[...skipped,...result.failed];
    if(failed.length)parts.push('Not imported: '+failed.join(' · '));
    return parts.join(' ');
  }
  // Library files made from a Google Doc, Sheet, Slides presentation or Office file in Drive can be updated from it.
  const fromGoogle=row=>Boolean(row.source)&&['document','spreadsheet','presentation'].includes(row.kind);
  // Downloads each Google file again and saves it over the Library file. The file as it was stays in its version history.
  async function updateFromGoogle(rows){
    const named=rows.length===1?'“'+rows[0].name+'”':rows.length+' files';
    if(!await confirmAction('Replace '+named+' with '+(rows.length===1?'its Google file':'their Google files')+' as '+(rows.length===1?'it is':'they are')+' now, including tabs and pictures? Changes made here since the import are replaced; version history keeps '+(rows.length===1?'the file':'each file')+' as it is now.',{label:'Update'}))return;
    await background(rows.length===1?'Updating '+rows[0].name:'Updating '+rows.length+' files from Google Drive',async({signal,progress})=>{
      const {googleSource}=await import('./library-import.js');
      const updated=[],failed=[],notes=[];
      for(const [index,row] of rows.entries()){
        if(signal.aborted)break;
        progress('Updating '+(index+1)+' of '+rows.length+' · '+row.name);
        try{
          const entry=await googleSource(row.source,row.kind,row.name,{parent:row.parent,signal,upload:(file,folder)=>pictureFor(file,folder,signal,row.id)});
          const save=revision=>api(path+'/'+row.id,{...jsonRequest('PATCH',{revision,content:entry.content,refresh:true}),signal});
          // Someone saved it since the list loaded: save over the latest revision, which version history keeps.
          await save(row.revision).catch(async error=>{
            if(error.status!==409)throw error;
            return save((await api(path+'/'+row.id+'?edit=1',{signal})).revision);
          });
          updated.push(row.name);
          if(entry.notes.length)notes.push(row.name+': '+[...new Set(entry.notes)].join(', '));
        }catch(error){if(signal.aborted)break;failed.push(row.name+' — '+error.message);}
      }
      if(signal.aborted)throw signal.reason;
      return [updated.length?'Updated '+(updated.length===1?'“'+updated[0]+'”':updated.length+' files')+' from Google Drive.':'',
        notes.length?'Changed to fit: '+notes.join(' · '):'',failed.length?'Not updated: '+failed.join(' · '):''].filter(Boolean).join(' ');
    });
  }
  // A picture already beside the file with the same name and size is used again rather than copied a second time.
  async function pictureFor(file,folder,signal,owner){
    const same=usedNames(folder,null,true).find(row=>row.name.toLowerCase()===file.name.toLowerCase()&&row.bytes===file.size);
    if(same)return {id:same.id};
    const taken=usedNames(folder,null);
    for(let attempt=0;;attempt++){
      const body=new FormData();
      body.set('file',new File([file],freeName(file.name,taken),{type:file.type}));
      if(folder)body.set('parent',folder);
      if(owner)body.set('attach',owner);
      try{return await api(path,{method:'POST',body,signal});}
      catch(error){if(error.status!==409||attempt>4)throw error;taken.push(body.get('file').name);}
    }
  }
  async function convertRow(row){
    const {convertFile}=await import('./library-import.js');
    await run(async()=>{
      status.textContent='Converting '+row.name+'…';
      const response=await fetch(fileUrl(row.id),{cache:'no-store',signal:listen.signal});
      if(!response.ok)throw new Error('File unavailable. Refresh the Library.');
      const bytes=new Uint8Array(await response.arrayBuffer());
      const made=[],notes=[];
      const send=async(file,folder)=>{const body=new FormData();body.set('file',file);if(folder)body.set('parent',folder);return api(path,{method:'POST',body});};
      for(const entry of await convertFile(row.name,bytes,{parent:row.parent,signal:listen.signal,upload:send})){
        const taken=usedNames(row.parent,entry.kind);
        for(let attempt=0;;attempt++){
          const name=freeName(entry.name,taken);
          try{
            const result=await api(path,jsonRequest('POST',{name,parent:row.parent,kind:entry.kind,content:entry.content}));
            made.push({id:result.id,name,revision:0});break;
          }catch(error){if(error.status!==409||attempt>4)throw error;taken.push(name);}
        }
        notes.push(...entry.notes);
      }
      rememberFiles(me.user,'Converted · '+row.name,made,{action:'trash'},{action:'restore'},true);
      return 'Made '+made.map(item=>'“'+item.name+'”').join(', ')+'. The original stays as it was.'+(notes.length?' Changed to fit: '+[...new Set(notes)].join(', ')+'.':'');
    });
  }
  find('[data-actions]').onclick=event=>{
    const button=event.target.closest('[data-action]'),action=button?.dataset.action;
    if(action==='share')share(picked()[0],button);
    else if(action==='more')selectionMenu(picked(),button);
    else if(action)act(action,picked()).catch(report);
  };
  all.onchange=()=>{selected.clear();if(all.checked)for(const row of rows)selected.add(row.id);anchor=null;actions();};
  // Keep Shift-drag separate from native drag-to-move. Defer toolbar
  // layout changes until release so the rows stay under the pointer.
  let sweep=null,suppressClick=false;
  list.onpointerdown=event=>{
    suppressClick=false;
    const item=event.target.closest('[data-row]');
    if(!item||busy||!event.shiftKey||event.button!==0||event.target.closest('button'))return;
    sweep={id:event.pointerId,start:rows.indexOf(byId.get(item.dataset.row)),x:event.clientX,y:event.clientY,
      base:event.ctrlKey||event.metaKey?[...selected]:[],before:[...selected],anchor};
    event.preventDefault();
  };
  document.addEventListener('pointermove',event=>{
    if(sweep?.id!==event.pointerId)return;
    if(sweep.end==null){
      if(Math.hypot(event.clientX-sweep.x,event.clientY-sweep.y)<5)return;
      list.setPointerCapture(event.pointerId);
      anchor=sweep.start;
    }
    const y=event.clientY;
    let end=0;
    while(end<rows.length-1&&list.children[end].getBoundingClientRect().bottom<y)end++;
    if(end===sweep.end)return;
    sweep.end=end;
    rangeTo(end,sweep.base);
    for(const box of list.querySelectorAll('input'))box.checked=selected.has(box.value);
  },listen);
  function finishSweep(event){
    if(sweep?.id!==event.pointerId)return;
    const current=sweep;
    sweep=null;
    if(current.end==null)return;
    suppressClick=true;
    if(event.type!=='pointerup'){
      selected.clear();
      for(const id of current.before)selected.add(id);
      anchor=current.anchor;
    }
    actions();focusRow(current.end);
  }
  for(const type of ['pointerup','pointercancel','lostpointercapture'])document.addEventListener(type,finishSweep,listen);
  list.addEventListener('click',event=>{
    if(suppressClick&&event.detail){event.preventDefault();event.stopImmediatePropagation();return;}
    const item=event.target.closest('[data-row]');
    if(!item||event.target.closest('button'))return;
    const box=item.querySelector('input'),index=rows.indexOf(byId.get(item.dataset.row));
    if(event.shiftKey||event.ctrlKey||event.metaKey){
      event.preventDefault();event.stopImmediatePropagation();
      if(event.shiftKey){
        anchor??=index;
        rangeTo(index,event.ctrlKey||event.metaKey?[...selected]:[]);
      }else{
        anchor=index;
        selected.has(box.value)?selected.delete(box.value):selected.add(box.value);
      }
      actions();focusRow(index);
      // A cancelled checkbox click restores its previous checked state.
      setTimeout(()=>{box.checked=selected.has(box.value);},0);
    }
  },true);
  let lastPointer='mouse';
  list.addEventListener('pointerdown',event=>{lastPointer=event.pointerType||'mouse';},listen);
  list.ondblclick=event=>{
    const item=event.target.closest('[data-row]');
    if(!item||trash||event.target.closest('a,button,input')||event.shiftKey||event.ctrlKey||event.metaKey)return;
    item.querySelector('.library-link')?.click();
  };
  // A click on the empty space around the list clears the selection.
  find('.library-main').addEventListener('click',event=>{
    if(selected.size&&(event.target===list||event.target.matches('.library-main,.library-foot,.library-empty')))act('clear',[]);
  },listen);
  list.oncontextmenu=event=>{
    const row=byId.get(event.target.closest('[data-row]')?.dataset.row);
    if(!row||trash||busy||event.shiftKey||event.pointerType==='touch')return;
    event.preventDefault();
    if(!selected.has(row.id)){selected.clear();selected.add(row.id);anchor=rows.indexOf(row);actions();}
    const point={x:event.clientX,y:event.clientY,opener:event.target.closest('[data-row]').querySelector('[data-more]')};
    selected.size>1?selectionMenu(picked(),point):itemMenu(row,point);
  };
  list.onclick=event=>{
    const create=event.target.closest('[data-new]');
    if(create){createFile(create.dataset.new).catch(report);return;}
    const item=event.target.closest('[data-row]');
    if(!item)return;
    const row=byId.get(item.dataset.row),link=event.target.closest('a');
    if(!event.target.closest('a,button,input')){
      // As in Google Drive, a click on a row selects it and a double-click opens it. A tap opens it.
      if(lastPointer==='touch'&&!trash){item.querySelector('.library-link')?.click();return;}
      const index=rows.indexOf(row);
      selected.clear();selected.add(row.id);anchor=index;
      actions();focusRow(index);
      return;
    }
    const more=event.target.closest('[data-more]');
    if(event.target.matches('input')){
      event.target.checked?selected.add(row.id):selected.delete(row.id);
      anchor=rows.indexOf(row);actions();
    }else if(more)itemMenu(row,more);
    else if(link?.hasAttribute('data-lost')){
      event.preventDefault();status.textContent='What this shortcut points to was moved to trash or is no longer shared with you.';
    }else if(link?.hasAttribute('data-native')){
      event.preventDefault();void openFile(row.kind==='shortcut'?byId.get(row.target):row);
    }else if(link?.hasAttribute('data-preview')){
      event.preventDefault();preview(row.kind==='shortcut'?byId.get(row.target):row,link).catch(report);
    }else if(event.target.closest('[data-restore]'))act('restore',[row]).catch(report);
    else if(event.target.closest('[data-forever]'))act('delete',[row]).catch(report);
  };
  filter.onchange=draw;
  // Typing redraws once it pauses, not on every key.
  let typing;
  search.oninput=()=>{clearTimeout(typing);typing=setTimeout(draw,120);};
  sort.onchange=()=>{order=sort.value;draw();};
  document.addEventListener('keydown',event=>{
    if(!active()||content.inert||busy||sweep||event.defaultPrevented||event.isComposing||event.altKey||
      document.querySelector('dialog[open]'))return;
    const target=event.target,key=event.key.toLowerCase(),mod=event.ctrlKey||event.metaKey;
    if(target===search){
      if(key==='arrowdown'&&rows.length&&!mod){event.preventDefault();focusRow(0);anchor=0;}
      return;
    }
    if(!panel.contains(target)&&(!target.matches('body,main')||!get('keyboard-shortcuts',true)))return;
    if(target.closest('input:not([type=checkbox]),select,textarea,[contenteditable]'))return;
    if(mod){
      if(key==='a'){event.preventDefault();all.checked=true;all.onchange();}
      return;
    }
    if(key==='/'){event.preventDefault();search.focus();search.select();return;}
    const item=target.closest('[data-row]'),index=item?rows.indexOf(byId.get(item.dataset.row)):-1;
    if(key==='escape'){
      if(selected.size){event.preventDefault();act('clear',picked());}
      return;
    }
    if(rows.length&&['arrowup','arrowdown','home','end'].includes(key)){
      event.preventDefault();
      const next=key==='home'?0:key==='end'?rows.length-1:index<0?(key==='arrowup'?rows.length-1:0):
        Math.max(0,Math.min(rows.length-1,index+(key==='arrowup'?-1:1)));
      if(event.shiftKey){
        anchor??=index<0?next:index;
        rangeTo(next);actions();
      }else anchor=next;
      focusRow(next);return;
    }
    if(event.repeat)return;
    if(key==='arrowleft'&&detail){
      event.preventDefault();location.hash=href(byId.get(parent)?.parent);return;
    }
    if(item&&target.matches('input')&&(key==='enter'||key==='arrowright')){
      event.preventDefault();
      if(key==='enter'||rows[index].bytes===null)item.querySelector('.library-link')?.click();
      return;
    }
    if(key==='n'&&event.shiftKey&&canAdd()){event.preventDefault();nameDialog();return;}
    const items=selected.size?picked():index<0?[]:[rows[index]];
    if(trash||!items.length)return;
    const action=key==='d'&&items.every(row=>row.bytes!==null)?'download':
      items.every(row=>row.editable)?(key==='f2'&&items.length===1?'rename':key==='delete'?'trash':key==='m'?'move':null):null;
    if(action){event.preventDefault();act(action,items).catch(report);}
  },listen);
  if(!trash&&!hear){
    let highlighted;
    const clearDrop=()=>{highlighted?.classList.remove('library-drop');highlighted=null;};
    const finishDrag=()=>{
      dragIds=null;clearDrop();
      for(const row of list.querySelectorAll('.library-dragging'))row.classList.remove('library-dragging');
    };
    // A chip naming what moves follows the pointer instead of a snapshot of one wide row.
    const dragChip=ids=>{
      const first=byId.get(ids[0]);
      const chip=document.createElement('div');
      chip.className='library-drag-chip'+(ids.length>1?' library-drag-stack':'');
      chip.innerHTML=(first?typeIcon(typeOf(first)):'')+'<span>'+(ids.length>1?ids.length+' items':esc(first?.name||'1 item'))+'</span>';
      document.body.append(chip);
      setTimeout(()=>chip.remove(),0);
      return chip;
    };
    window.addEventListener('blur',finishDrag,listen);
    document.addEventListener('dragend',finishDrag,listen);
    const target=event=>event.target.closest('[data-target]')||panel;
    // Search results and Recent mix folders, so only a named folder there is a destination.
    const movable=(zone,destination)=>!((zone===panel&&(searching||recent))||dragIds.includes(destination)||dragIds.every(id=>byId.get(id)?.parent===destination));
    panel.ondragstart=event=>{
      const item=event.target.closest('[data-row]');
      if(sweep||event.shiftKey||!item||!item.draggable||busy){event.preventDefault();return;}
      dragIds=selected.has(item.dataset.row)?[...selected]:[item.dataset.row];
      event.dataTransfer.setData('application/x-acs-library','move');
      event.dataTransfer.effectAllowed='move';
      event.dataTransfer.setDragImage(dragChip(dragIds),18,18);
      // Fade the sources once the browser has captured its drag image.
      requestAnimationFrame(()=>{
        if(!dragIds)return;
        for(const id of dragIds)list.querySelector(`[data-row="${CSS.escape(id)}"]`)?.classList.add('library-dragging');
      });
    };
    panel.ondragover=event=>{
      if(!dragIds&&!event.dataTransfer.types.includes('Files'))return;
      event.preventDefault();
      const zone=target(event);
      const destination=zone===panel?parent:zone.dataset.target||null;
      if(busy||dragIds&&(!movable(zone,destination))){
        event.dataTransfer.dropEffect='none';clearDrop();return;
      }
      if(highlighted!==zone){clearDrop();highlighted=zone;}
      event.dataTransfer.dropEffect=busy?'none':dragIds?'move':'copy';
      zone.classList.add('library-drop');
    };
    panel.ondragleave=event=>{if(!panel.contains(event.relatedTarget))clearDrop();};

    panel.ondrop=event=>{
      event.preventDefault();clearDrop();
      const zone=target(event),destination=zone===panel?parent:zone.dataset.target||null;
      const ids=dragIds,allowed=ids&&movable(zone,destination);dragIds=null;
      if(busy)return;
      if(ids){
        if(allowed)moveItems(ids.map(id=>byId.get(id)).filter(Boolean),destination).catch(report);
      }else if(!canAdd()){
        status.textContent=guest?'Sign in to add files.':'You can view this folder but not add to it.';
      }else{
        const entries=[...event.dataTransfer.items].map(item=>item.webkitGetAsEntry?.()).filter(Boolean);
        // A dropped folder arrives with everything inside it, keeping its folders.
        if(entries.some(entry=>entry.isDirectory))droppedFiles(entries).then(files=>bring(files,false,destination)).catch(report);
        else upload([...event.dataTransfer.files],destination).catch(report);
      }
    };
  }
  // Reads dropped folders. Each file remembers its path below the drop.
  async function droppedFiles(entries){
    const files=[];
    const read=entry=>new Promise((resolve,reject)=>entry.file(resolve,reject));
    const list=reader=>new Promise((resolve,reject)=>reader.readEntries(resolve,reject));
    async function visit(entry,prefix){
      if(files.length>5000)return;
      if(entry.isFile){
        const file=await read(entry);
        files.push(Object.assign(file,{relativePath:prefix+file.name}));
      }else if(entry.isDirectory){
        const reader=entry.createReader();
        // Browsers return a folder's entries a hundred or so at a time.
        for(let batch=await list(reader);batch.length;batch=await list(reader))
          for(const child of batch)await visit(child,prefix+entry.name+'/');
      }
    }
    for(const entry of entries)await visit(entry,'');
    return files;
  }
  // A live refresh replaces rows. Hold it during a press, or the tap would land on nothing.
  let pressed=false;
  panel.addEventListener('pointerdown',()=>{pressed=true;},{...listen,capture:true});
  for(const type of ['pointerup','pointercancel','dragend'])window.addEventListener(type,()=>{
    if(pressed)setTimeout(()=>{pressed=false;if(stale)void update();},60);
  },{...listen,capture:true});
  let hover;
  const nativeRow=event=>{
    const link=event.target.closest('.library-link'),row=link&&byId.get(link.closest('[data-row]').dataset.row);
    return row&&opens(row)&&!row.trashed_at?row:null;
  };
  list.addEventListener('pointerover',event=>{
    clearTimeout(hover);
    const row=event.pointerType==='mouse'&&!event.buttons&&nativeRow(event);
    if(row)hover=setTimeout(()=>{if(active())prepare(row);},80);
  },listen);
  list.addEventListener('pointerdown',event=>{
    clearTimeout(hover);
    const row=event.button===0&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&nativeRow(event);
    if(row)prepare(row);
  },listen);
  // Fetch the editors this Library uses while nothing else is happening.
  const idle=setTimeout(async()=>{
    const line=navigator.connection;
    if(!active()||document.hidden||line?.saveData||/2g|3g/.test(line?.effectiveType??''))return;
    try{
      const [{warmEditor}]=await Promise.all([import('./library-studio.js'),import('./library-editors.js')]);
      for(const kind of ['document','text','presentation','form','spreadsheet'])
        if(active()&&data.items.some(row=>typeOf(row)===kind&&!row.trashed_at))await warmEditor(kind);
    }catch{/* Opening a file loads what it needs. */}
    // Then read a few PDFs nobody has read yet, so searching inside files finds their words.
    try{if(active()&&!document.hidden)await (await import('./library-pdf-text.js')).indexWaitingPdfs(()=>active()&&!document.hidden);}catch{}
  },1500);
  listen.signal.addEventListener('abort',()=>{clearTimeout(idle);clearTimeout(hover);},{once:true});
  let source,checking=false,queued=false,stale=false,delayed,inventory=false,lastRun=0;
  // During a burst of changes, such as a large import, the whole list loads at most every 3 seconds.
  const notices=[];
  function schedule(){
    const now=Date.now();
    while(notices.length&&now-notices[0]>3000)notices.shift();
    clearTimeout(delayed);
    delayed=setTimeout(update,notices.length>=3?Math.max(80,lastRun+3000-now):80);
  }
  function invalidate(reason){
    if(!active()||document.hidden)return;
    dialogs.dispatchEvent(new CustomEvent('library-change',{detail:reason}));
    if(reason==='responses'||reason==='comments')return;
    ahead.clear();
    stale=true;
    if(reason!=='edit')inventory=true;
    notices.push(Date.now());
    if(checking){queued=true;return;}
    schedule();
  }
  // Undo and Redo show their result here at once; the live check then brings the saved rows.
  window.addEventListener('acs-library-history',event=>{
    const {ids,fields}=event.detail;
    if(!active()||!ids.some(id=>byId?.has(id)))return;
    const now=Date.now();
    const patch={trash:{trashed_at:now},restore:{trashed_at:null},rename:{name:fields.name},move:{parent:fields.parent??null}}[fields.action];
    if(!patch)return;
    data={...data,items:data.items.map(row=>ids.includes(row.id)?{...row,...patch,revision:row.revision+1,modified_at:now,modified_by_id:me.user}:row)};
    for(const id of ids)selected.delete(id);
    draw();actions();
    event.detail.handled=true;
  },listen);
  // The server refused the undo: show the saved list again.
  window.addEventListener('acs-library-resync',()=>invalidate('sync'),listen);
  async function update(){
    if(!active()||document.hidden||!stale||checking||busy||pressed||sweep||dragIds||panel.querySelector('.library-menu')||dialogs.querySelector('dialog[open]'))return;
    checking=true;queued=false;lastRun=Date.now();
    const current=data,full=inventory;
    inventory=false;
    try{
      const latest=await listFrom(data,full?'':'?items=1',listen);
      if(!active()||busy||pressed||sweep||dragIds||panel.querySelector('.library-menu')||current!==data||dialogs.querySelector('dialog[open]'))return;
      stale=queued;
      if(data.items===latest.items||JSON.stringify(data.items)===JSON.stringify(latest.items)){
        if(!full||JSON.stringify(data.storage)===JSON.stringify(latest.storage))return;
        if(!hear){
          data={...data,...latest};memory={user:me.user,mode:root,data};
          return drawStorage();
        }
      }
      const kept=[...selected],start=rows[anchor]?.id;
      data={...data,...latest};
      draw();
      for(const row of rows)if(kept.includes(row.id))selected.add(row.id);
      anchor=start?rows.findIndex(row=>row.id===start):null;
      if(anchor===-1)anchor=null;
      actions();
    }catch{/* Retry after reconnect. */}
    finally{checking=false;if(queued)schedule();}
  }
  function connect(){
    source?.close();
    if(document.hidden||!active()||!window.EventSource)return;
    source=new EventSource('/api/staff/library/live');
    source.onmessage=event=>{
      if(event.data==='editing'||event.data==='sync')void loadEditing();
      if(event.data!=='editing')invalidate(event.data);
    };
  }
  document.addEventListener('visibilitychange',connect,listen);
  window.addEventListener('online',connect,listen);
  dialogs.addEventListener('close',event=>{
    if(!folderHash||!event.target.matches('.native-editor')||dialogs.querySelector('.native-editor[open]'))return;
    if(active()&&/library\/[a-f0-9-]{36}$/.test(location.hash))history.replaceState(history.state,'',folderHash);
    folderHash=undefined;
  },{...listen,capture:true});
  dialogs.addEventListener('close',()=>{if(stale){inventory=true;void update();}},{...listen,capture:true});
  // Without the live connection the list is checked every 10 seconds (an unchanged list is a small answer).
  let offlineCheck=0;
  const fallback=setInterval(()=>{
    if(document.hidden||!active())return;
    if(source?.readyState!==1){if(Date.now()-offlineCheck>=10000){offlineCheck=Date.now();invalidate('sync');}}
    else if(stale)void update();
  },2500);
  const reconcile=setInterval(()=>invalidate('sync'),45000);
  listen.signal.addEventListener('abort',()=>{
    source?.close();clearInterval(reconcile);clearInterval(fallback);clearTimeout(delayed);
  },{once:true});
  connect();
  const timer=setInterval(async()=>{
    if(!active()||busy||document.hidden||!navigator.onLine||selected.size||sweep||dragIds||document.querySelector('dialog[open]'))return;
    if(data.storage&&Date.now()-data.storage.scannedAt<900000)return;
    try{
      const latest=await api(path,listen);
      if(active()&&!busy&&!selected.size&&!sweep&&!dragIds&&(!data.storage||latest.storage?.scannedAt>data.storage.scannedAt)){
        data=latest;draw();
      }
    }catch{/* Keep the last successful inventory on screen. */}
  },60000);
  listen.signal.addEventListener('abort',()=>clearInterval(timer),{once:true});
  // Rows reached by keyboard scroll clear of the pinned path and toolbar.
  const pinned=find('.library-bar');
  if(window.ResizeObserver){
    const measure=new ResizeObserver(()=>panel.style.setProperty('--library-bar',pinned.offsetHeight+'px'));
    measure.observe(pinned);
    listen.signal.addEventListener('abort',()=>measure.disconnect(),{once:true});
  }
  draw();
  if(opening){
    const row=rows.find(item=>item.id===opening);
    opening=null;
    // A shared link to this item has no click to open a new tab with, so it continues in this one.
    if(row?.link)location.assign(row.link);
    else if(row)openRow(row);
  }
}
