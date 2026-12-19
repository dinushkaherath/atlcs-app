import {rememberEdit,rememberTask} from './team-history.js';
import {projectDocuments} from './coord-documents.js';
import {api} from '../api.js';
import {confirmAction,empty,esc,icon,iconButton,linkButton,notice,shareLinkButton,showDialog} from '../ui.js';
import {jsonRequest,protectInput} from './forms.js';
import {staffDay,staffZone,weekOfDate} from '../staff-calc.js';
import {calendarAgenda,calendarAgendaEntry,calendarApprovalsRequired,calendarCategories,calendarTotals,calendarWeekend,defaultDayStatus,agendaSections,attention,longDate,milestones,parseAgenda,planningGroups,shiftDate,shortDate,stageLabel,stages} from '../coord-calc.js';
import {button,formDialog,modal,option,redrawStaff,staffDataChanged,watchStaff} from './staff-ui.js';

const read=path=>api('staff/'+path);
async function write(path,data,method='PUT'){
  const result=await api('staff/'+path,jsonRequest(method,data));
  if(path.includes('/tasks')||path.endsWith('/archive'))window.dispatchEvent(new Event('acs-todos-changed'));
  return result;
}
const libraryLink=()=>linkButton('Team Library','#team/coord/library','outline','folder');
const groupTitles={attention:'Needs attention',underway:'Underway',upcoming:'Coming up',undated:'No dates yet',done:'Done'};
const safeId=/^[a-f0-9-]{36}$/;
const memoryKey='atlcs:coord-filters';
const eventReviewDate=new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeStyle:'short',timeZone:staffZone});

function loadFilters(){
  try{return {mine:false,stage:'',query:'',...JSON.parse(sessionStorage.getItem(memoryKey)??'{}')};}catch{return {mine:false,stage:'',query:''};}
}
function saveFilters(filters){try{sessionStorage.setItem(memoryKey,JSON.stringify(filters));}catch{}}

export function memberNames(me,members){
  return members.map(member=>member.id?me.staff?.find(person=>person.id===member.id)?.name??'Former staff member':member.name);
}
const isMine=(me,project)=>project.members.some(member=>member.id===me.user);
const dateRange=(start,end)=>!start?'':end&&end!==start?`${shortDate(start)} – ${shortDate(end)}`:shortDate(start);

function calendarChangeLabels(changes){
  if(!changes)return [];
  const describe=rows=>rows.map(row=>{
    const label=row.title?`${row.title} · ${row.category}`:row.category;
    return `${label} (${dateRange(row.start_date,row.end_date)})`;
  }).join(' and ');
  const status={On:'Working day',Off:'Day off',None:'No work status'};
  return [
    ...changes.entries.map(({before,after})=>!before.length?`Added ${describe(after)}`:!after.length?`Removed ${describe(before)}`:
      `Updated ${describe(after)} (was ${describe(before)})`),
    ...changes.days.map(({before,after,start_date,end_date})=>
      `${dateRange(start_date,end_date)} · ${status[after]} (was ${status[before].toLowerCase()})`)
  ];
}

export async function renderCoord(content,dialogs,context){
  const {item,detail}=context;
  if(item==='library')return (await import('./staff-library.js')).renderLibrary(content,dialogs,context);
  if(item==='calendar')return renderYearCalendar(content,dialogs,context);
  // Coordination links moved to Library links. Older shared addresses open the Library.
  if(item==='links'){location.replace('#team/coord/library');return;}
  if(item==='project'&&safeId.test(detail??''))return renderProject(content,dialogs,context,detail);
  return renderPlanning(content,dialogs,context);
}

function shareProject(project){
  return shareLinkButton('#team/coord/project/'+project.id,project.title,{label:'Share project link for '+project.title});
}

function copyLinkButton(url,title){
  return iconButton('copy','Copy link for '+title,{attributes:`data-coord-copy-link="${esc(url)}"`});
}

function bindCopyLinks(content,active){
  for(const control of content.querySelectorAll('[data-coord-copy-link]'))control.onclick=async()=>{
    try{
      await navigator.clipboard.writeText(control.dataset.coordCopyLink);
      if(active())notice('Link copied.');
    }catch{
      if(active())notice('Could not copy the link.');
    }
  };
}

// A link to a page of this app, such as a Team Library folder, opens here; other links open in a new tab.
function inApp(url){
  try{const link=new URL(url);return link.origin===location.origin&&link.hash.length>1?link.hash:null;}catch{return null;}
}
function linkAttributes(url){
  const hash=inApp(url);
  return hash?`href="${esc(hash)}"`:`href="${esc(url)}" target="_blank" rel="noopener noreferrer"`;
}
function projectLink(url,title,glyph){
  return `<div class="staff-row staff-coord-link"><a class="button outline" ${linkAttributes(url)}>${icon(glyph)}<span>${esc(title)}</span></a>${copyLinkButton(url,title)}</div>`;
}

// ---------- Planning list ----------

