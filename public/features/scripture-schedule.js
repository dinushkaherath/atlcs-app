import {parseBibleReference} from '../bible-references.js';
import {api} from '../api.js';
import {contentRows,contentValue,saveContent,saveContentEntries,syncContent} from '../account-content.js';
import {isScriptureDate,resolveScripture,scriptureAssets,scriptureDateOffset,scriptureReferenceLimit,scriptureScheduleLimit,scriptureVersesPerDayLimit,splitScriptureRange} from '../scripture-schedule.js';
import {showDialog,confirmAction,esc,iconButton,localDateKey} from '../ui.js';
import {fetchJSON} from './data.js';
import {jsonRequest,protectDialog,protectInput} from './forms.js';

const sharedPath='home-scripture';
const adminPath='admin/'+sharedPath;
const dateFormat=new Intl.DateTimeFormat(undefined,{dateStyle:'full',timeZone:'UTC'});
const monthFormat=new Intl.DateTimeFormat(undefined,{month:'long',year:'numeric',timeZone:'UTC'});
const weekdayFormat=new Intl.DateTimeFormat(undefined,{weekday:'short',timeZone:'UTC'});
const weekdays=Array.from({length:7},(_,i)=>esc(weekdayFormat.format(new Date(Date.UTC(2026,10,i+1)))));
const utcDate=date=>new Date(date+'T00:00:00Z');
const dateLabel=date=>dateFormat.format(utcDate(date));
const assets=scriptureAssets(key=>fetchJSON('assets/rcv/'+key+'.json'));
const passage=reference=>resolveScripture(reference,assets);
const rotation=['John 1:4','Philippians 2:15','John 15:5','Romans 8:6','Psalms 119:105','Matthew 5:16'];
function rotationReference(date){
  const day=utcDate(date).getTime()/86400000;
  return rotation[(day%rotation.length+rotation.length)%rotation.length];
}

async function monthEntries(month,{admin=false,...init}={}){
  const {entries}=await api((admin?adminPath:sharedPath)+'?month='+month,init);
  return new Map(entries.map(entry=>[entry.date,entry]));
}

export async function loadTodayScripture(init){
  const date=localDateKey();
  const personal=contentValue('scripture','enabled')&&contentValue('scripture',date);
  const shared=monthEntries(date.slice(0,7),init).then(entries=>entries.get(date))
    .catch(()=>api(sharedPath+'?date='+date,init).then(data=>data.scripture).catch(()=>null));
  if(personal){
    const resolved=await passage(personal).catch(()=>null);
    if(resolved)return resolved;
  }
  return await shared??passage(rotationReference(date));
}

export function scriptureFigures({text,reference,custom},links=[]){
  const references=reference.split(/;\s*/);
  let offset=0;
  const paragraphs=custom?custom.map(override=>{
    const separator=text.indexOf('\n\n',offset);
    const paragraph=override||text.slice(offset,separator<0?text.length:separator);
    offset+=paragraph.length+2;
    return paragraph;
  }):text.split('\n\n');
  // Older entries may contain paragraph breaks within a single passage.
  const paired=references.length===paragraphs.length;
  return (paired?paragraphs:[text]).map((paragraph,index)=>{
    const label=paired?references[index]:reference;
    const link=paired?links[index]:null;
    const body=link?`<a href="${esc(link.href)}" title="Read ${esc(label)} in context">${esc(paragraph)}</a>`:esc(paragraph);
    return `<figure class="scripture-pair"><blockquote>${body}</blockquote><figcaption>${esc(label)}</figcaption></figure>`;
  }).join('');
}

export async function scriptureChapterLinks(reference){
  const books=await assets('books');
  return reference.split(';').map(part=>{
    const range=parseBibleReference(part.trim(),books);
    if(!range?.first)return null;
    const {book,chapter,first,last=first}=range;
    const verses=Array.from({length:last-first+1},(_,index)=>first+index);
    return {href:'#bible/rcv/'+[book,chapter,verses.join(',')].join('/'),reference:part.trim()};
  });
}

