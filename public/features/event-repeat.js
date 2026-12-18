import {confirmAction,icon,localDateKey,iconButton} from '../ui.js';

const maxOccurrences=52;
const dayMs=86400000;
const modes=['none','daily','weekdays','weekly','biweekly','monthly','custom'];
const weekday=date=>date.getDay()>0&&date.getDay()<6;
const localClock=(date,clock)=>new Date(date.getFullYear(),date.getMonth(),date.getDate(),
  clock.getHours(),clock.getMinutes(),clock.getSeconds(),clock.getMilliseconds());
const plusDays=(date,days)=>new Date(date.getFullYear(),date.getMonth(),date.getDate()+days,12);
const utcDay=date=>Date.UTC(date.getFullYear(),date.getMonth(),date.getDate());

function dateKey(value) {
  if (typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date=new Date(value+'T12:00:00');
  return Number.isFinite(date.getTime())&&localDateKey(date)===value?date:null;
}

export function eventOccurrences({starts,ends,rsvpDeadline,repeat='none',count,until,customDates=[]}) {
  const first=new Date(starts);
  const end=ends?new Date(ends):null;
  const deadline=rsvpDeadline?new Date(rsvpDeadline):null;
  if (!starts||!Number.isFinite(first.getTime())) throw new Error('Choose a start date and time.');
  if (end&&(!Number.isFinite(end.getTime())||end<=first)) throw new Error('Choose an end date and time after the start.');
  if (deadline&&!Number.isFinite(deadline.getTime())) throw new Error('Choose a valid RSVP deadline.');
  if (!modes.includes(repeat)) throw new Error('Choose a repeat option.');
  if (repeat==='weekdays'&&!weekday(first)) throw new Error('Choose a Monday through Friday start for a weekday event.');
  let dates=[first];
  if (repeat==='custom') {
    if (!customDates.length||customDates.length>=maxOccurrences) throw new Error('Add up to 51 additional dates.');
    const firstDay=localDateKey(first);
    if (new Set(customDates).size!==customDates.length) throw new Error('Choose a different day for each repeat date.');
    for (const value of [...customDates].sort()) {
      const day=dateKey(value);
      if (!day||value<=firstDay) throw new Error('Each repeat date must be after the first event date.');
      dates.push(localClock(day,first));
    }
  } else if (repeat!=='none') {
    const lastDay=until?dateKey(until):null;
    const total=until?maxOccurrences+1:Number(count);
    if (until&&!lastDay) throw new Error('Choose a valid last repeat date.');
    if (!until&&(!Number.isInteger(total)||total<2||total>maxOccurrences)) throw new Error('Choose 2 to 52 occurrences.');
    for (let i=1;i<total;i++) {
      let date;
      if (repeat==='monthly') {
        const month=first.getMonth()+i,year=first.getFullYear();
        const last=new Date(year,month+1,0,12).getDate();
        date=new Date(year,month,Math.min(first.getDate(),last),12);
      } else {
        const offset=repeat==='weekly'?7*i:repeat==='biweekly'?14*i:
          repeat==='weekdays'?i+2*Math.floor((first.getDay()-1+i)/5):i;
        date=plusDays(first,offset);
      }
      if (lastDay&&date>lastDay) break;
      dates.push(localClock(date,first));
    }
    if (dates.length<2) throw new Error('Choose a last date that includes at least one repeat.');
    if (dates.length>maxOccurrences) throw new Error('Shorten the schedule to 52 occurrences or fewer.');
  }
  function repeatTime(time) {
    const days=(utcDay(time)-utcDay(first))/dayMs;
    return dates.map((date,i)=>i===0?time:localClock(plusDays(date,days),time)).map(Number);
  }
  const endDates=end?repeatTime(end):null;
  if (endDates?.some((value,i)=>value<=dates[i])) throw new Error('A repeat ends before it starts. Adjust the event time or choose custom dates.');
  return {dates:dates.map(Number),endDates:endDates??undefined,...(deadline?{rsvpDeadlines:repeatTime(deadline)}:{})};
}

export function eventRepeatFields() {
  return `<fieldset class="stack event-repeat" data-repeat>
    <legend>Repeat</legend>
    <div class="form-grid">
      <label class="field">Repeats<select name="repeatMode">
        <option value="none">Does not repeat</option><option value="daily">Daily</option>
        <option value="weekdays">Weekdays (Monday to Friday)</option><option value="weekly">Weekly</option>
        <option value="biweekly">Every two weeks</option><option value="monthly">Monthly</option>
        <option value="custom">Custom dates</option>
      </select></label>
      <label class="field" data-repeat-end hidden>Ends<select name="repeatEnd" disabled>
        <option value="count">After a number of occurrences</option><option value="date">On a date</option>
      </select></label>
      <label class="field" data-repeat-count hidden>Occurrences (including first)
        <input name="repeatCount" type="number" min="2" max="${maxOccurrences}" value="2" required disabled></label>
      <label class="field" data-repeat-until hidden>Last repeat date<input name="repeatUntil" type="date" required disabled></label>
    </div>
    <fieldset class="stack" data-repeat-custom hidden disabled>
      <legend>Additional dates</legend>
      <div class="stack" data-repeat-dates></div>
      <div><button type="button" class="button outline" data-add-repeat>${icon('plus')}Add date</button></div>
    </fieldset>
    <p class="muted event-repeat-preview" data-repeat-preview aria-live="polite" hidden></p>
  </fieldset>`;
}

export function bindEventRepeat(form) {
  const {starts,ends,repeatMode,repeatEnd,repeatCount,repeatUntil}=form.elements;
  const section=form.querySelector('[data-repeat]');
  const custom=section.querySelector('[data-repeat-custom]');
  const list=custom.querySelector('[data-repeat-dates]');
  const add=custom.querySelector('[data-add-repeat]');
  const preview=section.querySelector('[data-repeat-preview]');
  const formatter=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});
  const submitting=()=>form.querySelector('[type=submit]').disabled;
  function schedule(data) {
    const mode=data.get('repeatMode');
    if (mode!=='none'&&data.get('repeatEnd')==='date'&&!data.get('repeatUntil')) throw new Error('Choose a last repeat date.');
    return eventOccurrences({
      starts:data.get('starts'),ends:data.get('ends'),rsvpDeadline:data.get('rsvpDeadline'),repeat:mode,count:data.get('repeatCount'),
      until:data.get('repeatEnd')==='date'?data.get('repeatUntil'):null,customDates:data.getAll('repeatDate')
    });
  }
  function addDate() {
    list.insertAdjacentHTML('beforeend','<div class="event-repeat-date"><label class="field">Additional date<input type="date" name="repeatDate" required></label>'+
      iconButton('trash','Remove date',{danger:true,attributes:'data-remove-repeat'})+'</div>');
  }
  function refresh() {
    const recurring=repeatMode.value!=='none',manual=repeatMode.value==='custom';
    const regular=recurring&&!manual;
    repeatEnd.disabled=repeatEnd.closest('label').hidden=!regular;
    repeatCount.disabled=repeatCount.closest('label').hidden=!regular||repeatEnd.value!=='count';
    repeatUntil.disabled=repeatUntil.closest('label').hidden=!regular||repeatEnd.value!=='date';
    custom.disabled=custom.hidden=!manual;
    if (manual&&!list.children.length) addDate();
    add.disabled=list.children.length>=maxOccurrences-1;
    for (const button of list.querySelectorAll('[data-remove-repeat]')) button.disabled=list.children.length<2;
    for (const input of list.querySelectorAll('input')) input.min=starts.value?localDateKey(plusDays(new Date(starts.value),1)):'';
    repeatUntil.min=starts.value?starts.value.slice(0,10):'';
    preview.hidden=!recurring;
    if (!recurring) return;
    try {
      const {dates}=schedule(new FormData(form));
      const last=dates.at(-1);
      const shorterMonths=repeatMode.value==='monthly'&&new Date(dates[0]).getDate()>28;
      preview.textContent=dates.length+' occurrences from '+formatter.format(dates[0])+' through '+formatter.format(last)+'.'+
        (shorterMonths?' Shorter months use their last day.':'');
    } catch(error) {preview.textContent=error.message;}
  }
  add.onclick=()=>{
    if (submitting()||add.disabled) return;
    addDate();
    refresh();
    list.lastElementChild.querySelector('input').focus();
  };
  list.addEventListener('click',async event=>{
    const button=event.target.closest('[data-remove-repeat]');
    if (!button||button.disabled||submitting()) return;
    const row=button.closest('.event-repeat-date');
    if (row.querySelector('input').value&&!await confirmAction('Remove this repeat date?',{label:'Remove date',danger:true})) return;
    if (!row.isConnected) return;
    row.remove();
    refresh();
    add.focus();
  });
  for (const type of ['input','change']) {
    section.addEventListener(type,refresh);
    starts.addEventListener(type,refresh);
    ends.addEventListener(type,refresh);
  }
  refresh();
  return {schedule,reset(editing){
    section.disabled=section.hidden=editing;
    list.replaceChildren();
    refresh();
  }};
}