async function renderPlanning(content,dialogs,{me,title,active,session,listen}){
  const coach=me.coach||me.admin;
  let yearId=session.coordYear??null,data,reviewedEvents,loadVersion=0;
  const reviewQueue=document.createElement('section');
  reviewQueue.className='staff-section';
  reviewQueue.hidden=true;
  const filters=loadFilters();
  async function loadReviewQueue(canApply){
    try{
      const {events}=await api('staff/events/recent',listen);
      if(!active()||canApply&&!canApply())return;
      const pending=events.filter(event=>!event.reviewed);
      if(!staffDataChanged(reviewedEvents,pending))return;
      reviewedEvents=pending;
      if(!pending.length){reviewQueue.hidden=true;reviewQueue.replaceChildren();return;}
      reviewQueue.innerHTML=`<div class="staff-row staff-between"><h2>Events needing review</h2>${linkButton('Team events','#team/events')}</div>
        <ul class="staff-events-list">${pending.map(event=>`<li class="staff-event"><div class="staff-event-info">
          <a href="#events/${esc(event.id)}"><strong>${esc(event.title)}</strong></a>
          <small>${eventReviewDate.format(event.starts)}${event.location?' · '+esc(event.location):''}</small>
        </div></li>`).join('')}</ul>`;
    }catch{
      if(!active()||canApply)return;
      reviewQueue.innerHTML=`<div class="staff-row staff-between"><h2>Events needing review</h2>${linkButton('Team events','#team/events')}</div>
        <p class="muted">Could not load events needing review.</p>`;
    }
    reviewQueue.hidden=false;
  }
  async function load(canApply){
    const version=canApply?loadVersion:++loadVersion;
    const latest=await api('staff/coord'+(yearId?'?year='+yearId:''),listen);
    if(!active()||version!==loadVersion||canApply&&(!canApply()||!staffDataChanged(data,latest)))return;
    data=latest;
    yearId=data.year?.id??null;
    session.coordYear=yearId;
    if(canApply){
      const sections=['.staff-coord-campus','.staff-coord-group','.staff-coord-tools','[data-archived-projects]'].filter(selector=>content.querySelector(selector)?.open);
      redrawStaff(content,draw);
      for(const selector of sections){const section=content.querySelector(selector);if(section)section.open=true;}
    }else draw();
  }
  function card({project,reasons,next}){
    const names=memberNames(me,project.members);
    const progress=project.tasks_total?`<span>${icon('check')}${project.tasks_done}/${project.tasks_total}</span>`:'';
    const dates=project.start_date?`<span>${icon('calendar')}${esc(dateRange(project.start_date,project.end_date))}</span>`:'';
    return `<li class="staff-coord-card${reasons.length?' attention':''}">
      <div class="staff-row staff-between"><a class="staff-coord-title" href="#team/coord/project/${esc(project.id)}">${esc(project.title)}</a>
        <span class="staff-coord-stage" data-stage="${esc(project.stage)}">${esc(stageLabel(project.stage))}</span></div>
      ${reasons.map(reason=>`<p class="staff-coord-reason">${esc(reason)}</p>`).join('')}
      <div class="staff-row staff-coord-meta">
        ${next&&!reasons.length?`<span>${esc(next.label)} ${esc(shortDate(next.date))}</span>`:''}${dates}${progress}
        ${names.length?`<span>${icon('users')}${esc(names.join(', '))}</span>`:''}
        ${shareProject(project)}
        ${project.folder_url?`<a ${linkAttributes(project.folder_url)}>${icon('folder')}Folder</a>`:''}
      </div></li>`;
  }
  function campusStrip(today){
    if(!data.dates.length)return '';
    const soon=data.dates.filter(row=>(row.end_date??row.start_date)>=today).slice(0,6);
    const item=row=>`<li><strong>${esc(row.campus)}</strong> ${esc(row.label)} <span class="muted">${esc(dateRange(row.start_date,row.end_date))}</span></li>`;
    return `<details class="staff-section staff-coord-campus"><summary>${icon('calendar')}Campus dates${soon.length?' · next: '+esc(soon[0].campus+' '+soon[0].label+' '+shortDate(soon[0].start_date)):''}</summary>
      <ul>${data.dates.map(item).join('')}</ul></details>`;
  }
  function draw(){
    const today=staffDay().date;
    if(!data.year){
      content.innerHTML=title()+libraryLink()+(coach?
        `<section class="staff-section"><h2>Set up planning</h2><p>Create the first planning year, then add projects or import your Annual Agenda spreadsheet.</p>
          <div class="staff-row">${button('Create planning year','new-year','','primary')}</div></section>`:
        empty('A player-coach needs to set up the planning year.'));
      content.children[0].after(reviewQueue);
      content.querySelector('[data-act=new-year]')?.addEventListener('click',()=>yearDialog());
      return;
    }
    const query=filters.query.trim().toLowerCase();
    const shown=data.projects.filter(project=>(!filters.mine||isMine(me,project))&&(!filters.stage||project.stage===filters.stage)&&
      (!query||project.title.toLowerCase().includes(query)||memberNames(me,project.members).some(name=>name.toLowerCase().includes(query))));
    const groups=planningGroups(shown,today);
    const yearPicker=data.years.length>1?`<label class="staff-coord-year"><span class="sr-only">Planning year</span><select data-act="year">${data.years.map(year=>option(year.id,year.name,data.year.id)).join('')}</select></label>`:
      `<h2>${esc(data.year.name)}</h2>`;
    const tools=coach?`<details class="staff-coord-tools"><summary class="button outline">${icon('settings')}Year tools</summary><div class="stack">
      ${button('Import from spreadsheet','import')}${button('Campus dates','dates')}${button('Start next year','rollover')}${button('Edit this year','edit-year')}${button('New planning year','new-year')}</div></details>`:'';
    const section=key=>{
      const list=groups[key];
      if(!list.length)return '';
      const body=`<ul class="staff-coord-list">${list.map(card).join('')}</ul>`;
      return key==='done'?`<details class="staff-coord-group"><summary><h3>${groupTitles[key]} <span class="muted">${list.length}</span></h3></summary>${body}</details>`:
        `<section class="staff-coord-group" data-group="${key}"><h3>${groupTitles[key]} <span class="muted">${list.length}</span></h3>${body}</section>`;
    };
    const total=data.projects.length;
    content.innerHTML=title()+libraryLink()+(me.manageFinance?linkButton('Annual budget','#finance/budget','outline','checklist'):'')+`<div class="staff-row staff-between staff-coord-head">${yearPicker}
      <div class="staff-row">${tools}<button type="button" class="button primary" data-act="new-project">${icon('plus')}Project</button></div></div>
      <div class="staff-row staff-coord-filters">
        <label class="field staff-coord-search"><span class="sr-only">Search projects</span><input type="search" data-act="search" placeholder="Search projects or people" value="${esc(filters.query)}"></label>
        <button type="button" class="button outline" data-act="mine" aria-pressed="${filters.mine}">${icon('profile')}My projects</button>
        <label class="field"><span class="sr-only">Stage</span><select data-act="stage">${option('','All stages',filters.stage)}${stages.map(([key,label])=>option(key,label,filters.stage)).join('')}</select></label>
      </div>${campusStrip(today)}
      ${total?(shown.length?Object.keys(groupTitles).map(section).join(''):'<p class="muted">No projects match these filters.</p>'):
        `<section class="staff-section"><p>No projects in ${esc(data.year.name)} yet.</p><div class="staff-row">${button('Add a project','new-project')}${coach?button('Import from spreadsheet','import'):''}</div></section>`}
      <details class="staff-section" data-archived-projects><summary>Archived projects</summary><div></div></details>`;
    content.children[0].after(reviewQueue);
    bind();
  }
  function bind(){
    const on=(act,event,handler)=>content.querySelectorAll(`[data-act="${act}"]`).forEach(control=>control.addEventListener(event,handler));
    on('year','change',event=>{yearId=event.target.value;load().catch(error=>notice(error.message));});
    on('search','input',event=>{filters.query=event.target.value;saveFilters(filters);redrawKeepingFocus('search');});
    on('mine','click',()=>{filters.mine=!filters.mine;saveFilters(filters);draw();});
    on('stage','change',event=>{filters.stage=event.target.value;saveFilters(filters);draw();});
    on('new-project','click',()=>projectDialog(dialogs,me,{year_id:data.year.id},async project=>{location.hash='#team/coord/project/'+project.id;}));
    on('new-year','click',()=>yearDialog());
    on('edit-year','click',()=>yearDialog(data.year));
    on('dates','click',()=>datesDialog());
    on('rollover','click',()=>rolloverDialog());
    on('import','click',()=>importDialog());
    const archive=content.querySelector('[data-archived-projects]');
    archive.ontoggle=()=>{if(archive.open)void loadArchive(archive);};
    const menu=content.querySelector('.staff-coord-tools');
    if(menu){
      menu.querySelector('div').addEventListener('click',event=>{if(event.target.closest('button'))menu.open=false;});
      const outside=event=>{if(!menu.isConnected)document.removeEventListener('pointerdown',outside);else if(!menu.contains(event.target))menu.open=false;};
      document.addEventListener('pointerdown',outside,listen);
    }
  }
  async function loadArchive(archive,canApply){
    if(!archive.open||!archive.isConnected)return;
    const list=archive.lastElementChild;
    if(!canApply)list.textContent='Loading…';
    try{
      const projects=await api('staff/coord/archived-projects?year='+data.year.id,listen);
      if(!active()||!archive.isConnected||canApply&&!canApply())return;
      const markup=projects.length?`<ul class="staff-student-list">${projects.map(project=>
        `<li><a href="#team/coord/project/${esc(project.id)}">${esc(project.title)}</a></li>`).join('')}</ul>`:'<p>No archived projects this year.</p>';
      if(list.innerHTML!==markup)redrawStaff(list,()=>{list.innerHTML=markup;});
    }catch(error){if(!canApply)list.textContent=error.message;}
  }
  function redrawKeepingFocus(act){
    const input=content.querySelector(`[data-act="${act}"]`),position=input?.selectionStart;
    draw();
    const next=content.querySelector(`[data-act="${act}"]`);
    if(next){next.focus({preventScroll:true});try{next.setSelectionRange(position,position);}catch{}}
  }
  function yearDialog(year){
    const now=staffDay().date,startYear=Number(now.slice(0,4))-(Number(now.slice(5,7))<8?1:0);
    const value=year??{name:`${startYear}–${startYear+1}`,start_date:`${startYear}-08-01`,end_date:`${startYear+1}-07-31`};
    formDialog(dialogs,year?'Edit planning year':'New planning year',`
      <label class="field">Name<input name="name" required maxlength="60" value="${esc(value.name)}"></label>
      <div class="staff-row"><label class="field">Starts<input type="date" name="start_date" required value="${esc(value.start_date)}"></label>
      <label class="field">Ends<input type="date" name="end_date" required value="${esc(value.end_date)}"></label></div>`,async form=>{
      const saved=await write('coord/years',{...Object.fromEntries(form),...(year?{id:year.id,revision:year.revision}:{})});
      if(year)rememberEdit(me.user,'Edited year · '+saved.name,'coord/years',year,saved,
        {id:year.id,name:year.name,start_date:year.start_date,end_date:year.end_date},{id:year.id,...Object.fromEntries(form)},'PUT','year/'+year.id);
      yearId=saved.id;
      await load();
    },{label:year?'Save year':'Create year'});
  }
  function datesDialog(){
    const year=data.year;
    const row=(value={})=>`<fieldset class="staff-coord-date-row"><legend class="sr-only">Campus date</legend>
      <label class="field">Campus<input name="campus" required maxlength="40" value="${esc(value.campus??'')}" list="coord-campuses"></label>
      <label class="field">What<input name="label" required maxlength="80" value="${esc(value.label??'')}" placeholder="First day of classes"></label>
      <label class="field">Date<input type="date" name="start_date" required value="${esc(value.start_date??'')}"></label>
      <label class="field">Until (optional)<input type="date" name="end_date" value="${esc(value.end_date??'')}"></label>
      ${iconButton('trash','Remove this date',{danger:true,attributes:'data-act="remove-date"'})}</fieldset>`;
    formDialog(dialogs,'Campus dates · '+year.name,`<p class="muted">Academic dates for each campus. They appear on the Planning list and on projects that overlap them.</p>
      <datalist id="coord-campuses">${['GT','GSU','Emory','KSU'].map(name=>`<option value="${name}">`).join('')}</datalist>
      <div class="stack" data-dates>${(data.dates.length?data.dates:[{}]).map(row).join('')}</div>${button('Add date','add-date')}`,async(_,form)=>{
      const dates=[...form.querySelectorAll('.staff-coord-date-row')].map(set=>Object.fromEntries(['campus','label','start_date','end_date'].map(name=>[name,set.querySelector(`[name=${name}]`).value.trim()||null])))
        .filter(value=>value.campus||value.label||value.start_date);
      const saved=await write('coord/years/'+year.id+'/dates',{revision:year.revision,dates});
      rememberEdit(me.user,'Campus dates · '+year.name,'coord/years/'+year.id+'/dates',year,saved.year,
        {dates:data.dates},{dates},'PUT','year/'+year.id);
      data.year=saved.year;data.dates=saved.dates;
      if(active())draw();
    },{label:'Save dates',mount:form=>{
      form.addEventListener('click',event=>{
        if(event.target.closest('[data-act=add-date]'))form.querySelector('[data-dates]').insertAdjacentHTML('beforeend',row());
        const remove=event.target.closest('[data-act=remove-date]');
        if(remove)remove.closest('fieldset').remove();
      });
    }});
  }
  function rolloverDialog(){
    const year=data.year,next=year.name.replace(/\d{4}/g,value=>String(Number(value)+1));
    const choices=[...data.projects].sort((a,b)=>(a.start_date??'9999').localeCompare(b.start_date??'9999')||a.title.localeCompare(b.title));
    formDialog(dialogs,'Start next year',`
      <p>Copies the chosen projects into a new planning year. Copies start as Not started and keep the committee, folder and links. To-dos are copied unchecked with their assignees and shifted due dates, and this year’s Learnings show on each copy.</p>
      <label class="field">New year name<input name="name" required maxlength="60" value="${esc(next)}"></label>
      <div class="staff-row"><label class="field">Starts<input type="date" name="start_date" required value="${esc(shiftDate(year.start_date,'date'))}"></label>
      <label class="field">Ends<input type="date" name="end_date" required value="${esc(shiftDate(year.end_date,'date'))}"></label></div>
      <fieldset class="stack"><legend>Move dates forward by</legend>
        <label><input type="radio" name="mode" value="weekday" checked> 52 weeks · keeps the same weekday (good for weekend events)</label>
        <label><input type="radio" name="mode" value="date"> One year · keeps the same calendar date</label></fieldset>
      <label><input type="checkbox" name="copy_dates" ${data.dates.length?'checked':'disabled'}> Copy campus dates too (review them afterwards)</label>
      <fieldset class="stack staff-coord-choices"><legend>Projects to copy <button type="button" class="button outline" data-act="toggle-all">Select all</button></legend>
        ${choices.map(project=>`<label><input type="checkbox" name="project" value="${esc(project.id)}" ${project.recurring?'checked':''}>
          ${esc(project.title)} <small class="muted">${esc(dateRange(project.start_date,project.end_date))}</small></label>`).join('')}</fieldset>`,
    async(form,element)=>{
      const project_ids=[...element.querySelectorAll('[name=project]:checked')].map(box=>box.value);
      const created=await write('coord/years/'+year.id+'/rollover',{name:form.get('name'),start_date:form.get('start_date'),end_date:form.get('end_date'),
        mode:form.get('mode'),copy_dates:form.has('copy_dates'),project_ids},'POST');
      yearId=created.id;
      notice(`Created ${created.name} with ${project_ids.length} project${project_ids.length===1?'':'s'}.`);
      await load();
    },{label:'Create next year',mount:form=>{
      form.querySelector('[data-act=toggle-all]').onclick=()=>{
        const boxes=[...form.querySelectorAll('[name=project]')],all=boxes.every(box=>box.checked);
        for(const box of boxes)box.checked=!all;
      };
    }});
  }
  function importDialog(){
    const year=data.year;
    const dialog=modal(dialogs,'Import into '+year.name,`<div class="stack staff-form staff-coord-import">
      <p>In Google Sheets, open the year’s tab and choose File → Download → Comma-separated values (.csv). Then choose that file here or paste its contents. Nothing is saved until you review the preview.</p>
      <label class="field">CSV file<input type="file" accept=".csv,text/csv,text/plain" data-file></label>
      <label class="field">Or paste<textarea rows="5" data-text placeholder="Event,Folder,Begun,Ready,Started,Ended,Begin Planning,…"></textarea></label>
      <label class="field" hidden data-sheet-field>Tab<select data-sheet></select></label>
      <div data-preview></div>
      <div class="staff-row staff-between staff-form-actions"><span class="muted" role="status" data-status></span><div class="staff-row">
        <button type="button" class="button outline" data-dismiss-import>Cancel</button><button type="button" class="button primary" data-save disabled>Import</button></div></div></div>`);
    const text=dialog.querySelector('[data-text]'),preview=dialog.querySelector('[data-preview]'),save=dialog.querySelector('[data-save]');
    const sheet=dialog.querySelector('[data-sheet]'),status=dialog.querySelector('[data-status]');
    const existing=new Set(data.projects.map(project=>project.title.toLowerCase()));
    let sections=[],parsed=[];
    const close=()=>dialog.close();
    dialog.querySelector('[data-dismiss]').onclick=close;
    dialog.querySelector('[data-dismiss-import]').onclick=close;
    function analyse(){
      sections=agendaSections(text.value);
      const field=dialog.querySelector('[data-sheet-field]');
      field.hidden=sections.length<2;
      if(sections.length>1&&sheet.options.length!==sections.length){
        sheet.innerHTML=sections.map((section,index)=>option(String(index),section.name,'0')).join('');
      }
      const section=sections[Number(sheet.value||0)]??sections[0];
      const result=section?parseAgenda(section.text,me.staff??[]):{projects:[],error:text.value.trim()?'No agenda rows were found.':''};
      const outside=project=>milestones.some(([field])=>project[field]&&(project[field]<year.start_date||project[field]>year.end_date));
      parsed=result.projects.map(project=>existing.has(project.title.toLowerCase())?{...project,skip:true,warnings:[...project.warnings,'Already in this year · skipped']}:
        outside(project)?{...project,warnings:[...project.warnings,'Has a date outside '+year.name+' · check it after importing']}:project);
      const kept=parsed.filter(project=>!project.skip);
      save.disabled=!kept.length;
      save.textContent=kept.length?`Import ${kept.length} project${kept.length===1?'':'s'}`:'Import';
      status.textContent=result.error??'';
      preview.innerHTML=parsed.length?`<div class="staff-table-wrap" tabindex="0"><table class="staff-table staff-coord-preview"><thead><tr><th scope="col">Project</th><th scope="col">Stage</th>
        <th scope="col">Dates</th><th scope="col">Committee</th></tr></thead><tbody>${parsed.map(project=>`<tr class="${project.skip?'skipped':''}">
        <th scope="row">${esc(project.title)}${project.warnings.map(warning=>`<small class="staff-coord-warning">${esc(warning)}</small>`).join('')}</th>
        <td>${esc(stageLabel(project.stage))}</td><td>${esc(dateRange(project.start_date,project.end_date)||'—')}</td>
        <td>${project.members.map(member=>member.id?`<strong>${esc(memberNames(me,[member])[0])}</strong>`:esc(member.name)).join(', ')}</td></tr>`).join('')}</tbody></table></div>
        <p class="muted"><strong>Bold</strong> names matched a staff account. Others are kept as names. Folder links aren’t included in a CSV export; add them on each project.</p>`:'';
    }
    text.addEventListener('input',analyse);
    sheet.addEventListener('change',analyse);
    dialog.querySelector('[data-file]').addEventListener('change',async event=>{
      const file=event.target.files[0];
      if(!file)return;
      if(file.size>2_000_000){status.textContent='Choose a file under 2 MB.';return;}
      text.value=await file.text();sheet.innerHTML='';analyse();
    });
    save.onclick=async()=>{
      const projects=parsed.filter(project=>!project.skip).map(({title,stage,plan_date,promote_date,start_date,end_date,members,folder_url})=>
        ({title,stage,plan_date,promote_date,start_date,end_date,members,folder_url}));
      save.disabled=true;status.textContent='Importing…';
      try{
        const result=await write('coord/years/'+year.id+'/import',{projects},'POST');
        close();
        notice(`Imported ${result.imported} project${result.imported===1?'':'s'}${result.skipped.length?`; skipped ${result.skipped.length} already in this year`:''}.`);
        await load();
      }catch(error){status.textContent=error.message;save.disabled=false;}
    };
    showDialog(dialog);
  }
  content.innerHTML=title()+'<p role="status" class="muted">Loading planning…</p>';
  const showError=error=>{data=null;content.innerHTML=title()+empty(error.message);};
  try{await Promise.all([load(),loadReviewQueue()]);}
  catch(error){if(active())showError(error);}
  watchStaff(content,{active,signal:listen.signal},async canApply=>{
    const archive=content.querySelector('[data-archived-projects][open]');
    try{await Promise.all([load(canApply),loadReviewQueue(canApply),archive&&loadArchive(archive,canApply)]);}
    catch(error){if(canApply()&&[401,403,404].includes(error.status))showError(error);}
  });
}

