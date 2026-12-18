import {confirmAction,deviceAccountId,get,put,heading,esc} from '../ui.js';
import {attachmentDefaults,attachmentUsage,setAttachmentStorage} from '../api.js';
import {contentKinds,contentRows,resolveContentConflict,saveContent} from '../account-content.js';
import {protectInput} from './forms.js';

export function theme(value=get('theme','system')){document.documentElement.dataset.theme=value;put('theme',value);}
export const preferredHand=()=>get('preferred-hand','right')==='left'?'left':'right';
export function applyHandedness(){document.documentElement.dataset.hand=preferredHand();}
export function themeControl(){return '<label class="field"><span>Appearance</span><select data-theme-choice><option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></select></label>';}
export function wireTheme(root){const s=root.querySelector('[data-theme-choice]');if(s){s.value=get('theme','system');s.onchange=()=>theme(s.value);}}
const textSizes=[90,100,110,120,130];
const defaultTextSize=100;
const textSizeKey='app-text-size';
let appTextSize=get(textSizeKey,defaultTextSize);
export function applyAppTextSize(size=appTextSize){
  appTextSize=textSizes.includes(size)?size:defaultTextSize;
  document.documentElement.style.setProperty('--app-text-scale',appTextSize/100);
}
export function renderSettings(view){
  view.innerHTML=heading('Settings')+'<section class="panel settings-panel">'+themeControl()+`
    <fieldset class="text-size-controls app-text-size">
      <legend>App text size</legend>
      <button class="button outline" type="button" data-text-size-step="-1" aria-label="Decrease app text size">−</button>
      <output aria-label="App text size"></output>
      <button class="button outline" type="button" data-text-size-step="1" aria-label="Increase app text size">+</button>
      <button class="button text-button" type="button" data-text-size-reset aria-label="Reset app text size">Reset</button>
    </fieldset></section>`+
    '<section class="panel settings-panel"><h2>On-device storage</h2>'+
    '<p class="muted">Opened app data is kept for offline reading. Recordings are stored when you download them.</p>'+
    (deviceAccountId?'<label class="field">Message attachments to keep on this device<select data-chat-storage>'+
      '<option value="none">No attachments</option><option value="photos">Photos only</option><option value="videos">Videos only</option>'+
      '<option value="photos-videos">Photos and videos</option><option value="all">All attachments</option></select></label>'+
      '<form class="v2-form" data-attachment-limits><label class="field">Maximum per attachment (MiB)<input name="item" type="number" min="1" max="100" required></label>'+
      '<label class="field">Total attachment storage (MiB)<input name="total" type="number" min="1" max="1024" required></label>'+
      '<button class="button outline">Save limits</button></form><p class="muted" role="status"></p>':'<p class="muted">Sign in to choose which message attachments to keep.</p>')+'</section>';
  wireTheme(view);
  const textSize=view.querySelector('.app-text-size');
  const smaller=textSize.querySelector('[data-text-size-step="-1"]');
  const larger=textSize.querySelector('[data-text-size-step="1"]');
  const reset=textSize.querySelector('[data-text-size-reset]');
  const sizeOutput=textSize.querySelector('output');
  let sizeIndex=textSizes.indexOf(appTextSize);
  function renderTextSize(){
    sizeOutput.value=textSizes[sizeIndex]+'%';
    smaller.setAttribute('aria-disabled',String(sizeIndex===0));
    larger.setAttribute('aria-disabled',String(sizeIndex===textSizes.length-1));
    reset.setAttribute('aria-disabled',String(textSizes[sizeIndex]===defaultTextSize));
  }
  function changeTextSize(index){
    const size=textSizes[index];
    if(size===undefined||sizeIndex===index)return;
    sizeIndex=index;
    applyAppTextSize(size);
    put(textSizeKey,size);
    renderTextSize();
  }
  smaller.onclick=()=>changeTextSize(sizeIndex-1);
  larger.onclick=()=>changeTextSize(sizeIndex+1);
  reset.onclick=()=>changeTextSize(textSizes.indexOf(defaultTextSize));
  renderTextSize();
  const picker=view.querySelector('[data-chat-storage]');
  if(!picker)return;
  const form=view.querySelector('[data-attachment-limits]');
  const output=view.querySelector('[role=status]');
  // form.elements.item is the collection's item() method, so look the fields up by name.
  const field=name=>form.elements.namedItem(name);
  const limits=get('chat-attachment-limits',attachmentDefaults);
  for(const name of ['item','total'])field(name).value=limits[name]??attachmentDefaults[name];
  const changes=protectInput(form);
  picker.value=get('chat-attachment-storage','none');
  const showUsage=bytes=>{output.textContent=((bytes??0)/1024/1024).toLocaleString(undefined,{maximumFractionDigits:2})+' MiB used by cached attachments.';};
  attachmentUsage().then(showUsage).catch(()=>{output.textContent='Attachment storage usage is unavailable.';});
  async function apply(next){
    if(!put('chat-attachment-storage',picker.value)||!put('chat-attachment-limits',next)){
      output.textContent='Device storage could not save your settings.';return;
    }
    try{showUsage(await setAttachmentStorage(picker.value,next));changes.saved();}
    catch{output.textContent='Attachment cache could not be updated.';}
  }
  picker.onchange=()=>void apply(get('chat-attachment-limits',attachmentDefaults));
  form.onsubmit=event=>{
    event.preventDefault();
    void apply({item:field('item').valueAsNumber,total:field('total').valueAsNumber});
  };
  const sync=document.createElement('section');
  sync.className='panel settings-panel';
  view.append(sync);
  const descriptions={song:'Custom song',scripture:'Scripture schedule','seven-minutes':'Seven Minutes with the Lord','reading-plan':'Reading plan',
    'reading-selection':'Selected reading plan','reading-progress':'Reading progress'};
  const summarize=value=>{
    if(value===null)return 'Removed';
    if(typeof value==='boolean')return value?'Enabled':'Disabled';
    if(typeof value==='number')return new Date(value).toLocaleString();
    if(typeof value==='string')return value;
    if(value?.title)return value.title+'\n'+value.lyrics;
    if(value?.name)return value.name+'\n'+value.entries.map(entry=>entry.join(' · ')).join('\n');
    return Object.entries(value).map(entry=>entry.join(' · ')).join('\n')||'No completion marks';
  };
  function showSync(){
    const rows=contentKinds.flatMap(kind=>Object.values(contentRows(kind)).map(row=>({...row,kind})));
    const conflicting=rows.filter(row=>row.conflict);
    const rejected=rows.filter(row=>row.syncError&&!row.conflict);
    const waiting=rows.filter(row=>row.pending&&!row.conflict&&!row.syncError).length;
    sync.hidden=!conflicting.length&&!waiting&&!rejected.length;
    sync.innerHTML='<h2>Personal content sync</h2>'+
      (waiting?'<p role="status">'+waiting+' saved '+(waiting===1?'change is':'changes are')+' waiting to sync.</p>':'')+
      rejected.map((row,index)=>`<p>${esc(descriptions[row.kind])} · ${esc(row.value?.title??row.value?.name??row.item)}<br>${esc(row.syncError)}
        <button class="button outline" data-retry="${index}">Retry sync</button></p>`).join('')+
      conflicting.map((row,index)=>`<details><summary>${esc(descriptions[row.kind])} · ${esc(row.value?.title??row.value?.name??row.item)}</summary>
        <div class="form-grid"><div><strong>This device</strong><pre class="sync-preview">${esc(summarize(row.value))}</pre></div>
        <div><strong>Account copy</strong><pre class="sync-preview">${esc(summarize(row.conflict.value))}</pre></div></div>
        <div class="form-actions"><button class="button outline" data-choice="${index}" data-keep="local">Keep this device’s copy</button>
        <button class="button outline" data-choice="${index}" data-keep="account">Use account copy</button></div></details>`).join('');
    sync.onclick=async event=>{
      const retry=event.target.closest('[data-retry]');
      if(retry){
        const row=rejected[Number(retry.dataset.retry)];
        saveContent(row.kind,row.item,row.value,{expected:row.mutation});
        return;
      }
      const button=event.target.closest('[data-choice]');
      if(!button)return;
      const row=conflicting[Number(button.dataset.choice)],local=button.dataset.keep==='local';
      if(await confirmAction(local?'Replace the account copy with this device’s copy?':'Discard this device’s pending change?',{label:local?'Replace account copy':'Use account copy',danger:true})){
        resolveContentConflict(row.kind,row.item,local,row);showSync();
      }
    };
  }
  showSync();
  window.addEventListener('acs-account-content',showSync);
  view.addEventListener('panelhide',()=>window.removeEventListener('acs-account-content',showSync),{once:true});

}
