import {api} from '../api.js';
import {showDialog,bindSearchEnter,addFieldClear,esc,iconButton} from '../ui.js';
import {bindForm,jsonRequest,protectDialog,protectInput} from './forms.js';
import {downloadEventCsv,eventCsvRows} from './events-rsvp.js';

const labels={present:'Checked in',absent:'Absent',unmarked:'Unmarked'};
const statusIcons={present:'check',absent:'x',unmarked:'minus'};
const displayName=entry=>entry.name||entry.email||'Guest · '+entry.id.slice(-6);
const rsvpLabel=value=>value==='going'?'Going':value==='not_going'?'Not going':'No RSVP';
const dateCell=value=>value?new Date(value).toISOString():'';
const nameOrder=new Intl.Collator(undefined,{sensitivity:'base',numeric:true});
const byName=(a,b)=>nameOrder.compare(displayName(a),displayName(b));
const statusOrder={unmarked:0,present:1,absent:2};
const checkedInTime=entry=>entry.status==='present'?entry.checkedInAt??0:0;
const rosterSorts={
  name:byName,
  reverseName:(a,b)=>byName(b,a),
  status:(a,b)=>statusOrder[a.status]-statusOrder[b.status]||byName(a,b),
  checkIn:(a,b)=>checkedInTime(b)-checkedInTime(a)||byName(a,b)
};
const sourceDate=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});

function attendanceCsv(attendees) {
  return eventCsvRows([
    ['Name','Email','RSVP','Attendance','Walk-in','Checked in at (UTC)','Updated at (UTC)','Updated by'],
    ...attendees.map(entry=>[displayName(entry),entry.email,rsvpLabel(entry.rsvp),labels[entry.status],entry.walkIn?'Yes':'',
      dateCell(entry.checkedInAt),dateCell(entry.updatedAt),entry.updatedBy])
  ]);
}

function openAttendanceImport(root,owner,path,onImport) {
  const picker=document.createElement('dialog');
  picker.className='event-response-dialog attendance-import-dialog';
  picker.setAttribute('aria-label','Import people from other events');
  picker.innerHTML=`
    <div class="dialog-head"><h2>Import people from other events</h2>
      ${iconButton('x','Close import')}</div>
    <form class="dialog-content stack">
      <p>Choose events to copy their roster. People already on this roster keep their attendance. New entries start unmarked.</p>
      <label class="field">Find events<input type="search" autocomplete="off" disabled></label>
      <div class="stack" data-sources></div>
      <div class="form-actions">
        <p class="muted" role="status">Loading events…</p>
        <button class="button primary" type="submit" disabled>Import people</button>
      </div>
    </form>`;
  const form=picker.querySelector('form');
  const search=form.querySelector('input');
  const list=form.querySelector('[data-sources]');
  const status=form.querySelector('[role=status]');
  const submit=form.querySelector('[type=submit]');
  const lifetime=new AbortController();
  const selected=new Set();
  let events=[],limit=0;
  const guard=protectInput(form,{changed:()=>selected.size>0});

  function render() {
    const term=search.value.trim().toLowerCase();
    const matches=events.filter(event=>(event.title+' '+sourceDate.format(event.starts)).toLowerCase().includes(term));
    list.innerHTML=['This series','Other events'].map((heading,index)=>{
      const group=matches.filter(entry=>Boolean(entry.sameSeries)===(index===0));
      if (!group.length) return '';
      return '<fieldset class="event-answer-choices"><legend>'+heading+'</legend>'+group.map(entry=>
        '<label class="check-label"><input type="checkbox" value="'+esc(entry.id)+'"'+(selected.has(entry.id)?' checked':'')+'>'+
        '<span>'+esc(entry.title)+' <small class="muted">'+esc(sourceDate.format(entry.starts))+'</small></span></label>'
      ).join('')+'</fieldset>';
    }).join('')||'<p class="muted">'+(events.length?'No matching events.':'No other events have people to import.')+'</p>';
  }

  addFieldClear(search);
  search.addEventListener('input',render);
  bindSearchEnter(search,()=>list.querySelector('input[type=checkbox]'),undefined,checkbox=>checkbox.focus());
  list.addEventListener('change',event=>{
    const checkbox=event.target;
    if (checkbox.checked&&selected.size===limit) {
      checkbox.checked=false;
      status.textContent='Choose up to '+limit+' events at a time.';
      return;
    }
    if (checkbox.checked) selected.add(checkbox.value);
    else selected.delete(checkbox.value);
    submit.disabled=selected.size===0;
    status.textContent=selected.size?selected.size+' '+(selected.size===1?'event':'events')+' selected.':'';
  });
  bindForm(form,async()=>{
    const {added}=await api(path,jsonRequest('POST',{sourceIds:[...selected]}));
    if (!picker.open) return;
    selected.clear();
    picker.close();
    onImport(added);
  },{lockFields:true});
  protectDialog(picker,guard,{closeButton:picker.querySelector('.dialog-head button')});
  owner.addEventListener('close',()=>picker.close(),{signal:lifetime.signal});
  picker.addEventListener('close',()=>{
    lifetime.abort();
    picker.remove();
  },{once:true});
  root.append(picker);
  showDialog(picker);
  api(path,{signal:lifetime.signal}).then(data=>{
    if (!picker.open) return;
    ({events,limit}=data);
    search.disabled=!events.length;
    status.textContent='';
    render();
  }).catch(error=>{
    if (picker.open) status.textContent=error.message;
  });
}

