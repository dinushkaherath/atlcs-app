import {api} from '../api.js';
import {esc,get,put,icon,showDialog,addFieldClear,bindSearchEnter,confirmAction} from '../ui.js';

export const adminGroups=[
  ['community','Community',['users','admin-messages','reports']],
  ['content','Content',['media','collections','assets','home-photos','media-editor','bulk-upload','youtube-channel','media-analytics']],
  ['events','Events',['events']],
  ['communication','Communications',['announcements','announcement-editor','feedback']],
  ['reading','Reading',['home-scripture','reading-schedule']],
  ['resources','Resources',['more-resources']],
  ['system','System',['backups','app-usage']]
];
export const groupFor=id=>adminGroups.find(group=>group[2].includes(id));
export function groupedTools(sections){
  return adminGroups.map(([id,label,ids])=>({id,label,tools:ids.map(id=>sections.find(tool=>tool.id===id)).filter(Boolean)})).filter(group=>group.tools.length);
}

const metrics=[
  ['membership','Pending access requests','users','users',{pending:true}],
  ['messages','Conversations awaiting a reply','message','admin-messages'],
  ['unreadMessageAlerts','Unread admin message alerts','bell','admin-messages'],
  ['feedback','Open feedback','transcript','feedback',{openOnly:true}],
  ['reports','Reported Glimmers','shield','reports'],
  ['events','Upcoming published events','calendar','events'],
  ['eventDrafts','Event drafts','calendar','events'],
  ['scheduledAnnouncements','Scheduled announcements','trumpet','announcements'],
  ['scheduledMedia','Scheduled recordings','headphones','media'],
  ['channelSync','Channel syncs awaiting success','video','youtube-channel']
];
const quick=[
  ['events','Create event','calendar','[data-create-event]'],
  ['announcement-editor','Write announcement','trumpet'],
  ['media-editor','Add recording','plus'],
  ['assets','Open asset library','folder'],
  ['home-scripture','Schedule Scripture','book'],
  ['users','Review access requests','users',null,{pending:true}]
];
const timeLabel=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});
const activityLabel={management:'Management',media:'Recording',announcement:'Announcement'};
const managementLabels={community:'Community access changed',role_granted:'Management role granted',role_revoked:'Management role revoked'};
export function bindAdminDashboard(root,sections,openTool){
  const allowed=new Set(sections.map(s=>s.id));
  root.innerHTML='<section class="admin-dashboard-block"><div class="section-head"><h3>Needs attention</h3><button type="button" class="text-button" data-dashboard-refresh>'+icon('refresh')+'Refresh</button></div><div data-dashboard-metrics class="admin-metrics" aria-live="polite"><div class="admin-skeleton"></div><div class="admin-skeleton"></div><div class="admin-skeleton"></div></div><p class="muted" data-dashboard-status role="status"></p></section>'+
    '<section class="admin-dashboard-block"><h3>Quick actions</h3><div class="admin-quick-actions"></div></section>'+
    '<section class="admin-dashboard-block"><h3>Recent activity</h3><div class="admin-recent-activity"></div></section>';
  const metricGrid=root.querySelector('[data-dashboard-metrics]'),recent=root.querySelector('.admin-recent-activity'),status=root.querySelector('[data-dashboard-status]'),refresh=root.querySelector('[data-dashboard-refresh]');
  const addAction=(host,id,label,glyph,selector,target)=>{
    const button=document.createElement('button');button.type='button';button.className='button outline';
    button.innerHTML=icon(glyph)+esc(label);button.onclick=()=>openTool(id,target,selector);host.append(button);
  };
  const actions=root.querySelector('.admin-quick-actions');
  for(const [id,label,glyph,selector,target] of quick)if(allowed.has(id))addAction(actions,id,label,glyph,selector,target);
  if(!actions.children.length)actions.innerHTML='<p class="muted">Choose a tool below to get started.</p>';
  let last=0,pending;
  async function load(force=false){
    if(pending)return pending;
    if(!force&&Date.now()-last<45_000)return;
    refresh.disabled=true;status.textContent='Checking management updates…';
    pending=(async()=>{
      try{
        const data=await api('admin/overview');
        if(!root.isConnected)return;
        metricGrid.replaceChildren();
        for(const [key,label,glyph,id,target] of metrics){
          if(!allowed.has(id)||!Object.hasOwn(data.counts??{},key))continue;
          const n=data.counts[key],button=document.createElement('button');
          button.type='button';button.className='admin-metric'+(n&&['membership','messages','feedback','reports','channelSync'].includes(key)?' admin-metric-attention':'');
          button.innerHTML='<span class="admin-metric-icon">'+icon(glyph)+'</span><strong>'+esc(n)+'</strong><span>'+esc(label)+'</span>';
          button.onclick=()=>openTool(id,target);metricGrid.append(button);
        }
        if(!metricGrid.children.length)metricGrid.innerHTML='<p class="muted">No attention metrics are available for your management roles.</p>';
        recent.replaceChildren();
        for(const item of data.recent??[]){
          const id={management:'users',media:'media-editor',announcement:'announcement-editor'}[item.type];
          if(!id||!allowed.has(id))continue;
          const row=document.createElement('a');row.className='admin-activity-row';
          row.href='#admin/'+({management:'users',media:'recordings',announcement:'announcements'}[item.type])+'/'+encodeURIComponent(item.id);
          row.innerHTML='<span class="row-icon">'+icon(item.type==='management'?'shield':item.type==='media'?'headphones':'trumpet')+'</span><span><strong>'+esc(managementLabels[item.title]??item.title)+'</strong><small>'+esc([activityLabel[item.type],item.detail].filter(Boolean).join(' · '))+'</small></span><time>'+esc(timeLabel.format(item.at))+'</time>';
          recent.append(row);
        }
        if(!recent.children.length)recent.innerHTML='<p class="muted">No recent activity for your tools.</p>';
        status.textContent='Updated '+timeLabel.format(data.asOf)+'.';
        last=Date.now();
      }catch(error){
        if(!last)metricGrid.innerHTML='<p class="muted">Dashboard information is unavailable. You can still use your management tools.</p>';
        status.textContent=error.message;
      }finally{refresh.disabled=false;pending=null;}
    })();
    return pending;
  }
  refresh.onclick=()=>load(true);
  return load;
}

