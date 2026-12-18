import {rememberEdit,rememberSchedule} from './team-history.js';
import {api} from '../api.js';
import {confirmAction,empty,esc,icon,iconButton,linkButton,notice,showAvatar,showDialog} from '../ui.js';
import {appointmentCategoryId,dueLabel,eventSlot,staffDay,staffZone,weekOfDate} from '../staff-calc.js';
import {appointmentDialog,studentNoteDialog,studentPhotoUrl} from './staff-students.js';
import {jsonRequest} from './forms.js';
import {bindManagerActions,eventIsLive,eventManagerActions} from './event-manage.js';
import {activityStaffNames,button,categoryOptions,color,durationOptions,formDialog,localDate,modal,option,redrawStaff,shepherdingCategoryId,staffDataChanged,timeInput,staffTime,watchStaff} from './staff-ui.js';

const displayDate=new Intl.DateTimeFormat('en-US',{dateStyle:'full',timeZone:'UTC'});
const statusLabel={planned:'Planned',done:'Done',tardy:'Tardy',absent:'Absent'};

function appointmentLabel(entry,fallback){
  return entry.student_names?fallback+' with '+entry.student_names:fallback;
}

function recordEventAddition(user,term,saved,ids){
  const after=Array.isArray(saved)?saved:[saved];
  const before=after.map(row=>({...row,entries:row.entries.filter(entry=>!ids.has(entry.id))}));
  // Keep any other entries returned by the save on both sides of the edit.
  rememberSchedule(user,term,'Added event · '+(after.flatMap(row=>row.entries).find(entry=>ids.has(entry.id))?.title||'Timesheet'),after.length===1?
    {kind:'entries',before:before[0],after:after[0]}:{kind:'range',before,after});
}