// ---------- Project editor ----------

function memberField(me,members){
  const selected=new Set(members.filter(member=>member.id).map(member=>member.id));
  const others=members.filter(member=>member.name).map(member=>member.name).join(', ');
  const staff=me.staff??[];
  return `<fieldset class="stack"><legend>Committee</legend>
    <div class="staff-row" data-member-picker>${staff.map(person=>`<button type="button" class="button outline" data-member="${esc(person.id)}" aria-pressed="${selected.has(person.id)}">${esc(person.name)}</button>`).join('')}</div>
    <label class="field">Others who aren’t staff (comma separated)<input name="others" maxlength="600" value="${esc(others)}" placeholder="Student names"></label>
    <label class="field">Committee point person<select name="point">${members.length?option(personKey(members[0]),memberNames(me,[members[0]])[0]):'<option value="">No committee yet</option>'}</select></label></fieldset>`;
}
function committeeFromForm(form){
  const members=[...form.querySelectorAll('[data-member][aria-pressed=true]')].map(control=>({id:control.dataset.member}));
  for(const name of form.elements.others.value.split(',').map(name=>name.trim()).filter(Boolean))members.push({name});
  return members;
}
const personKey=person=>person.id?'id:'+person.id:'name:'+person.name;
const linkLines=links=>links.map(link=>`${link.title} | ${link.url}`).join('\n');
function parseLinks(value){
  return value.split('\n').map(line=>line.trim()).filter(Boolean).map(line=>{
    const at=line.lastIndexOf('|');
    const title=at>=0?line.slice(0,at).trim():'',url=(at>=0?line.slice(at+1):line).trim();
    return {title:title||url.replace(/^https?:\/\/(www\.)?/,'').slice(0,60),url};
  });
}

