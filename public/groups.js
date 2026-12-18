import {bindPhotoPreviews} from './features/photo-viewer.js';
import {api} from './api.js';
export {api} from './api.js';
import {showDialog,bindSearchEnter,addFieldClear,bindSearchClear,promptAction,confirmAction,esc,icon,heading,iconButton,linkButton,notice,get,put,row,searchField,showChatAvatar} from './ui.js';

const days=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const options=(values,selected='')=>values.map(v=>'<option'+(v===selected?' selected':'')+'>'+esc(v)+'</option>').join('');
import {post,errorIn} from './features/community-common.js';
import {thumbnailData} from './features/image-upload.js';
import {bindLiveMemberLookup,memberLookupQuery,protectDialog,protectInput} from './features/forms.js';
export function directory(signal,{chat=false}={}) {
  return api(chat?'groups?chat=1':'groups',{signal});
}
export async function groupSearch(query,signal) {
  const {groups}=await directory(signal);
  return groups.filter(g=>[g.title,g.plan,g.intro].some(value=>value?.toLowerCase().includes(query))).slice(0,5)
    .map(g=>({title:g.title,copy:g.plan||g.intro,href:'#messages/'+g.id,glyph:'users'}));
}
const formatDayList=list=>list.map(n=>days[n]).join(', ');
const formatTime=value=>new Date('2000-01-01T'+value).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'});
const hasMeeting=g=>Boolean(g.days.length&&g.startDate&&g.time&&g.zone&&g.minutes);
const parts=(...values)=>values.filter(Boolean).join(' · ');

function groupDirectoryRow(group){
  if(group.locked&&!group.joined)return row({title:group.title,copy:'Leader approval required',href:'#messages/'+group.id,glyph:'users'});
  const meeting=hasMeeting(group)?formatDayList(group.days)+' at '+formatTime(group.time):'';
  const seats=group.joined||group.capacity===null?'':group.seats===0?'Full':
    group.seats+(group.seats===1?' spot':' spots')+' available';
  return row({title:group.title,copy:parts(meeting,memberCountLabel(group),seats),
    href:'#messages/'+group.id,art:group.picture,glyph:'users'});
}

export const partitionGroups=groups=>({joined:groups.filter(g=>g.joined),listed:groups.filter(g=>g.visibility==='listed'&&!g.joined)});

function planContext(part){
  const [prefix,id,name]=part.split('/');
  if(prefix!=='plan'||!id)return null;
  try{return {id:decodeURIComponent(id),name:decodeURIComponent(name||'')};}catch{return null;}
}

