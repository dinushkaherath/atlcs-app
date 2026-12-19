import {canonicalGlimmerRoute,readingPlanDestination} from '../item-links.js';
import {api} from '../api.js';
import {notificationCategories,teamNotificationCategories,emailOptions} from '../notification-categories.js';
import {showDialog,bindSearchEnter,addFieldClear,deviceAccountId,esc,heading,icon,initialProfile,linkButton,notice,put} from '../ui.js';
import {post,errorIn} from './community-common.js';
import {bindForm,jsonRequest,protectInput} from './forms.js';
import {defaultQuietHours,maxRevivalLock,morningRevivalWindow} from '../quiet-hours.js';

const inboxDateFormat=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});
const administratorTypes=[
  ['community_requests','Community access requests','Push alerts only. Requests always appear in the inbox.'],
  ['feedback','New feedback','Inbox, push, and feedback email (if configured for your account).'],
  ['glimmer_reports','Glimmer reports','Inbox and push alerts.']
];

function keyBytes(value) {
  const str=value.replaceAll('-','+').replaceAll('_','/');
  return Uint8Array.from(atob(str+'='.repeat((4-str.length%4)%4)),c=>c.charCodeAt(0));
}
function savePushSubscription(subscription) {
  const keys=subscription.toJSON().keys;
  return api('push/subscription',post({endpoint:subscription.endpoint,keys}));
}
export async function syncPushSubscription(registration) {
  if (!registration?.pushManager||globalThis.Notification?.permission!=='granted') return;
  const subscription=await registration.pushManager.getSubscription();
  if (subscription) await savePushSubscription(subscription);
}
export function requestPushPermission(notifications) {
  return notifications.permission==='default'?notifications.requestPermission():notifications.permission;
}

const signInPushKey='atlcs:sign-in-push-prompt';
export function requestSignInPushPrompt(email){
  try{sessionStorage.setItem(signInPushKey,email.trim().toLowerCase());}catch{}
}

export function signInPushAction({supported,permission,subscribed,installRequired=false}){
  if(!supported)return installRequired?'install':null;
  if(permission==='granted'&&subscribed)return null;
  return permission==='denied'?'settings':'enable';
}

export async function offerSignInPushPrompt(){
  if(!deviceAccountId||navigator.onLine===false)return;
  try{
    if(sessionStorage.getItem(signInPushKey)!==initialProfile.email.toLowerCase())return;
  }catch{return;}
  const supported=window.isSecureContext&&'serviceWorker' in navigator&&'PushManager' in window&&'Notification' in window;
  const ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  const installRequired=ios&&!navigator.standalone&&!matchMedia('(display-mode: standalone)').matches;
  let registration,subscription,config;
  if(supported){
    try{
      registration=await navigator.serviceWorker.getRegistration();
      subscription=await registration?.pushManager.getSubscription();
    }catch{}
  }
  const action=signInPushAction({supported,permission:globalThis.Notification?.permission,subscribed:Boolean(subscription),installRequired});
  if(!action){
    try{sessionStorage.removeItem(signInPushKey);}catch{}
    return;
  }
  if(action==='enable'&&registration?.active){
    config=await api('push/key').catch(()=>null);
  }
  if(document.querySelector('.morning-revival[open]'))return;
  try{sessionStorage.removeItem(signInPushKey);}catch{}
  const enableHere=action==='enable'&&Boolean(registration?.active&&config?.key);
  const dialog=document.createElement('dialog');
  dialog.className='action-dialog';
  dialog.dataset.signInPushPrompt='';
  dialog.setAttribute('aria-labelledby','sign-in-push-title');
  dialog.innerHTML=`<div class="stack">
    <h2 id="sign-in-push-title">Turn on notifications?</h2>
    <p>${action==='install'?'Add ACS to your Home Screen and open it from there to receive notifications.':
      action==='settings'?'Notifications are blocked on this device. Allow notifications in your browser or device settings, then enable push in ACS.':
      'Receive ACS announcements, reminders, and other alerts based on your notification preferences.'}</p>
    <p class="muted">You can change your preferences anytime in Notifications.</p>
    <p role="status" class="muted"></p>
    <div class="form-actions">
      <button type="button" class="button outline" data-later autofocus>Not now</button>
      ${action==='install'?'':'<button type="button" class="button primary" data-turn-on>'+ (enableHere?'Turn on notifications':'Open notification settings')+'</button>'}
    </div></div>`;
  const later=dialog.querySelector('[data-later]');
  const enable=dialog.querySelector('[data-turn-on]');
  const status=dialog.querySelector('[role=status]');
  const previous=document.activeElement;
  document.body.append(dialog);
  await new Promise(resolve=>{
    let busy=false;
    const finish=()=>{
      if(dialog.open)dialog.close();
      dialog.remove();
      if(previous?.isConnected)previous.focus({preventScroll:true});
      resolve();
    };
    later.onclick=finish;
    dialog.addEventListener('cancel',event=>{event.preventDefault();if(!busy)finish();});
    if(enable)enable.onclick=async()=>{
      if(!enableHere){finish();location.hash='#notifications/settings';return;}
      busy=true;
      later.disabled=enable.disabled=true;
      status.textContent='Enabling notifications…';
      let created;
      try{
        if(await requestPushPermission(Notification)!=='granted'){
          status.textContent='Notifications are still off. You can enable them later in Notifications.';
          return;
        }
        subscription??=await registration.pushManager.getSubscription();
        if(!subscription){
          created=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:keyBytes(config.key)});
          subscription=created;
        }
        await savePushSubscription(subscription);
        notice('Notifications enabled.');
        finish();
      }catch(error){
        if(created){await created.unsubscribe().catch(()=>{});subscription=null;}
        errorIn(status,error);
      }finally{busy=false;later.disabled=enable.disabled=false;}
    };
    showDialog(dialog);
  });
}