export function projectDialog(host,me,project,saved){
  const editing=Boolean(project.id);
  const value={title:'',plan_date:'',promote_date:'',start_date:'',end_date:'',members:[],links:[],folder_url:'',recurring:true,...project};
  const dateFields=milestones.map(([field,label])=>`<label class="field">${esc(label)}<input type="date" name="${field}" value="${esc(value[field]??'')}"></label>`).join('');
  formDialog(host,editing?'Edit project':'New project',`
    <label class="field">Title<input name="title" required maxlength="160" value="${esc(value.title)}"></label>
    <div class="staff-coord-date-grid">${dateFields}</div>
    ${memberField(me,value.members)}
    <label class="field">Folder link<input type="url" name="folder_url" maxlength="4096" placeholder="Team Library folder or Google Drive link" value="${esc(value.folder_url??'')}"></label>
    <label class="field">Other links · one per line as “Title | link”<textarea name="links" rows="3" placeholder="Checklist | https://docs.google.com/…">${esc(linkLines(value.links))}</textarea></label>
    <label><input type="checkbox" name="recurring" ${value.recurring?'checked':''}> Repeats every year (pre-selected when starting next year)</label>`,
  async(form,element)=>{
    const members=committeeFromForm(element);
    const point=members.findIndex(person=>personKey(person)===form.get('point'));
    if(point>0)members.unshift(...members.splice(point,1));
    const body={title:form.get('title'),members,folder_url:form.get('folder_url')||null,links:parseLinks(String(form.get('links'))),recurring:form.has('recurring'),
      ...Object.fromEntries(milestones.map(([field])=>[field,form.get(field)||null]))};
    const result=editing?await write('coord/projects/'+project.id,{...body,revision:project.revision}).catch(error=>{
      if(error.current)throw new Error('Someone else changed this project. Close this window to see their version, then edit again.');
      throw error;
    }):await write('coord/projects',{...body,year_id:project.year_id,stage:'not_started'},'POST');
    const path='coord/projects/'+result.id;
    if(editing)rememberEdit(me.user,'Edited project · '+result.title,path,project,result,
      Object.fromEntries(Object.keys(body).map(key=>[key,project[key]])),body);
    else rememberEdit(me.user,'Created project · '+result.title,path+'/archive',{revision:-1},result,{archived:true},{archived:false},'POST',path);
    await saved(result);
  },{label:editing?'Save project':'Create project',mount:form=>{
    const point=form.elements.point;
    function refreshPoint(selected){
      const members=committeeFromForm(form);
      point.innerHTML=members.length?members.map(person=>option(personKey(person),memberNames(me,[person])[0],selected)).join(''):'<option value="">No committee yet</option>';
    }
    refreshPoint(value.members.length?personKey(value.members[0]):'');
    form.elements.others.addEventListener('input',()=>refreshPoint(point.value));
    form.querySelector('[data-member-picker]').addEventListener('click',event=>{
      const control=event.target.closest('[data-member]');
      if(control)control.setAttribute('aria-pressed',String(control.getAttribute('aria-pressed')!=='true'));
      refreshPoint(point.value);
    });
  },extra:()=>[...document.querySelectorAll('[data-member][aria-pressed=true]')].map(control=>control.dataset.member).join()});
}

// ---------- Project page ----------