export function renderGroups(view,part='') {
  const plan=planContext(part);
  const suffix=plan?'/'+part:'';

  view.innerHTML=`<div class="group-directory-page">
    <header class="section-head group-directory-heading">${heading(plan?(plan.name?plan.name+' reading groups':'Reading groups'):'Small Groups',plan?'You can join one group for this plan.':'')}${linkButton('Start a group','#new-group'+suffix,'primary','plus')}</header>
    <section class="block" data-my-groups hidden><div class="section-head"><h2>My groups</h2></div><div class="stack"></div></section>
    <section class="block">
      <div class="section-head"><h2>Find a group</h2></div>
      <form class="group-filters" role="search" aria-label="Find small groups" hidden>
        ${searchField('group-search','Group name',{placeholder:'Search by name'})}
        <label class="field"><span>Meeting day</span><select name="day"><option value="">Any day</option>${options(days)}</select></label>
      </form>
      <p class="muted" role="status" data-group-results-status>Loading groups…</p>
      <div class="stack" id="group-directory"></div>
    </section>
  </div>`;
  const form=view.querySelector('.group-filters');
  const search=form.querySelector('#group-search'),day=form.elements.day;
  const target=view.querySelector('#group-directory'),status=view.querySelector('[data-group-results-status]');
  const savedDay=get('group-filters',{})?.day;
  if(days.includes(savedDay))day.value=savedDay;
  (plan?api('groups?plan='+encodeURIComponent(plan.id)):directory()).then(({groups})=>{
    if (!target.isConnected) return;
    const {listed,joined}=partitionGroups(groups);
    const myGroups=view.querySelector('[data-my-groups]');
    const byTitle=(a,b)=>a.title.localeCompare(b.title,undefined,{sensitivity:'base'});
    myGroups.hidden=!joined.length;
    myGroups.querySelector('.stack').innerHTML=joined.sort(byTitle).map(groupDirectoryRow).join('');
    form.hidden=!listed.length;
    listed.sort(byTitle);
    const show=()=>{
      const query=search.value.trim().toLowerCase(),weekday=days.indexOf(day.value);
      const matching=listed.filter(group=>(weekday<0||group.days?.includes(weekday))&&group.title.toLowerCase().includes(query));
      target.innerHTML=matching.map(groupDirectoryRow).join('');
      status.classList.toggle('sr-only',matching.length>0);
      status.textContent=matching.length?matching.length+(matching.length===1?' group found.':' groups found.'):
        listed.length?'No groups match your search.':'No groups are listed yet.';
    };
    bindSearchClear(search,form.querySelector('[data-search-clear]'),show);
    bindSearchEnter(search,()=>target.querySelector('a.list-row'));
    day.addEventListener('change',()=>{put('group-filters',{day:day.value});show();});
    form.addEventListener('submit',event=>event.preventDefault());
    show();
  }).catch(error=>{if(status.isConnected)errorIn(status,error);});
}
const memberCountLabel=g=>(g.memberCount??0)+((g.memberCount??0)===1?' member':' members');
const defaultGroupCapacity=6;
const groupFields=(g={})=>`<label class="field"><span>Group name</span><input name="title" value="${esc(g.title??'')}" maxlength="60" required></label>
  <label class="field"><span>Description (optional)</span><textarea name="intro" rows="3" maxlength="350">${esc(g.intro??'')}</textarea></label>`;

const groupPictureImage=src=>`<button class="photo-preview" type="button" data-view-photo aria-haspopup="dialog" aria-label="View group picture"><img class="group-picture" src="${esc(src)}" alt="" decoding="async"></button>`;
const pictureField=(src='')=>`<div class="group-picture-field">
  <button class="profile-photo-wrap group-picture-picker" type="button" data-pick-group-picture aria-label="${src?'Change':'Add'} group picture">
    <span class="profile-photo"><span data-avatar><span data-group-placeholder${src?' hidden':''}>${icon('users')}</span>
      <img data-group-picture-preview alt=""${src?' src="'+esc(src)+'"':' hidden'}></span></span>
    <span class="profile-photo-edit" aria-hidden="true">${icon('edit')}</span>
  </button>
  <div><strong>Group picture</strong> <span class="muted">(optional)</span>
    <div class="muted" data-picture-status role="status"></div></div>
  ${iconButton('trash','Remove group picture',{danger:true,attributes:'data-remove-group-picture'+(src?'':' hidden')})}
  <input type="file" data-group-picture-file accept="image/jpeg,image/png,image/webp" hidden>
</div>`;

function bindGroupPicture(form){
  const file=form.querySelector('[data-group-picture-file]');
  const preview=form.querySelector('[data-group-picture-preview]');
  const remove=form.querySelector('[data-remove-group-picture]');
  const status=form.querySelector('[data-picture-status]');
  const pick=form.querySelector('[data-pick-group-picture]');
  const placeholder=form.querySelector('[data-group-placeholder]');
  pick.onclick=()=>file.click();
  let pending,replacement;
  file.onchange=()=>{
    const selected=file.files[0];
    if(!selected)return;
    status.textContent='Preparing picture…';
    remove.hidden=false;
    const operation=thumbnailData(selected,480).then(value=>({value}),error=>({error}));
    pending=operation;
    void operation.then(({value,error})=>{
      if(pending!==operation)return;
      status.textContent=error?.message??'';
      if(value){
        preview.src=value;
        preview.hidden=false;
        placeholder.hidden=true;
        pick.setAttribute('aria-label','Change group picture');
      }
    });
  };
  remove.onclick=()=>{
    pending=null;
    replacement=null;
    file.value='';
    preview.hidden=remove.hidden=true;
    preview.removeAttribute('src');
    placeholder.hidden=false;
    pick.setAttribute('aria-label','Add group picture');
    pick.focus();
    status.textContent='';
  };
  return async()=>{
    if(!pending)return replacement;
    const {value,error}=await pending;
    if(error)throw error;
    return value;
  };
}

