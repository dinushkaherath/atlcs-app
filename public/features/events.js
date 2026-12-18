import {eventText} from './components.js';
export {eventText};
import {calendarText} from '../event-calendar.js';
import {saveEventButton} from './personal-library.js';
import {bindAdminDraft,addEditorPreview,decorateAdminEditor} from './admin-workspace.js';
import {retainManagementOriginal} from './asset-library.js';
import {bindPhotoPreviews} from './photo-viewer.js';
import {api,readNotificationsAt} from '../api.js';
import {showDialog,get,put,bindSearchEnter,adminEditLink,addFieldClear,confirmAction,esc,heading,icon,linkButton,localDateKey,notice,iconButton,shareLinkButton,bindImageTitleFallback} from '../ui.js';
import {bindForm,jsonRequest,protectInput} from './forms.js';
import {thumbnailData} from './image-upload.js';
import {bindQuestionEditor,updateEventRsvp,openPaymentSettings,openPaymentReview} from './events-rsvp.js';
import {bindManagerActions,canManageEvents,eventManagerActions} from './event-manage.js';
import {bindEventRepeat,eventRepeatFields} from './event-repeat.js';

function calendarFile(event) {
  const blob=new Blob([calendarText(event)],{type:'text/calendar'});
  const link=document.createElement('a');
  link.href=URL.createObjectURL(blob);
  link.download='acs-event.ics';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}

function eventForm() {
  return '<form class="panel v2-form" data-event-form><h2>Create an event</h2>'+
    '<label class="field">Title<input name="title" required maxlength="120"></label>'+
    '<div class="form-grid event-fields"><label class="field">Start date and time<input name="starts" type="datetime-local" required></label>'+
    '<label class="field">End date and time (optional)<input name="ends" type="datetime-local"></label></div>'+
    eventRepeatFields()+'<p class="muted" data-occurrence-note hidden>Changes apply to this occurrence.</p>'+
    '<div class="form-grid"><label class="field">Category (optional)<input name="category" maxlength="60" list="event-categories"></label>'+
    '<label class="field">Audience (participant type)<input name="audience" maxlength="60" list="event-audiences"></label></div>'+
    '<datalist id="event-categories"><option value="Bible study"><option value="Conference"><option value="Fellowship"><option value="Service"><option value="Social"><option value="Training"><option value="Trip"></datalist>'+
    '<datalist id="event-audiences"><option value="Everyone"><option value="Students"><option value="New students"><option value="Small group leaders"><option value="Alumni"></datalist>'+
    '<label class="field">Location<input name="location" maxlength="200"></label>'+
    '<label class="field">Details<textarea name="details" maxlength="2000"></textarea></label>'+
    '<fieldset class="event-questions"><legend>RSVP settings</legend>'+
    '<div class="event-deadline-field"><label class="field">RSVP deadline (optional)<input name="rsvpDeadline" type="datetime-local" aria-describedby="event-rsvp-deadline-help"></label>'+
    iconButton('x','Clear RSVP deadline',{attributes:'data-clear-rsvp-deadline hidden'})+'</div>'+
    '<p class="muted" id="event-rsvp-deadline-help">Uses your device’s time zone. For repeating events, each deadline keeps the same time and number of days from its event date.</p>'+
    '<div class="stack" data-rsvp-questions></div>'+
    '<button type="button" class="button outline" data-add-question>'+icon('plus')+'Add question</button></fieldset>'+
    '<img class="event-graphic event-graphic-preview" data-current-graphic alt="" hidden>'+
    '<label class="field">Event graphic (optional)<input name="graphic" type="file" accept="image/jpeg,image/png,image/webp"></label>'+
    '<label class="field">Graphic description for screen readers<input name="graphicAlt" maxlength="300"></label>'+
    '<label class="check-label"><input name="hideListTitle" type="checkbox"> Hide the text title on Home and Upcoming Events when a graphic is shown</label>'+
    '<label class="check-label" data-remove-graphic hidden><input name="removeGraphic" type="checkbox"> Remove current graphic</label>'+
    '<label class="check-label" data-draft><input name="draft" type="checkbox"> Save as draft</label>'+
    '<div class="form-actions"><button class="button primary" type="submit">Publish event</button>'+
    iconButton('x','Cancel edit',{attributes:'data-cancel hidden'})+'</div><p role="status"></p></form>';
}

const eventDateFormat=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});