// Account-scoped, opt-in recovery of explicitly allowlisted text/boolean
// fields. Never persist files, passwords, codes, or arbitrary form contents.
export function bindAdminDraft(form,key,fields,{active=()=>true,onRestore=()=>{}}={}){
  const storage='admin-draft:'+key;
  const banner=document.createElement('section');banner.className='admin-draft-banner';banner.hidden=true;
  banner.innerHTML='<p>Recover unsaved text from this device? Files, media URLs and advanced form settings must be entered again.</p><div class="form-actions"><button type="button" class="button outline" data-restore>Restore draft</button><button type="button" class="button outline" data-discard>Discard draft</button></div>';
  form.querySelector('h2')?.after(banner);
  const read=()=>Object.fromEntries(fields.flatMap(name=>{
    const field=form.elements.namedItem(name);
    return field&&field.tagName&&!['password','file','hidden'].includes(field.type)?[[name,field.type==='checkbox'?field.checked:field.value]]:[];
  }));
  let baseline=JSON.stringify(read());
  let saved=get(storage,null);
  const render=()=>{banner.hidden=!active()||!saved;};
  const clear=()=>{saved=null;put(storage,null);render();};
  const reset=()=>{baseline=JSON.stringify(read());saved=get(storage,null);render();};
  const store=()=>{
    if(!active()||!form.isConnected)return;
    const values=read();
    if(JSON.stringify(values)===baseline){clear();return;}
    const result={values,at:Date.now()};
    if(put(storage,result)){saved=result;banner.hidden=true;}
  };
  banner.querySelector('[data-restore]').onclick=()=>{
    if(!active()||!saved)return;
    for(const [name,value] of Object.entries(saved.values??{})){
      if(!fields.includes(name))continue;
      const field=form.elements.namedItem(name);
      if(!field||!field.tagName||['password','file','hidden'].includes(field.type))continue;
      if(field.type==='checkbox')field.checked=value===true;
      else if(typeof value==='string')field.value=value;
      field.dispatchEvent(new Event('input',{bubbles:true}));
    }
    banner.hidden=true;onRestore();
  };
  banner.querySelector('[data-discard]').onclick=async()=>{
    if(await confirmAction('Discard the saved text draft from this device?',{label:'Discard draft',danger:true}))clear();
  };
  form.addEventListener('input',store);
  form.addEventListener('change',store);
  render();
  return {clear,reset};
}