const permissionFields=g=>g.leader?`<fieldset class="stack">
  <legend>Member permissions</legend>
  <label class="check-label"><input type="checkbox" name="membersCanAdd"${g.membersCanAdd?' checked':''}> Allow members to add members when the group is unlocked</label>
  <label class="check-label"><input type="checkbox" name="membersCanEdit"${g.membersCanEdit?' checked':''}> Allow members to edit group settings</label>
</fieldset>`:'';
function groupDetailsFields(g,canLock){
  return `<fieldset class="panel"><legend>Group details</legend><div class="v2-form">${pictureField(g.picture)}${groupFields(g)}
    <label class="field"><span>Who can discover it</span><select name="visibility">
      <option value="listed"${g.visibility==='listed'?' selected':''}>Listed in the group directory</option>
      <option value="invite"${g.visibility==='invite'?' selected':''}>Invite link only</option>
    </select></label>
    ${canLock?`<label class="check-label"><input type="checkbox" name="locked"${g.locked?' checked':''}> Lock group and require leader approval to join</label>`:''}
  </div></fieldset>`;
}

function bindGroupEditor(form,g,save){
  const picture=bindGroupPicture(form);
  const changes=protectInput(form,{extra:()=>form.querySelector('[data-group-picture-preview]').getAttribute('src')});
  form.addEventListener('submit',event=>{
    event.preventDefault();
    const fields=Object.fromEntries(new FormData(form));
    if(fields.visibility===g.visibility)delete fields.visibility;
    const lock=form.elements.locked;
    delete fields.locked;
    if(lock&&lock.checked!==g.locked)fields.locked=lock.checked;
    for(const name of ['membersCanAdd','membersCanEdit']){
      const checkbox=form.elements.namedItem(name);
      if(checkbox)fields[name]=checkbox.checked;
    }
    save(async()=>({...fields,picture:await picture()}),event.submitter||form.querySelector('[type=submit]'));
  });
  return changes;
}

export function groupDialog(container,title){
  const dialog=document.createElement('dialog');
  dialog.className='dm-action-dialog group-chat-dialog';
  dialog.setAttribute('aria-label',title);
  dialog.innerHTML=`<div class="dm-action-header"><strong>${esc(title)}</strong>
    <button type="button" class="chat-icon" aria-label="Close">${icon('x')}</button></div>
    <div data-group-dialog-content></div><p role="status"></p>`;
  dialog.querySelector('button').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  container.append(dialog);
  showDialog(dialog);
  return dialog;
}

const groupRecipientFields=`<label class="field"><span>Display name, email or phone</span><input data-group-lookup data-draft-ignore placeholder="Full or partial name" autocomplete="off" maxlength="254"></label>
  <p data-group-lookup-status class="member-lookup-status" role="status"></p><div class="messages-list member-lookup-matches" data-group-matches></div>
  <button type="button" class="button outline" data-group-find>Find member</button>
  <ul class="group-selected-members" data-group-selected></ul>`;