function eventCard(event,manage,history,listView=false) {
  const id=esc(event.id);
  const when=event.ends==null?eventDateFormat.format(event.starts):
    eventDateFormat.formatRange?.(event.starts,event.ends)??eventDateFormat.format(event.starts)+' – '+eventDateFormat.format(event.ends);
  const archived=event.archivedAt!=null;
  const graphic=event.graphic?'<button class="photo-preview event-graphic-open" type="button" data-view-photo aria-haspopup="dialog" aria-label="View graphic for '+esc(event.title)+'">'+
    '<img class="event-graphic"'+(manage?'':' data-card-artwork')+' src="'+esc(event.graphic)+'" alt="'+esc(event.graphicAlt??'')+'" loading="lazy" decoding="async"></button>':'';
  const details=(event.details?'<p>'+eventText(event.details)+'</p>':'')+graphic;
  const deadline=event.rsvpDeadline;
  const rsvpClosed=deadline!=null&&deadline<=Date.now();
  const deadlineLabel=deadline==null?'':'<p class="muted">'+(rsvpClosed?'RSVPs closed ':'RSVP by ')+
    '<time datetime="'+new Date(deadline).toISOString()+'">'+esc(eventDateFormat.format(deadline))+'</time></p>';
  const paid=event.paymentAmountCents!=null;
  const fee=paid?new Intl.NumberFormat(undefined,{style:'currency',currency:'USD'}).format(event.paymentAmountCents/100):'';
  const paymentLabel=paid?'<p class="muted"><strong>Test registration · '+esc(fee)+'</strong> · '+esc(String(event.paymentRemaining??event.paymentCapacity))+' of '+esc(String(event.paymentCapacity))+' '+(event.paymentCapacity===1?'place':'places')+' available</p>'+(event.paymentRegularCents>event.paymentAmountCents?'<p class="muted">Early-bird registration · regular fee '+esc(new Intl.NumberFormat(undefined,{style:'currency',currency:'USD'}).format(event.paymentRegularCents/100))+'</p>':''):'';
  const rsvpSummary=rsvpClosed&&event.response?'<p class="muted">Your RSVP · '+(event.response==='going'?'Going':'Not going')+'</p>':'';
  const trashed=event.trashedAt!=null;
  const state=trashed?'Trash · '+Math.max(0,Math.ceil((event.trashedAt+30*86400000-Date.now())/86400000))+' days left':archived?'Archived '+eventDateFormat.format(event.archivedAt):!event.published?'Draft':history?'Past':'Upcoming';
  if (manage) return '<article class="panel event-card event-management-card"><header><div>'+
    '<p class="muted">'+esc(when)+'</p><h2>'+esc(event.title)+'</h2></div><span class="inbox-status">'+esc(state)+'</span></header>'+
    '<p class="muted">'+[event.location,event.category,event.audience,event.series_id?'Repeating event':''].filter(Boolean).map(esc).join(' · ')+'</p>'+
    (details?'<details class="event-management-details"><summary>Event details</summary>'+details+'</details>':'')+deadlineLabel+paymentLabel+
    '<p class="event-management-counts">'+event.going+' going · '+event.notGoing+' not going · '+
    '<span data-attendance-count>'+event.checkedIn+' checked in</span></p>'+
    '<div class="event-management-actions" role="group" aria-label="Event actions">'+
    (archived?'<button type="button" class="button outline" data-restore="'+id+'">Restore as draft</button>':
      '<button type="button" class="button outline" data-edit="'+id+'">'+icon('edit')+'Edit</button>')+
    (!archived&&!event.published?'<button type="button" class="button primary" data-publish="'+id+'">Publish</button>':'')+'</div>'+
    (trashed?'':eventManagerActions(event))+
    '<details class="event-management-more"><summary>More actions</summary><div class="event-secondary-actions">'+
    (event.paymentSandbox&&!event.published&&!archived?'<button type="button" class="button text-button" data-payment-settings="'+id+'">Payment settings</button>':'')+
    (paid?'<button type="button" class="button text-button" data-payment-review="'+id+'">Payment status</button>':'')+
    (trashed?'':'<button type="button" class="button text-button" data-duplicate="'+id+'">Duplicate as draft</button>')+
    (!archived&&event.published&&!history?'<button type="button" class="button text-button" data-home-feature="'+id+'" data-featured="'+
      Boolean(event.homeFeatured)+'">'+(event.homeFeatured?'Remove Home feature':'Feature on Home')+'</button>':'')+
    (!archived&&event.published?linkButton('View public event','#events/'+event.id,'text-button'):'')+
    (!archived?'<button type="button" class="button text-button" data-archive="'+id+'">Archive</button>':'')+
    (event.published&&!archived?shareLinkButton('#events/'+event.id,event.title,{label:'Share event link'}):'')+
    (!trashed?'<button type="button" class="button text-button danger" data-trash-event="'+id+'">'+icon('trash')+' Delete event</button>':'<p class="muted">Permanently deleted '+esc(new Date(event.trashedAt+30*86400000).toLocaleString())+'</p>')+
    '</div></details></article>';
  const hideTitle=listView&&event.graphic&&event.hideListTitle;
  return '<article class="panel event-card" data-artwork-card><p class="eyebrow">'+esc(when)+'</p>'+
    '<h2 data-card-title'+(hideTitle?' class="sr-only"':'')+'>'+esc(event.title)+'</h2>'+graphic+
    (event.category||event.audience?'<p class="muted event-classification">'+
      (event.category?'<span>Category <strong>'+esc(event.category)+'</strong></span>':'')+
      (event.audience?'<span>Audience <strong>'+esc(event.audience)+'</strong></span>':'')+'</p>':'')+
    (event.series_id?'<p class="muted">Part of an event series</p>':'')+
    '<p>'+eventText(event.location)+'</p><p>'+eventText(event.details)+'</p>'+deadlineLabel+rsvpSummary+paymentLabel+
    '<div class="type-actions" role="group" aria-label="Event actions">'+
    adminEditLink('events','events/'+event.id,'Edit event')+
    (paid?(event.published&&!archived?'<button class="button '+(event.response==='going'?'outline':'primary')+'" data-rsvp="'+id+'" data-choice="going">'+(event.response==='going'?'Registration confirmed':rsvpClosed||event.paymentRemaining===0?'Check registration status':'Register &amp; pay — '+esc(fee))+'</button>':''):
    event.published&&!history&&!archived&&!rsvpClosed?
      '<button class="button outline" data-rsvp="'+id+'" data-choice="going" aria-pressed="'+(event.response==='going')+'">Going</button>'+
      '<button class="button outline" data-rsvp="'+id+'" data-choice="not_going" aria-pressed="'+(event.response==='not_going')+'">Not going</button>'+
      (event.response?(event.hasRsvpForm&&event.response==='going'?'<button class="button text-button" data-rsvp="'+id+'" data-choice="going">Edit RSVP answers</button>':'')+
        '<button class="button text-button" data-rsvp="'+id+'" data-choice="none">Clear RSVP</button>':''):'')+
    (event.published&&!history&&!archived?'<button class="button text-button" data-ics="'+id+'">Add to calendar</button>':'')+
    (event.published&&!archived?saveEventButton(event)+shareLinkButton('#events/'+event.id,event.title,{label:'Share event link'}):'')+'</div>'+
    (canManageEvents()?eventManagerActions(event,{label:'Event manager tools for '+event.title,
      more:'<a class="button outline" href="#admin/events/'+id+'">'+icon('edit')+'Edit</a>'}):'')+'</article>';
}

