import {api,libraryOffline} from '../api.js';
import {esc,icon} from '../ui.js';
import {jsonRequest} from './forms.js';
import {formDialog} from './staff-ui.js';
import {fullTime,size,typeIcon} from './library-files.js';

const path='staff/library';
export const colors={red:'Red',orange:'Orange',yellow:'Yellow',green:'Green',teal:'Teal',blue:'Blue',purple:'Purple',pink:'Pink',gray:'Gray'};
const organize=(action,ids,fields={})=>api(path,jsonRequest('PUT',{action,ids,...fields}));
export const star=(ids,on)=>organize(on?'star':'unstar',ids);
export const deleteForever=ids=>organize('delete',ids);

export function colorDialog(dialogs,items,done){
  const current=items.length===1?items[0].color:null;
  return formDialog(dialogs,'Color',`<div class="library-swatches" role="radiogroup" aria-label="Color">
      <label><input type="radio" name="color" value="" ${current?'':'checked'}><span class="library-swatch" data-color="">${icon('x')}</span><small>None</small></label>
      ${Object.entries(colors).map(([id,label])=>`<label><input type="radio" name="color" value="${id}" ${current===id?'checked':''}><span class="library-swatch" data-color="${id}"></span><small>${label}</small></label>`).join('')}</div>`,
    async form=>{await organize('color',items.map(row=>row.id),{color:form.get('color')||null});done();},{label:'Apply'});
}

export function labelsDialog(dialogs,items,known,done){
  const current=items.length===1?items[0].labels??[]:[...new Set(items.flatMap(row=>row.labels??[]))];
  return formDialog(dialogs,'Labels',`<label class="field">Labels<input name="labels" value="${esc(current.join(', '))}" list="library-label-list" autocomplete="off" autofocus>
      <small class="muted">Separate labels with commas. Up to 8, such as Retreat, Budget or 2027.</small></label>
      <datalist id="library-label-list">${known.map(label=>`<option value="${esc(label)}">`).join('')}</datalist>`,
    async form=>{await organize('labels',items.map(row=>row.id),{labels:String(form.get('labels')).split(',').map(label=>label.trim()).filter(Boolean)});done();},{label:'Save'});
}

export function holdDialog(dialogs,items,done){
  const on=!items.every(row=>row.held_at);
  return formDialog(dialogs,on?'Place a hold':'Release the hold',on?`<p>While on hold, ${items.length===1?'“'+esc(items[0].name)+'”':items.length+' items'} and everything inside cannot go to trash, be deleted or lose earlier versions. Editing continues.</p>
      <label class="field">Reason (optional)<input name="note" maxlength="300" autocomplete="off"></label>`:'<p>Items will again follow the usual trash and version rules.</p>',
    async form=>{await organize(on?'hold':'release',items.map(row=>row.id),{note:form.get('note')});done();},{label:on?'Place hold':'Release'});
}

// Who opened or downloaded a file, for administrators and owners.
export async function auditDialog(dialogs,row,signal){
  const {rows}=await api(path+'?activity=1&audit=1&item='+encodeURIComponent(row.id),{signal});
  return formDialog(dialogs,'Who opened “'+row.name+'”',rows.length?`<ul class="library-audit">${rows.map(entry=>`<li><strong>${esc(entry.actor??'Someone')}</strong>
      <span>${entry.action==='download'?'downloaded':'opened'} it</span><small class="muted">${esc(fullTime(entry.created_at))}</small></li>`).join('')}</ul>
      <small class="muted">Each person is recorded at most once an hour.</small>`:'<p class="muted">Nobody has opened it since recording began.</p>',async()=>{},{label:'Done'});
}

