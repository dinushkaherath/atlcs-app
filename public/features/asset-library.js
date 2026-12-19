import {restoreAdminFilters} from './admin-workspace.js';
import {api} from '../api.js';
import {showDialog,esc,heading,linkButton,confirmAction,promptAction,notice,icon,iconButton,addFieldClear} from '../ui.js';
import {bindForm,jsonRequest,protectInput,protectDialog} from './forms.js';
import {createPhotoViewer} from './photo-viewer.js';

const extensions={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','video/mp4':'mp4','video/quicktime':'mov','video/webm':'webm','audio/mp4':'m4a','audio/mpeg':'mp3','audio/webm':'webm'};
const fileAccept='image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm';
const retained=new WeakMap();
export async function retainManagementOriginal(file,category,title){
  if(!file?.size)return;
  if(retained.has(file))return retained.get(file);
  const data=new FormData();data.set('file',file);data.set('title',[title,file.name].filter(Boolean).join(' · ').slice(0,160));
  await api('asset-contributions/'+category,{method:'POST',body:data});
  retained.set(file,true);
}
export async function shareChatAsset(kind,id,messageId){
  const title=await promptAction('Send a copy of your photo or video to ACS administrators? They may select it for the public Gallery. This copy remains even if you delete the chat message.',{label:'Add to asset library',inputLabel:'Asset title',maxLength:160});
  if(title===null)return;
  await api('asset-contributions/chat',jsonRequest('POST',{kind,id,messageId,title}));
  notice('Added to the Asset library.');
}

// Public album layout is independent of the management library and its controls.
const monthLabel=new Intl.DateTimeFormat(undefined,{month:'long',year:'numeric'});
function galleryMonth(created){
  const date=new Date(created);
  return Number.isFinite(date.getTime())&&created>0?{key:date.getFullYear()+'-'+date.getMonth(),label:monthLabel.format(date)}:{key:'earlier',label:'Earlier uploads'};
}
function assetFilename(asset){const extension=extensions[asset.mime];return extension&&!asset.title.toLowerCase().endsWith('.'+extension)?asset.title+'.'+extension:asset.title;}
function bindGallery(root){
  root.classList.add('gallery-page');
  root.innerHTML='<header class="gallery-header"><div class="gallery-title"><a href="#more" class="icon-button compact-action" aria-label="Back to More" title="Back to More">'+icon('back')+'</a>'+heading('Gallery')+'</div><div class="gallery-heading-actions">'+iconButton('search','Search gallery',{attributes:'data-gallery-search-toggle aria-expanded="false"'})+'<a href="#asset-upload" class="button outline gallery-contribute" aria-label="Contribute a photo or video">'+icon('plus')+'<span>Contribute</span></a></div></header>'+
    '<div class="gallery-toolbar"><div class="gallery-filters" role="group" aria-label="Media type"><button type="button" data-gallery-filter="all" aria-pressed="true">All</button><button type="button" data-gallery-filter="image" aria-pressed="false">Photos</button><button type="button" data-gallery-filter="video" aria-pressed="false">Videos</button></div><span class="gallery-count muted" data-gallery-count></span></div>'+
    '<div data-gallery-search hidden><label class="field"><span class="gallery-sr-only">Search gallery</span><input type="search" placeholder="Search photos and videos" autocomplete="off"></label></div><p class="muted gallery-status" role="status" data-gallery-status></p><div data-gallery-groups></div><button class="button outline gallery-more" type="button" data-gallery-more hidden>Load more</button>';
  const groupsRoot=root.querySelector('[data-gallery-groups]'),search=root.querySelector('input[type=search]'),searchArea=root.querySelector('[data-gallery-search]'),searchToggle=root.querySelector('[data-gallery-search-toggle]'),status=root.querySelector('[data-gallery-status]'),count=root.querySelector('[data-gallery-count]'),more=root.querySelector('[data-gallery-more]');
  let controller,next=null,timer,type='all',photos=[],photoIndex=0,videoDialog=null;
  const groups=new Map(),seen=new Set();
  const thumbnailObserver=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){const player=entry.target;if(player.dataset.src){player.src=player.dataset.src;delete player.dataset.src;}thumbnailObserver.unobserve(player);}},{rootMargin:'180px'}):null;
  const viewer=createPhotoViewer(root,{label:'Gallery photos',filename:'acs-gallery-photo',move:delta=>{const target=photoIndex+delta;if(target<0||target>=photos.length)return;openPhoto(target);}});
  function openPhoto(index){const photo=photos[index];if(!photo)return;photoIndex=index;viewer.open(photo.url,photo.button,photo.title,photo.filename);viewer.setPosition(index,photos.length);}
  function openVideo(asset,opener,url,filename){
    if(videoDialog)return;
    const dialog=document.createElement('dialog');videoDialog=dialog;dialog.className='photo-viewer gallery-video-viewer';dialog.setAttribute('aria-label',asset.title);
    dialog.innerHTML='<header class="dialog-head"><h2>'+esc(asset.title)+'</h2><a class="icon-button" href="'+esc(url)+'" download="'+esc(filename)+'" aria-label="Download video" title="Download video">'+icon('download')+'</a>'+iconButton('x','Close video',{attributes:'data-close-video autofocus'})+'</header><div class="gallery-video-stage"><video controls playsinline preload="metadata" src="'+esc(url)+'"></video></div>';
    const player=dialog.querySelector('video');dialog.querySelector('[data-close-video]').onclick=()=>dialog.close();
    dialog.addEventListener('close',()=>{player.pause();player.removeAttribute('src');player.load();dialog.remove();videoDialog=null;if(opener.isConnected)opener.focus({preventScroll:true});},{once:true});
    root.append(dialog);showDialog(dialog);player.play().catch(()=>{});
  }
  function append(asset){
    if(seen.has(asset.id))return;const image=asset.mime.startsWith('image/'),video=asset.mime.startsWith('video/');if(!image&&!video)return;
    seen.add(asset.id);const month=galleryMonth(asset.created);let grid=groups.get(month.key);
    if(!grid){const group=document.createElement('section');group.className='gallery-month';group.innerHTML='<h2>'+esc(month.label)+'</h2><div class="gallery-grid"></div>';groupsRoot.append(group);grid=group.querySelector('.gallery-grid');groups.set(month.key,grid);}
    const url='/api/gallery/'+encodeURIComponent(asset.id),filename=assetFilename(asset),tile=document.createElement('article');tile.className='gallery-tile';tile.dataset.asset=asset.id;
    tile.innerHTML='<button type="button" class="gallery-thumbnail" aria-label="'+esc((image?'View full-quality ':'Play video ')+asset.title)+'" title="'+esc(asset.title)+'">'+(image?'<img loading="lazy" decoding="async" src="'+esc(url)+'?thumb=1" alt="'+esc(asset.title)+'">':'<video muted playsinline preload="metadata" data-src="'+esc(url)+'#t=0.1" aria-hidden="true"></video><span class="gallery-video-badge" aria-hidden="true">'+icon('play')+'</span>')+'</button><span class="gallery-sr-only">'+esc(asset.title)+'</span>';
    grid.append(tile);const button=tile.querySelector('button');
    if(image){const index=photos.length;photos.push({url,button,title:asset.title,filename});button.onclick=()=>openPhoto(index);}else{const preview=tile.querySelector('video');if(thumbnailObserver)thumbnailObserver.observe(preview);else{preview.src=preview.dataset.src;delete preview.dataset.src;}button.onclick=()=>openVideo(asset,button,url,filename);}
  }
  async function load(reset=true){
    controller?.abort();const active=controller=new AbortController();
    if(reset){next=null;thumbnailObserver?.disconnect();groupsRoot.replaceChildren();groups.clear();seen.clear();photos=[];more.hidden=true;count.textContent='';}
    more.disabled=true;more.textContent='Load more';status.classList.remove('gallery-empty');status.textContent='Loading gallery…';
    try{
      const params=new URLSearchParams({q:search.value,type,offset:next??0});const data=await api('gallery?'+params,{signal:active.signal});
      if(active.signal.aborted||!root.isConnected||root.hidden)return;
      for(const asset of data.assets)append(asset);
      next=data.next;more.hidden=next===null;count.textContent=seen.size?seen.size+(next!==null?'+':'')+' '+(seen.size===1?'item':'items'):'';
      status.textContent=seen.size?'':(search.value||type!=='all'?'No matching photos or videos.':'No photos or videos have been added yet.');
      status.classList.toggle('gallery-empty',!seen.size);
    }catch(error){if(!active.signal.aborted){status.textContent=error.message;more.hidden=false;more.textContent='Try again';}}
    finally{if(controller===active)more.disabled=false;}
  }
  for(const button of root.querySelectorAll('[data-gallery-filter]'))button.onclick=()=>{if(type===button.dataset.galleryFilter)return;type=button.dataset.galleryFilter;for(const other of root.querySelectorAll('[data-gallery-filter]'))other.setAttribute('aria-pressed',String(other===button));clearTimeout(timer);void load();};
  searchToggle.onclick=()=>{searchArea.hidden=!searchArea.hidden;searchToggle.setAttribute('aria-expanded',String(!searchArea.hidden));if(searchArea.hidden){if(search.value){search.value='';search.dispatchEvent(new Event('input',{bubbles:true}));}searchToggle.focus();}else search.focus();};
  addFieldClear(search,{label:'Clear gallery search'});
  search.oninput=()=>{clearTimeout(timer);controller?.abort();timer=setTimeout(()=>load(),250);};
  search.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();clearTimeout(timer);void load();}};
  more.onclick=()=>load(next===null);
  root.addEventListener('panelhide',()=>{clearTimeout(timer);controller?.abort();thumbnailObserver?.disconnect();viewer.close();videoDialog?.close();},{once:true});
  return ()=>load();
}