function eventPageHeader(title,action) {
  return '<header class="event-page-head">'+heading(title)+action+'</header>';
}

const eventFilters=`<div class="form-grid event-catalog-filters" data-event-filters hidden>
  <label class="field" hidden>Category<select name="category"><option value="">All categories</option></select></label>
  <label class="field" hidden>Audience<select name="audience"><option value="">All audiences</option></select></label>
</div>`;

function bindEventFilters(root,onChange) {
  const fields=root.querySelector('[data-event-filters]');
  if (!fields) return ()=>false;
  const category=fields.querySelector('[name=category]');
  const audience=fields.querySelector('[name=audience]');
  const add=(select,options)=>{
    select.append(...options.map(option=>new Option(option,option)));
    select.closest('label').hidden=!options.length;
  };
  api('events?view=filters').then(({categories,audiences})=>{
    if (!fields.isConnected) return;
    add(category,categories);
    add(audience,audiences);
    fields.hidden=!categories.length&&!audiences.length;
  }).catch(()=>{});
  fields.addEventListener('change',onChange);
  return params=>{
    if (category.value) params.set('category',category.value);
    if (audience.value) params.set('audience',audience.value);
    return Boolean(category.value||audience.value);
  };
}

function publicEvents(root,eventId) {
  const action=eventId?linkButton('Upcoming events','#events','outline','back'):linkButton('Calendar','#events/calendar','outline','calendar');
  root.innerHTML=eventPageHeader('Events',action)+(eventId?'':eventFilters)+`
    <section aria-label="${eventId?'Event details':'Upcoming events'}" data-upcoming-events></section>
    <p role="status" data-events-status>Loading events…</p>
    <button type="button" class="button outline" data-more-events hidden>Load more events</button>`;
  const list=root.querySelector('[data-upcoming-events]');
  bindImageTitleFallback(list);
  bindManagerActions(list,root,id=>events.get(id));
  bindPhotoPreviews(list,root);
  const status=root.querySelector('[data-events-status]');
  const more=root.querySelector('[data-more-events]');
  const events=new Map();
  let page=1,pending;
  const applyFilters=bindEventFilters(root,()=>{
    page=1;
    events.clear();
    list.replaceChildren();
    void load();
  });

  async function load() {
    pending?.abort();
    const request=pending=new AbortController();
    more.disabled=true;
    status.textContent='Loading events…';
    try {
      const params=new URLSearchParams({view:'upcoming',page});
      const filtered=applyFilters(params);
      const data=eventId?{events:[(await api('events/'+encodeURIComponent(eventId),{signal:request.signal})).event],hasMore:false}:
        await api('events?'+params,{signal:request.signal});
      if (!root.isConnected||request.signal.aborted) return;
      const now=Date.now();
      for (const event of data.events) {
        if ((!eventId&&(event.ends??event.starts)<now)||events.has(event.id)) continue;
        events.set(event.id,event);
        list.insertAdjacentHTML('beforeend',eventCard(event,false,(event.ends??event.starts)<now-86400000,!eventId));
      }
      if(eventId&&events.has(eventId))readNotificationsAt('#events/'+eventId);
      page++;
      more.textContent='Load more events';
      more.hidden=!data.hasMore;
      status.textContent=events.size||data.hasMore?'':filtered?'No upcoming events match these filters.':'No upcoming events.';
    } catch(error) {
      if (!root.isConnected||request.signal.aborted) return;
      status.textContent=error.message;
      more.textContent='Retry';
      more.hidden=false;
    } finally {
      if (pending===request) {pending=null;more.disabled=false;}
    }
  }

  list.addEventListener('click',async click=>{
    const button=click.target.closest('button');
    if (!button||button.disabled) return;
    const {ics,rsvp,choice}=button.dataset;
    const event=events.get(ics??rsvp);
    if (!event) return;
    if (ics) return calendarFile(event);
    const card=button.closest('.event-card');
    const controls=card.querySelectorAll('[data-rsvp]');
    const focused=button===document.activeElement;
    for (const control of controls) control.disabled=true;
    try {
      const changed=await updateEventRsvp(root,event,choice);
      if (!card.isConnected) return;
      if (!changed) {
        for (const control of controls) control.disabled=false;
        if (focused&&document.activeElement===document.body) button.focus();
        return;
      }
      const template=document.createElement('template');
      template.innerHTML=eventCard(event,false,false,!eventId);
      const replacement=template.content.firstElementChild;
      const restoreFocus=focused&&(document.activeElement===document.body||card.contains(document.activeElement));
      card.replaceWith(replacement);
      if (restoreFocus) {
        (replacement.querySelector('[data-choice="'+choice+'"]')??replacement.querySelector('[data-rsvp]')??replacement.querySelector('button'))?.focus();
      }
    } catch(error) {
      if (!card.isConnected) return;
      for (const control of controls) control.disabled=false;
      notice(error.message);
    }
  });
  more.addEventListener('click',load);
  root.addEventListener('panelhide',()=>pending?.abort(),{once:true});
  return load();
}