export function scriptureScheduleEditor({admin=false}={}){
  return `<fieldset class="scripture-schedule" data-scripture-controls>
    <div class="scripture-views" role="group" aria-label="Schedule view">
      <button type="button" class="button outline" data-scripture-view="calendar" aria-pressed="true">Calendar</button>
      <button type="button" class="button outline" data-scripture-view="bulk" aria-pressed="false">Schedule multiple days</button>
    </div>
    <div class="scripture-calendar-view" data-scripture-view-panel="calendar">
      ${admin?'':`<div class="scripture-setting"><label class="check-label"><input type="checkbox" data-use-personal>Use my schedule</label>
      <p class="muted">Personal dates appear on Home and in Morning Revival.</p>
      <p class="muted" data-schedule-setting role="status"></p></div>`}
      <div class="scripture-month-bar">
        ${iconButton('back','Previous month',{attributes:'data-month-step="-1"'})}
        <strong data-scripture-month aria-live="polite"></strong>
        ${iconButton('next','Next month',{attributes:'data-month-step="1"'})}
        <button class="button outline" type="button" data-scripture-today>Today</button>
      </div>
      <div class="scripture-calendar" role="group" aria-label="Scripture calendar"></div>
      <p class="muted scripture-calendar-key"><span aria-hidden="true">●</span> Scheduled passage</p>
      <p class="muted" data-month-status role="status"></p>
      <form class="v2-form scripture-editor-card" data-scripture-day>
        <h3 data-scripture-selected></h3>
        <div class="scripture-fields scripture-day-fields">
          <label class="field">Date<input type="date" name="date" min="0001-01-01" max="9999-12-31" required></label>
          <label class="field">${admin?'Shared passages':'Personal passages'}<textarea name="reference" rows="3" maxlength="${scriptureReferenceLimit}" placeholder="John 3:16–17&#10;Romans 8:28" required></textarea></label>
        </div>
        <p class="muted">Enter one passage per line, up to ${scriptureVersesPerDayLimit} verses total. Semicolons also work. Empty dates use the ${admin?'bundled rotation':'ACS schedule'}.</p>
        <div data-custom-passages></div>
        <div class="form-actions scripture-actions">
          <button class="button outline" type="button" data-preview-passage>Preview</button>
          <button class="button outline danger" type="button" data-clear-passage hidden>${admin?'Use rotation':'Use ACS for this date'}</button>
          <button class="button primary" type="submit">Save for this date</button>
        </div>
        <p data-day-status role="status"></p>
        <div class="scripture-preview" data-passage-preview aria-live="polite" hidden></div>
      </form>
    </div>
    <div data-scripture-view-panel="bulk" hidden>
      <form class="v2-form scripture-editor-card" data-scripture-bulk>
        <div class="scripture-fields">
          <label class="field">Scheduling method<select name="method"><option value="range">Range of verses</option><option value="list">Daily passage list</option></select></label>
          <label class="field">Start date<input type="date" name="start" min="0001-01-01" max="9999-12-31" required></label>
        </div>
        <fieldset class="scripture-mode" data-scripture-method="range">
          <div class="scripture-fields">
            <label class="field">Start passage<input name="from" maxlength="100" placeholder="John 3:30" required></label>
            <label class="field">End passage<input name="through" maxlength="100" placeholder="John 4:20" required></label>
          </div>
          <label class="field scripture-pace">Verses per day<input name="pace" type="number" min="1" max="${scriptureVersesPerDayLimit}" value="5" required></label>
          <p class="muted">Enter a chapter or verse at each end. Chapter references include the whole chapter. Schedule up to ${scriptureScheduleLimit} days per batch.</p>
        </fieldset>
        <fieldset class="scripture-mode" data-scripture-method="list" disabled hidden>
          <label class="field">Daily passages<textarea name="lines" rows="5" placeholder="Matthew 3:11 | Your wording for this verse&#10;Romans 8:28" required></textarea></label>
          <p class="muted">For custom text, type the reference, a vertical bar (|), and your wording. For several passages on one day, list the references first, then their texts in the same order. For example, <code>Matthew 3:11; Matthew 3:12 | First text | Second text</code>. Leave a text slot empty to use the default Bible text.</p>
          <label class="field">Repeat through (optional)<input type="date" name="end" min="0001-01-01" max="9999-12-31"></label>
          <p class="muted">Enter one day per line. Separate passages for the same day with semicolons. Blank lines skip a date. Set a repeat end date to cycle the list.</p>
        </fieldset>
        <label class="check-label"><input type="checkbox" name="replace">Replace existing ${admin?'shared':'personal'} entries on these dates</label>
        <div class="form-actions scripture-actions">
          <button class="button outline" type="submit">Review dates</button>
          <button class="button primary" type="button" data-apply-scripture hidden>Save scheduled dates</button>
        </div>
        <p data-bulk-status role="status"></p>
        <ol class="scripture-review" role="list" hidden></ol>
      </form>
    </div>
  </fieldset>`;
}