// Administrators set storage limits, automatic trash deletion and view recording.
export async function policyDialog(dialogs,signal){
  const rules=await api(path+'?policy=1',{signal});
  const gb=bytes=>bytes?Math.round(bytes/1e8)/10:'';
  return formDialog(dialogs,'Library rules',`
    <label class="field">Storage limit per person (GB)<input name="person" type="number" min="0.1" step="0.1" value="${gb(rules.person_bytes)}" placeholder="No limit"></label>
    <label class="field">Delete trash after (days)<input name="days" type="number" min="7" max="3650" value="${rules.trash_days??''}" placeholder="Keep until deleted"></label>
    <label class="staff-check"><input type="checkbox" name="audit" ${rules.audit_views?'checked':''}> Record who opens and downloads files</label>
    <h3>People</h3>
    <table class="library-people"><thead><tr><th>Person</th><th>Using</th><th>Own limit (GB)</th></tr></thead><tbody>
    ${rules.people.map(person=>`<tr><td>${esc(person.name)}</td><td>${size(person.used)}</td>
      <td><input name="limit:${esc(person.user_id)}" type="number" min="0.1" step="0.1" value="${person.custom?gb(person.limit_bytes):''}" placeholder="Default" aria-label="Own limit for ${esc(person.name)}"></td></tr>`).join('')||'<tr><td colspan="3" class="muted">Nobody has added files yet.</td></tr>'}
    </tbody></table>
    <h3>Holds</h3>
    ${rules.holds.length?`<ul class="library-holds">${rules.holds.map(hold=>`<li>${typeIcon('folder')}<span>${esc(hold.name)}</span><small class="muted">${esc(hold.hold_note??'')} · ${esc(hold.held_by??'')} · ${esc(fullTime(hold.held_at))}</small></li>`).join('')}</ul>`:'<p class="muted">Nothing is on hold. Choose Place a hold on an item.</p>'}`,
    async form=>{
      const bytes=value=>value===''||value===null?null:Math.round(Number(value)*1e9);
      await api(path,jsonRequest('PUT',{action:'policy',person_bytes:bytes(form.get('person')),trash_days:form.get('days')?Number(form.get('days')):null,audit_views:form.has('audit'),
        people:rules.people.map(person=>({user_id:person.user_id,custom:Boolean(form.get('limit:'+person.user_id)),limit_bytes:bytes(form.get('limit:'+person.user_id))}))}));
    },{label:'Save rules'});
}

// Ready-made files. Anything in a top-level folder named Templates is offered too.
const table=(head,rows)=>[head,...rows].map(row=>[...row,...Array(Math.max(0,6-row.length)).fill('')].slice(0,Math.max(6,head.length)));
export const templates=[
  {kind:'document',name:'Meeting agenda',note:'Topics, decisions and next steps',content:{text:'# Meeting agenda\n\n**Date:** \n**Present:** \n\n## Topics\n\n1. \n2. \n3. \n\n## Decisions\n\n- \n\n## Next steps\n\n| Who | What | By when |\n| --- | --- | --- |\n|  |  |  |\n'}},
  {kind:'document',name:'Event plan',note:'Purpose, logistics and roles',content:{text:'# Event plan\n\n## Purpose\n\n\n## When and where\n\n- **Date:** \n- **Place:** \n\n## Roles\n\n| Role | Person |\n| --- | --- |\n| Lead |  |\n| Food |  |\n| Setup |  |\n\n## Checklist\n\n- [ ] Book the place\n- [ ] Announce\n- [ ] Confirm roles\n'}},
  {kind:'document',name:'Letter',note:'A short letter to send or print',content:{text:'Dear ,\n\n\n\nIn Christ,\n\n'}},
  {kind:'spreadsheet',name:'Budget',note:'Planned and actual costs',content:{rows:table(['Item','Planned','Actual','Difference','Notes'],[['Food','0','0','=C2-B2',''],['Supplies','0','0','=C3-B3',''],['Total','=SUM(B2:B3)','=SUM(C2:C3)','=C4-B4','']].concat(Array.from({length:8},()=>[])))}},
  {kind:'spreadsheet',name:'Roster',note:'Names, contact and notes',content:{rows:table(['Name','Campus','Phone','Email','Notes'],Array.from({length:14},()=>[]))}},
  {kind:'presentation',name:'Announcement slides',note:'Title, details and a closing slide',content:{slides:[{title:'Title',body:'Date · Place',theme:'blue'},{title:'Details',body:'- \n- \n- ',theme:'paper'},{title:'Questions?',body:'Talk to us after the meeting',theme:'blue'}]}},
  {kind:'form',name:'Event sign-up',note:'Name, email, campus and a choice',content:{description:'Sign up for the event.',questions:[{title:'Name',type:'text',required:true,options:''},{title:'Email',type:'email',required:true,options:''},
    {title:'Campus',type:'choice',required:false,options:'Georgia Tech\nGeorgia State\nEmory\nOther'},{title:'Anything we should know?',type:'long',required:false,options:''}]}}
];
export function templatesDialog(dialogs,{items,parent,freeName,namesIn,created,report}){
  const folder=items.find(row=>row.bytes===null&&!row.parent&&!row.trashed_at&&/^templates$/i.test(row.name));
  const team=folder?items.filter(row=>row.parent===folder.id&&!row.trashed_at&&row.kind&&row.kind!=='link'&&row.kind!=='shortcut'):[];
  const card=(id,kind,name,note)=>`<li><button type="button" data-template="${esc(id)}">${typeIcon(kind)}<span><strong>${esc(name)}</strong><small class="muted">${esc(note)}</small></span></button></li>`;
  const dialog=formDialog(dialogs,'New from a template',`<ul class="library-templates">${templates.map((t,i)=>card('built:'+i,t.kind,t.name,t.note)).join('')}</ul>
    ${team.length?'<h3>Team templates</h3><ul class="library-templates">'+team.map(row=>card('team:'+row.id,row.kind,row.name,'From the Templates folder')).join('')+'</ul>':''}
    <small class="muted">${folder?'Add files to the Templates folder to offer them here.':'Make a folder named Templates at the top of the Library to add your own.'}</small>`,async()=>{},{label:'Close'});
  dialog.querySelector('form').addEventListener('click',async event=>{
    const choice=event.target.closest('[data-template]');
    if(!choice)return;
    choice.disabled=true;
    try{
      const [source,id]=choice.dataset.template.split(':');
      let result,name;
      if(source==='built'){
        const t=templates[Number(id)];
        name=freeName(t.name,namesIn(parent,t.kind));
        result=await api(path,jsonRequest('POST',{name,kind:t.kind,parent,content:t.content}));
      }else{
        const row=team.find(entry=>entry.id===id);
        name=freeName(row.name,namesIn(parent,row.kind));
        result=await api(path,jsonRequest('POST',{copy:row.id,name,parent}));
      }
      dialog.close();
      created(result,name);
    }catch(error){choice.disabled=false;report(error);}
  });
  return dialog;
}