function bindEditor(form,load,close) {
  const fields=form.elements;
  const submit=form.querySelector('[type=submit]');
  const cancel=form.querySelector('[data-cancel]');
  const clearDeadline=form.querySelector('[data-clear-rsvp-deadline]');
  const repeat=bindEventRepeat(form);
  const occurrenceNote=form.querySelector('[data-occurrence-note]');
  const draft=form.querySelector('[data-draft]');
  const currentGraphic=form.querySelector('[data-current-graphic]');
  const removeGraphic=form.querySelector('[data-remove-graphic]');
  const questions=bindQuestionEditor(form);
  const changes=protectInput(form);
  const localTime=value=>new Date(value-new Date(value).getTimezoneOffset()*60000).toISOString().slice(0,16);
  let editing;
  const savedDraft=bindAdminDraft(form,'event',['title','starts','ends','rsvpDeadline','location','details','category','audience','graphicAlt','hideListTitle','draft'],{active:()=>!editing,onRestore:()=>updateButton()});
  addEditorPreview(form,{title:'Event preview',fields:[['title','Title'],['starts','Start'],['ends','End'],['location','Location'],['category','Category'],['audience','Audience'],['details','Details'],['rsvpDeadline','RSVP deadline'],['draft','Save as draft']]});
  decorateAdminEditor(form,changes);
  function updateButton() {
    submit.textContent=editing?'Save changes':fields.draft.checked?'Save draft':'Publish event';
  }
  function select(event) {
    if (submit.disabled) return;
    editing=event;
    form.reset();
    questions.set(editing?.rsvpQuestions);
    form.querySelector('h2').textContent=editing?'Edit event':'Create an event';
    draft.hidden=Boolean(editing);
    occurrenceNote.hidden=!editing?.series_id;
    cancel.title=editing?'Cancel edit':'Cancel';
    cancel.setAttribute('aria-label',cancel.title);
    cancel.hidden=false;
    currentGraphic.hidden=removeGraphic.hidden=!editing?.graphic;
    currentGraphic.removeAttribute('src');
    form.querySelector('[role=status]').textContent='';
    if (editing) {
      fields.starts.value=localTime(editing.starts);
      fields.ends.value=editing.ends==null?'':localTime(editing.ends);
      fields.rsvpDeadline.value=editing.rsvpDeadline==null?'':localTime(editing.rsvpDeadline);
      fields.title.value=editing.title;
      fields.category.value=editing.category??'';
      fields.audience.value=editing.audience??'';
      fields.location.value=editing.location;
      fields.details.value=editing.details;
      fields.graphicAlt.value=editing.graphicAlt??'';
      fields.hideListTitle.checked=Boolean(editing.hideListTitle);
      if (editing.graphic) {
        currentGraphic.src=editing.graphic;
        currentGraphic.alt=fields.graphicAlt.value;
      }
    }
    repeat.reset(Boolean(editing));
    clearDeadline.hidden=!fields.rsvpDeadline.value;
    updateButton();
    changes.saved();
    savedDraft.reset();
    fields.title.focus();
  }
  cancel.addEventListener('click',async()=>{
    if (!submit.disabled&&await changes.discard()) {
      if(!editing)savedDraft.clear();
      select();
      close();
    }
  });
  fields.draft.addEventListener('change',updateButton);
  form.addEventListener('input',event=>{
    if (event.target===fields.rsvpDeadline&&event.target.value) clearDeadline.hidden=false;
  });
  clearDeadline.addEventListener('click',()=>{
    if (submit.disabled) return;
    const input=fields.rsvpDeadline;
    // WebKit can keep an optional date-time invalid after its value is cleared.
    input.value='';
    const emptyInput=input.cloneNode();
    input.replaceWith(emptyInput);
    clearDeadline.hidden=true;
    emptyInput.focus();
  });
  fields.graphic.addEventListener('change',()=>{if(fields.graphic.files.length)fields.removeGraphic.checked=false;});
  fields.removeGraphic.addEventListener('change',()=>{if(fields.removeGraphic.checked)fields.graphic.value='';});
  bindForm(form,async data=>{
    const first=new Date(data.get('starts'));
    const end=data.get('ends')?new Date(data.get('ends')):null;
    const deadline=data.get('rsvpDeadline');
    const body={title:data.get('title'),location:data.get('location'),details:data.get('details'),category:data.get('category'),
      audience:data.get('audience'),starts:first.getTime(),
      ends:end?.getTime()??null,rsvpQuestions:questions.read(),graphicAlt:data.get('graphicAlt'),hideListTitle:data.has('hideListTitle')};
    const file=data.get('graphic');
    if (file.size) {body.graphic=await thumbnailData(file,1600);await retainManagementOriginal(file,'event',body.title);}
    else if (data.has('removeGraphic')) body.graphic=null;
    let allPast=false;
    if (editing) {
      if (data.get('starts')===localTime(editing.starts)) body.starts=editing.starts;
      if (editing.ends!=null&&data.get('ends')===localTime(editing.ends)) body.ends=editing.ends;
      if (deadline!==(editing.rsvpDeadline==null?'':localTime(editing.rsvpDeadline))) {
        body.rsvpDeadline=deadline?new Date(deadline).getTime():null;
        if (Number.isNaN(body.rsvpDeadline)) throw new Error('Choose a valid RSVP deadline.');
      }
      body.revision=editing.revision;
      try{
        await api('events/'+editing.id,jsonRequest('PUT',body));
      }catch(error){
        if(!error.current)throw error;
        const labels={title:'title',starts:'start',ends:'end',location:'location',details:'details',category:'category',
          audience:'audience',rsvpQuestions:'RSVP questions',rsvpDeadline:'RSVP deadline',graphic:'graphic',
          graphicAlt:'graphic description',hideListTitle:'list title',published:'publication status'};
        const changed=Object.keys(labels).filter(key=>JSON.stringify(editing[key])!==JSON.stringify(error.current[key]));
        const latest=error.current;
        const normalized=(key,value)=>['graphicAlt','category','audience'].includes(key)?value??'':value;
        const same=(key,a,b)=>JSON.stringify(normalized(key,a))===JSON.stringify(normalized(key,b));
        const overlaps=[];
        for(const key of changed){
          if(!Object.hasOwn(body,key))continue;
          if(same(key,body[key],editing[key]))body[key]=normalized(key,latest[key]);
          else if(!same(key,body[key],latest[key]))overlaps.push(labels[key]);
        }
        const summary='Another manager changed '+(changed.map(key=>labels[key]).join(', ')||'this event')+'. ';
        const question=overlaps.length?'Use your edits for '+overlaps.join(', ')+' and keep their other changes?':
          'Save your edits together with their changes?';
        if(!await confirmAction(summary+question,{label:'Save reviewed edits'}))throw new Error('Your edits remain in this form.');
        body.revision=latest.revision;
        await api('events/'+editing.id,jsonRequest('PUT',body));
      }
    } else {
      const {dates,endDates,rsvpDeadlines}=repeat.schedule(data);
      const published=!data.has('draft');
      await api('events',jsonRequest('POST',{...body,schedule:'explicit',dates,endDates,rsvpDeadline:rsvpDeadlines?.[0],rsvpDeadlines,published}));
      allPast=published&&(endDates??dates).at(-1)<Date.now();
    }
    if(!editing)savedDraft.clear();
    changes.saved();
    await load(allPast);
  },{lockFields:true});
  return {select,changes};
}