export async function openGroupAddMember(container,id,onAdd){
  const dialog=groupDialog(container,'Add a group member');
  const path='groups/'+encodeURIComponent(id);
  const content=dialog.querySelector('[data-group-dialog-content]');
  const status=dialog.querySelector('[role=status]');
  content.innerHTML=`<form class="v2-form">
    <fieldset class="v2-form group-member-lookup">${groupRecipientFields}</fieldset>
    <button class="button primary" type="submit" disabled>Add member</button>
  </form>`;
  const form=content.querySelector('form');
  const button=form.querySelector('[type=submit]');
  const lookup=form.querySelector('fieldset');
  const memberCodes=bindGroupRecipients(form,{single:true,onChange:count=>{button.disabled=!count;}});
  form.querySelector('[data-group-lookup]').focus();
  form.onsubmit=async event=>{
    event.preventDefault();
    if(button.disabled)return;
    const [memberCode]=memberCodes();
    button.disabled=lookup.disabled=true;
    status.textContent='Adding member…';
    try{
      await api(path+'/add-member',post({memberCode}));
      if(dialog.open){dialog.close();notice('Group member added.');}
      if(container.isConnected)onAdd?.();
    }catch(error){errorIn(status,error);}
    finally{button.disabled=lookup.disabled=false;}
  };
  try{
    const g=await api(path);
    if(!dialog.open||!dialog.isConnected)return;
    if(g.leader&&g.locked)bindJoinRequests(form,g.requests??[],async(requestId,approve)=>{
      await api(path+'/review-request',post({requestId,approve}));
      if(container.isConnected)onAdd?.();
    },status);
  }catch(error){if(dialog.open)errorIn(status,error);}
}

export async function openGroupEditor(container,id,onSave){
  const dialog=groupDialog(container,'Edit group settings');
  const content=dialog.querySelector('[data-group-dialog-content]');
  const status=dialog.querySelector('[role=status]');
  const path='groups/'+encodeURIComponent(id);
  status.textContent='Loading group settings…';
  try{
    const g=await api(path);
    if(!dialog.open||!dialog.isConnected)return;
    if(!g.canEditSettings){status.textContent='You do not have permission to edit this group.';return;}
    content.innerHTML=`<form class="group-form">${groupDetailsFields(g,g.leader)}${permissionFields(g)}<button class="button primary" type="submit">Save changes</button></form>`+
      (g.leader?'<section class="group-member-settings"><h3>Manage members</h3><ul class="group-roster">'+groupRosterRows(g)+'</ul></section>':'');
    status.textContent='';
    const form=content.querySelector('form');
    const roster=content.querySelector('.group-roster');
    let saving=false;
    form.elements.title.focus();
    const changes=bindGroupEditor(form,g,async(fields,button)=>{
      if(saving)return;
      saving=button.disabled=true;
      status.textContent='Saving…';
      try{
        const data=await fields();
        await api(path+'/details',post(data));
        changes.saved();
        if(dialog.open){dialog.close();notice('Group settings saved.');}
        if(container.isConnected)onSave(data.picture!==undefined);
      }catch(error){errorIn(status,error);}
      finally{saving=button.disabled=false;}
    });
    protectDialog(dialog,changes,{closeButton:dialog.querySelector('.dm-action-header button')});
    const refreshRoster=async()=>{
      const updated=await api(path);
      if(!dialog.open)return;
      if(updated.leader)roster.innerHTML=groupRosterRows(updated);
      else roster.closest('.group-member-settings')?.remove();
    };
    if(g.leader&&g.locked)bindJoinRequests(form,g.requests??[],async(requestId,approve)=>{
      await api(path+'/review-request',post({requestId,approve}));
      if(container.isConnected)onSave(false);
      if(dialog.open&&approve)await refreshRoster();
    },status);
    if(roster)bindGroupRoster(roster,async(action,fields,button)=>{
      if(saving)return;
      saving=button.disabled=true;
      status.textContent='Saving…';
      try{
        await api(path+'/'+action,post(fields));
        if(container.isConnected)onSave(false);
        if(!dialog.open)return;
        await refreshRoster();
        status.textContent=action==='remove-member'?'Member removed.':'Leadership updated.';
      }catch(error){errorIn(status,error);}
      finally{saving=button.disabled=false;}
    });
  }catch(error){errorIn(status,error);}
}