const communityCategories=['direct','group','mentions','replies','reactions','reels'];
const hubCategories=['announcements','events','media'];
const reminderCategories=['reading','revival','library'];

export function notificationOptionGroups(signedIn,communityApproved,staff=false){
  const group=(title,ids)=>({title,rows:ids.map(id=>[id,notificationCategories[id][0]])});
  return [
    ...(signedIn&&communityApproved?[group('Community',communityCategories)]:[]),
    ...(signedIn&&staff?[group('Team',teamNotificationCategories)]:[]),
    group('ACS updates',signedIn?[...hubCategories,'youtube_live','albums']:hubCategories),
    ...(signedIn?[group('Personal reminders',reminderCategories)]:[])
  ];
}

function preferenceTable(groups,columns){
  return `<table class="notification-delivery"><thead><tr><th scope="col">Notification</th>
    ${columns.map(([,title])=>`<th scope="col">${esc(title)}</th>`).join('')}</tr></thead>
    ${groups.map(({title,rows})=>`<tbody>${title?`<tr class="notification-group"><th scope="rowgroup" colspan="${columns.length+1}">${esc(title)}</th></tr>`:''}
      ${rows.map(([id,label,description])=>`<tr><th scope="row">${esc(label)}${description?`<small>${esc(description)}</small>`:''}</th>
        ${columns.map(([method,title])=>`<td><label class="notification-check"><input type="checkbox" name="${id}${method?'-'+method:''}" aria-label="${esc(label)}: ${esc(title)}"></label></td>`).join('')}</tr>`).join('')}</tbody>`).join('')}</table>`;
}

function notificationPreferences(view) {
  const form=view.querySelector('[data-notification-options]');
  const status=form.querySelector('[role=status]');
  const fields=form.querySelector('fieldset');
  const changes=protectInput(form);
  let baseline;
  const path=deviceAccountId?'push/delivery':'push/preferences';
  api(path).then(preferences=>{
    if (!form.isConnected) return;
    baseline=deviceAccountId?preferences:Object.fromEntries(Object.entries(preferences).map(([name,push])=>[name,{push}]));
    for (const [category,methods] of Object.entries(baseline)){
      for(const [method,value] of Object.entries(methods)){
        const control=form.elements[category+'-'+method];
        if(control)control.checked=value;
      }
    }
    changes.saved();
    fields.disabled=false;
  }).catch(error=>errorIn(status,error));
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(!baseline)return;
    const patch={};
    for(const [category,methods] of Object.entries(baseline)){
      for(const [method,value] of Object.entries(methods)){
        const control=form.elements[category+'-'+method];
        if(!control)continue;
        const current=control.checked;
        if(current!==value)(patch[category]??={})[method]=current;
      }
    }
    if(!Object.keys(patch).length)return;
    fields.disabled=true;
    status.textContent='Saving…';
    try {
      if(deviceAccountId)await api(path,jsonRequest('PUT',patch));
      else await api(path,post(Object.fromEntries(Object.entries(baseline).map(([name,value])=>[name,patch[name]?.push??value.push]))));
      for(const [category,methods] of Object.entries(patch))Object.assign(baseline[category],methods);
      changes.saved();
      if (status.isConnected) status.textContent=deviceAccountId?'Account preferences saved.':'Push preferences saved.';
    } catch(error){errorIn(status,error);}
    finally {fields.disabled=false;}
  });
}