async function renderProject(content,dialogs,{me,title,active,documentField,listen,session},projectId){
  const coach=me.coach||me.admin;
  let project,documents,dates=[];
  const pendingTasks=new Set();
  const archivePath='coord/projects/'+projectId+'/archive';
  async function load(canApply){
    const latest=await api('staff/coord/projects/'+projectId,listen);
    if(!active()||canApply&&!canApply())return;
    const overview=await api('staff/coord?year='+latest.year_id,listen).catch(error=>{
      if(canApply)throw error;
      return {dates:[],year:null};
    });
    if(!active()||canApply&&!canApply())return;
    const next={...latest,year:overview.year},nextDates=overview.dates??[];
    if(canApply&&!staffDataChanged([project,dates],[next,nextDates]))return;
    dates=nextDates;
    project=next;
    if(canApply)redrawStaff(content,draw);
    else draw();
  }
  function overlaps(){
    if(!project.start_date)return [];
    const end=project.end_date??project.start_date;
    return dates.filter(row=>row.start_date<=end&&(row.end_date??row.start_date)>=project.start_date);
  }
  function assignmentField(task={}){
    const point=project.members[0],selected=task.assignee_id?'id:'+task.assignee_id:task.assignee_name?'name:'+task.assignee_name:'';
    const people=[...me.staff.map(person=>({id:person.id})),...project.members.filter(person=>person.name)];
    return `<label class="field">Assigned to<select name="assignee" ${point?'':'required'}>
      ${option('',point?'Point person · '+memberNames(me,[point])[0]:'Choose a person',selected)}
      ${people.map(person=>option(personKey(person),memberNames(me,[person])[0],selected)).join('')}</select></label>`;
  }
  function taskFields(form){
    const key=form.get('assignee');
    return {text:form.get('text'),due_date:form.get('due_date'),assignee_id:key.startsWith('id:')?key.slice(3):null,assignee_name:key.startsWith('name:')?key.slice(5):null};
  }
  function taskRow(task){
    const doneBy=task.done_by?me.staff?.find(person=>person.id===task.done_by)?.name??'Former staff member':'';
    const late=!task.done_at&&task.due_date&&task.due_date<staffDay().date;
    return `<li class="staff-coord-task${task.done_at?' done':''}">
      <label><input type="checkbox" data-task="${esc(task.id)}" ${task.assignee_id===me.user&&!pendingTasks.has(task.id)?'':'disabled'} ${task.done_at?'checked':''}> <span>${esc(task.text)}</span></label>
      <small class="${late?'staff-low':'muted'}">${esc(task.assignee_name??me.staff.find(person=>person.id===task.assignee_id)?.name??'Needs assignment')} · ${task.due_date?'Due '+esc(shortDate(task.due_date)):'Needs due date'}${task.done_at?(task.due_date?' · ':'')+'Done by '+esc(doneBy):''}</small>
      ${iconButton('edit','Edit '+task.text,{attributes:`data-edit-task="${esc(task.id)}"`})}
      ${iconButton('trash','Remove '+task.text,{danger:true,attributes:`data-remove-task="${esc(task.id)}"`})}</li>`;
  }
  function draw(){
    const canArchive=coach||project.created_by===me.user;
    if(project.archived_at){
      content.innerHTML=title()+linkButton('All projects','#team/coord','outline','back')+
        `<section class="staff-section"><h2>${esc(project.title)}</h2><p>Archived project</p>
        ${canArchive?button('Restore project','restore'):''}</section>`;
      const restore=content.querySelector('[data-act=restore]');
      if(restore)restore.onclick=async()=>{
        restore.disabled=true;
        try{await restoreProject(project.revision);}
        catch(error){
          notice(error.message);
          if(error.status===409&&active())await load().catch(()=>{});
          restore.disabled=false;
        }
      };
      return;
    }
    const draft=content.querySelector('[data-add-task]'),focused=document.activeElement;
    const reasons=attention({...project,tasks_overdue:project.tasks.filter(task=>!task.done_at&&task.due_date&&task.due_date<staffDay().date).length},staffDay().date);
    const names=memberNames(me,project.members);
    const clash=overlaps();
    const done=project.tasks.filter(task=>task.done_at).length;
    content.innerHTML=title()+`<div class="staff-row staff-between">${linkButton('All projects','#team/coord','outline','back')}
      <div class="staff-row">${me.manageFinance?linkButton('Budget lines','#finance/budget/project/'+project.id,'outline','checklist'):''}${shareProject(project)}${iconButton('edit','Edit project',{attributes:'data-act="edit"'})}${canArchive?button('Archive project','archive'):''}</div></div>
      <section class="staff-section staff-coord-project">
        <h2>${esc(project.title)}</h2>
        <p class="muted">${esc(project.year?.name??'')}${project.recurring?' · repeats every year':''}</p>
        ${reasons.map(reason=>`<p class="staff-coord-reason">${esc(reason)}</p>`).join('')}
        <div class="staff-row staff-coord-stages" role="group" aria-label="Stage">${stages.map(([key,label])=>
          `<button type="button" class="button outline" data-stage-choice="${key}" aria-pressed="${project.stage===key}">${esc(label)}</button>`).join('')}</div>
        <dl class="staff-coord-dates">${milestones.map(([field,label])=>`<div><dt>${esc(label)}</dt><dd>${project[field]?esc(longDate(project[field])):'<span class="muted">—</span>'}</dd></div>`).join('')}</dl>
        ${clash.length?`<p class="staff-coord-clash">${icon('calendar')}Overlaps ${clash.map(row=>esc(`${row.campus} ${row.label} (${dateRange(row.start_date,row.end_date)})`)).join(', ')}</p>`:''}
        <p>${icon('users')} ${names.length?esc(names.join(', ')):'<span class="muted">No committee yet</span>'}</p>
        <div class="staff-row">${project.folder_url?projectLink(project.folder_url,inApp(project.folder_url)?'Open in Library':'Drive folder','folder'):''}
          ${project.links.map(link=>projectLink(link.url,link.title,'link')).join('')}
          ${!project.folder_url&&!project.links.length?button('Add folder or links','edit'):''}</div>
      </section>
      <section class="staff-section"><div class="staff-row staff-between"><h3>To-do list</h3><span class="muted">${project.tasks.length?`${done} of ${project.tasks.length} done`:''}</span></div>
        <ul class="staff-coord-tasks">${project.tasks.map(taskRow).join('')}</ul>
        <form class="staff-row staff-coord-add-task" data-add-task>
          <label class="field"><span class="sr-only">New to-do</span><input name="text" required maxlength="300" placeholder="Add a to-do"></label>
          <label class="field">Due date<input required type="date" name="due_date"></label>
          ${assignmentField()}
          ${iconButton('plus','Add to-do',{type:'submit'})}</form></section>
      <div data-documents></div>
      ${project.previous?`<section class="staff-section staff-coord-previous"><h3>Last year · ${esc(project.previous.year_name)}</h3>
        ${project.previous.learnings?`<p class="staff-coord-prewrap">${esc(project.previous.learnings)}</p>`:'<p class="muted">No learnings were recorded last year.</p>'}
        <a href="#team/coord/project/${esc(project.previous.id)}">Open last year’s project</a></section>`:''}`;
    if(draft)content.querySelector('[data-add-task]').replaceWith(draft);
    bind();
    if(focused?.isConnected&&content.contains(focused))focused.focus({preventScroll:true});
  }
  async function restoreProject(revision){
    const restored=await write(archivePath,{archived:false,revision},'POST');
    rememberEdit(me.user,'Restored project · '+restored.title,archivePath,{revision},restored,{archived:true},{archived:false},'POST','coord/projects/'+projectId);
    if(active()){project={...project,...restored};draw();}
    else if(location.hash==='#team/coord')location.hash='#team/coord/project/'+projectId;
    notice('Project restored.');
  }
  async function changeTask(task,done){
    if(pendingTasks.has(task.id))throw new Error('This task is already being saved.');
    const selector=`[data-task="${CSS.escape(task.id)}"]`;
    const box=content.querySelector(selector);
    const focused=box&&document.activeElement===box;
    pendingTasks.add(task.id);
    if(active()&&box)box.disabled=true;
    try{
      const updated=await write('coord/tasks/'+task.id,{done,revision:task.revision});
      project.tasks=project.tasks.map(row=>row.id===updated.id?updated:row);
      return updated;
    }catch(error){
      if([403,404,409].includes(error.status)&&active()){
        await load().catch(()=>{});
        throw new Error('This task changed. Review the current list.');
      }
      throw error;
    }finally{
      pendingTasks.delete(task.id);
      if(active()){
        draw();
        if(focused&&document.activeElement===document.body)content.querySelector(selector)?.focus({preventScroll:true});
      }
    }
  }
  async function save(fields){
    try{
      const path='coord/projects/'+project.id;
      const saved=await write(path,{...fields,revision:project.revision});
      rememberEdit(me.user,'Changed stage · '+project.title+' · '+stageLabel(saved.stage),path,project,saved,{stage:project.stage},fields);
      project={...project,...saved};return true;
    }
    catch(error){
      if(error.current){project={...project,...error.current};notice('Someone else changed this project. Showing the latest version.');draw();return false;}
      notice(error.message);return false;
    }
  }
  function bind(){
    bindCopyLinks(content,active);
    content.querySelector('[data-act=edit]').onclick=()=>projectDialog(dialogs,me,project,async result=>{project={...project,...result};if(active())draw();});
    content.querySelectorAll('[data-act=edit]:not(.icon-button)').forEach(control=>control.onclick=content.querySelector('.icon-button[data-act=edit]').onclick);
    content.querySelector('[data-act=archive]')?.addEventListener('click',async()=>{
      const revision=project.revision;
      if(!await confirmAction(`Archive “${project.title}”? You can restore it from Planning.`,{label:'Archive project'}))return;
      if(!active())return;
      try{
        const archived=await write(archivePath,{archived:true,revision},'POST');
        session.coordYear=archived.year_id;
        if(active())location.hash='#team/coord';
        rememberEdit(me.user,'Archived project · '+archived.title,archivePath,{revision},archived,{archived:false},{archived:true},'POST','coord/projects/'+projectId);
      }
      catch(error){notice(error.message);}
    });
    content.querySelectorAll('[data-stage-choice]').forEach(control=>control.onclick=async()=>{
      if(control.dataset.stageChoice===project.stage)return;
      if(await save({stage:control.dataset.stageChoice})&&active())draw();
    });
    content.querySelectorAll('[data-task]').forEach(box=>box.onchange=async()=>{
      const task=project.tasks.find(row=>row.id===box.dataset.task);
      try{
        const updated=await changeTask(task,box.checked);
        rememberTask(me.user,task,updated,'done');
      }catch(error){notice(error.message);}
    });
    content.querySelectorAll('[data-remove-task]').forEach(control=>control.onclick=async()=>{
      const task=project.tasks.find(row=>row.id===control.dataset.removeTask);
      if(!await confirmAction(`Remove “${task.text}” from the to-do list?`,{label:'Remove item',danger:true}))return;
      try{
        const removed=await write('coord/tasks/'+task.id,{revision:task.revision},'DELETE');
        rememberTask(me.user,task,removed,'delete');
        project.tasks=project.tasks.filter(row=>row.id!==task.id);if(active())draw();}
      catch(error){notice(error.message);}
    });
    content.querySelectorAll('[data-edit-task]').forEach(control=>control.onclick=()=>{
      const task=project.tasks.find(row=>row.id===control.dataset.editTask);
      formDialog(dialogs,'Edit to-do',`<label class="field">Item<input name="text" required maxlength="300" value="${esc(task.text)}"></label>
        <label class="field">Due date<input required type="date" name="due_date" value="${esc(task.due_date??'')}"></label>${assignmentField(task)}`,async form=>{
        const updated=await write('coord/tasks/'+task.id,{...taskFields(form),revision:task.revision});
        rememberTask(me.user,task,updated,'edit');
        project.tasks=project.tasks.map(row=>row.id===updated.id?updated:row);
        if(active())draw();
      });
    });
    const add=content.querySelector('[data-add-task]');
    if(!add.hasAttribute('data-protected-input'))protectInput(add);
    add.onsubmit=async event=>{
      event.preventDefault();
      const form=new FormData(add);
      const submit=add.querySelector('[type=submit]');
      if(submit.disabled)return;
      submit.disabled=true;
      try{
        const task=await write('coord/projects/'+project.id+'/tasks',taskFields(form),'POST');
        rememberTask(me.user,null,task,'add');
        project.tasks=[...project.tasks,task];
        add.reset();submit.disabled=false;
        if(active()){draw();content.querySelector('[data-add-task] input[name=text]')?.focus({preventScroll:true});}
      }catch(error){notice(error.message);submit.disabled=false;}
    };
    documents??=projectDocuments({project,me,dialogs,active,read,write,onEdit:(field,value)=>{
      project[field]=value;
    },onRevision:revision=>{if(project.revision+1===revision)project.revision=revision;}});
    content.querySelector('[data-documents]').replaceWith(documents.root);
    documents.start();
    if(documentField){
      const section=documents.root.querySelector(`[data-project-document="${CSS.escape(documentField)}"]`);
      if(section){section.focus({preventScroll:true});section.scrollIntoView({block:'start'});}
      documentField=null;
    }
  }
  content.innerHTML=title()+'<p role="status" class="muted">Loading project…</p>';
  const showError=error=>{
    project=null;
    content.innerHTML=title()+empty(error.status===404?'This project could not be found.':error.message,linkButton('Back to Planning','#team/coord'));
  };
  try{await load();}
  catch(error){if(active())showError(error);}
  watchStaff(content,{active,signal:listen.signal,ready:()=>!pendingTasks.size},async canApply=>{
    try{await load(canApply);}
    catch(error){if(canApply()&&[401,403,404].includes(error.status))showError(error);}
  });
}