export function openEventAttendance(root,event,onCount) {
  return attendanceTool(root,event,{onCount});
}

// Roll call as a page: the same roster, filters and walk-ins, mounted in the route instead of a popup.
export function renderAttendancePage(host,event,{onCount,onEvent,onAttendanceSaved}={}) {
  return attendanceTool(host,event,{inline:true,onCount,onEvent,onAttendanceSaved});
}

function attendanceTool(root,event,{inline=false,onCount=()=>{},onEvent,onAttendanceSaved}={}) {
  const dialog=document.createElement(inline?'section':'dialog');
  const titleId='attendance-'+crypto.randomUUID();
  dialog.className=inline?'event-attendance-page stack':'event-response-dialog event-attendance-dialog';
  if(inline)dialog.setAttribute('aria-label','Roll call');
  else dialog.setAttribute('aria-labelledby',titleId);
  let closed=false;
  const isOpen=()=>inline?!closed&&dialog.isConnected:dialog.open;
  dialog.innerHTML=`
    ${inline?'':`<div class="dialog-head"><h2 id="${titleId}">Roll call · ${esc(event.title)}</h2>
      ${iconButton('x','Close roll call')}</div>`}
    <div class="${inline?'':'dialog-content '}stack">
      <div class="attendance-summary" data-summary></div>
      <div class="attendance-tools">
        <p class="muted" data-sync-status role="status">Loading attendance…</p>
        <div class="attendance-actions">
          ${iconButton('refresh','Refresh roster',{attributes:'data-refresh'})}
          ${iconButton('download','Export attendance as CSV',{attributes:'data-download disabled'})}
        </div>
      </div>
      <form class="stack" data-walk-in hidden>
        <div class="form-grid">
          <label class="field">Walk-in name<input name="name" maxlength="100" required></label>
          <div class="attendance-add">${iconButton('check','Check in walk-in',{type:'submit'})}</div>
        </div>
        <p class="muted" role="status"></p>
      </form>
      <button type="button" class="button" data-import hidden>Import people</button>
      <div class="form-grid" data-roster-filters hidden>
        <label class="field">Find by name or email<input type="search" data-attendance-search autocomplete="off"></label>
        <label class="field">Show<select data-filter>
          <option value="all">Everyone</option><option value="unmarked">Unmarked</option>
          <option value="present">Checked in</option><option value="absent">Absent</option>
          <option value="walk-ins">Walk-ins</option>
        </select></label>
        <label class="field">Sort by<select data-sort>
          <option value="name">Name A–Z</option><option value="reverseName">Name Z–A</option>
          <option value="status">Attendance status</option><option value="checkIn">Latest check-in</option>
        </select></label>
      </div>
      <p data-edit-status role="status"></p>
      <div class="stack" data-roster></div>
    </div>`;
  const path='events/'+event.id+'/attendance';
  const list=dialog.querySelector('[data-roster]');
  const summary=dialog.querySelector('[data-summary]');
  const syncStatus=dialog.querySelector('[data-sync-status]');
  const editStatus=dialog.querySelector('[data-edit-status]');
  const refreshButton=dialog.querySelector('[data-refresh]');
  const download=dialog.querySelector('[data-download]');
  const importButton=dialog.querySelector('[data-import]');
  const search=dialog.querySelector('[data-attendance-search]');
  addFieldClear(search);
  const filter=dialog.querySelector('[data-filter]');
  const sort=dialog.querySelector('[data-sort]');
  const fields=dialog.querySelector('[data-roster-filters]');
  const walkIn=dialog.querySelector('[data-walk-in]');
  const changes=protectInput(walkIn);
  const panel=inline?root.closest('#view > div')??root:root.closest('#view > div');
  const lifetime=new AbortController();
  const pending=new Set();
  let roster=null,archivedAt=null,refreshing,walkInDraft;

  let students=[],studentTimer,studentRequest;
  function searchStudents() {
    clearTimeout(studentTimer);
    studentRequest?.abort();
    students=[];
    render();
    const term=search.value.trim();
    if (!term||archivedAt!==null||!roster) return;
    const request=new AbortController();
    studentRequest=request;
    studentTimer=setTimeout(async()=>{
      try {
        const data=await api(path+'?students='+encodeURIComponent(term),{signal:request.signal});
        if (!request.signal.aborted&&isOpen()) {students=data.students;render();}
      } catch(error) {
        if (!request.signal.aborted&&isOpen()) editStatus.textContent=error.message;
      }
    },180);
  }

  function render() {
    const ready=roster!==null;
    download.disabled=fields.hidden=!ready;
    importButton.hidden=walkIn.hidden=!ready||archivedAt!==null;
    if (!ready) {list.replaceChildren();summary.replaceChildren();return;}
    const active=document.activeElement;
    const focusedRow=list.contains(active)?active.closest('[data-attendee]')?.dataset.attendee:null;
    const focusedStatus=focusedRow?active.dataset.status:null;
    const checkedIn=roster.filter(entry=>entry.status==='present');
    onCount(checkedIn.length);
    const absent=roster.filter(entry=>entry.status==='absent').length;
    const going=roster.filter(entry=>entry.rsvp==='going').length;
    const goingCheckedIn=checkedIn.filter(entry=>entry.rsvp==='going').length;
    const counts=[
      ['Checked in',checkedIn.length],['Absent',absent],['Unmarked',roster.length-checkedIn.length-absent],
      ['Walk-ins checked in',checkedIn.filter(entry=>entry.walkIn).length],
      ['Going RSVPs checked in',going?goingCheckedIn+' / '+going:'0']
    ];
    summary.innerHTML=counts.map(([label,value])=>'<p><strong>'+value+'</strong> '+label+'</p>').join('');
    const term=search.value.trim().toLowerCase();
    const matches=new Map((term&&archivedAt===null?students:[]).map(student=>[student.id,student]));
    const people=roster.map(entry=>{
      const student=matches.get(entry.id);
      if (!student) return entry;
      matches.delete(entry.id);
      return {...entry,name:entry.name||student.name,email:entry.email||student.email,studentMatch:true};
    });
    for (const student of matches.values()) people.push({...student,status:'unmarked',revision:0,studentMatch:true});
    const entries=people.filter(entry=>(entry.studentMatch||(displayName(entry)+' '+entry.email).toLowerCase().includes(term))&&
      (filter.value==='all'||(filter.value==='walk-ins'?entry.walkIn:entry.status===filter.value)))
      .sort(rosterSorts[sort.value]);
    list.innerHTML=entries.map(entry=>{
      const name=displayName(entry);
      const disabled=pending.has(entry.id)?' disabled':'';
      return '<article tabindex="-1" class="panel attendance-row" data-attendee="'+esc(entry.id)+'"><div class="attendance-person"><h3>'+esc(name)+'</h3>'+
        (entry.email&&entry.name?'<p class="muted">'+esc(entry.email)+'</p>':'')+
        '<p class="muted">'+esc(entry.studentId?'Student roster':entry.walkIn?'Walk-in':rsvpLabel(entry.rsvp))+' · '+labels[entry.status]+'</p>'+
        (entry.updatedAt?'<p class="muted">Updated '+esc(new Date(entry.updatedAt).toLocaleString())+
          (entry.updatedBy?' · '+esc(entry.updatedBy):'')+'</p>':'')+'</div>'+
        (archivedAt!==null?'':'<div class="attendance-actions" role="group" aria-label="Attendance for '+esc(name)+'">'+
          Object.entries(labels).map(([status,label])=>iconButton(statusIcons[status],label,{
            attributes:'data-status="'+status+'" aria-pressed="'+(entry.status===status)+'"'+disabled
          })).join('')+'</div>')+
        '</article>';
    }).join('')||(roster.length?'<p class="muted">No matching attendees.</p>':'<p class="muted">No RSVPs or walk-ins yet.</p>');
    if (focusedRow&&focusedStatus) list.querySelector('[data-attendee="'+focusedRow+'"] [data-status="'+focusedStatus+'"]')?.focus({preventScroll:true});
  }

  function refresh() {
    if (refreshing) return refreshing;
    refreshButton.disabled=true;
    refreshing=(async()=>{
      try {
        const data=await api(path,{signal:lifetime.signal});
        if (!isOpen()) return;
        const changed=archivedAt!==data.archivedAt||JSON.stringify(roster)!==JSON.stringify(data.attendees);
        roster=data.attendees;
        archivedAt=data.archivedAt;
        if(data.event){Object.assign(event,data.event);onEvent?.(event);}
        if (changed) render();
        const message=archivedAt===null?'Live roster updates are on.':'Archived attendance is read-only.';
        if (syncStatus.textContent!==message) syncStatus.textContent=message;
      } catch(error) {
        if (!isOpen()) return;
        if ([401,403,404].includes(error.status)) {roster=null;render();}
        syncStatus.textContent=error.message;
      } finally {
        refreshButton.disabled=false;
        refreshing=null;
      }
    })();
    return refreshing;
  }
  async function refreshAfterChange() {
    if (refreshing) await refreshing;
    if (isOpen()) await refresh();
  }

  list.addEventListener('click',async click=>{
    const button=click.target.closest('[data-status]');
    const id=button?.closest('[data-attendee]')?.dataset.attendee;
    const entry=roster?.find(row=>row.id===id)??students.find(row=>row.id===id);
    if (!entry||button.disabled||pending.has(id)||entry.status===button.dataset.status) return;
    const status=button.dataset.status;
    pending.add(id);
    editStatus.textContent='';
    render();
    try {
      await api(path,jsonRequest('PUT',{id,status,revision:entry.revision??0,studentId:entry.studentId}));
      onAttendanceSaved?.();
      await refreshAfterChange();
    } catch(error) {
      if (isOpen()) editStatus.textContent=error.message;
      if (error.status===409) {await refreshAfterChange();searchStudents();}
    } finally {
      pending.delete(id);
      if (isOpen()) {
        render();
        if (document.activeElement===document.body) list.querySelector('[data-attendee="'+id+'"] [data-status="'+status+'"]')?.focus({preventScroll:true});
      }
    }
  });
  bindForm(walkIn,async data=>{
    const name=String(data.get('name')).trim();
    if (!name) throw Error('Enter a name for the walk-in.');
    if (name!==walkInDraft?.name) walkInDraft={name,id:crypto.randomUUID()};
    await api(path,jsonRequest('PUT',{id:walkInDraft.id,status:'present',revision:0,walkInName:name}));
    onAttendanceSaved?.();
    walkInDraft=null;
    walkIn.reset();
    changes.saved();
    editStatus.textContent='Checked in '+name+'.';
    await refreshAfterChange();
  },{lockFields:true});
  refreshButton.onclick=refresh;
  importButton.onclick=()=>openAttendanceImport(root,dialog,path+'-import',added=>{
    editStatus.textContent=added?'Imported '+added+' '+(added===1?'person.':'people.'):'No new people to import.';
    if(added)onAttendanceSaved?.();
    void refreshAfterChange();
  });
  download.onclick=()=>{if(roster)downloadEventCsv(event,'attendance',attendanceCsv(roster));};
  search.addEventListener('input',searchStudents);
  bindSearchEnter(search,()=>list.querySelector('[data-attendee]'),undefined,row=>row.focus());
  filter.addEventListener('change',render);
  sort.addEventListener('change',render);
  if(!inline)protectDialog(dialog,changes,{closeButton:dialog.querySelector('.dialog-head button')});
  const hide=()=>inline?dialog.dispatchEvent(new Event('close')):dialog.close();
  panel?.addEventListener('panelhide',hide,{signal:lifetime.signal});
  const timer=setInterval(()=>{if (isOpen()&&!document.hidden) void refresh();},5000);
  dialog.addEventListener('close',()=>{
    closed=true;
    clearInterval(timer);
    clearTimeout(studentTimer);
    studentRequest?.abort();
    lifetime.abort();
    if(!inline)dialog.remove();
  },{once:true});
  root.append(dialog);
  if(!inline)showDialog(dialog);
  void refresh();
  return dialog;
}