export function parseDailyPassageLine(line){
  const [reference,...custom]=line.split('|').map(part=>part.trim());
  if(!custom.length)return reference;
  const count=reference.split(';').length;
  if(custom.length>count)throw new Error('There are more text slots than references. Use one vertical bar per text slot.');
  while(custom.length<count)custom.push('');
  return {reference,custom};
}

function bulkDates({start,end,lines}){
  const rows=lines.split(/\r?\n/);
  if(!isScriptureDate(start)||end&&(!isScriptureDate(end)||end<start))throw new Error('Choose a valid start date and repeat end date.');
  const length=end?(utcDate(end)-utcDate(start))/86400000+1:rows.length;
  if(rows.length>scriptureScheduleLimit||length>scriptureScheduleLimit){
    throw new Error('Review up to '+scriptureScheduleLimit+' days at a time.');
  }
  return scheduleDates(start,Array.from({length},(_,index)=>({
    raw:rows[index%rows.length].trim(),line:index%rows.length+1
  })));
}

function scheduleDates(start,rows){
  if(!isScriptureDate(start))throw new Error('Choose a valid start date.');
  return rows.map((row,index)=>{
    const date=scriptureDateOffset(start,index);
    if(!isScriptureDate(date))throw new Error('The schedule extends beyond the supported dates.');
    return {...row,date};
  });
}