export async function renderStaffDashboard(content,dialogs,{screen,me,signal,title,active,session,zoned}){
  let todayTime,eventDate;
  function useZone(){
    const timeZone=zoned.display.zone;
    todayTime=new Intl.DateTimeFormat('en-US',{timeZone,hour:'numeric',minute:'2-digit',second:'2-digit'});
    eventDate=new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeStyle:'short',timeZone});
  }
  useZone();
  const zoneLabel=()=>zoned.display.zone===staffZone?'Atlanta':zoned.display.zone.replaceAll('_',' ');
  const timeRange=entry=>zoned.display.range(entry);
  zoned.redraw=()=>{useZone();if(today)drawToday();};
  const get=path=>api('staff/'+path,{signal});
  const alive=()=>active()&&!signal.aborted;
  let today,meetDays=session.meetDays??14,generation=0,upcomingPage=1,recent=[],upcoming=[],hasMore=false,historyReady=false;
  const locations=new Map();
  let eventLinks=new Map();
  let scheduleTimer;
  const pendingStatuses=new Set(),statusErrors=new Map();
  const pendingReviews=new Set();
  let clockTimer;
  function tickClock(element){
    element.textContent=todayTime.format(Date.now());
    clockTimer=setTimeout(()=>{if(alive()&&element.isConnected)tickClock(element);},1000-Date.now()%1000);
  }
  signal.addEventListener('abort',()=>{clearTimeout(scheduleTimer);clearTimeout(clockTimer);},{once:true});
  const status=(message,error=false)=>{
    const target=content.querySelector('[data-dashboard-status]');
    if(target){target.textContent=message;target.classList.toggle('staff-error',error);}
  };
  const card=(event,actions='')=>`<li class="staff-event"><div class="staff-event-info"><a href="#events/${event.id}">
    <strong>${esc(event.title)}</strong></a><small>${eventDate.format(event.starts)}${event.location?' · '+esc(event.location):''}</small>
    ${me.manageEvents&&typeof event.reviewed==='boolean'?button(event.reviewed?'Reopen review':'Mark reviewed','staff-event-review',
      `data-id="${esc(event.id)}" ${historyReady?'':'disabled'} ${pendingReviews.has(event.id)?'aria-disabled="true"':''}`):''}</div>${actions}</li>`;
  const events=(list,actions)=>list.length?`<ul class="staff-events-list${actions?' staff-events-with-actions':''}${actions&&me.manageEvents?' staff-events-managed':''}">${list.map(event=>card(event,actions?.(event))).join('')}</ul>`:'<p class="muted">No events to show.</p>';
  const checkInAction=(student,label,action,glyph)=>`<button type="button" class="button outline" data-act="${action}" data-student="${esc(student.id)}"
    aria-label="${label} for ${esc(student.name)}" title="${label}">${icon(glyph)}<span>${label}</span></button>`;
  const studentMarks=[['present','Present','check'],['canceled','Canceled','x'],['rescheduled','Rescheduled','calendar']];
  function studentRow(entry,student,locked){
    const buttons=studentMarks.map(([value,label,glyph])=>iconButton(glyph,label+' · '+student.name,{
      attributes:`data-act="student-outcome" data-value="${value}" aria-pressed="${student.attendance===value}" ${locked?'disabled':''}`
    })).join('');
    const marked=studentMarks.find(([value])=>value===student.attendance);
    return `<li data-student-row="${esc(student.id)}"><div><a href="#team/students/${student.id}">${esc(student.name)}</a>
      ${marked?`<small>${marked[1]}${student.rescheduled_at?' · '+esc(student.rescheduled_at.replace('T',' '))+' (Atlanta)':''}</small>`:''}</div>
      <span class="staff-student-actions" role="group" aria-label="Actions for ${esc(student.name)}">${buttons}
      ${iconButton('edit','Add note for '+student.name,{attributes:`data-act="today-note" data-student="${esc(student.id)}"`})}</span></li>`;
  }
  function drawToday(preferredEntry){
    const page=content.closest('#page-scroll');
    const scrollTop=page?.scrollTop??0;
    const bounds=page?.getBoundingClientRect();
    // Anchor a visible schedule row at redraw time, after any scrolling during the save.
    const visibleRows=bounds&&scrollTop>0?[...content.querySelectorAll('.staff-today-schedule [data-today-entry]')].filter(row=>{
      const rect=row.getBoundingClientRect();
      return rect.bottom>bounds.top&&rect.top<bounds.bottom;
    }):[];
    const anchor=visibleRows.find(row=>row.dataset.todayEntry===preferredEntry)||visibleRows[0];
    const anchorTop=anchor?.getBoundingClientRect().top;
    const focused=document.activeElement;
    let focusSelector='';
    if(content.contains(focused)&&focused.matches('a[href],button[data-act],select[data-staff-days]')){
      const row=focused.closest('[data-today-entry]'),student=focused.closest('[data-student-row]');
      if(row)focusSelector+='[data-today-entry="'+CSS.escape(row.dataset.todayEntry)+'"] ';
      if(student)focusSelector+='[data-student-row="'+CSS.escape(student.dataset.studentRow)+'"] ';
      focusSelector+=focused.localName;
      for(const attr of ['href','data-act','data-id','data-value','data-student','data-staff-days']){
        if(focused.hasAttribute(attr))focusSelector+='['+attr+'="'+CSS.escape(focused.getAttribute(attr))+'"]';
      }
    }

    const {date,name,entries,overdue,students,events:next,term,week,locked}=today;
    const cats=new Map(me.categories.map(category=>[category.id,category]));
    const dateText=displayDate.format(new Date(date+'T00:00:00Z'));
    const calendarFor=(id,n)=>`#team/sheet/week/${n}${id?'/'+id:''}`;
    const minute=staffDay().minute;
    const upcoming=entries.find(entry=>entry.end_minute>minute&&['planned','tardy'].includes(entry.status));
    const nextStart=entries.find(entry=>entry.start_minute>minute&&['planned','tardy'].includes(entry.status));
    const inProgress=upcoming && upcoming.start_minute<=minute;
    const rest=entries.filter(entry=>entry!==upcoming);
    clearTimeout(scheduleTimer);
    let boundary=Math.min(nextStart?.start_minute??1680,1680);
    for(const entry of entries){
      if(entry.end_minute>minute)boundary=Math.min(boundary,entry.end_minute);
    }
    function updateClock(){
      const now=staffDay();
      const remaining=nextStart?nextStart.start_minute-now.minute:0;
      const countdown=content.querySelector('[data-start-countdown]');
      if(countdown&&remaining>0&&now.date===date){
        const hours=Math.floor(remaining/60),minutes=remaining%60;
        countdown.textContent=' · Starts in '+[hours&&hours+' hr',minutes&&minutes+' min'].filter(Boolean).join(' ');
      }
      const delay=remaining>0?1:Math.max(1,boundary-now.minute);
      scheduleTimer=setTimeout(()=>{
        if(!alive())return;
        const current=staffDay();
        if(current.date!==date){void loadToday(true);return;}
        if(current.minute>=boundary||current.minute<now.minute){drawToday();void loadToday(true);}
        else updateClock();
      },Math.max(1,delay*60000-Date.now()%60000));
    }
    const activities=list=>`<ul class="staff-student-list">${list.map(entry=>`<li class="staff-today-entry" style="--activity:${color(cats.get(entry.category_id)?.color??entry.color)}" data-today-entry="${esc(entry.id)}">
      <div class="staff-activity-summary"><a class="staff-text-link" href="${calendarFor(entry.id,entry.week??week)}"><strong>${esc(entry.title||cats.get(entry.category_id)?.name||'Activity')}</strong></a>
      <small class="staff-activity-time">${timeRange({...entry,date})}${entry===nextStart?'<span data-start-countdown></span>':''} · ${statusLabel[entry.status]}${entry.end_minute<=minute?
        ` <span class="staff-ended">${icon('clock')}Ended</span>`:''}</small>${entry.staffIds?.length?`<small>Staff: ${esc(activityStaffNames(me,entry))}</small>`:''}</div>
      ${!(entry.continuation?entry.locked:locked)?`<span class="staff-row staff-attendance" role="group" aria-label="Activity status">${[['absent','A'],['tardy','T'],['done','✓']].map(([value,label])=>
        button(label,'today-status',`data-id="${esc(entry.id)}" data-value="${value}" ${pendingStatuses.has(entry.id)?'aria-disabled="true"':''} aria-pressed="${entry.status===value}"
          aria-keyshortcuts="${value[0].toUpperCase()}" title="${statusLabel[value]} (${value[0].toUpperCase()})" aria-label="Mark ${esc(entry.title||cats.get(entry.category_id)?.name||'activity')} ${value}"`)).join('')}</span>`:''}
      ${statusErrors.has(entry.id)?`<small class="staff-error" role="alert">${esc(statusErrors.get(entry.id))}</small>`:''}
      ${entry.students.length?`<ul class="staff-activity-students">${entry.students.map(student=>studentRow(entry,student,entry.continuation?entry.locked:locked)).join('')}</ul>`:''}</li>`).join('')}</ul>`;
    const handoffRows=(today.handoffs??[]).map(request=>{
      const sent=request.sender===me.user,other=sent?request.recipient:request.sender;
      const name=me.staff.find(person=>person.id===other)?.name??'Staff member';
      const action=(label,value)=>button(label,'handoff-response',`data-id="${esc(request.id)}" data-value="${value}"`);
      return `<li><strong>${esc(appointmentLabel(request,request.title||'Appointment'))}</strong><small>${localDate(request.date)} · ${timeRange(request)}</small>
        <span>${sent?'Awaiting acceptance by':'Requested by'} ${esc(name)}</span><div class="staff-row">
        ${sent?action('Cancel request','cancel'):action('Accept','accept')+action('Decline','decline')}</div></li>`;
    }).join('');
    content.innerHTML=title()+`<header class="staff-today-heading"><h2>${name?'Hello, '+esc(name):'Today'}</h2><p class="muted staff-today-date"><span>${dateText}</span><time data-today-time title="${esc(zoneLabel())} time"></time></p></header>
      ${zoned.controls()}
      <p role="status" data-dashboard-status></p>
      <div class="staff-today-layout"><div class="staff-today-activities"><section class="staff-section staff-today-next" ${upcoming?`data-phase="${inProgress?'active':'upcoming'}"`: ''}><div class="staff-row staff-between"><h2>${inProgress?'In progress':'Next activity'}</h2><button type="button" class="button outline" data-act="today-create-appointment" aria-label="Create appointment">${icon('plus')}Appointment</button></div>
      ${upcoming?activities([upcoming]):`<p class="muted">${!term?'The term hasn’t been set up yet.':entries.length?'No more activities scheduled today.':'Nothing scheduled today.'}</p>`}</section>
      ${today.handoffOptions?.length||handoffRows?`<section class="staff-section"><h2>Appointment handoffs</h2>
        ${today.handoffOptions?.length?button('Request handoff','handoff-request'):''}
        ${handoffRows?`<ul class="staff-student-list">${handoffRows}</ul>`:''}</section>`:''}${today.pickups?.length?`<section class="staff-section staff-coverage-alert"><h2>Appointments needing coverage</h2>
        <ul class="staff-student-list">${today.pickups.map(offer=>`<li><strong>${esc(appointmentLabel(offer,offer.organizer+'’s appointment'))}</strong>
          <span>${localDate(offer.date)} · ${timeRange(offer)}</span>
          ${button('Pick up appointment','today-pickup',`data-sender="${esc(offer.sender)}" data-id="${esc(offer.id)}"`)}</li>`).join('')}</ul></section>`:''}
      ${rest.length?`<section class="staff-section staff-today-schedule"><h2>Today’s schedule</h2>${activities(rest)}</section>`:''}</div>
      <div class="staff-today-agenda"><section class="staff-section staff-checkins"><div class="staff-checkin-heading"><h2>Students due for a check-in</h2><label class="field">Last met
      <select data-staff-days>${[7,14,21,28].map(days=>option(days,days+' days',meetDays)).join('')}</select></label></div>
      ${students.length?`<ul class="staff-student-list">${students.map(student=>`<li class="staff-checkin-row"><a href="#team/students/${student.id}">
        <span class="staff-student-picture" aria-hidden="true"></span><strong>${esc(student.name)}</strong><small>${student.last?'Last met '+localDate(student.last):'No appointments recorded'}</small></a><div class="staff-checkin-actions">${checkInAction(student,'Log appointment','today-appointment','calendar')}${checkInAction(student,'Add note','today-note','edit')}</div></li>`).join('')}</ul>`:
        '<p class="muted">No assigned students are due for a check-in.</p>'}
      ${linkButton('View in Students','#team/students/check-ins-'+meetDays)}</section>
      <section class="staff-section"><div class="staff-row staff-between"><h2>Upcoming events</h2>${linkButton('Team events','#team/events')}</div>${events(next,me.manageEvents?event=>eventIsLive(event)?eventManagerActions(event):'':undefined)}</section>
      ${overdue.length?`<section class="staff-section"><h2>Overdue timesheets</h2><div class="staff-row">${overdue.map(n=>
        linkButton('Week '+n+' · Due '+dueLabel(me.term,n,zoned.display.zone),calendarFor(null,n))).join('')}</div></section>`:''}</div></div>`;
    for(const event of next)locations.set(event.id,event);
    content.querySelectorAll('.staff-checkin-row .staff-student-picture').forEach((avatar,index)=>{
      const student=students[index];
      showAvatar(avatar,{name:student.name,photo:studentPhotoUrl(student),frame:JSON.parse(student.photo_frame||'null')});
    });
    clearTimeout(clockTimer);
    tickClock(content.querySelector('[data-today-time]'));
    updateClock();
    if(page){
      const replacement=anchor&&content.querySelector(`.staff-today-schedule [data-today-entry="${anchor.dataset.todayEntry}"]`);
      if(replacement)page.scrollTop+=replacement.getBoundingClientRect().top-anchorTop;
      else page.scrollTop=scrollTop;
    }
    if(focusSelector){
      content.querySelector(focusSelector)?.focus({preventScroll:true});
    }
  }
  async function loadToday(background=false,preferredEntry,canApply){
    const version=canApply?generation:++generation;
    try{
      const response=await get('today?days='+meetDays);
      if(!alive()||version!==generation||canApply&&!canApply())return;
      if(background&&!staffDataChanged(today,response))return;
      session.today=response;session.meetDays=meetDays;today=response;
      drawToday(preferredEntry);
    }catch(error){
      if(!alive()||version!==generation||canApply&&!canApply())return;
      if(background&&![401,403].includes(error.status))return;
      if(today&&![401,403].includes(error.status))status(error.message,true);
      else{
        clearTimeout(scheduleTimer);
        clearTimeout(clockTimer);
        today=session.today=null;
        content.innerHTML=title()+empty(error.message,button('Try again','staff-dashboard-retry'));
      }
    }
  }
  async function toggleStatus(control){
    const entry=today.entries.find(item=>item.id===control.dataset.id);
    if(!entry||(entry.continuation?entry.locked:today.locked)||pendingStatuses.has(entry.id))return;
    const value=entry.status===control.dataset.value?'planned':control.dataset.value;
    if(entry.status!=='planned'){
      const name=entry.title||me.categories.find(category=>category.id===entry.category_id)?.name||'this activity';
      const clearing=value==='planned';
      const message=clearing?`Clear ${statusLabel[entry.status]} for ${name} and return it to Planned?`:
        `Change ${name} from ${statusLabel[entry.status]} to ${statusLabel[value]}?`;
      if(!await confirmAction(message,{label:clearing?'Clear status':'Mark '+statusLabel[value]}))return;
      if(!alive()||(entry.continuation?entry.locked:today.locked)||pendingStatuses.has(entry.id)||today.entries.find(item=>item.id===entry.id)?.revision!==entry.revision)return;
    }
    pendingStatuses.add(entry.id);
    statusErrors.delete(entry.id);
    control.closest('[role=group]').querySelectorAll('button').forEach(button=>button.setAttribute('aria-disabled','true'));
    try{
      const saved=await api('staff/entries/'+entry.id+'/status',jsonRequest('PUT',{revision:entry.revision,status:value}));
      rememberEdit(me.user,'Today · '+(entry.title||'Activity')+' · '+statusLabel[value],'entries/'+entry.id+'/status',entry,saved,
        {status:entry.status},{status:value},'PUT','entry/'+entry.id);
      if(!alive())return;
      const current=today.entries.find(item=>item.id===entry.id);
      if(current&&current.revision<=saved.revision)Object.assign(current,saved);
      await loadToday(false,entry.id);
    }catch(error){
      statusErrors.set(entry.id,error.message);
      if(alive())await loadToday(false,entry.id);
    }finally{
      pendingStatuses.delete(entry.id);
      if(alive())for(const button of content.querySelectorAll(`[data-act=today-status][data-id="${entry.id}"]`)){
        button.removeAttribute('aria-disabled');
        const current=today.entries.find(item=>item.id===entry.id);
        button.setAttribute('aria-pressed',String(current?.status===button.dataset.value));
      }
    }
  }
  async function updateStudent(control){
    const entryId=control.closest('[data-today-entry]').dataset.todayEntry;
    const studentId=control.closest('[data-student-row]').dataset.studentRow;
    const entry=today.entries.find(item=>item.id===entryId),student=entry?.students.find(item=>item.id===studentId);
    if(!student||(entry.continuation?entry.locked:today.locked)||pendingStatuses.has(entryId))return;
    const value=control.dataset.value;
    const save=async(attendance,rescheduled_at=null)=>{
      if(pendingStatuses.has(entryId))throw new Error('An update is in progress. Try again.');
      pendingStatuses.add(entryId);
      statusErrors.delete(entryId);
      try{
        const path='entries/'+entryId+'/students/'+studentId;
        const saved=await api('staff/'+path,jsonRequest('PUT',{revision:entry.revision,attendance,rescheduled_at}));
        rememberEdit(me.user,'Today · '+student.name+' · '+(attendance||'Cleared attendance'),path,entry,saved,
          {attendance:student.attendance??null,rescheduled_at:student.rescheduled_at??null},{attendance,rescheduled_at},'PUT','entry/'+entryId);
      }finally{
        pendingStatuses.delete(entryId);
        if(alive())await loadToday(false,entryId);
      }
    };
    if(value==='rescheduled'){
      formDialog(dialogs,'Reschedule appointment',`<p>${esc(student.name)}</p><label class="field">New date and time (Atlanta)
        <input type="datetime-local" name="time" required value="${esc(student.rescheduled_at??'')}"></label>`,
        data=>save(value,data.get('time')),{label:'Reschedule'});
      return;
    }
    const clear=student.attendance===value;
    if(student.attendance&&!await confirmAction(clear?'Clear attendance for '+student.name+'?':
      'Mark '+student.name+' '+value+'?',{label:clear?'Clear attendance':'Mark '+value}))return;
    if(!alive())return;
    try{await save(clear?null:value);}
    catch(error){if(alive()){statusErrors.set(entryId,error.message);drawToday(entryId);}}
  }
  function drawEvents(){
    const needsReview=recent.filter(event=>!event.reviewed);
    const controls=event=>{
      const entry=eventLinks.get(event.id);
      const route=entry&&(entry.term_id===me.term?.id?`#team/sheet/week/${entry.week}/${entry.id}`:
        `#team/sheet/archive/${entry.term_id}/${entry.week}/${entry.id}`);
      const attrs=`data-id="${esc(event.id)}"`;
      const timesheetMore=entry||event.series_id?iconButton('ellipsis','Timesheet options for '+event.title,{attributes:`data-act="staff-event-options" ${attrs} aria-haspopup="dialog"`}):'';
      return `<div class="staff-row staff-event-actions" role="group" aria-label="Timesheet actions for ${esc(event.title)}">
        ${entry?linkButton('On my timesheet',route):button('Add to my timesheet','staff-log',attrs)}
        ${me.manageEvents?'':timesheetMore}</div>
        ${me.manageEvents?eventManagerActions(event,{more:timesheetMore,emphasize:eventIsLive(event)||needsReview.includes(event)}):''}`;
    };
    content.innerHTML=title()+`<div class="staff-row staff-between"><h2>Team events</h2><div class="staff-row">${me.manageEvents?'<a class="button outline" href="#events/stats" data-event-tool>Event statistics</a>':''}${linkButton('Open ACS events','#events')}</div></div>
      <p role="status" data-dashboard-status></p>
      ${needsReview.length?`<section class="staff-section" data-event-review-queue><h2>Needs review</h2>${events(needsReview,controls)}</section>`:''}
      <section class="staff-section"><h2 tabindex="-1" data-upcoming-events>Upcoming</h2>${events(upcoming,controls)}${hasMore?button('Load more events','staff-more-events'):''}</section>
      <section class="staff-section"><h2>Recent/Past</h2>${events(recent.filter(event=>event.reviewed),controls)}</section>`;
    locations.clear();
    for(const event of [...upcoming,...recent])locations.set(event.id,event);
  }
  async function loadEvents(append=false,canApply){
    const version=canApply?generation:++generation;
    const visiblePage=upcomingPage;
    try{
      const pageNumbers=append?[visiblePage+1]:Array.from({length:visiblePage},(_,index)=>index+1);
      const [pages,history,links]=await Promise.all([
        Promise.all(pageNumbers.map(number=>api('events?view=upcoming&page='+number,{signal}))),
        append?null:get('events/recent'),
        get('calendar/event-links')
      ]);
      if(!alive()||version!==generation||canApply&&(visiblePage!==upcomingPage||!canApply()))return;
      const nextRecent=history?.events??recent;
      const items=new Map((append?upcoming:[]).map(event=>[event.id,event]));
      for(const page of pages)for(const event of page.events)items.set(event.id,event);
      for(const event of nextRecent)items.delete(event.id);
      const nextUpcoming=[...items.values()],nextHasMore=pages.at(-1).hasMore;
      if(canApply&&historyReady&&!staffDataChanged([upcoming,recent,[...eventLinks.values()],hasMore],[nextUpcoming,nextRecent,links,nextHasMore]))return;
      eventLinks=new Map(links.map(entry=>[entry.event_id,entry]));
      recent=nextRecent;historyReady=historyReady||Boolean(history);
      upcoming=nextUpcoming;
      upcomingPage=pageNumbers.at(-1);
      hasMore=nextHasMore;
      session.events={upcoming,recent,hasMore,eventLinks,upcomingPage};
      if(canApply)redrawStaff(content,drawEvents);
      else drawEvents();
    }catch(error){
      if(!alive()||version!==generation||canApply&&!canApply())return;
      if(canApply&&![401,403].includes(error.status))return;
      if(session.events&&![401,403].includes(error.status))status(error.message,true);
      else{
        session.events=null;upcoming=[];recent=[];eventLinks.clear();locations.clear();historyReady=false;
        content.innerHTML=title()+empty(error.message,button('Try again','staff-dashboard-retry'));
      }
    }
  }
  async function updateEventReview(event,control){
    if(!historyReady||pendingReviews.has(event.id))return;
    pendingReviews.add(event.id);
    control.setAttribute('aria-disabled','true');
    try{
      const path='events/'+event.id+'/review',revision=event.review_revision;
      const {reviewed,revision:next}=await api('staff/'+path,jsonRequest('PUT',{reviewed:!event.reviewed,revision}));
      rememberEdit(me.user,(reviewed?'Reviewed':'Reopened')+' event · '+event.title,path,{revision},{revision:next},{reviewed:event.reviewed},{reviewed});
      event.reviewed=reviewed;
      event.review_revision=next;
      if(!alive())return;
      const restoreFocus=document.activeElement===control;
      pendingReviews.delete(event.id);
      drawEvents();
      if(restoreFocus){
        const next=reviewed?'[data-event-review-queue] [data-act="staff-event-review"]:not([aria-disabled])':
          `[data-act="staff-event-review"][data-id="${CSS.escape(event.id)}"]`;
        (content.querySelector(next)??content.querySelector('[data-upcoming-events]'))?.focus();
      }
      status(reviewed?'Event marked reviewed.':'Event review reopened.');
    }catch(error){
      if(alive()){
        content.querySelector(`[data-act="staff-event-review"][data-id="${CSS.escape(event.id)}"]`)?.removeAttribute('aria-disabled');
        status(error.message,true);
      }
    }finally{pendingReviews.delete(event.id);}
  }
  async function editSeries(event,control){
    control.disabled=true;
    try{
      const {term,occurrences}=await get('calendar/event/'+event.id+'/series');
      if(!alive())return;
      if(!occurrences.length){notice('No occurrences in this term.');return;}
      const categories=me.categories.filter(category=>!category.archived_at&&category.id!==appointmentCategoryId);
      const reason=item=>(item.locked??item.unavailable)||(!item.entryId&&!categories.length?'No active category':'');
      const list=`<fieldset class="stack"><legend>Occurrences on my timesheet</legend>${occurrences.map(item=>`<label class="staff-check">
        <input type="checkbox" name="occurrence" value="${esc(item.id)}" ${item.entryId?'checked':''} ${reason(item)?'disabled':''}>
        ${esc(eventDate.format(item.starts))} · ${esc(item.title)}${reason(item)?' · '+esc(reason(item)):''}</label>`).join('')}</fieldset>`;
      const heading=`<p>${esc(event.title)}</p>`;
      const title='Edit series on my timesheet';
      if(occurrences.every(reason)){
        const dialog=modal(dialogs,title,heading+list);
        dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
        showDialog(dialog);
        return;
      }
      formDialog(dialogs,title,`${heading}<p>Check dates to add them. Uncheck dates to remove them.</p>
        ${categories.length&&occurrences.some(item=>!item.entryId&&!reason(item))?`<label class="field">Category for new entries<select name="category" required>${categoryOptions(categories,shepherdingCategoryId(categories))}</select></label>`:''}
        <div class="staff-row">${button('Select all','series-select')}${button('Clear all','series-clear')}</div>${list}`,async data=>{
        const selected=new Set(data.getAll('occurrence')),weeks=new Map(),removed=new Set();
        for(const item of occurrences){
          if(reason(item)||selected.has(item.id)===Boolean(item.entryId))continue;
          if(!weeks.has(item.week))weeks.set(item.week,{week:item.week,revision:item.weekRevision,changes:[]});
          const changes=weeks.get(item.week).changes;
          if(item.entryId){
            removed.add(item.entryId);
            changes.push({id:item.entryId,revision:item.entryRevision,remove:true});
          }else{
            changes.push({id:crypto.randomUUID(),revision:0,event_id:item.id,event_revision:item.revision,
              date:item.date,start_minute:item.start_minute,end_minute:item.end_minute,title:item.title,status:'planned',category_id:data.get('category')});
          }
        }
        const patches=[...weeks.values()];
        if(!patches.length)return;
        const before=await Promise.all(patches.map(patch=>get(`weeks/${term}/${patch.week}`)));
        if(before.some((row,i)=>row.revision!==patches[i].revision))throw new Error('Your timesheet changed. Reopen the series to review the latest dates.');
        if(removed.size){
          const shared=before.some(row=>row.entries.some(entry=>removed.has(entry.id)&&entry.staffIds?.length));
          const message=`Remove ${removed.size} ${removed.size===1?'occurrence':'occurrences'} from your timesheet?${shared?' Shared activities will also be removed from other participants’ timesheets.':''}`;
          if(!await confirmAction(message,{label:'Remove and save',danger:true}))throw new Error('Changes have not been saved.');
        }
        if(!alive())return;
        const saved=await api('staff/entries/weeks',jsonRequest('POST',{term_id:term,weeks:patches}));
        const after=[saved].flat();
        rememberSchedule(me.user,term,'Changed event series · '+event.title,after.length===1?
          {kind:'entries',before:before[0],after:after[0]}:{kind:'range',before,after});
        for(const item of occurrences)if(removed.has(item.entryId))eventLinks.delete(item.id);
        for(const row of after)for(const entry of row.entries)if(entry.event_id)eventLinks.set(entry.event_id,{...entry,term_id:row.term_id??me.term.id,week:row.week});
        if(alive()){drawEvents();notice('Series changes saved to your timesheet');}
      },{label:'Save changes',mount:form=>{
        for(const action of ['series-select','series-clear'])form.querySelector(`[data-act="${action}"]`).onclick=()=>{
          for(const input of form.querySelectorAll('[name=occurrence]:enabled'))input.checked=action==='series-select';
          form.dispatchEvent(new Event('change',{bubbles:true}));
        };
      }});
    }catch(error){if(alive())status(error.message,true);}
    finally{control.disabled=false;}
  }
  async function removeEvent(event,control){
    control.disabled=true;
    try{
      const link=eventLinks.get(event.id);
      const before=await get(`weeks/${link.term_id}/${link.week}`);
      if(!alive())return;
      const entry=before.entries.find(item=>item.id===link.id&&item.event_id===event.id);
      if(!entry){eventLinks.delete(event.id);drawEvents();return;}
      if(entry.shared)throw new Error('Only the organizer can remove this shared activity.');
      if(before.submitted_at)throw new Error('Unsubmit this week before removing the event.');
      const message=entry.staffIds?.length?`Remove “${event.title}” from your timesheet and the other participants’ timesheets?`:
        `Remove “${event.title}” from your timesheet?`;
      if(!await confirmAction(message,{label:'Remove from timesheet',danger:true})||!alive())return;
      const after=await api('staff/entries/'+entry.id,jsonRequest('DELETE',{revision:before.revision,entry_revision:entry.revision}));
      rememberSchedule(me.user,link.term_id,'Removed event · '+event.title,{kind:'entries',before,after});
      eventLinks.delete(event.id);
      if(alive()){drawEvents();notice('Removed from your timesheet');}
    }catch(error){if(alive())status(error.message,true);}
    finally{control.disabled=false;}
  }
  async function logEvent(event,control){
    if(control.disabled)return;
    control.disabled=true;
    try{
      const term=me.term;
      if(!term)throw new Error('The term hasn’t been set up yet.');
      const slot=eventSlot(event),week=weekOfDate(term,slot.date);
      if(week<1||week>term.weeks)throw new Error('This event is outside the active term.');
      const categories=me.categories.filter(cat=>!cat.archived_at&&cat.id!==appointmentCategoryId);
      if(!categories.length)throw new Error('Add an activity category in Timesheet settings first.');
      const [row,list]=await Promise.all([get(`weeks/${term.id}/${week}`),get(`calendar?from=${slot.date}&to=${slot.date}&scope=mine`)]);
      if(!alive())return;
      const existing=list.entries.find(entry=>entry.event_id===event.id)??row.entries.find(entry=>entry.event_id===event.id);
      if(existing){
        notice('This event is already on your timesheet.');
        location.hash=`#team/sheet/week/${existing.week}/${existing.id}`;
        return;
      }
      if(row.submitted_at)throw new Error('That week is submitted. Unsubmit it in Timesheet before adding the event.');
      formDialog(dialogs,'Add to my timesheet',`<p><strong>${esc(event.title)}</strong> · ${eventDate.format(event.starts)}</p>
        <label class="field">Category<select name="category" required>${categoryOptions(categories,shepherdingCategoryId(categories))}</select></label>
        <div class="staff-fields"><label class="field">Start (Atlanta)<input type="time" name="start" step="300" required value="${timeInput(slot.start_minute)}"></label>
          <label class="field">Duration<select name="duration">${durationOptions(slot.end_minute-slot.start_minute)}</select></label></div>
        <label class="field">Notes (optional)<textarea name="note" rows="2" maxlength="3000"></textarea></label>`,async data=>{
        const start=staffTime(data.get('start')),end=start+Number(data.get('duration'));
        if(!Number.isFinite(start)||start%5||end>1680)throw new Error('Use 5-minute times within the 4 AM team day.');
        const result=await api('staff/calendar/event/'+event.id,jsonRequest('POST',{term_id:term.id,week,revision:row.revision,
          category_id:data.get('category'),start_minute:start,end_minute:end,note:data.get('note')}));
        recordEventAddition(me.user,result.term,result.row,new Set([result.id]));
        notice('Added to your timesheet');
        eventLinks.set(event.id,{id:result.id,week,term_id:term.id});
        if(alive())drawEvents();
      },{label:'Add event'});
    }catch(error){if(alive())status(error.message,true);}
    finally{control.disabled=false;}
  }
  content.addEventListener('change',event=>{
    if(event.target.matches('[data-staff-days]')){meetDays=Number(event.target.value);void loadToday();}
  },{signal});
  content.addEventListener('click',async event=>{
    const control=event.target.closest('button[data-act]');
    if(!control)return;
    const {act,id}=control.dataset,occurrence=locations.get(id);
    if(act==='staff-dashboard-retry')return screen==='today'?loadToday():loadEvents();
    if(act==='handoff-request'){
      formDialog(dialogs,'Request appointment handoff',`<label class="field">Appointment<select required name="appointment">
        ${today.handoffOptions.map(e=>option(e.id,appointmentLabel(e,e.title||'Appointment')+' · '+localDate(e.date)+' · '+timeRange(e))).join('')}</select></label>
        <label class="field">Send to<select required name="recipient"><option value="">Choose a staff member</option>
        ${me.staff.filter(p=>p.id!==me.user).map(p=>option(p.id,p.name)).join('')}</select></label>
        <p>The appointment stays on your timesheet until they accept. The transfer is final.</p>`,async data=>{
        const entry=today.handoffOptions.find(e=>e.id===data.get('appointment'));
        await api('staff/handoffs/'+entry.id+'/request',jsonRequest('POST',{recipient:data.get('recipient'),revision:entry.revision}));
        await loadToday();
      },{label:'Send request'});
      return;
    }
    if(act==='handoff-response'){
      const action=control.dataset.value;
      if(action==='accept'&&!await confirmAction('Move this appointment to your timesheet? This transfer is final.',{label:'Accept handoff'}))return;
      control.disabled=true;
      try{await api('staff/handoffs/'+id+'/'+action,jsonRequest('POST',{}));await loadToday();}
      catch(error){await loadToday();if(alive())status(error.message,true);}
      return;
    }
    if(act==='today-pickup'){
      const offer=today.pickups?.find(item=>item.id===id&&item.sender===control.dataset.sender);
      if(!offer||control.disabled)return;
      if(!await confirmAction('Take this appointment and remove it from the original staff member’s timesheet? This transfer is final.',{label:'Pick up appointment'}))return;
      control.disabled=true;
      let message='Appointment added to your timesheet.',failed=false;
      try{await api('staff/today/pickup/'+id,jsonRequest('POST',{revision:offer.revision,sender:offer.sender}));}
      catch(error){message=error.message;failed=true;}
      if(alive()){await loadToday();if(alive())status(message,failed);}
      return;
    }
    if(act==='today-create-appointment'){
      control.disabled=true;
      try{
        const {students}=await get('students?names=1');
        if(alive())appointmentDialog(dialogs,null,me,async({week,id})=>{
          await loadToday();
          if(!alive())return;
          status('Appointment created. ');
          content.querySelector('[data-dashboard-status]')?.insertAdjacentHTML('beforeend',linkButton('View in Timesheet',`#team/sheet/week/${week}/${id}`));
        },students,{display:zoned.display});
      }catch(error){if(alive())status(error.message,true);}
      finally{control.disabled=false;}
      return;
    }
    if(act==='today-appointment'){
      const student=today.students.find(student=>student.id===control.dataset.student);
      if(student)appointmentDialog(dialogs,student,me,()=>loadToday(),[],{display:zoned.display});
      return;
    }
    if(act==='student-outcome')return updateStudent(control);
    if(act==='today-note'){
      const student=today.students.find(student=>student.id===control.dataset.student)??
        today.entries.flatMap(entry=>entry.students).find(student=>student.id===control.dataset.student);
      if(student)studentNoteDialog(dialogs,student,null,()=>status('Note saved for '+student.name));
      return;
    }
    if(act==='today-status')return toggleStatus(control);
    if(act==='staff-more-events')return loadEvents(true);
    if(!occurrence)return;
    if(act==='staff-event-options'){
      const dialog=modal(dialogs,occurrence.title,`<p>${eventDate.format(occurrence.starts)}</p><div class="stack">
        ${occurrence.series_id?button('Edit series on my timesheet…','staff-edit-series'):''}
        ${eventLinks.has(id)?button('Remove from my timesheet','staff-remove-event','','danger'):''}</div>`);
      dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
      dialog.addEventListener('click',event=>{
        const action=event.target.closest('button[data-act]')?.dataset.act;
        if(!action)return;
        dialog.close();
        if(action==='staff-edit-series')void editSeries(occurrence,control);
        if(action==='staff-remove-event')void removeEvent(occurrence,control);
      });
      showDialog(dialog);
      return;
    }
    if(act==='staff-log')return logEvent(occurrence,control);
    if(!me.manageEvents)return;
    if(act==='staff-event-review')return updateEventReview(occurrence,control);
  },{signal});
  bindManagerActions(content,dialogs,id=>locations.get(id),{signal});
  if(screen==='today'){
    today=session.today;
    if(today)drawToday();
    await loadToday();
    watchStaff(content,{active:alive,signal,ready:()=>!pendingStatuses.size},canApply=>loadToday(true,undefined,canApply));
  }
  else{
    if(session.events){
      ({upcoming,recent,hasMore,eventLinks,upcomingPage}=session.events);
      drawEvents();
    }
    await loadEvents();
    watchStaff(content,{active:alive,signal,ready:()=>!pendingReviews.size},canApply=>loadEvents(false,canApply));
  }
}