const monthLabel=new Intl.DateTimeFormat(undefined,{month:'long'});
const dayLabel=new Intl.DateTimeFormat(undefined,{dateStyle:'full'});
const weekdays=['Su','Mo','Tu','We','Th','Fr','Sa'];
const academicYear=date=>date.getFullYear()-(date.getMonth()<7?1:0);

function calendarMonth(year,month,eventsByDay,today){
  const first=new Date(year,month,1);
  const blanks='<span aria-hidden="true"></span>'.repeat(first.getDay());
  const days=new Date(year,month+1,0).getDate();
  const dates=Array.from({length:days},(_,index)=>{
    const date=new Date(year,month,index+1);
    const key=localDateKey(date),count=eventsByDay.get(key)?.length??0;
    const current=key===today?' aria-current="date"':'';
    if(!count)return '<span class="event-calendar-date"'+current+(current?' tabindex="-1"':'')+'>'+(index+1)+'</span>';
    const label=dayLabel.format(date)+', '+count+(count===1?' event':' events');
    return '<button type="button" class="event-calendar-date" data-event-day="'+key+'" aria-label="'+esc(label)+'"'+current+'>'+(index+1)+'</button>';
  }).join('');
  return '<section class="panel event-calendar-month"><h2>'+esc(monthLabel.format(first))+'</h2>'+
    '<div class="event-calendar-days">'+weekdays.map(day=>'<span class="event-calendar-weekday" aria-hidden="true">'+day+'</span>').join('')+blanks+dates+'</div></section>';
}