function bindGroupRecipients(form,{single=false,onChange}={}){
  const field=form.querySelector('[data-group-lookup]'),find=form.querySelector('[data-group-find]'),results=form.querySelector('[data-group-matches]'),chosen=form.querySelector('[data-group-selected]'),status=form.querySelector('[data-group-lookup-status]');
  addFieldClear(field,{label:'Clear member lookup'});
  const selected=new Map();
  function render(){
    chosen.replaceChildren();
    for(const [id,person] of selected){
      const row=document.createElement('li');row.className='group-selected-member';
      row.innerHTML=`<span class="messages-item-icon direct-avatar" aria-hidden="true"></span><span>${esc(person.name)}${person.email?' · '+esc(person.email):''}</span><button type="button" class="chat-icon" aria-label="Remove ${esc(person.name)}">${icon('x')}</button>`;
      showChatAvatar(row.firstElementChild,person);row.querySelector('button').onclick=()=>{selected.delete(id);render();};chosen.append(row);
    }
    onChange?.(selected.size);
  }
  bindLiveMemberLookup(field,find,{
    clear:()=>{results.replaceChildren();status.textContent='';},
    start:()=>{status.textContent='Finding members…';},
    lookup:(value,signal)=>api('direct-messages/lookup',{...post({...memberLookupQuery(value),selectMember:true}),signal}),
    firstResult:()=>results.querySelector('button:not(:disabled)'),
    error:error=>errorIn(status,error),
    results:({matches,more})=>{
      status.textContent=!matches.length?'No matching members.':more?'Showing the first matches. Type more to narrow the search.':'Choose a member to add.';
      for(const person of matches){
        const button=document.createElement('button');button.type='button';button.className='messages-item recipient-match';
        button.innerHTML=`<span class="messages-item-icon direct-avatar" aria-hidden="true"></span><span class="messages-item-label"><strong>${esc(person.name)}</strong>${person.email?'<span>'+esc(person.email)+'</span>':''}${person.phone?'<span>'+esc(person.phone)+'</span>':''}</span>${icon('plus')}`;
        showChatAvatar(button.firstElementChild,person);button.disabled=selected.has(person.memberCode);
        button.onclick=()=>{
          if(!single&&selected.size+1>=defaultGroupCapacity){
            status.textContent='You can select up to five other members for a new group.';
            return;
          }
          if(single)selected.clear();
          selected.set(person.memberCode,person);
          render();
          field.value='';
          field.dispatchEvent(new Event('input',{bubbles:true}));
          status.textContent=single?'Selected '+person.name+'.':'Member added to selection.';
          field.focus({preventScroll:true});
        };
        results.append(button);
      }
    }
  });
  return ()=>[...selected.keys()];
}