export function bindScriptureSchedule(root,{admin=false}={}){
  const controls=root.querySelector('[data-scripture-controls]');
  const calendar=root.querySelector('.scripture-calendar');
  const monthTitle=root.querySelector('[data-scripture-month]');
  const monthStatus=root.querySelector('[data-month-status]');
  const dayForm=root.querySelector('[data-scripture-day]');
  const {date,reference}=dayForm.elements;
  const customFields=root.querySelector('[data-custom-passages]');
  const customValues=()=>Array.from(customFields.querySelectorAll('textarea'),input=>input.value);
  function renderCustom(values){
    const previous=Array.from(customFields.querySelectorAll('textarea'));
    const refs=dayReference().split(/;\s*/).map(ref=>ref.trim());
    const matched=refs.map(ref=>{
      const index=previous.findIndex(input=>input?.dataset.passage===ref);
      if(index<0)return null;
      const input=previous[index];
      previous[index]=null;
      return input;
    });
    customFields.innerHTML=refs.map((ref,index)=>ref?`<label class="field">Custom text for ${esc(ref)} (optional)<textarea data-passage="${esc(ref)}" rows="2" maxlength="4000" placeholder="Use default Bible text">${esc(values?values[index]??'':(matched[index]??previous[index])?.value??'')}</textarea></label>`:'').join('');
  }
  const dayValue=()=>({reference:dayReference(),custom:customValues()});
  const dayStatus=root.querySelector('[data-day-status]');
  const selectedTitle=root.querySelector('[data-scripture-selected]');
  const preview=root.querySelector('[data-passage-preview]');
  const clearButton=root.querySelector('[data-clear-passage]');
  const bulk=root.querySelector('[data-scripture-bulk]');
  const {start,end,lines,replace,method,from,through,pace}=bulk.elements;
  const viewButtons=[...root.querySelectorAll('[data-scripture-view]')];
  const viewPanels=root.querySelectorAll('[data-scripture-view-panel]');
  const methodFields=root.querySelectorAll('[data-scripture-method]');
  const review=root.querySelector('.scripture-review');
  const apply=root.querySelector('[data-apply-scripture]');
  const bulkStatus=root.querySelector('[data-bulk-status]');
  const enabled=root.querySelector('[data-use-personal]');
  const setting=root.querySelector('[data-schedule-setting]');
  let selected=localDateKey(),shared=new Map(),monthLoaded=false,snapshot,reviewed=[];
  let busy=false,previewRequest=0,monthRequest=0;
  const lifetime=new AbortController();
  start.value=selected;
  const dayGuard=protectInput(dayForm,{snapshot:()=>[reference.value,customValues()]});
  const bulkGuard=protectInput(bulk,{changed:()=>Boolean(lines.value.trim()||from.value.trim()||through.value.trim())});
  const personalRows=()=>contentRows('scripture');
  const row=(day,personal)=>admin?shared.get(day):personal[day];
  const address=entry=>admin?entry?.reference??null:entry?.value?.reference??entry?.value??null;
  const version=entry=>admin?address(entry):entry?.mutation??null;

  for(const button of viewButtons)button.onclick=()=>{
    if(button.getAttribute('aria-pressed')==='true')return;
    for(const tab of viewButtons)tab.setAttribute('aria-pressed',String(tab===button));
    for(const panel of viewPanels)panel.hidden=panel.dataset.scriptureViewPanel!==button.dataset.scriptureView;
    const scrolling=root.querySelector('.dialog-content');
    if(scrolling)scrolling.scrollTop=0;
  };
  method.onchange=()=>{
    for(const fieldset of methodFields)fieldset.disabled=fieldset.hidden=fieldset.dataset.scriptureMethod!==method.value;
    clearReview();
  };

  function calendarMarkup(){
    const month=selected.slice(0,7),first=utcDate(month+'-01'),today=localDateKey();
    const headings=weekdays.map(day=>'<span class="muted" aria-hidden="true">'+day+'</span>');
    const cells=Array.from({length:first.getUTCDay()},()=>'<span aria-hidden="true"></span>');
    const personal=admin?{}:personalRows();
    for(let i=0;i<31;i++){
      const key=scriptureDateOffset(month+'-01',i);
      if(!key.startsWith(month+'-'))break;
      const override=address(row(key,personal));
      const scheduled=override??shared.get(key)?.reference;
      const summary=scheduled??(monthLoaded?rotationReference(key):'');
      const source=override?(admin?'Shared passage':'Personal passage'):shared.has(key)?'Shared passage':monthLoaded?'Bundled rotation':'Shared schedule unavailable';
      const label=[dateLabel(key),source,summary].filter(Boolean).join(' · ');
      cells.push(`<button type="button" class="scripture-date" data-date="${key}" aria-label="${esc(label)}"
        aria-pressed="${key===selected}" tabindex="${key===selected?0:-1}" ${key===today?'aria-current="date"':''} ${override?'data-override':''}
        ${scheduled?'data-scheduled':''} title="${esc(label)}"><span>${i+1}</span><small>${esc(scheduled??'')}</small></button>`);
    }
    return headings.join('')+cells.join('');
  }

  function renderCalendar(){
    const focused=calendar.contains(document.activeElement)?document.activeElement.dataset.date:null;
    monthTitle.textContent=monthFormat.format(utcDate(selected.slice(0,7)+'-01'));
    calendar.innerHTML=calendarMarkup();
    if(focused)focusDate(focused);
    root.querySelector('[data-month-step="-1"]').disabled=selected.startsWith('0001-01');
    root.querySelector('[data-month-step="1"]').disabled=selected.startsWith('9999-12');
  }

  function focusDate(key){
    const button=calendar.querySelector('[data-date="'+key+'"]');
    if(!button)return;
    calendar.querySelector('[tabindex="0"]').tabIndex=-1;
    button.tabIndex=0;
    button.focus({preventScroll:true});
  }

  function wipePreview(){
    previewRequest++;
    preview.hidden=true;
    preview.replaceChildren();
  }

  const dayReference=()=>reference.value.split(/\r?\n/).map(line=>line.trim()).filter(Boolean).join('; ');

  async function showPassage(raw=dayReference()){
    const request=++previewRequest,day=selected;
    const sharedPassage=admin?null:shared.get(day);
    const source=raw?(admin?'Shared passage':enabled.checked?'Personal passage':'Personal passage · schedule off'):
      sharedPassage?'ACS schedule':monthLoaded||admin?'Bundled rotation':'Bundled rotation · shared schedule unavailable';
    preview.hidden=false;
    preview.textContent='Loading passage…';
    try{
      const reading=raw?await passage(dayValue()):sharedPassage??await passage(rotationReference(day));
      if(request!==previewRequest)return;
      preview.innerHTML='<strong>'+esc(source)+'</strong>'+scriptureFigures(reading);
    }catch(error){if(request===previewRequest)preview.textContent=error.message;}
  }

  function loadDay({keepStatus=false}={}){
    const entry=row(selected,personalRows());
    snapshot=version(entry);
    date.value=selected;
    selectedTitle.textContent=dateLabel(selected);
    reference.value=(address(entry)??'').split(/;\s*/).join('\n');
    renderCustom((admin?entry:entry?.value)?.custom??[]);
    clearButton.hidden=!reference.value;
    dayGuard.saved();
    if(entry?.conflict||!keepStatus){
      dayStatus.textContent=entry?.conflict?'Review the conflicting copies in Settings before editing this date.':'';
    }
    void showPassage();
  }

  async function readMonth(month){
    const request=++monthRequest;
    monthLoaded=false;
    shared=new Map();
    monthStatus.textContent='Loading shared schedule…';
    try{
      const entries=await monthEntries(month,{admin,signal:lifetime.signal});
      if(request!==monthRequest||lifetime.signal.aborted)return;
      shared=entries;
      monthLoaded=true;
      monthStatus.textContent='';
    }catch(error){
      if(request!==monthRequest||lifetime.signal.aborted)return;
      monthStatus.textContent=admin?error.message+' Select a date to try again.':'Shared passages are unavailable for this month.';
    }
    if(!admin){
      renderCalendar();
      if(!dayGuard.dirty())void showPassage();
    }
  }

  async function work(status,action){
    if(busy)return;
    const focused=document.activeElement;
    busy=controls.disabled=true;
    try{await action();}
    catch(error){status.textContent=error.message;}
    finally{
      busy=controls.disabled=false;
      if(controls.contains(focused)&&document.activeElement===document.body)focused.focus({preventScroll:true});
    }
  }

  async function select(day,{refresh=false,focus=false,initial=false}={}){
    if(busy)return;
    if(!isScriptureDate(day)){date.value=selected;return;}
    await work(dayStatus,async()=>{
      if(!initial&&!await dayGuard.discard()){date.value=selected;return;}
      const month=day.slice(0,7),newMonth=month!==selected.slice(0,7);
      selected=day;
      if(initial||refresh||newMonth||!monthLoaded){
        const pending=readMonth(month);
        if(admin)await pending;
      }
      if(!bulkGuard.dirty())start.value=selected;
      renderCalendar();
      loadDay();
    });
    if(focus)focusDate(selected);
  }

  async function saveDay(value){
    if(admin&&!monthLoaded)throw new Error('Reload this date before saving.');
    if(admin){
      try{
        const {scripture}=await api(adminPath,jsonRequest('PUT',{date:selected,reference:value?.reference??value??'',custom:value?.custom,expected:snapshot,expectedCustom:shared.get(selected)?.custom}));
        if(scripture)shared.set(selected,scripture);
        else shared.delete(selected);
      }catch(error){
        if(error.status===409)throw new Error('This date changed. Select it again to review the latest passage.');
        throw error;
      }
    }else{
      const entry=personalRows()[selected];
      if(entry?.conflict||version(entry)!==snapshot)throw new Error('This date changed. Review it again or resolve the conflict in Settings.');
      if(!saveContent('scripture',selected,value,{expected:snapshot}))throw new Error('Device storage could not save the passage.');
    }
    renderCalendar();
    loadDay();
    dayStatus.textContent=value?(admin?'Shared passage saved.':'Personal passage saved on this device.'):(admin?'Bundled rotation restored.':'Using the ACS schedule for this date.');
  }

  date.onchange=()=>void select(date.value,{refresh:date.value===selected});
  dayForm.oninput=event=>{if(event.target===reference)renderCustom();wipePreview();dayStatus.textContent='';};
  calendar.onclick=event=>{
    const button=event.target.closest('[data-date]');
    if(button)void select(button.dataset.date,{refresh:button.dataset.date===selected,focus:true});
  };
  calendar.onkeydown=event=>{
    const offset={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7}[event.key];
    if(!offset||!event.target.dataset.date)return;
    event.preventDefault();
    focusDate(scriptureDateOffset(event.target.dataset.date,offset));
  };
  root.querySelectorAll('[data-month-step]').forEach(button=>button.onclick=()=>{
    const day=utcDate(selected.slice(0,7)+'-01');
    day.setUTCMonth(day.getUTCMonth()+Number(button.dataset.monthStep));
    void select(day.toISOString().split('T')[0]);
  });
  root.querySelector('[data-scripture-today]').onclick=()=>void select(localDateKey(),{refresh:true});
  root.querySelector('[data-preview-passage]').onclick=()=>void showPassage();
  clearButton.onclick=()=>void work(dayStatus,async()=>{
    if(await confirmAction(admin?'Remove the shared passage for this date?':'Remove your personal passage for this date?',{label:'Remove passage',danger:true})){
      await saveDay(null);
    }
  });
  dayForm.onsubmit=event=>{
    event.preventDefault();
    void work(dayStatus,async()=>{
      const value=await passage(dayValue());
      await saveDay(value.custom?{reference:value.reference,custom:value.custom}:value.reference);
    });
  };

  function clearReview(){
    reviewed=[];
    review.replaceChildren();
    review.hidden=apply.hidden=true;
    bulkStatus.textContent='';
  }

  bulk.oninput=clearReview;
  bulk.onsubmit=event=>{
    event.preventDefault();
    clearReview();
    void work(bulkStatus,async()=>{
      const days=method.value==='range'?
        scheduleDates(start.value,(await splitScriptureRange(from.value,through.value,Number(pace.value),assets)).map(raw=>({raw}))):
        bulkDates({start:start.value,end:end.value,lines:lines.value});
      const personal=admin?null:personalRows();
      const months=new Map();
      if(admin){
        for(const month of new Set(days.map(entry=>entry.date.slice(0,7)))){
          months.set(month,await monthEntries(month,{admin:true}));
        }
      }
      const pending=[],items=[];
      let skipped=0;
      for(const {date,raw,line} of days){
        const existing=admin?months.get(date.slice(0,7)).get(date):personal[date];
        let next=null,input,previewReading;
        if(raw){
          try{
            input=parseDailyPassageLine(raw);
            next=await passage(input);
          }
          catch(error){throw new Error((line?'Line '+line+' · ':'')+dateLabel(date)+' · '+error.message);}
        }
        const current=address(existing);
        let summary='Blank day · no change';
        if(next){
          const currentCustom=(admin?existing:existing?.value)?.custom;
          const editsText=typeof input==='object';
          const sameText=!editsText||JSON.stringify(currentCustom)===JSON.stringify(next.custom);
          if(existing?.conflict||current&&!replace.checked){summary='Keeping '+(current??'the conflicting entry');skipped++;}
          else if(current===next.reference&&sameText){
            summary='Already scheduled · '+next.reference;
            skipped++;
          }
          else{
            summary=current===next.reference?'Update text · '+current:current?current+' → '+next.reference:next.reference;
            if(editsText)previewReading=next;
            pending.push({date,reference:next.reference,custom:next.custom,expected:version(existing),expectedCustom:admin?existing?.custom:undefined});
          }
        }
        const li=document.createElement('li');
        const time=document.createElement('time'),description=document.createElement('span');
        time.dateTime=date;
        time.textContent=dateLabel(date);
        description.textContent=summary;
        li.append(time,description);
        if(previewReading)li.insertAdjacentHTML('beforeend',scriptureFigures(previewReading));
        items.push(li);
      }
      if(admin&&new Blob([JSON.stringify({entries:pending})]).size>131072){
        throw new Error('This batch has too much text to save at once. Review fewer dates at a time.');
      }
      reviewed=pending;
      review.replaceChildren(...items);
      review.hidden=false;
      apply.hidden=!reviewed.length;
      bulkStatus.textContent=reviewed.length+' dates ready to save'+(skipped?' · '+skipped+' scheduled dates unchanged':'')+'.';
    });
  };

  apply.onclick=()=>void work(bulkStatus,async()=>{
    if(!reviewed.length)return;
    if(dayGuard.dirty()&&reviewed.some(entry=>entry.date===selected))throw new Error('Save or discard the open passage edit before changing this date in bulk.');
    if(admin){
      try{
        const {entries}=await api(adminPath,jsonRequest('PUT',{entries:reviewed}));
        for(const entry of entries)if(entry.date.slice(0,7)===selected.slice(0,7))shared.set(entry.date,entry);
      }catch(error){if(error.status===409)clearReview();throw error;}
    }else{
      const rows=personalRows();
      if(reviewed.some(entry=>rows[entry.date]?.conflict||version(rows[entry.date])!==entry.expected)){
        clearReview();
        throw new Error('Your schedule changed. Review the dates again before saving.');
      }
      if(!saveContentEntries('scripture',reviewed.map(({date,reference,custom,expected})=>({item:date,value:custom?{reference,custom}:reference,expected})))){
        throw new Error('Device storage could not save the schedule.');
      }
    }
    const count=reviewed.length;
    renderCalendar();
    if(!dayGuard.dirty())loadDay();
    if(method.value==='range')from.value=through.value='';
    else lines.value='';
    clearReview();
    bulkStatus.textContent='Saved '+count+(count===1?' date':' dates')+(admin?'.':' on this device.');
  });

  if(enabled){
    let enabledSnapshot;
    const refreshSetting=()=>{
      const entry=personalRows().enabled;
      const conflict=Boolean(entry?.conflict);
      enabledSnapshot=version(entry);
      enabled.checked=Boolean(entry?.value);
      if(conflict||enabled.disabled)setting.textContent=conflict?'Review the schedule setting conflict in Settings.':'';
      enabled.disabled=conflict;
      renderCalendar();
      if(!busy&&!dayGuard.dirty()){
        const day=personalRows()[selected];
        loadDay({keepStatus:!day?.conflict&&version(day)===snapshot});
      }
    };
    enabled.onchange=()=>{
      if(personalRows().enabled?.conflict||version(personalRows().enabled)!==enabledSnapshot){
        refreshSetting();
        setting.textContent='Your schedule setting changed. Review the current setting.';
      }else if(!saveContent('scripture','enabled',enabled.checked,{expected:enabledSnapshot})){
        refreshSetting();
        setting.textContent='Device storage could not save your setting.';
      }else setting.textContent=enabled.checked?'Your personal schedule is on.':'Using the ACS schedule. Your personal dates are saved.';
    };
    refreshSetting();
    window.addEventListener('acs-account-content',event=>{if(event.detail==='scripture')refreshSetting();},{signal:lifetime.signal});
    void syncContent('scripture');
  }
  const ready=select(selected,{initial:true});
  return {
    async openToday(){
      await ready;
      if(root.closest('[hidden]'))return;
      root.querySelector('[data-scripture-view="calendar"]').click();
      if(selected!==localDateKey())await select(localDateKey());
      reference.focus();
    },
    discard:()=>!dayGuard.dirty()&&!bulkGuard.dirty()||confirmAction('Discard your unsaved Scripture schedule changes?',{label:'Discard changes',danger:true}),
    close:()=>lifetime.abort()
  };
}

export function openPersonalScriptureSchedule(anchor){
  const dialog=document.createElement('dialog');
  dialog.className='scripture-dialog';
  dialog.setAttribute('aria-label','Scripture schedule');
  dialog.innerHTML=`<div class="dialog-head"><h2>Scripture schedule</h2>${iconButton('x','Close',{attributes:'data-close'})}</div>
  <div class="dialog-content">${scriptureScheduleEditor()}</div>`;
  document.body.append(dialog);
  const guard=bindScriptureSchedule(dialog);
  protectDialog(dialog,guard,{closeButton:dialog.querySelector('[data-close]')});
  dialog.addEventListener('close',()=>{guard.close();dialog.remove();if(anchor.isConnected)anchor.focus({preventScroll:true});},{once:true});
  showDialog(dialog);
}