function categoryNames(asset,catalog){
  return catalog.filter(c=>asset.categoryIds.includes(c.id)).map(c=>c.name).join(', ')||'Uncategorized';
}
function syncCategoryFilter(select,catalog){
  const value=select.value;
  select.replaceChildren(new Option('All categories','all'),new Option('Uncategorized','uncategorized'),...catalog.map(c=>new Option(c.name,c.id)));
  select.value=[...select.options].some(o=>o.value===value)?value:'all';
}
function editAssetCategories(root,asset,catalog,refresh){
  const dialog=document.createElement('dialog');
  dialog.className='action-dialog';
  dialog.innerHTML='<h2>Edit categories</h2><p class="muted">'+esc(asset.title)+'</p><form class="stack">'+
    (catalog.length?catalog.map(c=>'<label class="check-label"><input type="checkbox" value="'+esc(c.id)+'" '+(asset.categoryIds.includes(c.id)?'checked':'')+'>'+esc(c.name)+'</label>').join(''):'<p>No categories available.</p>')+
    '<div class="form-actions"><button type="button" class="button outline" data-cancel>Cancel</button><button type="submit" class="button primary">Save categories</button></div><p role="status"></p></form>';
  const form=dialog.querySelector('form'),save=form.querySelector('[type=submit]');
  const guard=protectInput(form);
  protectDialog(dialog,guard,{closeButton:form.querySelector('[data-cancel]')});
  form.onsubmit=async event=>{
    event.preventDefault();
    const categoryIds=[...form.querySelectorAll('input:checked')].map(c=>c.value);
    save.disabled=true;
    try{await api('admin/assets/'+asset.id,jsonRequest('PUT',{categoryIds}));guard.saved();dialog.close();void refresh();}
    catch(error){form.querySelector('[role=status]').textContent=error.message;}finally{save.disabled=false;}
  };
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  root.append(dialog);showDialog(dialog);
}
function manageAssetCategories(root,catalog,refresh){
  const dialog=document.createElement('dialog');
  dialog.className='action-dialog';
  dialog.innerHTML='<h2>Manage categories</h2><p class="muted">Removing a category removes its assignments, not its assets. Restore defaults adds missing default categories without removing custom ones.</p><div class="stack" data-list></div><div class="form-actions"><button type="button" class="button outline" data-add>Add category</button><button type="button" class="button outline" data-restore>Restore default categories</button><button type="button" class="button primary" data-close>Done</button></div><p role="status"></p>';
  const list=dialog.querySelector('[data-list]'),status=dialog.querySelector('[role=status]');
  let busy=false;
  function render(){
    list.replaceChildren();
    for(const c of catalog){
      const row=document.createElement('div');row.className='form-actions';
      row.innerHTML='<span>'+esc(c.name)+'</span><button type="button" class="button outline danger" aria-label="Remove '+esc(c.name)+'">Remove</button>';
      row.querySelector('button').onclick=async()=>{
        if(await confirmAction('Remove "'+c.name+'"? Its assignments will be removed, but the assets remain.',{label:'Remove category',danger:true}))await change({action:'remove',categoryId:c.id});
      };
      list.append(row);
    }
  }
  async function change(body){
    if(busy)return;busy=true;
    for(const button of dialog.querySelectorAll('button'))button.disabled=true;
    try{
      await api('admin/assets/categories',jsonRequest('POST',body));
      const data=await api('admin/assets');catalog=data.categoryCatalog;render();status.textContent='Categories saved.';void refresh();
    }catch(error){status.textContent=error.message;}
    finally{busy=false;for(const button of dialog.querySelectorAll('button'))button.disabled=false;}
  }
  dialog.querySelector('[data-add]').onclick=async()=>{
    const name=await promptAction('Add a category to the Asset library.',{label:'Add category',inputLabel:'Category name',maxLength:80});
    if(name!==null)await change({action:'add',name});
  };
  dialog.querySelector('[data-restore]').onclick=()=>change({action:'restore'});
  dialog.querySelector('[data-close]').onclick=()=>dialog.close();
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  render();root.append(dialog);showDialog(dialog);
}