export function renderGroupBuilder(view,{chat=false,part=''}={}) {
  const plan=planContext(part);
  const back=chat?'#messages':plan?'#groups/'+part:'#groups';
  view.innerHTML=`<div class="back">${linkButton(chat?'Messages':'Small Groups',back,'outline','back')}</div>${heading('Start a group',plan?plan.name:'')}
    <form class="group-form">
      ${groupDetailsFields({visibility:chat?'invite':'listed'},true)}
      <fieldset class="panel"><legend>Add members (optional)</legend><div class="v2-form">${groupRecipientFields}</div></fieldset>
      <p class="muted" role="status" id="group-form-status"></p>
      <div class="form-actions"><button class="button primary" type="submit">${icon('plus')}Create group</button>${linkButton('Cancel',back)}</div>
    </form>`;
  const form=view.querySelector('form');
  const picture=bindGroupPicture(form);
  const memberCodes=bindGroupRecipients(form);
  const status=form.querySelector('#group-form-status');
  const changes=protectInput(form,{extra:memberCodes});
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    const data=new FormData(form);
    const button=form.querySelector('button[type=submit]');
    button.disabled=true;
    status.textContent='Creating your group…';
    try {
      const {id}=await api('groups',post({...Object.fromEntries(data),...(plan?{readingPlanId:plan.id}:{}),
        locked:form.elements.locked.checked,capacity:defaultGroupCapacity,memberCodes:memberCodes(),picture:await picture()}));
      changes.saved();
      if (form.isConnected) location.hash='messages/'+id;
    } catch(error) {errorIn(status,error);button.disabled=false;}
  });
}
const calSafe=s=>String(s).replaceAll('\\','\\\\').replaceAll('\n','\\n').replaceAll(',','\\,').replaceAll(';','\\;');
function calendar(g) {
  const date=new Date(g.startDate+'T00:00:00Z');
  while (!g.days.includes(date.getUTCDay())) date.setUTCDate(date.getUTCDate()+1);
  const dateStr=date.toISOString().slice(0,10).replaceAll('-','');
  const formattedDays=g.days.map(n=>['SU','MO','TU','WE','TH','FR','SA'][n]).join(',');
  const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//ACS//Groups//EN','BEGIN:VEVENT',
    'UID:'+g.id+'@atlcs.app','DTSTAMP:'+new Date().toISOString().slice(0,19).replaceAll(/[-:]/g,'')+'Z',
    'DTSTART;TZID='+g.zone+':'+dateStr+'T'+g.time.replace(':','')+'00','DURATION:PT'+g.minutes+'M',
    'RRULE:FREQ=WEEKLY;BYDAY='+formattedDays,'SUMMARY:'+calSafe(g.title),'DESCRIPTION:'+calSafe(g.plan),
    'LOCATION:'+calSafe(g.venueInfo||g.venue),'BEGIN:VALARM','TRIGGER:-PT15M','ACTION:DISPLAY',
    'DESCRIPTION:ACS group meeting','END:VALARM','END:VEVENT','END:VCALENDAR'];
  const url=URL.createObjectURL(new Blob([lines.join('\r\n')+'\r\n'],{type:'text/calendar'}));
  const a=document.createElement('a');
  a.href=url;a.download='acs-group.ics';a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function bindJoinRequests(form,requests,review,status){
  if(!requests.length)return;
  const section=document.createElement('section');
  section.innerHTML='<h3>Join requests</h3><ul class="group-roster">'+requests.map(r=>
    `<li data-request="${esc(r.id)}"><strong>${esc(r.name)}</strong><div class="form-actions">
      <button type="button" class="button outline" data-approve>Approve</button>
      <button type="button" class="button outline danger" data-decline>Decline</button></div></li>`).join('')+'</ul>';
  section.className='group-member-settings';
  form.after(section);
  section.onclick=async event=>{
    const button=event.target.closest('button');
    if(!button)return;
    const row=button.closest('[data-request]'),approve=button.hasAttribute('data-approve');
    if(row.inert)return;
    row.inert=true;
    try{
      await review(row.dataset.request,approve);
      row.remove();
      if(!section.querySelector('li'))section.remove();
      status.textContent=approve?'Member approved.':'Request declined.';
    }catch(error){errorIn(status,error);}
    finally{row.inert=false;}
  };
}

export const removeGroupMemberButton=m=>iconButton('trash','Remove '+m.name+' from group',{danger:true,
  attributes:`data-remove-member data-member="${esc(m.id)}" data-name="${esc(m.name)}"`});
function groupRosterRows(g){
  return g.members.map(m=>`<li>
    <span><strong>${esc(m.name)}${m.mine?' (you)':''}</strong>${m.leader?' · Leader':''}</span>
    ${g.leader&&!m.mine?`<div class="form-actions">
      <button class="button outline" type="button" data-member="${esc(m.id)}" data-leader="${!m.leader}"
        aria-label="${m.leader?'Revoke leadership for ':'Make leader: '}${esc(m.name)}">${m.leader?'Revoke leadership':'Make leader'}</button>
      ${removeGroupMemberButton(m)}
    </div>`:''}
  </li>`).join('');
}

