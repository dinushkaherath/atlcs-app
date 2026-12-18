import {showDialog,esc,confirmAction,deviceAccountId,initialProfile,notice,iconButton} from '../ui.js';
import {contentRows,saveContent,syncContent} from '../account-content.js';
import {bindForm,protectDialog,protectInput} from './forms.js';
import {requestJSON} from '../api.js';
import {songMedia,songMediaURL} from '../song-media.js';
import {songLanguageLabel} from '../songbase-data.js';

export const customSongs=()=>Object.values(contentRows('song')).filter(row=>row.value)
  .map(row=>({...row.value,id:'custom-'+row.item,custom:true,sharedId:row.sharedId}));

function fileField(slot,label,saved){
  const {limit,types}=songMedia[slot];
  return `<label class="field">${label}<input name="${slot}" type="file" accept="${types.join(',')}"></label>
    <p class="muted">Up to ${limit/1048576} MB.</p>`+(saved?`<label class="check-label">
    <input type="checkbox" name="remove-${slot}"> Remove saved ${slot==='photo'?'photo':'recording'}</label>`:'');
}

export function editCustomSong(anchor,id,onSave,onDelete){
  if(!deviceAccountId)return;
  const item=id?.slice(7)??crypto.randomUUID();
  const row=contentRows('song')[item];
  const song=row?.value??{title:'',lyrics:'',author:'',lang:'english'};
  const canShare=initialProfile?.communityApproved||initialProfile?.admin;
  const dialog=document.createElement('dialog');
  dialog.className='song-editor';
  dialog.setAttribute('aria-label',id?'Edit song':'Add custom song');
  dialog.innerHTML=`<form class="v2-form">
    <div class="song-editor-fields">
      <h2>${id?'Edit song':'Add custom song'}</h2>
      ${canShare?`<label class="check-label"><input type="checkbox" name="shared" ${!id||song.shared?'checked':''}> Share with approved ACS members</label>`:
        '<p class="muted">Saved privately to your account.</p>'}
      <label class="field">Title<input name="title" maxlength="160" required value="${esc(song.title)}"></label>
      <label class="field">Lyrics<textarea name="lyrics" rows="7" maxlength="16000">${esc(song.lyrics)}</textarea></label>
      <p class="muted">Place optional chords in brackets within the lyrics, such as [C].</p>
      ${fileField('photo','Lyrics photo',song.photo)}
      ${fileField('recording','Practice audio or video',song.recording)}
      <label class="field">Author<input name="author" maxlength="160" value="${esc(song.author)}"></label>
      <label class="field">Language<input name="lang" maxlength="48" required value="${esc(songLanguageLabel(song.lang))}"></label>
    </div>
    <div class="song-editor-footer">
      <p role="status"></p>
      <div class="form-actions">
        ${id?iconButton('trash','Delete song',{danger:true,attributes:'data-delete aria-haspopup="dialog"'}):''}
        <button type="button" class="button outline" data-close>Cancel</button>
        <button type="submit" class="button primary">Save song</button>
      </div>
    </div>
  </form>`;
  const form=dialog.querySelector('form');
  const guard=protectInput(form);
  const lifetime=new AbortController();
  protectDialog(dialog,guard,{closeButton:dialog.querySelector('[data-close]')});
  const removeSong=dialog.querySelector('[data-delete]');
  const submit=form.querySelector('[type=submit]');
  if(removeSong)removeSong.onclick=async()=>{
    if(submit.disabled)return;
    removeSong.disabled=submit.disabled=true;
    try{
      if(!row?.value||!await confirmAction('Delete your song “'+song.title+'”?',{label:'Delete song',danger:true,restore:removeSong})||!dialog.open)return;
      if(!saveContent('song',item,null,{expected:row.mutation})){
        notice('The song changed or could not be deleted. Reopen the editor and try again.');
        return;
      }
      guard.saved();
      dialog.close();
      onDelete();
    }finally{
      removeSong.disabled=submit.disabled=false;
      if(dialog.open)removeSong.focus({preventScroll:true});
    }
  };
  const uploaded=new Map();
  for(const slot of Object.keys(songMedia)){
    const file=form.elements[slot],remove=form.elements['remove-'+slot];
    if(remove){
      file.onchange=()=>{if(file.files.length)remove.checked=false;};
      remove.onchange=()=>{if(remove.checked)file.value='';};
    }
  }
  bindForm(form,async data=>{
    const values=Object.fromEntries(['title','lyrics','author','lang'].map(key=>[key,data.get(key).trim()]));
    values.lang=values.lang.toLocaleLowerCase();
    if(canShare)values.shared=data.has('shared');
    const hasFiles=Object.keys(songMedia).some(slot=>form.elements[slot].files.length||song[slot]&&!data.has('remove-'+slot));
    if(!values.title||!values.lang||!values.lyrics&&!hasFiles){
      throw new Error('Enter a title and language, then add lyrics, a photo, or a recording.');
    }
    if((contentRows('song')[item]?.mutation??null)!==(row?.mutation??null)){
      throw new Error('This song changed. Reopen the editor and try again.');
    }
    for(const [slot,{limit}] of Object.entries(songMedia)){
      const file=form.elements[slot].files[0];
      if(!file){
        if(song[slot]&&!data.has('remove-'+slot))values[slot]=song[slot];
        continue;
      }
      if(!file.size||file.size>limit)throw new Error('Choose a nonempty '+slot+' up to '+limit/1048576+' MB.');
      if(uploaded.get(slot)?.file!==file){
        const upload=new FormData();
        upload.set('file',file);
        form.querySelector('[role=status]').textContent='Uploading '+(slot==='photo'?'lyrics photo':'practice recording')+'…';
        const attachment=await requestJSON(songMediaURL(item,slot),{method:'POST',body:upload,
          headers:{'X-ACS-Device-Account':deviceAccountId},cache:'no-store',signal:lifetime.signal},120000);
        uploaded.set(slot,{file,attachment});
      }
      values[slot]=uploaded.get(slot).attachment;
    }
    if(!dialog.open)return;
    if(!saveContent('song',item,values,{expected:row?.mutation??null}))throw new Error('The song changed or could not be saved. Reopen the editor and try again.');
    guard.saved();dialog.close();onSave('custom-'+item);
  },{lockFields:true});
  dialog.addEventListener('close',()=>{lifetime.abort();dialog.remove();if(anchor.isConnected)anchor.focus({preventScroll:true});},{once:true});
  document.body.append(dialog);showDialog(dialog);
}

export const syncCustomSongs=()=>syncContent('song');