export function bindAssetLibrary(root,{gallery=false}={}){
  if(gallery)return bindGallery(root);
  const endpoint='admin/assets';
  root.innerHTML=(gallery?heading('Gallery'):'<h2>Asset library</h2>')+
    (gallery?'<div class="form-actions">'+linkButton('Back to More','#more','outline','back')+linkButton('Contribute a photo or video','#asset-upload','outline','plus')+'</div>':'<p class="muted">Browse retained management uploads and member contributions. Older prepared images may be smaller than their original file.</p>')+
    '<div class="form-actions" role="group" aria-label="Asset library view"><button type="button" class="button primary" data-library-view aria-pressed="true">Library</button><button type="button" class="button outline" data-trash-view aria-pressed="false">'+icon('trash')+' Trash</button></div><p class="muted" data-trash-info hidden>Assets in Trash can be restored for 30 days before automatic removal. Existing uses of an asset are preserved.</p><div class="stack"><label class="field">Search assets<input type="search" placeholder="Title, filename or category"></label>'+
    (gallery?'':'<label class="field">Gallery status<select data-selection><option value="all">All assets</option><option value="selected">In Gallery</option><option value="unselected">Not in Gallery</option></select></label><label class="field">Category<select data-category><option value="all">All categories</option></select></label>')+
    '<label class="field">Media type<select data-type><option value="all">All types</option><option value="image">Photos</option><option value="video">Videos</option>'+(!gallery?'<option value="audio">Audio</option>':'')+'</select></label></div>'+
    '<div class="form-actions"><button type="button" class="button outline" data-manage-categories hidden>Manage categories</button></div><p role="status" data-status></p><div class="asset-grid"></div><button class="button outline" type="button" data-more hidden>Load more</button>';
  const grid=root.querySelector('.asset-grid'), search=root.querySelector('input'), category=root.querySelector('[data-category]'),type=root.querySelector('[data-type]'),status=root.querySelector('[data-status]'),more=root.querySelector('[data-more]');
  const selection=root.querySelector('[data-selection]');
  restoreAdminFilters(root,'assets',['[data-selection]','[data-type]']);
  let restoredCategory=false;
  const viewer=createPhotoViewer(root,{label:'Full-quality asset',filename:'acs-asset'});
  let controller,next=null,timer,trash=false;
  const base='/api/'+endpoint+'/';
  async function load(reset=true){
    controller?.abort();const active=controller=new AbortController();
    if(reset){next=null;grid.replaceChildren();more.hidden=true;}
    more.disabled=true;status.textContent='Loading assets…';
    const p=new URLSearchParams({q:search.value,category:category?.value||'all',selection:selection?.value||'all',type:type.value,offset:next??0,view:trash?'trash':'library'});
    try{
      const data=await api(endpoint+'?'+p,{signal:active.signal});
      if(active.signal.aborted||!root.isConnected)return;
      const catalog=data.categoryCatalog;
      syncCategoryFilter(category,catalog);
      if(!restoredCategory){restoredCategory=true;restoreAdminFilters(root,'asset-category',['[data-category]']);}
      if(category.value!==p.get('category'))return load();
      const manage=root.querySelector('[data-manage-categories]');
      manage.hidden=!data.canCurate;
      manage.onclick=()=>manageAssetCategories(root,catalog,()=>load());
      for(const asset of data.assets){
        const url=base+encodeURIComponent(asset.id)+(trash?'?view=trash':''),article=document.createElement('article');
        const ext=extensions[asset.mime],filename=ext&&!asset.title.toLowerCase().endsWith('.'+ext)?asset.title+'.'+ext:asset.title;article.className='panel asset-card';
        const image=asset.mime.startsWith('image/'),video=asset.mime.startsWith('video/');
        article.innerHTML=(image?'<button type="button" class="asset-photo" aria-label="View full-quality '+esc(asset.title)+'"><img loading="lazy" decoding="async" src="'+url+(trash?'&':'?')+'thumb=1" alt="'+esc(asset.title)+'"></button>':video?'<video controls playsinline preload="none" src="'+url+'"></video>':'<audio controls preload="none" src="'+url+'"></audio>')+
          '<h3>'+esc(asset.title)+'</h3>'+(!gallery?'<p class="muted">'+esc(categoryNames(asset,catalog))+' · '+(asset.original?'Stored original':'Stored image')+'</p>':'')+
          (trash?'<p class="muted">'+Math.max(0,Math.ceil((asset.trashedAt+30*86400000-Date.now())/86400000))+' days left · Expires '+esc(new Date(asset.trashedAt+30*86400000).toLocaleString())+'</p>':'')+'<div class="form-actions"><a class="button outline" href="'+url+'" download="'+esc(filename)+'">Download</a>'+
          (trash?'':'<button type="button" class="button outline" data-edit-categories>Edit categories</button>')+(!trash&&data.canCurate&&(image||video)?'<button type="button" class="button outline" data-gallery-toggle>'+ (asset.gallery?'Remove from Gallery':'Add to Gallery')+'</button>':'')+((data.canCurate||!asset.gallery)?(trash?'<button type="button" class="button outline" data-trash-action>Restore</button>':'<button type="button" class="button outline danger" data-trash-action>'+icon('trash')+' Move to Trash</button>'):'')+'</div>';
        if(image)article.querySelector('button').onclick=event=>viewer.open(url,event.currentTarget,asset.title);
        if(image&&!trash&&base.startsWith('/api/admin/assets/'))savePreview(article.querySelector('img'),asset.id);
        const edit=article.querySelector('[data-edit-categories]');
        if(edit)edit.onclick=()=>editAssetCategories(root,asset,catalog,()=>load());
        const trashAction=article.querySelector('[data-trash-action]');
        if(trashAction)trashAction.onclick=async()=>{
          const restoring=Boolean(asset.trashedAt);
          if(!restoring&&!await confirmAction('Move "'+asset.title+'" to Trash? It will disappear from the Asset library and Gallery. You can restore it within 30 days. Existing uses are preserved.',{label:'Move to Trash',danger:true}))return;
          trashAction.disabled=true;
          try{
            await api(endpoint+'/'+asset.id,restoring?jsonRequest('PUT',{restore:true}):{method:'DELETE'});
            notice(restoring?'Asset restored.':'Asset moved to Trash.');
            void load();
          }catch(error){notice(error.message);}finally{trashAction.disabled=false;}
        };
        const toggle=article.querySelector('[data-gallery-toggle]');
        if(toggle)toggle.onclick=async()=>{
          if(!asset.gallery&&!await confirmAction('Publish this asset in the public ACS Gallery?',{label:'Add to Gallery'}))return;
          toggle.disabled=true;
          try{await api(endpoint+'/'+asset.id,jsonRequest('PUT',{gallery:!asset.gallery}));asset.gallery=Number(!asset.gallery);toggle.textContent=asset.gallery?'Remove from Gallery':'Add to Gallery';if(selection?.value!=='all'&&selection)void load();}
          catch(error){notice(error.message);}finally{toggle.disabled=false;}
        };
        grid.append(article);
      }
      next=data.next;more.hidden=next===null;status.textContent=grid.children.length?grid.children.length+' assets shown.':trash?'No assets in Trash matching these filters.':'No assets found.';
    }catch(error){if(!active.signal.aborted){status.textContent=error.message;more.hidden=false;}}
    finally{if(controller===active)more.disabled=false;}
  }
  search.oninput=()=>{clearTimeout(timer);controller?.abort();timer=setTimeout(()=>load(),250);};
  const libraryButton=root.querySelector('[data-library-view]'),trashButton=root.querySelector('[data-trash-view]');
  function switchView(nextTrash){
    if(trash===nextTrash)return;
    trash=nextTrash;clearTimeout(timer);viewer.close();
    libraryButton.setAttribute('aria-pressed',String(!trash));
    libraryButton.classList.toggle('primary',!trash);libraryButton.classList.toggle('outline',trash);
    trashButton.classList.toggle('primary',trash);trashButton.classList.toggle('outline',!trash);
    trashButton.setAttribute('aria-pressed',String(trash));
    root.querySelector('[data-trash-info]').hidden=!trash;
    void load();
  }
  libraryButton.onclick=()=>switchView(false);
  trashButton.onclick=()=>switchView(true);
  if(category)category.onchange=()=>load();
  if(selection)selection.onchange=()=>load();
  type.onchange=()=>load();
  more.onclick=()=>load(next===null);
  if(gallery){root.addEventListener('panelshow',()=>load());root.addEventListener('panelhide',()=>{controller?.abort();viewer.close();for(const player of grid.querySelectorAll('video,audio'))player.pause();});}
  return ()=>load();
}