export function addEditorPreview(form,{title='Preview',fields=[]}={}){
  const submit=form.querySelector('button[type=submit]');
  if(!submit)return;
  const button=document.createElement('button');button.type='button';button.className='button outline';button.textContent='Preview';
  submit.before(button);
  button.onclick=()=>{
    const dialog=document.createElement('dialog');dialog.className='action-dialog admin-preview-dialog';
    dialog.setAttribute('aria-label',title);
    const rows=fields.flatMap(([name,label])=>{
      const field=form.elements.namedItem(name);
      if(!field?.tagName||field.type==='file'||field.type==='password')return [];
      const value=field.type==='checkbox'?(field.checked?'Yes':'No'):field.value;
      return value?['<div><dt>'+esc(label)+'</dt><dd>'+esc(value)+'</dd></div>']:[];
    });
    dialog.innerHTML='<div class="stack"><h2>'+esc(title)+'</h2><p class="muted">Review these details before saving. Nothing has been published.</p><dl class="admin-preview-fields">'+rows.join('')+'</dl><form method="dialog"><button type="submit" class="button primary">Back to editor</button></form></div>';
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    document.body.append(dialog);showDialog(dialog);
  };
}

// Persistent select-only filters: never retain typed names, emails or search text.
export function restoreAdminFilters(root,key,selectors){
  const storage='admin-filters:'+key,values=get(storage,{});
  for(const selector of selectors){
    const field=root.querySelector(selector);
    if(!field||field.tagName!=='SELECT')continue;
    const value=values[selector];
    if(typeof value==='string'&&[...field.options].some(option=>option.value===value))field.value=value;
    field.addEventListener('change',()=>{values[selector]=field.value;put(storage,values);});
  }
}

export function createAdminPalette(sections,openTool,external=()=>[]){
  const dialog=document.createElement('dialog');dialog.className='action-dialog admin-command-palette';dialog.setAttribute('aria-label','Admin command palette');
  dialog.innerHTML='<div class="dialog-head"><h2>Jump to a tool</h2><form method="dialog"><button class="icon-button" aria-label="Close command palette">'+icon('x')+'</button></form></div><div class="dialog-content"><label class="field">Search authorized tools<input type="search" autocomplete="off" autofocus></label><div class="stack" data-command-results></div><p role="status" class="muted"></p></div>';
  const input=dialog.querySelector('input'),results=dialog.querySelector('[data-command-results]'),status=dialog.querySelector('[role=status]');
  const entries=[...sections,...(sections.some(s=>s.id==='events')?[{id:'events',label:'Create event',description:'Open new event editor',glyph:'plus',selector:'[data-create-event]'}]:[])];
  function render(){
    const words=input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    results.replaceChildren();
    for(const item of [...entries,...external()].filter(item=>words.every(word=>(item.label+' '+item.description+' '+(groupFor(item.id)?.[1]??'')).toLowerCase().includes(word)))){
      const button=document.createElement('button');button.type='button';button.className='list-row';
      button.innerHTML='<span class="row-icon">'+icon(item.glyph)+'</span><span><strong>'+esc(item.label)+'</strong><small class="muted">'+esc(item.description??'')+'</small></span>'+icon('next');
      button.onclick=()=>{dialog.close();if(item.href)location.hash=item.href;else openTool(item.id,null,item.selector);};results.append(button);
    }
    status.textContent=results.children.length?results.children.length+' tools':'No matching tools';
  }
  input.addEventListener('input',render);addFieldClear(input);bindSearchEnter(input,()=>results.querySelector('button'));
  dialog.addEventListener('keydown',event=>{
    if(!['ArrowDown','ArrowUp'].includes(event.key))return;
    const buttons=[...results.querySelectorAll('button')],index=buttons.indexOf(document.activeElement);
    if(!buttons.length)return;
    event.preventDefault();
    if(event.key==='ArrowUp'&&index<=0)input.focus();else buttons[Math.max(0,Math.min(buttons.length-1,index+(event.key==='ArrowDown'?1:-1)))].focus();
  });
  return {dialog,open(){input.value='';render();showDialog(dialog);input.focus({preventScroll:true});}};
}

export function decorateAdminEditor(form,guard){
  const submit=form.querySelector('button[type=submit]');
  if(!submit)return;
  let actions=submit.closest('.form-actions');
  if(!actions){actions=document.createElement('div');actions.className='form-actions';submit.before(actions);actions.append(submit);}
  actions.classList.add('admin-editor-actions');
  const state=document.createElement('span');state.dataset.editorState='';state.setAttribute('role','status');actions.prepend(state);
  let outcome;
  const update=()=>{
    if(!form.isConnected)return;
    const dirty=guard.dirty();
    state.dataset.dirty=String(dirty);
    state.textContent=outcome==='saving'?'Saving…':outcome==='error'?'Not saved — review the form message.':dirty?'Unsaved changes':outcome==='saved'?'Saved':'No unsaved changes';
  };
  for(const type of ['input','change','reset'])form.addEventListener(type,()=>{outcome=null;queueMicrotask(update);});
  form.addEventListener('acs-form-state',event=>{outcome=event.detail;queueMicrotask(update);});
  update();
  return update;
}
