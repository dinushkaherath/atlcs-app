import {api} from '../api.js';
import {confirmAction,esc,showDialog} from '../ui.js';
import {jsonRequest} from './forms.js';
import {modal} from './staff-ui.js';

const path='staff/library';
const day=new Intl.DateTimeFormat(undefined,{dateStyle:'medium'}),clock=new Intl.DateTimeFormat(undefined,{timeStyle:'short'});
export const when=value=>day.format(value)+', '+clock.format(value);
const person=row=>row.actor||(row.actor_id?'Staff member':'Former or unknown staff');
const quoted=value=>'“'+esc(value)+'”';
const phrases={
  create:()=>'created',upload:()=>'uploaded',edit:()=>'edited',trash:()=>'moved to trash',restore:()=>'restored from trash',
  rename:()=>'renamed',move:()=>'moved',revert:()=>'restored an earlier version of',
  share:()=>'changed sharing of',comment:detail=>detail?.suggestion?'suggested a change to':'commented on',import:()=>'imported',hold:()=>'put a hold on',release:()=>'released the hold on',
  view:()=>'opened',download:()=>'downloaded'
};
function entry(row,single){
  const {detail}=row,end=row.updated_at-row.created_at>=60000?'–'+clock.format(row.updated_at):'';
  const note=row.action==='rename'?'From '+quoted(detail.from):
    row.action==='move'?esc(detail.from||'Library')+' → '+esc(detail.to||'Library'):
    row.action==='revert'?'Version from '+esc(when(detail.from)):'';
  return `<li><div><strong>${esc(person(row))}</strong> ${phrases[row.action]?.(detail)??esc(row.action)} ${single&&row.action!=='rename'?'this item':quoted(row.item_name)}</div>
    ${note?'<small>'+note+'</small>':''}<small class="muted">${esc(when(row.created_at)+end)}</small></li>`;
}

// Without an item, list activity across the whole Library.
export async function openHistory(host,item,{signal,view,changed}){
  const query=path+'?activity=1'+(item?'&item='+item.id:'');
  const dialog=modal(host,item?'History · '+item.name:'Library activity','<div class="library-history"><p role="status">Loading…</p></div>');
  const body=dialog.querySelector('.library-history');
  const close=()=>dialog.close();
  signal.addEventListener('abort',close,{once:true});
  dialog.addEventListener('close',()=>signal.removeEventListener('abort',close),{once:true});
  showDialog(dialog);
  let rows=[],versions=[],more=false;
  function draw(message=''){
    body.innerHTML=`<p role="status">${esc(message)}</p>
      ${item?.kind?`<section><h3>Earlier versions</h3>${versions.length?'<ul>'+versions.map(row=>`<li class="staff-row staff-between">
        <div><strong>${esc(when(row.edited_at))}</strong><small class="muted">Last edited by ${esc(person(row))}</small>${row.link?`<small>${esc(row.link)}</small>`:''}</div>
        <div class="staff-row">${row.link?'':`<button type="button" class="button outline" data-view="${row.id}">View</button>`}
        <button type="button" class="button outline" data-restore="${row.id}">Restore</button></div></li>`).join('')+'</ul>':
        '<p class="muted">None yet. Versions are saved automatically as the file is edited.</p>'}</section><h3>Activity</h3>`:''}
      <ul>${rows.map(row=>entry(row,Boolean(item))).join('')||'<li class="muted">No activity yet.</li>'}</ul>
      ${more?'<button type="button" class="button outline" data-older>Show older</button>':''}`;
  }
  async function load(older=false){
    const page=await api(query+(older?'&before='+rows.at(-1).id:''),{signal});
    rows=older?rows.concat(page.rows):page.rows;
    more=page.more;
    if(!older)versions=page.versions;
  }
  body.onclick=async event=>{
    const button=event.target.closest('button');
    if(!button||body.inert)return;
    const version=versions.find(row=>row.id===Number(button.dataset.view||button.dataset.restore));
    if(button.dataset.restore&&!await confirmAction('Restore “'+item.name+'” to the version from '+when(version.edited_at)+' for all staff? The current version stays in this history.',{label:'Restore'}))return;
    body.inert=true;
    let message='';
    try{
      if(button.dataset.view)await view({...item,version:version.id,versionLabel:'Version from '+when(version.edited_at)+' · View only'});
      else if(button.dataset.restore){
        const latest=await api(path+'/'+item.id+'?edit=1',{signal});
        await api(path+'/'+item.id,jsonRequest('PATCH',{revision:latest.revision,version:version.id}));
        changed();
        await load();
        message='Version restored.';
      }else await load(true);
      if(!button.dataset.view)draw(message);
    }catch(error){
      if(dialog.open)body.querySelector('[role=status]').textContent=error.message;
    }finally{body.inert=false;}
  };
  try{await load();if(dialog.open)draw();}
  catch(error){if(dialog.open)draw(error.message);}
}