export const visibleNotifications=(items,showRead=false,keptVisible)=>items.filter(item=>
  showRead||item.read_at==null||keptVisible?.has(item.id));
const inboxPath=/^#(?:(?:events|announcements|glimmers|play|glimmer-reports|albums)(?:\/[a-f0-9-]{36})?|albums\/[a-f0-9-]{36}\/[a-f0-9-]{36}|(?:messages|direct-message)(?:\/[a-f0-9-]{36}(?:\/[1-9]\d*)?)?|admin(?:\/(?:feedback|membership|messages)(?:\/[a-f0-9-]{36})?)?|admin-messages|feedback\/[a-f0-9-]{36}|staff\/(?:today|calendar(?:\/week\/[1-9]\d*)?|students\/[a-f0-9-]{36})|finance|profile|bible|home|notifications)$/;
export function notificationHref({path,title,id}) {
  path=canonicalGlimmerRoute(path);
  if (path==='#admin'&&title==='Community access request') return '#admin/membership';
  if (path==='#admin'&&title==='New feedback') return '#admin/feedback';
  if(typeof path==='string'&&path.startsWith('#bible/')){
    const target=readingPlanDestination(path.slice(7));
    if(target){
      const date=!target.date&&/^reading:(\d{4}-\d{2}-\d{2})(?:-3A|:)/.exec(id??'')?.[1];
      return date&&readingPlanDestination(path.slice(7)+'/'+date)?path+'/'+date:path;
    }
  }
  return typeof path==='string'&&inboxPath.test(path)?path:'#notifications';
}

function bindQuietHours(form) {
  const changes=protectInput(form);
  const fields=form.elements;
  const settings=form.querySelector('[data-quiet-hours-settings]');
  const save=form.querySelector('[type=submit]');
  const custom=form.querySelector('[data-revival-custom]');
  const lock=form.querySelector('[data-revival-lock]');
  const guidedHelp=form.querySelector('[data-guided-revival-help]');
  const preview=form.querySelector('[data-revival-preview]');
  const status=form.querySelector('[role=status]');
  const timeValue=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
  const minutes=value=>{
    if (!value) return null;
    const [hour,minute]=value.split(':').map(Number);
    return hour*60+minute;
  };
  function syncOptions() {
    const guided=fields.revival_content.value==='seven_minutes';
    custom.hidden=custom.disabled=fields.revival_mode.value!=='custom';
    lock.hidden=lock.disabled=guided;
    guidedHelp.hidden=!guided;
    const {start,end}=morningRevivalWindow({start_min:minutes(fields.start.value),end_min:minutes(fields.end.value)})??{};
    preview.hidden=fields.revival_mode.value!=='last_hour';
    preview.textContent=start===undefined?'Set quiet hours to use the last hour.':timeValue(start)+'–'+timeValue(end)+' (last hour of quiet hours)';
  }
  form.addEventListener('input',syncOptions);
  function populate(saved){
    fields.start.value=timeValue(saved.start_min);
    fields.end.value=timeValue(saved.end_min);
    fields.revival_mode.value=saved.revival_mode;
    fields.revival_start.value=saved.revival_start_min==null?'':timeValue(saved.revival_start_min);
    fields.revival_end.value=saved.revival_end_min==null?'':timeValue(saved.revival_end_min);
    fields.revival_lock.value=saved.revival_lock_min;
    fields.revival_content.value=saved.revival_content;
    syncOptions();
    changes.saved();
  }
  populate(defaultQuietHours);
  api('quiet-hours').then(data=>{
    populate({...defaultQuietHours,...data});
    status.textContent='';
  }).catch(error=>errorIn(status,error)).finally(()=>{
    settings.disabled=save.disabled=false;
  });
  bindForm(form,async data=>{
    const saved=await api('quiet-hours',post({
      start_min:minutes(data.get('start')),end_min:minutes(data.get('end')),zone:Intl.DateTimeFormat().resolvedOptions().timeZone,
      revival_mode:data.get('revival_mode'),revival_start_min:minutes(data.get('revival_start')),
      revival_end_min:minutes(data.get('revival_end')),revival_lock_min:Number(fields.revival_lock.value),
      revival_content:data.get('revival_content')
    }));
    put('quiet-hours-schedule',saved);
    window.dispatchEvent(new CustomEvent('acs-quiet-hours-saved',{detail:saved}));
    changes.saved();
    status.textContent='Saved.';
  },{lockFields:true});
}

