import {retainManagementOriginal} from './asset-library.js';
import {api} from '../api.js';
import {confirmAction,esc,notice,icon,iconButton} from '../ui.js';
import {bindForm,jsonRequest,protectInput} from './forms.js';
import {collectionEntryLimit,mediaSortOptions} from './media-order.js';
import {thumbnailData} from './image-upload.js';

export function bindMediaCollections(section,media,onChange,membership,collectionEntries) {
  const collections=new Map((media.curatedCollections??[]).map(collection=>[collection.id,collection]));
  const series=[...new Set(media.items.map(item=>item.collection).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
  const recordings=new Map(media.items.map(item=>[item.id,item]));
  section.innerHTML='<h2>Collections</h2>'+
    '<label class="field">Edit a collection<select data-edit-collection></select></label>'+
    '<form class="stack" data-collection-editor>'+
    '<label class="field">Collection title<input name="title" maxlength="120" required></label>'+
    '<label class="field">Description (optional)<textarea name="description" maxlength="600" rows="2"></textarea></label>'+
    '<div data-collection-photo-preview></div>'+
    '<label class="field">Collection photo (optional)<input type="file" name="picture" accept="image/jpeg,image/png,image/webp"></label>'+
    '<label class="check-label" data-clear-collection-photo hidden><input type="checkbox" name="clearPhoto">Use default artwork</label>'+
    '<div class="form-grid">'+
    '<div class="stack"><label class="field">Series<select name="series"></select></label><button class="button outline" type="button" data-add-entry="series">Add series</button></div>'+
    '<div class="stack"><label class="field">Recording<select name="recording"></select></label><button class="button outline" type="button" data-add-entry="recording">Add recording</button></div></div>'+
    '<label class="field">Default collection order<select name="order">'+[['manual','Manual order'],...mediaSortOptions]
      .map(([value,label])=>'<option value="'+value+'">'+label+'</option>').join('')+'</select></label>'+
    '<h3>Collection entries</h3><ol class="stack collection-editor-entries"></ol>'+
    '<div class="form-actions"><button class="button primary" type="submit">Save collection</button>'+
    iconButton('trash','Delete collection',{danger:true,attributes:'data-remove-collection hidden'})+'</div><p role="status"></p></form>';
  const picker=section.querySelector('[data-edit-collection]'),form=section.querySelector('form'),fields=form.elements;
  const list=form.querySelector('ol'),remove=form.querySelector('[data-remove-collection]'),status=form.querySelector('[role=status]');
  const preview=form.querySelector('[data-collection-photo-preview]'),clearPhoto=form.querySelector('[data-clear-collection-photo]');
  let editing,entries=[],busy=false;
  function showPhoto(art){
    preview.innerHTML=art?'<img class="collection-cover-preview" alt="Collection photo" src="'+esc(art)+'">':'<p class="muted">Using default recording or series artwork.</p>';
  }
  async function previewPhoto(){
    const file=fields.picture.files[0];
    if(!file){showPhoto(fields.clearPhoto.checked?'':editing?.art);return;}
    fields.clearPhoto.checked=false;
    try{
      const art=await thumbnailData(file);
      if(fields.picture.files[0]===file)showPhoto(art);
    }catch(error){
      if(fields.picture.files[0]===file){status.textContent=error.message;showPhoto(editing?.art);}
    }
  }
  fields.picture.addEventListener('change',previewPhoto);
  fields.clearPhoto.addEventListener('change',()=>{
    if(fields.clearPhoto.checked)fields.picture.value='';
    showPhoto(fields.clearPhoto.checked?'':editing?.art);
  });
  const changes=protectInput(form,{snapshot:()=>[fields.title.value,fields.description.value,fields.order.value,entries,fields.clearPhoto.checked,[...fields.picture.files].map(file=>[file.name,file.size,file.lastModified])]});
  const entryName=({kind,value})=>kind==='series'?value:recordings.get(value)?.title??'Unavailable recording';
  const destinations=membership.querySelector('[data-destinations]');
  const checkedDestinations=()=>[...destinations.querySelectorAll('input:checked')].map(input=>input.value);
  protectInput(membership,{changed:()=>checkedDestinations().length>0});
  function renderPicker() {
    const checked=new Set(checkedDestinations());
    const ordered=[...collections.values()].sort((a,b)=>a.title.localeCompare(b.title));
    destinations.innerHTML=ordered.map(({id,title})=>'<label class="check-label"><input type="checkbox" name="destination" value="'+esc(id)+'"'+
      (checked.has(id)?' checked':'')+'>'+esc(title)+'</label>').join('')||'<p class="muted">Create a collection in Admin → Collections first.</p>';
    picker.innerHTML='<option value="">New collection</option>'+ordered.map(({id,title})=>'<option value="'+esc(id)+'">'+esc(title)+'</option>').join('');
    picker.value=editing?.id??'';
  }
  function renderEntries() {
    list.innerHTML=entries.map((entry,index)=>{
      const name=entryName(entry);
      const actions=[['up','Move up','chevron-up',index===0],['down','Move down','chevron-down',index===entries.length-1],['remove','Remove','trash',false]];
      return '<li class="list-row"><div><strong>'+esc(name)+'</strong><p class="muted">'+(entry.kind==='series'?(series.includes(entry.value)?'Series':'Unavailable series'):'Recording')+'</p></div>'+
        '<div class="admin-row-actions">'+(fields.order.value==='manual'?actions:actions.slice(-1)).map(([action,label,glyph,disabled])=>
          '<button class="icon-button" type="button" data-entry-action="'+action+'" data-index="'+index+'" aria-label="'+label+' '+esc(name)+'" '+(disabled?'disabled':'')+'>'+icon(glyph)+'</button>'
        ).join('')+'</div></li>';
    }).join('');
    const chosen=new Set(entries.map(({kind,value})=>kind+':'+value));
    for (const [kind,options] of [['series',series.map(name=>[name,name])],['recording',[...recordings.values()].sort((a,b)=>a.title.localeCompare(b.title))
      .map(item=>[item.id,[item.title,item.collection].filter(Boolean).join(' · ')])]]) {
      const select=fields[kind],previous=select.value;
      select.innerHTML=options.filter(([value])=>!chosen.has(kind+':'+value))
        .map(([value,label])=>'<option value="'+esc(value)+'">'+esc(label)+'</option>').join('');
      if ([...select.options].some(option=>option.value===previous)) select.value=previous;
      form.querySelector('[data-add-entry="'+kind+'"]').disabled=select.options.length===0||entries.length>=collectionEntryLimit;
    }
  }
  function select(id) {
    editing=collections.get(id);
    entries=editing?.entries.slice()??[];
    fields.title.value=editing?.title??'';
    fields.description.value=editing?.description??'';
    fields.order.value=editing?.sortMode??'manual';
    remove.hidden=!editing;
    fields.picture.value='';
    fields.clearPhoto.checked=false;
    clearPhoto.hidden=!editing?.art;
    showPhoto(editing?.art);
    status.textContent='';
    renderPicker();
    renderEntries();
    changes.saved();
  }
  picker.addEventListener('change',async()=>{
    if (await changes.discard()) select(picker.value);
    else picker.value=editing?.id??'';
  });
  fields.order.addEventListener('change',renderEntries);
  form.querySelectorAll('[data-add-entry]').forEach(button=>button.addEventListener('click',()=>{
    const kind=button.dataset.addEntry,value=fields[kind].value;
    if (!busy&&value&&entries.length<collectionEntryLimit) {entries.push({kind,value});renderEntries();}
  }));
  list.addEventListener('click',event=>{
    const button=event.target.closest('[data-entry-action]');
    if (!button||busy) return;
    const index=Number(button.dataset.index),action=button.dataset.entryAction;
    if (action==='remove') {entries.splice(index,1);renderEntries();return;}
    const next=index+(action==='up'?-1:1);
    [entries[index],entries[next]]=[entries[next],entries[index]];
    renderEntries();
    const controls=[...list.children[next].querySelectorAll('button:not(:disabled)')];
    (controls.find(control=>control.dataset.entryAction===action)??controls[0])?.focus();
  });
  function lock(value) {
    busy=value;
    picker.disabled=remove.disabled=value;
    for (const field of [fields.title,fields.description,fields.series,fields.recording,fields.order,fields.picture,fields.clearPhoto]) field.disabled=value;
  }
  bindForm(form,async data=>{
    if (busy) return;
    lock(true);
    try {
      const path='admin/collections'+(editing?'/'+editing.id:'');
      const picture=data.get('picture');
      const image=picture?.size?await thumbnailData(picture):data.has('clearPhoto')?null:undefined;
      if(picture?.size)await retainManagementOriginal(picture,'artwork',data.get('title'));
      const saved=await api(path,jsonRequest(editing?'PUT':'POST',{
        title:data.get('title'),description:data.get('description'),sortMode:data.get('order'),entries,revision:editing?.revision,image
      }));
      collections.set(saved.id,saved);
      select(saved.id);
      status.textContent=entries.length?'Collection saved.':'Collection saved. Add entries to show it in Media.';
      await onChange();
    } finally {lock(false);}
  });
  remove.addEventListener('click',async()=>{
    if (busy||!editing) return;
    const {id,title,revision}=editing;
    if (!await confirmAction('Delete “'+title+'”?',{label:'Delete collection',danger:true})) return;
    lock(true);
    try {
      await api('admin/collections/'+id+'?revision='+encodeURIComponent(revision),{method:'DELETE'});
      collections.delete(id);
      select();
      status.textContent='Collection deleted.';
      await onChange();
    } catch(error) {status.textContent=error.message;}
    finally {lock(false);}
  });
  bindForm(membership,async data=>{
    const ids=data.getAll('destination'),entries=collectionEntries();
    if(!entries.length)throw new Error('Select recordings in the library or choose an entire series.');
    if(!ids.length)throw new Error('Choose at least one destination collection.');
    if(editing&&ids.includes(editing.id)&&(busy||changes.dirty()))throw new Error('Save your open collection edit before adding media to it.');
    const result=await api('admin/collections/entries',jsonRequest('POST',{collections:ids,entries}));
    for(const collection of result.collections)collections.set(collection.id,collection);
    for(const input of destinations.querySelectorAll('input'))input.checked=false;
    if(editing&&ids.includes(editing.id)&&!busy&&!changes.dirty())select(editing.id);
    else renderPicker();
    membership.querySelector('[role=status]').textContent=(entries.length===1?'Saved in ':'Selection saved in ')+ids.map(id=>collections.get(id).title).join(', ')+'.';
    await onChange();
  },{lockFields:true});
  select();
  return async id=>{
    if(busy)return;
    if(!collections.has(id)){notice('This collection is no longer available.');return;}
    if(editing?.id!==id&&await changes.discard())select(id);
    fields.title.focus();
  };
}