function bindGroupRoster(roster,save){
  roster.addEventListener('click',async event=>{
    const button=event.target.closest('button[data-member]');
    if(!button||button.disabled)return;
    const member=button.dataset.member;
    if(button.hasAttribute('data-remove-member')){
      const name=button.dataset.name;
      if(await confirmAction('Remove '+name+' from this group?',{label:'Remove member',danger:true})){
        await save('remove-member',{member},button);
      }
    }else await save('leadership',{member,leader:button.dataset.leader==='true'},button);
  });
}

function schedule(g) {
  const reading=g.plan?`<dt>Bible reading</dt><dd>${esc(g.plan)}</dd>`:'';
  const where=parts(g.venue,g.venueInfo);
  const meeting=hasMeeting(g)?`<dt>Repeats weekly</dt><dd>${esc(parts(formatDayList(g.days),formatTime(g.time),g.zone,g.minutes+' min'))}</dd>
    <dt>Starts</dt><dd>${esc(g.startDate)}</dd>${where?`<dt>Where</dt><dd>${esc(where)}</dd>`:''}`:'';
  return reading+meeting;
}

function groupSize(g){
  return g.capacity===null?memberCountLabel(g)+' · No limit':g.memberCount+' of '+g.capacity+' members';
}

export function renderGroupInvitation(view,g,onJoin){
  if(g.locked){
    view.innerHTML='<div class="back">'+linkButton('Small Groups','#groups','outline','back')+'</div>'+
      heading(g.title,'A group leader must approve your request to join.','Group invitation')+
      `<section class="panel">${g.requested?'':'<button class="button primary" data-request-join>Request to join</button>'}
        <p role="status">${g.requested?'Your request is pending.':''}</p></section>`;
    const button=view.querySelector('[data-request-join]');
    if(g.requested){
      const panel=view.querySelector('.panel');
      const check=async()=>{
        if(!panel.isConnected)return;
        if(!document.hidden){
          try{
            const current=await api('groups/'+encodeURIComponent(g.id));
            if(!panel.isConnected)return;
            if(current.joined||!current.requested){onJoin();return;}
          }catch{/* Retry when connectivity returns. */}
        }
        if(panel.isConnected)setTimeout(check,5000);
      };
      setTimeout(check,5000);
    }
    if(button)button.onclick=async()=>{
      button.disabled=true;
      try{
        await api('groups/'+encodeURIComponent(g.id)+'/join-request',post({}));
        if(button.isConnected)onJoin();
      }catch(error){errorIn(view.querySelector('[role=status]'),error);button.disabled=false;}
    };
    return;
  }
  const details=schedule(g);
  const title=heading(g.title,g.intro,'Group invitation');
  view.innerHTML='<div class="back">'+linkButton('Small Groups','#groups','outline','back')+'</div>'+
    (g.picture?'<div class="group-picture-heading">'+groupPictureImage(g.picture)+title+'</div>':title)+
    `<section class="panel"><dl class="calendar-details">${details}<dt>Group size</dt><dd>${esc(groupSize(g))}</dd></dl>
    ${g.capacity===null||g.seats>0?'<button class="button primary" data-join>Join group</button>':'<p class="muted">This group is full.</p>'}
    <p role="status"></p></section>`;
  if(g.picture)bindPhotoPreviews(view.querySelector('.group-picture-heading'),view);
  const join=view.querySelector('[data-join]');
  if(join)join.onclick=async()=>{
    join.disabled=true;
    try{
      await api('groups/'+encodeURIComponent(g.id)+'/join',post({}));
      if(join.isConnected)onJoin();
    }catch(error){errorIn(view.querySelector('[role=status]'),error);join.disabled=false;}
  };
}