function eventsCalendar(root){
  root.innerHTML=eventPageHeader('Yearly calendar',linkButton('Upcoming events','#events','outline','back'))+`<div class="event-calendar-toolbar">
    <button class="button outline" type="button" data-year-step="-1" aria-label="Previous year">${icon('back')}</button>
    <strong data-event-year aria-live="polite"></strong>
    <button class="button outline" type="button" data-year-step="1" aria-label="Next year">${icon('next')}</button>
    <button class="button outline" type="button" data-calendar-today>Today</button>
  </div>`+eventFilters+`
  <p class="muted" data-event-calendar-status role="status"></p>
  <div class="event-calendar-grid"></div>
  <dialog class="event-calendar-dialog" aria-labelledby="event-calendar-day">
    <form method="dialog" class="dialog-head">
      <h2 id="event-calendar-day"></h2>
      <button class="icon-button" aria-label="Close events">${icon('x')}</button>
    </form>
    <p class="muted event-calendar-feedback" data-calendar-feedback role="status"></p>
    <div class="dialog-content" data-calendar-events></div>
  </dialog>`;
  const grid=root.querySelector('.event-calendar-grid'),status=root.querySelector('[data-event-calendar-status]');
  const yearLabel=root.querySelector('[data-event-year]'),dialog=root.querySelector('dialog');
  const details=dialog.querySelector('[data-calendar-events]');
  bindImageTitleFallback(details);
  bindPhotoPreviews(details,root);
  bindManagerActions(details,root,id=>eventsByDay.get(selectedDay)?.find(event=>event.id===id));
  const feedback=dialog.querySelector('[data-calendar-feedback]');
  const previous=root.querySelector('[data-year-step="-1"]'),next=root.querySelector('[data-year-step="1"]');
  let year=academicYear(new Date()),request,loading,eventsByDay=new Map(),selectedDay;
  const pendingRsvps=new Set();
  const applyFilters=bindEventFilters(root,()=>{void loadYear();});
  function renderYear(){
    const today=localDateKey();
    grid.innerHTML=Array.from({length:12},(_,month)=>calendarMonth(year,month+7,eventsByDay,today)).join('');
  }
  async function load(){
    request?.abort();
    request=new AbortController();
    const {signal}=request;
    yearLabel.textContent=year+'–'+(year+1);
    previous.disabled=year<=1900;
    next.disabled=year>=9998;
    eventsByDay=new Map();
    renderYear();
    status.textContent='Loading events…';
    const from=new Date(year,7,1).getTime(),until=new Date(year+1,7,1).getTime();
    const params=new URLSearchParams({view:'published',from,until});
    const filtered=applyFilters(params);
    const dates=new Map();
    try{
      for(let page=1,hasMore=true;hasMore;page++){
        params.set('page',page);
        const data=await api('events?'+params,{signal});
        if(signal.aborted||!root.isConnected)return;
        for(const event of data.events){
          const day=new Date(Math.max(event.starts,from));
          day.setHours(0,0,0,0);
          const end=Math.min(event.ends??event.starts+1,until);
          for (;day.getTime()<end;day.setDate(day.getDate()+1)) {
            const key=localDateKey(day);
            if(!dates.has(key))dates.set(key,[]);
            dates.get(key).push(event);
          }
        }
        hasMore=data.hasMore;
      }
      eventsByDay=dates;
      status.textContent=dates.size?'Select a highlighted date to see its events.':
        filtered?'No events match these filters this year.':'No events scheduled for this year.';
      renderYear();
    }catch(error){
      if(!signal.aborted&&root.isConnected)status.textContent=error.message;
    }
  }
  function renderDay(){
    const cutoff=Date.now()-86400000;
    details.innerHTML=eventsByDay.get(selectedDay).map(event=>eventCard(event,false,(event.ends??event.starts)<cutoff)).join('');
    for(const button of details.querySelectorAll('[data-rsvp]'))button.disabled=pendingRsvps.has(button.dataset.rsvp);
  }
  function loadYear() {return loading=load();}
  function changeYear(step){year+=step;void loadYear();}
  previous.onclick=()=>changeYear(-1);
  next.onclick=()=>changeYear(1);
  root.querySelector('[data-calendar-today]').onclick=async()=>{
    const current=academicYear(new Date());
    if (year!==current) {
      year=current;
      void loadYear();
    }
    await loading;
    if (year!==current||!root.isConnected) return;
    const today=grid.querySelector('[aria-current="date"]');
    today?.scrollIntoView({block:'center'});
    today?.focus({preventScroll:true});
  };
  grid.onclick=event=>{
    const button=event.target.closest('[data-event-day]');
    if(!button)return;
    selectedDay=button.dataset.eventDay;
    feedback.textContent='';
    dialog.querySelector('h2').textContent=dayLabel.format(new Date(selectedDay+'T00:00:00'));
    renderDay();
    showDialog(dialog);
  };
  details.onclick=async click=>{
    const button=click.target.closest('button');
    if(!button||button.disabled)return;
    const {ics,rsvp,choice}=button.dataset;
    if(!ics&&!rsvp)return;
    const day=selectedDay,event=eventsByDay.get(day).find(item=>item.id===(ics??rsvp));
    if(ics){calendarFile(event);return;}
    pendingRsvps.add(rsvp);
    feedback.textContent='';
    const controls=button.closest('.event-card').querySelectorAll('[data-rsvp]');
    for(const control of controls)control.disabled=true;
    try{
      await updateEventRsvp(root,event,choice);
    }catch(error){
      if(dialog.open&&selectedDay===day)feedback.textContent=error.message;
      else notice(error.message);
    }finally{
      pendingRsvps.delete(rsvp);
      if(dialog.open&&selectedDay===day){
        renderDay();
        const action=details.querySelector('[data-rsvp="'+rsvp+'"][data-choice="'+choice+'"]')??
          details.querySelector('[data-rsvp="'+rsvp+'"]');
        action?.focus();
      }
    }
  };
  root.addEventListener('panelhide',()=>{request?.abort();if(dialog.open)dialog.close();},{once:true});
  return loadYear();
}