async function renderYearCalendar(content,dialogs,{me,title,active,session,detail,host,listen}){
  let today=staffDay().date;
  const currentYear=()=>Number(today.slice(0,4))-(today.slice(5,7)<'08'?1:0);
  let year=session.coordCalendarYear??currentYear();
  let view=session.coordCalendarView??'map';
  let filter='',entries=[],statuses={},canEdit=false,request=0,loadingYear=null;
  let calendar,years=[],coaches=[],changeLabels=[],snapshot='',dayView,approvalWriting=false;
  const filters=['On','Off',...calendarCategories];
  const pendingApproval=()=>canEdit&&calendar.released_revision!==calendar.revision;
  const color=category=>'year-color-'+filters.indexOf(category);
  const statusOf=date=>statuses[date]??defaultDayStatus(date);
  const entriesOn=date=>entries.filter(entry=>(view!=='list'||calendarAgendaEntry(entry))&&
    (!filter||entry.category===filter)&&entry.start_date<=date&&entry.end_date>=date);
  const entryLabel=entry=>entry.title||entry.category;
  function entryDates(entry,date){
    if(date.slice(5,7)!=='08')return dateRange(entry.start_date,entry.end_date);
    const first=date.slice(0,7)+'-01',last=date.slice(0,7)+'-31';
    return dateRange(entry.start_date<first?first:entry.start_date,entry.end_date>last?last:entry.end_date);
  }
  const preview=document.createElement('div');
  preview.id='year-day-preview';
  preview.className='year-day-preview';
  preview.setAttribute('popover','manual');
  preview.setAttribute('role','tooltip');
  preview.hidden=true;
  dialogs.append(preview);
  let previewAnchor;
  function hidePreview(){
    if(!previewAnchor)return;
    previewAnchor.removeAttribute('aria-describedby');
    previewAnchor=null;
    if(preview.isConnected)preview.hidePopover?.();
    preview.hidden=true;
  }
  function positionPreview(){
    if(!previewAnchor)return;
    const rect=previewAnchor.getBoundingClientRect(),gap=1,margin=8;
    const scrollport=content.closest('#page-scroll')?.getBoundingClientRect();
    if(scrollport&&(rect.bottom<=scrollport.top||rect.top>=scrollport.bottom)){
      hidePreview();
      return;
    }
    preview.style.maxHeight='';
    const below=window.innerHeight-rect.bottom-gap-margin,above=rect.top-gap-margin;
    const placeBelow=preview.offsetHeight<=below||below>=above;
    preview.style.maxHeight=Math.max(0,placeBelow?below:above)+'px';
    preview.style.left=Math.max(margin,Math.min(rect.left,document.documentElement.clientWidth-preview.offsetWidth-margin))+'px';
    preview.style.top=(placeBelow?rect.bottom+gap:rect.top-gap-preview.offsetHeight)+'px';
  }
  function showPreview(control){
    if(!active()||content.inert||dialogs.querySelector('dialog[open]'))return;
    hidePreview();
    const date=control.dataset.date,status=statusOf(date);
    const rows=entriesOn(date);
    preview.innerHTML=`<strong>${esc(longDate(date))}</strong>
      <p>${status==='None'?'No work status':esc(status==='On'?'Working day':'Day off')}</p>
      ${rows.length?`<ul>${rows.map(entry=>`<li><strong>${esc(entryLabel(entry))}</strong>
        <small>${entry.title?esc(entry.eventCategory||entry.category)+' · ':''}${esc(entryDates(entry,date))}</small></li>`).join('')}</ul>`:
        '<p class="muted">No matching entries.</p>'}`;
    previewAnchor=control;
    control.setAttribute('aria-describedby',preview.id);
    preview.hidden=false;
    preview.showPopover?.();
    positionPreview();
  }
  window.addEventListener('resize',positionPreview,listen);
  let previewFrame=0;
  document.addEventListener('scroll',()=>{
    if(!previewAnchor||previewFrame)return;
    previewFrame=requestAnimationFrame(()=>{previewFrame=0;positionPreview();});
  },{...listen,capture:true,passive:true});
  document.addEventListener('keydown',event=>{
    if(event.key!=='Escape'||!previewAnchor)return;
    event.preventDefault();
    event.stopPropagation();
    hidePreview();
  },{...listen,capture:true});
  listen.signal.addEventListener('abort',hidePreview,{once:true});
  function monthGrid({first,prefix,name,offset}){
    const count=new Date(Date.UTC(year,8+offset,0)).getUTCDate();
    let days='';
    for(let day=1;day<=count;day++){
      const date=prefix+'-'+String(day).padStart(2,'0');
      const dayStatus=statusOf(date);
      const status=dayStatus!=='None'&&(!filter||filter===dayStatus)?dayStatus:'';
      const matches=entriesOn(date);
      const labels=matches.map(entryLabel).join(', ');
      const categories=new Set(matches.map(entry=>entry.category));
      const dots=[...categories].map(cat=>`<i class="${color(cat)}"></i>`).join('');
      days+=`<button type="button" data-date="${date}" data-status="${status}" aria-label="${esc(longDate(date)+(status?', '+status:'')+(labels?', '+labels:''))}" ${day===1?'style="grid-column-start:'+(first.getUTCDay()+1)+'"':''} ${date===today?'aria-current="date"':''}>${day}<span>${dots}</span></button>`;
    }
    return `<section class="staff-section year-month" data-month="${offset}" tabindex="-1"><h3>${name}</h3><div class="year-days">${['Su','Mo','Tu','We','Th','Fr','Sa'].map(day=>`<small>${day}</small>`).join('')}${days}</div></section>`;
  }
  function monthAgenda({name,offset,rows}){
    return `<section class="staff-section year-agenda-month" data-month="${offset}" tabindex="-1">
      <h3 id="year-agenda-month-${offset}">${name}</h3>
      <table aria-labelledby="year-agenda-month-${offset}">
        <thead><tr><th scope="col">Date</th><th scope="col">Events and days off</th></tr></thead>
        <tbody>${rows.map(entry=>{
          const range=dateRange(entry.start_date,entry.end_date);
          const single=entry.start_date===entry.end_date;
          const label=entry.title||(entry.category==='Off'?(single?'Day off':'Days off'):
            entry.category==='On'?(single?'Working day':'Working days'):entry.category);
          const id=entry.id?`${entry.eventCategory?'event':'entry'}-${entry.id}-${entry.date}`:`${entry.category}-${entry.date}`;
          return `<tr><td><button type="button" class="text-button" data-date="${entry.date}" data-agenda-row="${esc(id)}"
            aria-label="${esc(range+' · '+label)}">${esc(range)}</button></td>
            <td><div class="year-agenda-entry"><span class="year-agenda-item"><i aria-hidden="true" class="${color(entry.category)}"></i>
              ${entry.eventCategory?`<a href="#events/${esc(entry.id)}">${esc(label)}</a>`:`<span>${esc(label)}</span>`}</span>
              ${canEdit&&entry.id&&!entry.eventCategory?iconButton('edit','Edit '+label,{
                attributes:`data-agenda-edit="${esc(id)}" data-entry-id="${esc(entry.id)}" aria-haspopup="dialog"`
              }):''}</div></td></tr>`;
        }).join('')}</tbody>
      </table></section>`;
  }
  function draw(){
    if(!active())return;
    hidePreview();
    const totals=calendarTotals(year,statuses);
    const agenda=view==='list'?calendarAgenda(year,entries,statuses,filter):null;
    const categories=agenda?filters.filter(category=>category!=='Bible Study'):filters;
    const months=Array.from({length:13},(_,offset)=>{
      const first=new Date(Date.UTC(year,7+offset,1)),prefix=first.toISOString().slice(0,7);
      const name=first.toLocaleDateString('en-US',{timeZone:'UTC',month:'long',year:'numeric'});
      return {offset,first,prefix,name,rows:agenda?.filter(entry=>entry.date.startsWith(prefix))};
    }).filter(month=>!agenda||month.rows.length);
    const myApproval=coaches.find(coach=>coach.user_id===me.user);
    const pending=pendingApproval();
    const approvals=coaches.filter(coach=>coach.approved).length;
    const ready=approvals>=calendarApprovalsRequired;
    const canApprove=myApproval&&!myApproval.approved;
    const teamStatus=calendar.released_at?'The team sees the last released calendar.':'The team will see this calendar after release.';
    const approvalState=ready?'Ready to release':'Waiting for coach approvals';
    const changeList=labels=>`<ul class="year-change-list">${labels.map(label=>`<li>${esc(label)}</li>`).join('')}</ul>`;
    const disabled=approvalWriting?'disabled':'';
    content.innerHTML=title()+`<section class="staff-section"><div class="staff-row staff-between"><h2>Year calendar · ${year}–${year+1}</h2><div class="staff-row">
      ${years.length>1?`<label>Calendar year <select data-year-picker>${years.map(y=>option(String(y),y+'–'+(y+1),String(year))).join('')}</select></label>`:''}
      ${canEdit?button('Prepare a year','prepare-year'):''}${canEdit?button('+ Entry','add','','primary'):''}</div></div>
      ${pending?`<details data-calendar-approvals><summary>Coach approvals (${approvals} of ${calendarApprovalsRequired} required)</summary>
        <p>Any ${calendarApprovalsRequired} current coaches can approve the draft for release. Editing it requires fresh approvals.</p>
        <ul>${coaches.map(coach=>`<li>${esc(coach.name)} · ${coach.approved?'Approved':'No approval yet'}</li>`).join('')}</ul>
        ${myApproval?.approved?button('Withdraw approval','withdraw',disabled):''}</details>`:'<p>Released team calendar</p>'}
      <p>Aug ${year} – Jul ${year+1} · ${totals.On} ${totals.On===1?'day':'days'} on · ${totals.Off} ${totals.Off===1?'day':'days'} off</p>
      <div class="staff-row staff-between">
        <div class="staff-row" role="group" aria-label="Calendar view">
          ${[['map','Map'],['list','List']].map(([key,label])=>`<button type="button" class="button outline" data-year-view="${key}" aria-pressed="${view===key}">${label}</button>`).join('')}
        </div>
        <label class="staff-row">Jump to month<select data-month-picker ${months.length?'':'disabled'}><option value="">Choose a month</option>${months.map(({offset,name})=>option(String(offset),name,'')).join('')}</select></label>
      </div>
      </section>
        ${pending?`<section class="staff-row staff-between year-approval year-approval-card" aria-label="Calendar approval" tabindex="-1">
          <div class="year-approval-copy"><h3>Draft calendar · ${approvalState}</h3>
            <p>${teamStatus}</p>
            ${changeLabels.length?`<p><strong>${calendar.released_at?'Changes since release':'Changes for the first release'}</strong></p>
              ${changeList(changeLabels.slice(0,2))}
              ${changeLabels.length>2?button('View all '+changeLabels.length+' changes','review-changes','aria-haspopup="dialog"','text-button'):''}`:
              `<p>${calendar.released_at?'The draft matches the released schedule.':'This draft uses the default schedule and any released August dates.'}</p>`}
          </div>
          ${canApprove||ready?`<div class="staff-row year-approval-actions">
            ${canApprove?button('Approve calendar','approve',disabled,ready?'outline':'primary'):''}
            ${ready?button('Release calendar','release',disabled,'primary'):''}
          </div>`:''}
        </section>`:''}
      <div class="year-legend">
        <div class="staff-row" role="group" aria-label="Category filter">${['',...categories].map(cat=>`<button class="button outline" data-category="${esc(cat)}" aria-pressed="${cat===filter}">${cat?`<i class="${color(cat)}"></i>`:''}${esc(cat||'All')}</button>`).join('')}</div>
      </div>
      <div data-year-months class="${agenda?'year-agenda':'year-months'}">${months.map(agenda?monthAgenda:monthGrid).join('')||
        '<p class="muted" role="status">No matching calendar entries.</p>'}</div>`;
    content.querySelector('[data-month-picker]').onchange=event=>{
      if(!event.target.value)return;
      const month=content.querySelector('[data-month="'+event.target.value+'"]');
      reveal(month);
      event.target.value='';
    };
    for(const el of content.querySelectorAll('[data-year-view]'))el.onclick=()=>{
      if(el.dataset.yearView===view)return;
      view=session.coordCalendarView=el.dataset.yearView;
      if(view==='list'&&filter==='Bible Study')filter='';
      draw();
      content.querySelector(`[data-year-view="${view}"]`).focus({preventScroll:true});
    };
    for(const el of content.querySelectorAll('[data-category]'))el.onclick=()=>{
      filter=el.dataset.category;
      draw();
      content.querySelector(`[data-category="${CSS.escape(filter)}"]`).focus({preventScroll:true});
    };
    for(const el of content.querySelectorAll('[data-date]')){
      el.onclick=()=>openDay(el.dataset.date);
      if(agenda)continue;
      el.onpointerenter=event=>{
        if(event.pointerType!=='touch')showPreview(el);
      };
      el.onpointerleave=()=>{if(previewAnchor===el&&!el.matches(':focus-visible'))hidePreview();};
      el.onfocus=()=>{if(el.matches(':focus-visible'))showPreview(el);};
      el.onblur=()=>{if(previewAnchor===el)hidePreview();};
    }
    for(const el of content.querySelectorAll('[data-agenda-edit]'))el.onclick=()=>{
      const entry=entries.find(row=>row.id===el.dataset.entryId&&!row.eventCategory);
      if(entry)edit(entry.start_date,entry,el);
    };
    const picker=content.querySelector('[data-year-picker]');
    if(picker)picker.onchange=()=>{year=Number(picker.value);void load();};
    const prepare=content.querySelector('[data-act=prepare-year]');
    if(prepare)prepare.onclick=()=>formDialog(dialogs,'Prepare a calendar year',
      `<label class="field">Starting year<input name="year" type="number" min="1900" max="9998" required value="${Math.max(...years)+1}"></label>`,
      async form=>{
        const next=Number(form.get('year'));
        await write('coord/calendar/draft',{year:next},'POST');
        year=next;await load();
      });
    const review=content.querySelector('[data-act=review-changes]');
    if(review)review.onclick=()=>{
      const dialog=modal(dialogs,'Calendar changes',changeList(changeLabels));
      dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
      showDialog(dialog);
    };
    const approvalControls=content.querySelectorAll('[data-act=approve],[data-act=withdraw],[data-act=release]');
    for(const action of ['approve','withdraw','release']){
      const control=content.querySelector('[data-act='+action+']');
      if(control)control.onclick=async()=>{
        const reviewed={year,revision:calendar.revision};
        approvalWriting=true;
        for(const item of approvalControls)item.disabled=true;
        try{
          await write('coord/calendar/'+action,reviewed,'POST');
          if(active())notice({approve:'Calendar approved.',withdraw:'Calendar approval withdrawn.',release:'Calendar released to the team.'}[action]);
        }catch(error){notice(error.message);}
        finally{
          approvalWriting=false;
          if(active()&&year===reviewed.year)await load();
          else for(const item of content.querySelectorAll('[data-act=approve],[data-act=withdraw],[data-act=release]'))item.disabled=false;
        }
      };
    }
    const add=content.querySelector('[data-act=add]');
    if(add)add.onclick=()=>edit(today>=year+'-08-01'&&today<=(year+1)+'-08-31'?today:year+'-08-01');
  }
  function reveal(element){
    element.style.scrollMarginTop=content.querySelector('.year-legend').offsetHeight+8+'px';
    element.focus({preventScroll:true});
    element.scrollIntoView({block:'start'});
  }
  async function showToday(){
    today=staffDay().date;
    if(view==='list'){
      view=session.coordCalendarView='map';
      if(calendar&&loadingYear===null)draw();
    }
    const day=content.querySelector(`[data-date="${today}"]`);
    if(day&&loadingYear===null){
      delete host.dataset.coordCalendarToday;
      if(!day.hasAttribute('aria-current'))draw();
      reveal(content.querySelector(`[data-date="${today}"]`));
      return;
    }
    if(loadingYear===currentYear())return;
    if(calendar&&!years.includes(currentYear())){
      delete host.dataset.coordCalendarToday;
      notice('Today is outside the available calendars.');
      return;
    }
    year=currentYear();
    session.coordCalendarYear=year;
    await load();
  }
  host.addEventListener('coordcalendartoday',()=>{
    void showToday();
  },listen);
  function openDay(date){
    hidePreview();
    const rows=()=>entriesOn(date);
    const coversDate=term=>term&&weekOfDate(term,date)>=1&&weekOfDate(term,date)<=term.weeks;
    const past=me.terms.find(term=>term.participated&&!term.active&&term.start_date<=today&&coversDate(term));
    const path=coversDate(me.term)?'#team/sheet/date/'+date:past?
      `#team/sheet/archive/${past.id}/${weekOfDate(past,date)}/${date}`:null;
    const timesheet=path?linkButton('Open in Timesheet',path):'<small>No timesheet covers this date.</small>';
    const dialog=modal(dialogs,longDate(date),'<div class="stack" data-day-entries></div>');
    const body=dialog.querySelector('[data-day-entries]');
    function update(){
      const current=statusOf(date);
      const next=current==='On'?(calendarWeekend(date)?'None':'Off'):'On';
      const statusControl=canEdit?button('Set to '+next,'day-status','data-status="'+next+'"'):'';
      const markup=`<div class="staff-row staff-between"><strong>Day status · ${current}</strong>${statusControl}</div>
        ${pendingApproval()?`<div class="staff-row staff-between year-approval"><strong>Draft calendar</strong>${button('Review calendar approval','review-approval')}</div>`:''}
        ${rows().map(entry=>`<div class="staff-row staff-between"><div><strong>${esc(entryLabel(entry))}</strong><div>${entry.title?esc(entry.eventCategory||entry.category)+' · ':''} ${esc(entryDates(entry,date))}</div></div>${entry.eventCategory?linkButton('View event','#events/'+entry.id,'text-button'):canEdit?button('Edit','edit','data-id="'+esc(entry.id)+'"'):''}</div>`).join('')||'<p>No matching entries.</p>'}${timesheet}${canEdit?button('+ Entry','add'):''}`;
      if(markup===previousMarkup)return;
      previousMarkup=markup;
      body.innerHTML=markup;
    }
    let previousMarkup;
    dayView={dialog,update};
    update();
    dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
    body.onclick=async event=>{
      const control=event.target.closest('a,[data-act]');
      if(!control)return;
      if(control.dataset.act==='review-approval'){
        dialog.addEventListener('close',()=>{
          const approval=content.querySelector('.year-approval-card');
          (approval?.querySelector('.year-approval-actions button')??approval)?.focus();
        },{once:true});
        dialog.close();
        return;
      }
      if(control.dataset.act==='day-status'){
        control.disabled=true;
        try{
          const path='coord/calendar/day-status',before={year,date,status:statusOf(date)},after={year,date,status:control.dataset.status};
          const saved=await write(path,{...after,revision:calendar.revision});
          rememberEdit(me.user,'Calendar · '+date+' · '+after.status,path,calendar,saved,before,after,'PUT',path+'/'+year);
        }
        catch(error){notice(error.message);}
        finally{control.disabled=false;}
        if(active())await load();
        return;
      }
      dialog.close();
      if(control.dataset.act)edit(date,rows().find(entry=>entry.id===control.dataset.id));
    };
    showDialog(dialog);
  }
  function edit(date,entry,opener){
    const path='coord/calendar'+(entry?'/'+entry.id:'');
    const dialog=formDialog(dialogs,entry?'Edit calendar entry':'Add calendar entry',`
      <label class="field">Title (optional)<input name="title" maxlength="160" value="${esc(entry?.title??'')}"></label>
      <label class="field">Category<select name="category">${calendarCategories.map(cat=>option(cat,cat,entry?.category||(calendarCategories.includes(filter)?filter:'Other'))).join('')}</select></label>
      <label class="field">Start date<input type="date" name="start_date" required value="${entry?.start_date??date}"></label>
      <label class="field">End date<input type="date" name="end_date" required value="${entry?.end_date??date}"></label>`,async form=>{
        const fields={...Object.fromEntries(form),year};
        const saved=await write(path,{...fields,revision:entry?.revision},entry?'PUT':'POST');
        if(entry)rememberEdit(me.user,'Edited calendar · '+(fields.title||fields.start_date),path,entry,saved,
          {year:entry.calendar_year??year,title:entry.title,category:entry.category,start_date:entry.start_date,end_date:entry.end_date},fields);
        else rememberEdit(me.user,'Added calendar entry · '+(fields.title||fields.start_date),path+'/'+saved.id,{revision:-1},saved,null,{restore:true});
        await load();
      },{actions:entry?button('Delete entry','delete','','danger'):''});
    if(opener)dialog.addEventListener('close',()=>{
      if(!active()||opener.isConnected)return;
      const replacement=content.querySelector(`[data-agenda-edit="${CSS.escape(opener.dataset.agendaEdit)}"]`)??content.querySelector('[data-act=add]');
      replacement?.focus({preventScroll:true});
    },{once:true});
    if(entry)dialog.querySelector('[data-act=delete]').onclick=async()=>{
      if(!await confirmAction('Delete '+(entry.title||'this '+entry.category+' entry')+' from the staff calendar?',{label:'Delete entry',danger:true}))return;
      try{
        const removed=await write(path,{revision:entry.revision},'DELETE');
        rememberEdit(me.user,'Deleted calendar entry · '+(entry.title||entry.start_date),path,entry,removed,{restore:true},null);
        dialog.close();await load();
      }
      catch(error){dialog.querySelector('[role=status]').textContent=error.message;}
    };
  }
  async function load(background=false,canApply){
    const current=background?request:++request;
    if(!background){
      hidePreview();
      loadingYear=year;
      if(content.querySelector('[data-year-months]'))content.inert=true;
      else content.innerHTML=title()+'<p role="status">Loading year calendar…</p>';
    }
    try{
      const result=await api('staff/coord/calendar?'+(background||!calendar?'preferred=':'year=')+year,{signal:listen.signal});
      if(current!==request||!active()||canApply&&!canApply())return;
      const next=JSON.stringify(result);
      if(background&&snapshot===next)return;
      snapshot=next;
      ({entries,statuses={},canEdit,years,coaches,calendar}=result);
      changeLabels=calendarChangeLabels(result.changes);
      if(!calendar){if(dayView?.dialog.open)dayView.dialog.close();content.innerHTML=title()+empty('No calendar has been released yet.');return;}
      year=calendar.year;
      session.coordCalendarYear=year;
      const focused=background&&content.contains(document.activeElement)?document.activeElement:null;
      const attribute=['data-agenda-row','data-agenda-edit','data-date','data-category','data-year-view','data-month','data-month-picker','data-year-picker','data-act'].find(key=>focused?.hasAttribute(key));
      const approvalsExpanded=content.querySelector('[data-calendar-approvals]')?.open;
      draw();
      if(approvalsExpanded){
        const approvals=content.querySelector('[data-calendar-approvals]');
        if(approvals)approvals.open=true;
      }
      if(attribute)content.querySelector(`[${attribute}="${CSS.escape(focused.getAttribute(attribute))}"]`)?.focus({preventScroll:true});
      if(dayView?.dialog.open)dayView.update();
      if(host.dataset.coordCalendarToday){
        delete host.dataset.coordCalendarToday;
        content.inert=false;
        const day=content.querySelector('[data-date][aria-current="date"]');
        if(day)reveal(day);
        else notice('Today is outside the available calendars.');
      }
    }catch(error){
      if(current===request&&active()&&(!canApply||canApply())&&(!background||[401,403,404].includes(error.status))){
        snapshot='';
        hidePreview();
        if(dayView?.dialog.open)dayView.dialog.close();
        content.innerHTML=title()+empty(error.message);
      }
    }
    finally{if(!background&&current===request){loadingYear=null;content.inert=false;}}
  }
  if(detail==='today')host.dataset.coordCalendarToday='1';
  if(host.dataset.coordCalendarToday)await showToday();
  else await load();
  watchStaff(content,{active,signal:listen.signal,ready:()=>loadingYear===null&&!approvalWriting,
    allowDialog:dialog=>dialog===dayView?.dialog,interval:5000},canApply=>load(true,canApply));
}