// A draft-only picker: selecting assets does not publish or modify the library.
export function pickHomeAssets(opener,{limit,excludedIds=[],excludedAssets=[],onSelect}){
  const dialog=document.createElement('dialog');
  dialog.className='action-dialog home-asset-picker';
  dialog.setAttribute('aria-label','Choose Home photos');
  dialog.innerHTML='<h2>Choose Home photos</h2><p class="muted">Choose library photos to display publicly on Home. Changes are applied when you save Home photos.</p>'+
    '<label class="field">Search photos<input type="search" placeholder="Title or category"></label>'+
    '<label class="field">Category<select><option value="all">All categories</option></select></label>'+
    '<p role="status" data-load-status></p><div class="asset-grid"></div>'+
    '<button class="button outline" type="button" data-more hidden>Load more</button>'+
    '<div class="form-actions"><span data-count role="status"></span><button class="button outline" type="button" data-cancel>Cancel</button><button class="button primary" type="button" data-add disabled>Add selected photos</button></div>';
  const search=dialog.querySelector('input'),category=dialog.querySelector('select'),grid=dialog.querySelector('.asset-grid');
  const status=dialog.querySelector('[data-load-status]'),more=dialog.querySelector('[data-more]'),add=dialog.querySelector('[data-add]');
  const selected=new Map();
  protectInput(dialog,{changed:()=>dialog.open&&selected.size>0});
  let next=null,controller,timer;
  function sync(){
    dialog.querySelector('[data-count]').textContent=selected.size+' of '+limit+' selected';
    add.disabled=!selected.size;
    for(const field of grid.querySelectorAll('input[type=checkbox]')){
      field.checked=selected.has(field.value)||field.dataset.existing==='true';
      field.disabled=field.dataset.existing==='true'||(!field.checked&&selected.size>=limit);
    }
  }
  async function load(reset=true){
    controller?.abort();
    const active=controller=new AbortController();
    if(reset){grid.replaceChildren();next=null;more.hidden=true;}
    more.disabled=true;status.textContent='Loading photos…';
    try{
      const params=new URLSearchParams({purpose:'home',type:'image',q:search.value,category:category.value,offset:next??0});
      const data=await api('admin/assets?'+params,{signal:active.signal});
      if(active.signal.aborted||!dialog.open)return;
      const catalog=data.categoryCatalog;
      syncCategoryFilter(category,catalog);
      if(category.value!==params.get('category'))return load();
      for(const asset of data.assets){
        const existing=excludedAssets.includes(asset.id)||excludedIds.includes(asset.homePhotoId);
        const card=document.createElement('label');
        card.className='panel asset-card home-asset-choice';
        card.innerHTML='<img loading="lazy" decoding="async" src="/api/admin/assets/'+encodeURIComponent(asset.id)+'?thumb=1" alt=""><span class="check-label"><input type="checkbox"><strong>'+esc(asset.title)+'</strong></span><span class="muted">'+esc(categoryNames(asset,catalog))+(existing?' · Already in Home photos':'')+'</span>';
        savePreview(card.querySelector('img'),asset.id);
        const field=card.querySelector('input');
        field.value=asset.id;field.dataset.existing=String(existing);
        field.onchange=()=>{
          if(field.checked&&selected.size<limit)selected.set(asset.id,asset);
          else selected.delete(asset.id);
          sync();
        };
        grid.append(card);
      }
      next=data.next;more.hidden=next===null;
      status.textContent=grid.children.length?'':'No matching photos.';
      sync();
    }catch(error){if(!active.signal.aborted){status.textContent=error.message;more.hidden=false;}}
    finally{if(controller===active)more.disabled=false;}
  }
  dialog.addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.target.closest('button')){event.preventDefault();if(event.target===search){clearTimeout(timer);void load();}}});
  search.oninput=()=>{clearTimeout(timer);controller?.abort();timer=setTimeout(()=>load(),250);};
  category.onchange=()=>{clearTimeout(timer);void load();};
  more.onclick=()=>load(next===null);
  dialog.querySelector('[data-cancel]').onclick=()=>dialog.close();
  add.onclick=()=>{onSelect([...selected.values()]);dialog.close();};
  dialog.addEventListener('close',()=>{clearTimeout(timer);controller?.abort();dialog.remove();if(opener.isConnected)opener.focus({preventScroll:true});},{once:true});
  opener.closest('form').append(dialog);
  showDialog(dialog);sync();void load();
}