export function eventsView(root,{management=false,calendar=false,eventId,panel=root}={}) {
  if(!management)return calendar?eventsCalendar(root):publicEvents(root,eventId);
  const views={active:'Upcoming & drafts',history:'Past events',archived:'Archived events',trash:'Trash'};
  root.innerHTML='<header class="event-admin-heading"><h2>Events</h2>'+
    '<div class="event-admin-toolbar"><a class="button outline" href="#events/stats" data-event-tool data-all-stats hidden>Event statistics</a>'+
    '<button type="button" class="button primary" data-create-event hidden>'+icon('plus')+'Create event</button></div></header>'+
    '<div class="event-admin-lists" data-event-lists role="group" aria-label="Event lists">'+Object.entries(views).map(([key,label])=>
      '<button type="button" class="button outline" data-event-view="'+key+'">'+label+'</button>').join('')+'</div>'+
    '<form class="event-admin-search" data-event-search><label class="field">'+
    '<input type="search" name="query" aria-label="Find events" placeholder="Find events" maxlength="150"></label>'+iconButton('search','Search events',{type:'submit'})+'</form>'+
    '<dialog data-event-editor class="admin-event-editor" aria-label="Event editor" hidden></dialog><div data-events>Loading…</div>';
  const target=root.querySelector('[data-events]');
  bindPhotoPreviews(target,panel);
  const editorArea=root.querySelector('[data-event-editor]');
  const create=root.querySelector('[data-create-event]');
  const stats=root.querySelector('[data-all-stats]');
  let listed=[],toolOpened=false;
  bindManagerActions(target,root,id=>listed.find(event=>event.id===id));
  // Counts change while a roll call is open; refresh the retained list on return.
  root.addEventListener('click',click=>{if(click.target.closest('a[data-event-tool]'))toolOpened=true;});
  panel.addEventListener('panelshow',()=>{
    if(!toolOpened||!root.isConnected||editorArea.open||request||duplicating)return;
    toolOpened=false;
    void load();
  });
  const lists=root.querySelector('[data-event-lists]');
  const searchForm=root.querySelector('[data-event-search]');
  const search=searchForm.elements.query;
  let view=Object.hasOwn(views,get('admin-event-list','active'))?get('admin-event-list','active'):'active',page=1,term='',request,editor,duplicating=false;
  if(eventId)view='active';
  const canLeave=()=>editor?.changes.discard()??true;
  let editorOpener,editingId;
  function openEditor(event,opener) {
    editorOpener=opener;
    editingId=event?.id;
    editorArea.hidden=false;
    showDialog(editorArea);
    editor.select(event);
  }
  create.onclick=async()=>{if (editor&&!request&&!duplicating&&await canLeave()) openEditor(undefined,create);};
  let searchTimer;
  addFieldClear(search);
  search.addEventListener('input',()=>{
    clearTimeout(searchTimer);
    searchTimer=setTimeout(()=>{
      if(root.isConnected&&!panel.hidden&&!editorArea.open)void searchEvents({restoreFocus:false});
    },220);
  });
  async function searchEvents({restoreFocus=true}={}){
    clearTimeout(searchTimer);
    const next=search.value.trim();
    if (duplicating||next===term||!await canLeave()) return;
    term=next;
    page=1;
    await load();
    if(restoreFocus)search.focus();
  }
  searchForm.onsubmit=event=>{event.preventDefault();void searchEvents();};
  bindSearchEnter(search,()=>search.value.trim()===term&&!request?target.querySelector('[data-edit]'):null,()=>searchEvents({restoreFocus:false}));
  lists.onclick=async event=>{
    const next=event.target.closest('[data-event-view]')?.dataset.eventView;
    if (duplicating||!next||next===view||!await canLeave()) return;
    view=next;put('admin-event-list',next);
    page=1;
    await load();
  };
  async function load(editId) {
    request?.abort();
    const pending=request=new AbortController();
    create.hidden=['archived','trash'].includes(view)||!editor;
    for (const button of lists.querySelectorAll('button')) {
      const active=button.dataset.eventView===view;
      button.setAttribute('aria-pressed',String(active));
      button.classList.toggle('primary',active);
      button.classList.toggle('outline',!active);
    }
    try {
      const query=new URLSearchParams({page});
      if (view!=='active') query.set('view',view);
      if (term) query.set('q',term);
      const {events,canManage:allowed,hasMore}=await api('events?'+query,{signal:pending.signal});
      if (pending.signal.aborted||!target.isConnected) return;
      stats.hidden=!allowed;
      if (!allowed) {target.textContent='Event management access required.';return;}
      let selected;
      if(editId){
        selected=events.find(event=>event.id===editId)??(await api('events/'+encodeURIComponent(editId)+'/edit',{signal:pending.signal})).event;
        if(pending.signal.aborted||!target.isConnected)return;
      }
      if (!events.length&&page>1) {page--;return await load();}
      listed=events;
      const paging=page>1||hasMore?'<div class="form-actions">'+
        (page>1?'<button class="button outline" data-page-step="-1">Previous events</button>':'')+
        (hasMore?'<button class="button outline" data-page-step="1">Next events</button>':'')+'</div>':'';
      target.innerHTML=(events.length?events.map(event=>eventCard(event,true,view!=='active')).join(''):
        '<p class="empty">'+(term?'No events match your search.':view==='history'?'No past events.':view==='archived'?'No archived events.':view==='trash'?'No events in Trash.':'No upcoming events.')+'</p>')+
        paging;
      editingId=undefined;
      if(editorArea.open)editorArea.close();
      editorArea.hidden=true;
      editorArea.innerHTML=['archived','trash'].includes(view)?'':eventForm();
      const form=editorArea.querySelector('[data-event-form]');
      editor=form?bindEditor(form,async allPast=>{
        if (allPast) {
          view='history';
          term=search.value='';
          search.dispatchEvent(new Event('input',{bubbles:true}));
          page=1;
        }
        await load();
        if (!create.hidden) create.focus({preventScroll:true});
      },()=>{
        if(editorArea.open)editorArea.close();
        editorArea.hidden=true;
        if (editorOpener?.isConnected) editorOpener.focus({preventScroll:true});
      }):null;
      create.hidden=!editor;
      if(selected)openEditor(selected,create);
      target.onclick=async click=>{
        const button=click.target.closest('button');
        if (!button||button.disabled||request||duplicating) return;
        const {edit,publish,archive,restore,pageStep,homeFeature,featured,duplicate,paymentSettings,paymentReview,trashEvent}=button.dataset;
        if (pageStep) {
          if (!await canLeave()) return;
          page+=Number(pageStep);
          await load();
          return;
        }
        if (edit) {
          if (await canLeave()) openEditor(events.find(event=>event.id===edit),button);
          return;
        }
        if (duplicate) {
          duplicating=true;
          try {
            if (!await canLeave()) return;
            button.disabled=true;
            const {id}=await api('events/'+duplicate+'/duplicate',{method:'POST'});
            if(!target.isConnected)return;
            view='active';
            term=search.value='';
            search.dispatchEvent(new Event('input',{bubbles:true}));
            page=1;
            notice('Event duplicated as a draft. Edit its details before publishing.');
            await load(id);
          } catch(error) {notice(error.message);}
          finally {duplicating=false;button.disabled=false;}
          return;
        }
        if(paymentSettings){if(await canLeave())return openPaymentSettings(root,events.find(e=>e.id===paymentSettings),()=>load());return;}
        if(paymentReview)return openPaymentReview(root,events.find(e=>e.id===paymentReview));
        if (!publish&&!archive&&!restore&&!homeFeature&&!trashEvent) return;
        if (trashEvent&&!await confirmAction('Delete this event? It will be moved to Trash for 30 days. After that, the event, RSVPs and attendance will be permanently deleted. Events with payment history must be archived instead.',{label:'Move to Trash',danger:true})) return;
        if (archive&&!await confirmAction('Archive this event? It will leave the public calendar, and its RSVPs and attendance will be kept.',{label:'Archive event'})) return;
        if (!await canLeave()) return;
        button.disabled=true;
        try {
          if (publish) await api('events/'+publish+'/publish',{method:'POST'});
          if (homeFeature) {
            const remove=featured==='true';
            await api('events/'+homeFeature+'/home-feature',{method:remove?'DELETE':'PUT'});
            notice(remove?'Event removed from the Home feature.':'Event featured on Home.');
          }
          if (archive) {
            await api('events/'+archive,{method:'DELETE'});
            notice('Event archived.');
          }
          if (trashEvent) {
            await api('events/'+trashEvent+'/trash',{method:'DELETE'});
            notice('Event moved to Trash.');
          }
          if (restore) {
            await api('events/'+restore+'/restore',{method:'POST'});
            notice('Event restored as a draft.');
          }
          await load();
          if (homeFeature) target.querySelector('[data-home-feature="'+CSS.escape(homeFeature)+'"]')?.focus({preventScroll:true});
        } catch(error) {notice(error.message);button.disabled=false;}
      };
    } catch(error) {
      if (pending.signal.aborted||!target.isConnected) return;
      editor=null;
      if(editorArea.open)editorArea.close();
      editorArea.hidden=true;
      create.hidden=true;
      target.innerHTML='<p role="status">'+esc(error.message)+'</p><button class="button outline" type="button" data-retry-events>Retry</button>';
      target.querySelector('[data-retry-events]').onclick=()=>load(editId);
    } finally {if(request===pending)request=null;}
  }
  editorArea.addEventListener('cancel',event=>{event.preventDefault();editorArea.querySelector('[data-cancel]')?.click();});
  panel.addEventListener('panelhide',()=>{if(editorArea.open){editorArea.close();editorArea.hidden=true;}});
  void load(eventId);
  return async id=>{
    if(editorArea.querySelector('[type=submit]:disabled'))return;
    if(editingId===id&&!editorArea.hidden){
      editorArea.querySelector('[name=title]').focus();
      return;
    }
    if(!await canLeave())return;
    view='active';
    term=search.value='';
    page=1;
    await load(id);
  };
}