export function renderNotifications(view,part) {
  if(part==='settings'||part==='morning-revival')return renderNotificationSettings(view,part);
  view.innerHTML=heading('Notifications')+`
    <section class="panel block notification-panel">
      <div id="notification-inbox">
        <label class="field">Search notifications<input type="search" data-inbox-search maxlength="120" placeholder="Title, message, or sender"></label>
        <div class="form-actions inbox-controls">
          <label class="check-label"><input type="checkbox" data-show-read> Show read notifications</label>
          <button type="button" class="button outline" data-select aria-controls="inbox-bulk" aria-expanded="false" disabled>Select</button>
          <button type="button" class="button text-button" data-mark disabled>Mark all read</button>
        </div>
        <div id="inbox-bulk" class="form-actions inbox-controls" data-bulk hidden>
          <label class="check-label"><input type="checkbox" data-select-all> Select all shown</label>
          <button type="button" class="button outline" data-bulk-read>Mark selected read</button>
          <button type="button" class="button outline" data-bulk-unread>Mark selected unread</button>
        </div>
        <p class="muted" role="status" data-inbox-status></p>
        <div data-inbox>Loading…</div>
        <button type="button" class="button outline" data-inbox-more hidden>More notifications</button>
      </div>
    </section>`+
    '<div class="type-actions">'+linkButton('Announcements','#announcements','text-button','trumpet')+linkButton('Notification settings','#notifications/settings','text-button','settings')+'</div>';
  const inbox=view.querySelector('[data-inbox]');
  const inboxStatus=view.querySelector('[data-inbox-status]');
  const mark=view.querySelector('[data-mark]');
  const select=view.querySelector('[data-select]');
  const bulk=view.querySelector('[data-bulk]');
  const selectAll=view.querySelector('[data-select-all]');
  const bulkRead=view.querySelector('[data-bulk-read]');
  const bulkUnread=view.querySelector('[data-bulk-unread]');
  let selecting=false,saving=false,items=[],generation=0,query='',searchTimer,nextOffset=null,controller;
  const selected=new Set();
  const opening=new Set();
  const keptVisible=new Set();
  const showRead=view.querySelector('[data-show-read]');
  const search=view.querySelector('[data-inbox-search]');
  const more=view.querySelector('[data-inbox-more]');
  addFieldClear(search);
  const shownItems=()=>visibleNotifications(items,Boolean(query)||showRead.checked,keptVisible);
  showRead.onchange=()=>renderInbox();
  search.oninput=()=>{
    const term=search.value.trim();
    if(term===query)return;
    query=term;
    generation++;controller?.abort();clearTimeout(searchTimer);
    showRead.disabled=Boolean(query);
    items=[];selected.clear();more.hidden=true;renderInbox();
    inboxStatus.textContent=query?'Searching all notifications…':'';
    searchTimer=setTimeout(()=>void loadInbox(),220);
  };
  bindSearchEnter(search,()=>inbox.querySelector('[data-open-notice]'),async()=>{
    if(inbox.querySelector('[data-open-notice]'))return;
    clearTimeout(searchTimer);
    await loadInbox();
  });
  more.onclick=()=>{if(nextOffset!==null)void loadInbox(nextOffset);};
  function updateControls(shown=shownItems()) {
    mark.disabled=saving||!items.some(item=>item.read_at==null);
    select.disabled=saving||(!selecting&&!shown.length);
    select.textContent=selecting?'Done':'Select';
    select.setAttribute('aria-expanded',String(selecting));
    bulk.hidden=!selecting;
    const checked=shown.filter(item=>selected.has(item.id));
    selectAll.checked=Boolean(shown.length&&checked.length===shown.length);
    selectAll.indeterminate=checked.length>0&&checked.length<shown.length;
    selectAll.disabled=saving||!shown.length;
    bulkRead.disabled=saving||!checked.some(item=>item.read_at==null);
    bulkUnread.disabled=saving||!checked.some(item=>item.read_at!=null);
    for (const control of inbox.querySelectorAll('button,input')) control.disabled=saving;
  }
  function renderInbox() {
      const shown=shownItems();
      const visibleIds=new Set(shown.map(item=>item.id));
      for (const id of selected) if (!visibleIds.has(id)) selected.delete(id);
      inbox.innerHTML=shown.map(item=>{
        const href=notificationHref(item);
        const created=new Date(item.created);
        const unread=item.read_at==null;
        const id=esc(item.id);
        return `<article class="list-row inbox-row${unread?' inbox-entry-active':''}" data-inbox-id="${id}">
          ${selecting?'<input type="checkbox" data-select-item aria-label="Select '+esc(item.title)+'"'+(selected.has(item.id)?' checked':'')+'>':''}
          <a class="inbox-link" data-open-notice href="${esc(href)}">
          <div class="inbox-entry-heading">
            <strong>${esc(item.title)}</strong>
            <span class="inbox-status">${unread?'Unread':'Read'}</span>
          </div>
          <p>${esc(item.body)}</p>
          ${item.sender&&item.sender!==item.title?'<p class="muted">'+esc(item.sender)+'</p>':''}
          <p class="muted"><time datetime="${created.toISOString()}">${esc(inboxDateFormat.format(created))}</time></p>
          </a>
          ${selecting?'':'<button type="button" class="button text-button" data-toggle-read aria-label="Mark '+esc(item.title)+' '+(unread?'read':'unread')+'">'+(unread?'Mark read':'Mark unread')+'</button>'}
        </article>`;
      }).join('')||(query?'<p>No matching notifications.</p>':showRead.checked?'<p>No notifications yet.</p>':'<p>No unread notifications.</p>');
      updateControls(shown);
  }
  async function loadInbox(offset=0) {
    const request=++generation;
    controller?.abort();
    controller=new AbortController();
    more.disabled=true;
    try {
      let data;
      if(query&&navigator.onLine===false){
        const cached=await api('inbox',{signal:controller.signal});
        const term=query.toLocaleLowerCase();
        data={items:cached.items.filter(item=>[item.title,item.body,item.sender,item.path]
          .some(value=>value?.toLocaleLowerCase().includes(term))),nextOffset:null};
      }else{
        const params=new URLSearchParams();
        if(query)params.set('q',query);
        const signal=controller.signal;
        const fetchPage=page=>{
          if(page)params.set('offset',String(page));
          return api('inbox'+(params.size?'?'+params:''),{signal});
        };
        const loadedCount=items.length;
        data=await fetchPage(offset);
        // Refresh through the pages already on screen so a status change keeps older rows in view.
        while(!offset&&data.nextOffset!=null&&data.items.length<loadedCount){
          const page=await fetchPage(data.nextOffset);
          data={items:[...data.items,...page.items],nextOffset:page.nextOffset};
        }
      }
      if (request!==generation||!inbox.isConnected) return;
      items=[...new Map([...(offset?items:[]),...data.items].map(item=>[item.id,item])).values()];
      nextOffset=data.nextOffset??null;
      more.hidden=nextOffset===null;
      if(inboxStatus.textContent==='Searching all notifications…')inboxStatus.textContent='';
      renderInbox();
    } catch(error) {if (request===generation&&inbox.isConnected) errorIn(inbox,error);}
    finally{if(request===generation)more.disabled=false;}
  }
  const lifetime=new AbortController();
  const options={signal:lifetime.signal};
  const refresh=()=>{if(!saving&&!document.hidden&&inbox.isConnected)void loadInbox();};
  window.addEventListener('online',refresh,options);
  document.addEventListener('visibilitychange',refresh,options);
  navigator.serviceWorker?.addEventListener('message',event=>{
    if(['acs-messages-changed','acs-announcements-changed','acs-notifications-changed'].includes(event.data?.type))refresh();
  },options);
  view.addEventListener('panelhide',()=>{lifetime.abort();controller?.abort();clearTimeout(searchTimer);},{once:true});
  async function saveReadStatus(ids,read) {
    if (saving) return;
    saving=true;
    updateControls();
    try {
      await api(ids?'inbox/status':'inbox/read',post(ids?{ids,read}:{}));
      if (!read) for (const id of ids) keptVisible.add(id);
      for (const id of ids??selected) selected.delete(id);
      window.dispatchEvent(new Event('acs-announcements-read'));
      if (inbox.isConnected) {
        inboxStatus.textContent=ids?ids.length+' '+(ids.length===1?'notification':'notifications')+' marked '+(read?'read.':'unread.'):'All notifications marked read.';
        await loadInbox();
      }
    } catch(error) {inboxStatus.textContent=error.message;}
    finally {saving=false;updateControls();}
  }
  function openNotice(event) {
    const link=event.target.closest('[data-open-notice]');
    if (!link||event.defaultPrevented||![0,1].includes(event.button)) return;
    const item=items.find(value=>value.id===link.closest('[data-inbox-id]').dataset.inboxId);
    if (!item||item.read_at!=null||opening.has(item.id)) return;
    opening.add(item.id);
    api('inbox/status',{...post({ids:[item.id],read:true}),keepalive:true}).then(()=>{
      window.dispatchEvent(new Event('acs-announcements-read'));
      if (inbox.isConnected) void loadInbox();
    }).catch(error=>notice(error.message)).finally(()=>opening.delete(item.id));
  }
  inbox.addEventListener('click',openNotice);
  inbox.addEventListener('auxclick',openNotice);
  inbox.addEventListener('click',event=>{
    const button=event.target.closest('[data-toggle-read]');
    if (!button) return;
    const id=button.closest('[data-inbox-id]').dataset.inboxId;
    const item=items.find(value=>value.id===id);
    if (item) void saveReadStatus([id],item.read_at==null).then(()=>{
      if (!inbox.isConnected) return;
      const row=[...inbox.querySelectorAll('[data-inbox-id]')].find(entry=>entry.dataset.inboxId===id);
      (row?.querySelector('[data-toggle-read]')??inbox.querySelector('[data-open-notice]')??toggle).focus();
    });
  });
  inbox.addEventListener('change',event=>{
    const box=event.target.closest('[data-select-item]');
    if (!box) return;
    const id=box.closest('[data-inbox-id]').dataset.inboxId;
    if (box.checked) selected.add(id);
    else selected.delete(id);
    updateControls();
  });
  select.onclick=()=>{
    selecting=!selecting;
    selected.clear();
    renderInbox();
  };
  selectAll.onchange=()=>{
    selected.clear();
    if (selectAll.checked) for (const item of shownItems()) selected.add(item.id);
    renderInbox();
  };
  mark.onclick=()=>void saveReadStatus(null,true);
  bulkRead.onclick=()=>void saveReadStatus([...selected],true);
  bulkUnread.onclick=()=>void saveReadStatus([...selected],false);
  void loadInbox();
}