export function renderAssetUpload(view){
  view.innerHTML=heading('Contribute to ACS Gallery')+linkButton('Back to Gallery','#gallery','outline','back')+
    '<form class="panel admin-form"><p>Send a full-quality photo or video to ACS administrators for review. Administrators may publish it in the public Gallery. Only share media you have permission to share.</p><label class="field">Title (optional)<input name="title" maxlength="160"></label><label class="field">Photo or video (up to 10 MB)<input type="file" name="file" accept="'+fileAccept+'" required></label><label class="check-label"><input type="checkbox" required>I agree that ACS may publish this media in its public Gallery.</label><button class="button primary" type="submit">Submit asset</button><p role="status"></p></form>';
  const form=view.querySelector('form');
  const protection=protectInput(form);
  bindForm(form,async data=>{
    await api('asset-contributions',{method:'POST',body:data});
    form.reset();protection?.saved?.();form.querySelector('[role=status]').textContent='Asset submitted for administrator review.';
  },{lockFields:true});
}
// A grid picture wider than a preview is the original: shrink what is already loaded and save it as the preview.
const previewing=new Set();
function savePreview(image,id){
  image.addEventListener('load',()=>{
    if(image.naturalWidth<=600||previewing.has(id)||previewing.size>=4)return;
    previewing.add(id);
    const scale=480/image.naturalWidth,canvas=document.createElement('canvas');
    canvas.width=480;canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
    canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
    canvas.toBlob(blob=>{
      if(!blob||blob.size>300_000){previewing.delete(id);return;}
      fetch('/api/admin/assets/'+encodeURIComponent(id)+'?thumb=1',{method:'PUT',body:blob,headers:{'Content-Type':'image/jpeg'}})
        .catch(()=>{}).finally(()=>previewing.delete(id));
    },'image/jpeg',0.8);
  },{once:true});
}