// Small previews for photos, made in the browser so the Worker never decodes pictures.
const making=new Set();
export async function makeThumbnail(id,source){
  if(making.has(id))return false;
  making.add(id);
  try{
    const blob=source??await (await fetch('/api/'+path+'/'+id,{cache:'no-store'})).blob();
    if(blob.size>20_000_000)return false;
    const bitmap=await createImageBitmap(blob);
    const scale=Math.min(1,320/Math.max(bitmap.width,bitmap.height));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);
    bitmap.close?.();
    const jpeg=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.8));
    if(!jpeg)return false;
    await fetch('/api/'+path+'/'+id+'?thumbnail=1',{method:'PUT',body:jpeg,headers:{'Content-Type':'image/jpeg'}}).then(response=>{if(!response.ok)throw new Error('Preview not saved.');});
    return true;
  }catch{return false;}finally{making.delete(id);}
}

// Files kept on this device to open without a connection.
export const offline={
  list:user=>libraryOffline(user,'list'),
  async keep(user,row,on){
    if(!on)return libraryOffline(user,'remove',row.id);
    if(row.bytes>100_000_000)throw new Error('Files over 100 MB cannot be kept offline.');
    return libraryOffline(user,'save',row.id);
  }
};

// Files shared to ACS from another app, or opened with it, wait here until placed in a folder.
const inboxName='atlcs-library-inbox-v1';
export async function inbox(){
  try{
    const cache=await caches.open(inboxName),keys=await cache.keys();
    return Promise.all(keys.map(async key=>{
      const response=await cache.match(key),blob=await response.blob();
      return new File([blob],decodeURIComponent(response.headers.get('X-File-Name')||'Shared file'),{type:blob.type,lastModified:Number(response.headers.get('X-Last-Modified'))||Date.now()});
    }));
  }catch{return [];}
}
export const clearInbox=()=>caches.delete(inboxName).catch(()=>{});