// Push setup, alert preferences and quiet hours (Profile → Notification settings).
function renderNotificationSettings(view,part) {
  view.innerHTML=linkButton('Notifications','#notifications','outline','back')+heading('Notification settings')+
    '<section class="panel block notification-panel"><h2>Push on this device</h2><p data-push-status role="status">Checking this browser…</p><div class="type-actions"><button class="button primary" data-enable disabled>Enable push notifications</button><button class="button outline" data-disable hidden>Disable push notifications</button></div><p class="section-note muted">On iPhone or iPad, add ACS to your Home Screen and open it from there to enable push. The preferences below control which push alerts this device receives.</p></section>'+
    `<form class="panel block notification-panel" data-notification-options id="notification-settings">
      <h2>${deviceAccountId?'Account notification preferences':'Push preferences'}</h2>
      <p class="muted">${deviceAccountId?'Choose where to receive each alert. These preferences apply across your signed-in devices.':'Sign in to sync preferences and manage in-app notifications.'}</p>
      <fieldset disabled aria-label="Notification options">
        ${preferenceTable(notificationOptionGroups(Boolean(deviceAccountId),Boolean(initialProfile?.communityApproved||initialProfile?.admin),Boolean(initialProfile?.staff)),deviceAccountId?[['inbox','In-app'],['push','Push']]:[['push','Push']])}
        ${deviceAccountId?preferenceTable([{title:'Email notifications',rows:Object.entries(emailOptions)
          .filter(([id])=>(id!=='overdue'||initialProfile?.staff)&&(!['requests','invitations'].includes(id)||initialProfile?.communityApproved||initialProfile?.admin))
          .map(([id,[label]])=>['email_'+id,label])}],[['email','Email']]):''}
        ${deviceAccountId?`<p class="section-note muted">In-app alerts appear in your notification inbox. Community alerts require approved access. Chat mutes still apply.</p>
          <p class="section-note muted">Set individual reading times in <a href="#bible">Read</a> (9 AM if no time is set). Reading reminders arrive five minutes before reading time unless that day’s reading is already marked complete and synced to your account. Morning Revival reminders follow your schedule below and may arrive during quiet hours. Feedback resolution alerts are chosen when you submit feedback.</p>`:''}
        <button class="button primary" type="submit">Save notification preferences</button>
      </fieldset><p class="section-note muted" role="status"></p></form>`;
  notificationPreferences(view);
  const managerTypes=initialProfile?.admin?administratorTypes:administratorTypes.filter(([id])=>id!=='feedback');
  view.insertAdjacentHTML('beforeend',`<form class="panel block notification-panel" data-administrator-notifications hidden>
    <h2>Administrator notifications</h2>
    <p class="muted">Manage alerts for your administrative responsibilities. Push requires an enabled device.</p>
    <fieldset aria-label="Administrator notification options">
      ${preferenceTable([{rows:managerTypes}],[['','Alerts']])}
      <button class="button primary" type="submit">Save administrator preferences</button>
    </fieldset><p class="section-note muted" role="status"></p>
  </form>`);
  const administratorForm=view.querySelector('[data-administrator-notifications]');
  const administratorChanges=protectInput(administratorForm);
  if(deviceAccountId&&(initialProfile?.admin||initialProfile?.permissions?.community))api('push/administrator').then(preferences=>{
    if (!administratorForm.isConnected) return;
    for (const [id] of managerTypes) administratorForm.elements[id].checked=preferences[id];
    administratorChanges.saved();
    administratorForm.hidden=false;
  }).catch(()=>{});
  bindForm(administratorForm,async data=>{
    const options=Object.fromEntries(managerTypes.map(([id])=>[id,data.has(id)]));
    await api('push/administrator',post(options));
    if (managerTypes.every(([id])=>administratorForm.elements[id].checked===options[id])) administratorChanges.saved();
    administratorForm.querySelector('[role=status]').textContent='Preferences saved.';
  });
  view.insertAdjacentHTML('beforeend',`<form class="panel block notification-panel" data-message-email hidden>
    <h2>Email notifications</h2>
    <p class="muted">Choose whether to receive direct message alerts by email.</p>
    <fieldset aria-label="Email notification options">
      ${preferenceTable([{rows:[['enabled','Direct messages']]}],[['','Email']])}
      <button type="submit" class="button primary">Save email preference</button>
    </fieldset>
    <p class="section-note muted" role="status"></p>
  </form>`);
  const emailForm=view.querySelector('[data-message-email]');
  const emailChanges=protectInput(emailForm);
  if(deviceAccountId)api('auth/status').then(async ({signedIn,communityApproved})=>{
    if (!signedIn||!communityApproved||!emailForm.isConnected) return;
    emailForm.hidden=false;
    const button=emailForm.querySelector('[type=submit]');
    const status=emailForm.querySelector('[role=status]');
    button.disabled=emailForm.elements.enabled.disabled=true;
    try {
      const {enabled}=await api('direct-message-email');
      emailForm.elements.enabled.checked=enabled;
      emailChanges.saved();
      button.disabled=emailForm.elements.enabled.disabled=false;
    } catch(error) {errorIn(status,error);}
  }).catch(()=>{});
  bindForm(emailForm,async data=>{
    await api('direct-message-email',post({enabled:data.has('enabled')}));
    if (emailForm.elements.enabled.checked===data.has('enabled')) emailChanges.saved();
    emailForm.querySelector('[role=status]').textContent='Email preference saved.';
  });
  view.insertAdjacentHTML('beforeend',`
    <section class="panel block notification-panel">
      <h2>Quiet hours</h2>
      <form class="v2-form" data-quiet-hours>
        <fieldset class="v2-form quiet-hours-settings" data-quiet-hours-settings disabled aria-label="Quiet hours settings">
        <div class="form-grid">
          <label class="field">From<input name="start" type="time" required></label>
          <label class="field">Until<input name="end" type="time" required></label>
        </div>
        <p class="muted">Same start and end disables quiet hours. Uses your device time zone.</p>
        <fieldset class="v2-form morning-revival-settings" id="morning-revival-settings">
          <legend>Morning Revival Time</legend>
          <p class="muted">Silences ACS alerts during the selected hours.</p>
          <label class="field">Schedule<select name="revival_mode">
            <option value="last_hour">Last hour of quiet hours</option>
            <option value="custom">Custom hours</option>
            <option value="off">Off</option>
          </select></label>
          <p class="muted" data-revival-preview></p>
          <fieldset class="form-grid" data-revival-custom disabled hidden aria-label="Morning Revival hours">
            <label class="field">Morning Revival start<input name="revival_start" type="time" required></label>
            <label class="field">Morning Revival end<input name="revival_end" type="time" required></label>
          </fieldset>
          <label class="field">Open during Morning Revival<select name="revival_content" aria-describedby="guided-revival-help">
            <option value="scripture">Scripture for today</option>
            <option value="seven_minutes">Seven Minutes with the Lord</option>
          </select></label>
          <fieldset class="v2-form" data-revival-lock aria-label="Scripture lock duration">
            <label class="field">Lock app (minutes)<input name="revival_lock" type="number" min="0" max="${maxRevivalLock}" step="1" value="1" required></label>
            <p class="muted">Set to 0 to show Open the app immediately.</p>
          </fieldset>
          <p class="muted" data-guided-revival-help id="guided-revival-help" hidden>During your selected hours, ACS opens the guided session and stays locked until you complete it or the window ends.</p>
        </fieldset>
        </fieldset>
        <button type="submit" class="button primary" disabled>Save quiet hours</button>
        <p role="status">Loading quiet hours…</p>
      </form>
    </section>`);
  const form=view.querySelector('[data-quiet-hours]');
  bindQuietHours(form);
  if(part==='morning-revival'){
    // Sections above Quiet hours fill in as their settings load, so keep Morning Revival in view until the
    // layout settles or the reader scrolls on their own.
    const reveal=()=>view.querySelector('#morning-revival-settings')?.scrollIntoView({block:'start',behavior:'instant'});
    const observer=new ResizeObserver(()=>requestAnimationFrame(reveal));
    const stop=()=>{observer.disconnect();for(const type of ['wheel','touchstart','keydown'])window.removeEventListener(type,stop,true);};
    for(const type of ['wheel','touchstart','keydown'])window.addEventListener(type,stop,{capture:true,once:true});
    observer.observe(view);
    setTimeout(stop,2500);
    view.addEventListener('panelhide',stop,{once:true});
  }
  const status=view.querySelector('[data-push-status]');
  const enable=view.querySelector('[data-enable]');
  const disable=view.querySelector('[data-disable]');
  if (!window.isSecureContext) {
    status.textContent='Push requires HTTPS. Open the hosted preview to enable notifications.';
    return;
  }
  if (!('serviceWorker' in navigator)||!('PushManager' in window)||!('Notification' in window)) {
    status.textContent='Push is unavailable in this browser session. On iPhone or iPad, open the app from your Home Screen.';
    return;
  }
  navigator.serviceWorker.ready.then(async registration=>{
    const ready=registration.active?registration:await navigator.serviceWorker.ready;
    let subscription=await ready.pushManager.getSubscription();
    function update() {
      enable.hidden=Boolean(subscription);
      disable.hidden=!subscription;
      enable.disabled=Notification.permission==='denied';
      status.textContent=Notification.permission==='denied'?'Notifications are blocked in browser settings.':
        subscription&&Notification.permission==='granted'?'Push is enabled on this browser.':'Push is off on this browser.';
    }
    update();
    const config=await api('push/key').catch(error=>{errorIn(status,error);enable.disabled=true;return null;});
    if (!config?.key) {
      enable.disabled=true;
      if (Notification.permission!=='denied') status.textContent='Push delivery is unavailable on this deployment.';
    }
    if (subscription&&Notification.permission==='granted'&&config?.key) await savePushSubscription(subscription).catch(error=>errorIn(status,error));
    enable.addEventListener('click',async()=>{
      if (enable.disabled||!config?.key) return;
      enable.disabled=true;
      try {
        if (await requestPushPermission(Notification)!=='granted') {update();return;}
        subscription=await ready.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:keyBytes(config.key)});
        await savePushSubscription(subscription);
        update();
      } catch(error) {
        if (subscription) await subscription.unsubscribe().catch(()=>{});
        subscription=null;update();errorIn(status,error);
      }
    });
    disable.addEventListener('click',async()=>{
      disable.disabled=true;
      try {
        await api('push/subscription',{...post({endpoint:subscription.endpoint}),method:'DELETE'});
        await subscription.unsubscribe();
        subscription=null;update();
        if (!config?.key) enable.disabled=true;
      } catch(error){errorIn(status,error);}
      finally{disable.disabled=false;}
    });
  }).catch(error=>errorIn(status,error));
}