export function bindGroupMemberTools(dialog,g,refresh){
  const pending=g.deletion;
  const alone=g.members.length===1;
  const section=document.createElement('section');
  section.className='group-management';
  section.innerHTML=`<p>${esc(g.intro)}</p>
    <dl class="calendar-details">${schedule(g)}<dt>Group size</dt><dd>${esc(groupSize(g))}</dd></dl>
    <div class="form-actions">${g.visibility==='staff'?'':'<button class="button outline" type="button" data-copy>Copy invite</button>'}
    ${g.canAddMembers?'<button type="button" class="button outline" data-email-invite>Email invite</button>':''}
    ${hasMeeting(g)?'<button class="button outline" data-calendar>Add to calendar</button>':''}
    ${g.readingPlanId?'<button class="button outline danger" data-leave>Leave group</button>':''}</div>
  ${pending?`<div class="group-deletion"><h3>Deletion pending</h3>
    <p>${pending.mine?'You requested':'<strong>'+esc(pending.name)+'</strong> requested'} deletion.
      ${alone?'You can confirm deletion as the only remaining member.':'Another current member can approve it.'}
      Confirming deletion permanently removes this group and its content.</p>
    <div class="form-actions">
      ${!pending.mine?`<button class="button outline danger" type="button" data-deletion="approve">${icon('trash')}Approve deletion</button>`:''}
      ${g.leader?`<button class="button outline" type="button" data-deletion="cancel">Cancel deletion request</button>`:''}
    </div></div>`:''}
  ${g.leader&&(alone||!pending)?`<div class="group-deletion"><button class="button outline danger" type="button" data-deletion="${alone?'delete-alone':'request'}">${icon('trash')}${alone?'Delete group':'Request group deletion'}</button></div>`:''}
    <p role="status"></p>`;
  dialog.append(section);
  const status=section.querySelector('[role=status]');
  section.querySelector('[data-email-invite]')?.addEventListener('click',async event=>{
    const button=event.currentTarget;
    const email=await promptAction('Invite an approved ACS member to this group.',{label:'Email invite',inputLabel:'Member email',inputType:'email',maxLength:254,restore:button});
    if(!email)return;
    button.disabled=true;
    try{
      await api('groups/'+g.id+'/email-invite',post({email}));
      status.textContent='Eligible members receive an invitation according to their email preferences.';
    }catch(error){errorIn(status,error);}finally{button.disabled=false;}
  });
  section.querySelector('[data-copy]')?.addEventListener('click',async()=>{
    const url=new URL('/#invite/'+encodeURIComponent(g.id),location.origin).href;
    try{await navigator.clipboard.writeText(url);notice('Invite link copied.');}
    catch{status.textContent=url;}
  });
  section.querySelector('[data-calendar]')?.addEventListener('click',()=>calendar(g));
  const path='groups/'+encodeURIComponent(g.id);
  if(g.leader)bindGroupRoster(dialog.querySelector('[data-members]'),async(action,fields,button)=>{
    button.disabled=true;
    try{
      await api(path+'/'+action,post(fields));
      if(dialog.open){dialog.close();notice('Member removed.');refresh();}
    }catch(error){errorIn(status,error);button.disabled=false;}
  });
  const leave=section.querySelector('[data-leave]');
  if(leave)leave.onclick=async()=>{
    if(!await confirmAction('Leave this reading group and its chat?',{label:'Leave group',danger:true}))return;
    leave.disabled=true;
    try{
      await api(path+'/leave',post({}));
      if(dialog.isConnected){dialog.close();location.hash='groups/plan/'+encodeURIComponent(g.readingPlanId);}
    }catch(error){errorIn(status,error);leave.disabled=false;}
  };
  section.addEventListener('click',async event=>{
    const button=event.target.closest('[data-deletion]');
    if(!button||button.disabled)return;
    const operation=button.dataset.deletion;
    if (operation==='request'&&!await confirmAction('Request deletion of this group? Another current member must approve the request.')) return;
    const needsConfirmation=operation==='delete-alone'||operation==='approve';
    if (needsConfirmation&&!await confirmAction('Permanently delete this group and all its content?',{label:'Delete group',danger:true})) return;
    button.disabled=true;
    try{
      const result=await api(path+'/deletion',post({operation,requestId:pending?.id,confirmed:needsConfirmation}));
      if(!dialog.isConnected)return;
      dialog.close();
      if(result.deleted){notice('Group deleted.');location.hash='groups';}
      else refresh();
    }catch(error){errorIn(status,error);button.disabled=false;}
  });
}
