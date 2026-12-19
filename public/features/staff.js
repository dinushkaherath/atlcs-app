import {mountTeamHistory,forgetTeamHistory,sameBlock,changesBetween} from './team-history.js';
import {teamHref} from '../team-routes.js';
import {detectedZone,timesheetClock} from './timesheet-zone.js';
import {api,staffDeviceAccount,staffDeviceData,staffEditHistory} from '../api.js';
import {keyboardShortcutsEnabled,esc,empty,heading,icon,iconButton,shareLinkButton,linkButton,confirmAction,showDialog} from '../ui.js';
import {staffZone,appointmentCategoryId,addDays,clock,currentWeek,days,due,dueLabel,goals,hours,sortActivityResults,staffDay,staffDayParts,staffDragOffset,overlap,std,totals,weekday,weekOfDate,weekStart} from '../staff-calc.js';
import {jsonRequest,protectInput} from './forms.js';
import {alignTimeLabels,bindGrid,grid,gridViewport,previewGridEdit,updateBlockLabels} from './staff-grid.js';
import {bindCharts,hoursTable,minimumLabel,personalCsv,reportDialog,summaryView,teamPrint,teamView,weeklyReport} from './staff-reports.js';
import {categoryDialog,managementView,needsStandardSetup,preferencesDialog,settingsView,standardSetupButton,standardSetupDialog,templateTotals,termDialog,termPresetsDialog,termsView,visibilityDialog} from './staff-settings.js';
import {renderStudents,studentEditor,studentPicker} from './staff-students.js';
import {staffSheetRoute,activityStaffNames,additionalStaffField,bindStaffPicker,refreshStaffPicker,button,categoryLabel,color,confirmEmptyAppointmentDelete,durationOptions,formDialog,hourLabel,legend,localDate,modal,option,redrawStaff,staffDataChanged,stat,suggestions,timeInput,timeRange,staffTime,watchStaff,weekLabel,weekOptions} from './staff-ui.js';

const write=(path,data,method='PUT')=>api('staff/'+path,jsonRequest(method,data));
const read=path=>api('staff/'+path);
const uuid=()=>crypto.randomUUID();
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
const defaultZoom=1.6;
const sharedTeamPages=new Map([
  ['today/team','Team’s day'],
  ['todo','Team to-dos'],
  ['students','Student directory'],
  ['events','Team events'],
  ['coor','Planning'],
  ['coor/calendar','Year calendar']
]);
const editControl='input,select,textarea,[contenteditable]';
const initialWeek=(term,week)=>({term_id:term.id,week,revision:0,counted:1,sickness:0,fatigue:0,notes:'',submitted_at:null,entries:[]});
// Older offline weeks projected an Off or Sick mark onto the activity status.
const restoreAttendance=entries=>entries.map(entry=>{
  if(!entry.recorded_status)return entry;
  const {recorded_status,...rest}=entry;
  return {...rest,status:entry.status==='absent'?recorded_status:entry.status};
});
const weekFields=({sickness,fatigue,notes,counted,revision})=>({sickness,fatigue,notes,counted,revision});
const dayOf=entry=>entry.weekday??weekday(entry.date);
const attendanceMarks=['absent','tardy','done'];
const levelLabel={planned:'Planned',done:'Done',tardy:'Tardy',absent:'Absent'};
const formatTimestamp=(value,timeZone)=>new Intl.DateTimeFormat('en-US',{timeZone,dateStyle:'medium',timeStyle:'short'}).format(value);
const small=matchMedia('(max-width: 700px)');
const calendarSelect=markup=>small.matches?`<span class="staff-select-shell">${markup}${icon('chevron-down')}</span>`:markup;
const deviceKey=key=>'acs:staff-ui:'+key;
const loadPref=(key,fallback)=>{try{return JSON.parse(localStorage.getItem(deviceKey(key)))??fallback;}catch{return fallback;}};
const savePref=(key,value)=>{try{localStorage.setItem(deviceKey(key),JSON.stringify(value));}catch{}};
const removesMark=(before,after)=>Boolean(before&&before!=='planned'&&before!==after);
function confirmStatusChange(entries,next){
  const marked=entries.filter(entry=>removesMark(entry.status,next));
  if(!marked.length)return true;
  const clear=next==='planned';
  const description=marked.length===1?`the ${levelLabel[marked[0].status]} mark on ${marked[0].title||'this activity'}`:
    `the marks on ${marked.length} activities`;
  return confirmAction(clear?`Clear ${description}?`:`Replace ${description} with ${levelLabel[next]}?`,
    {label:clear?'Clear mark':'Mark '+levelLabel[next]});
}
function draftHistory(initial){
  const states=[initial];
  let index=0;
  return {
    peek(step){return states[index+step];},
    can(step){return Boolean(states[index+step]);},
    record(state){
      if(JSON.stringify(state)===JSON.stringify(states[index]))return;
      states.splice(index+1,Infinity,state);
      if(states.length>81)states.shift();
      index=states.length-1;
    },
    move(step){
      if(!this.can(step))return;
      index+=step;
      return states[index];
    }
  };
}
function historySuggestions(entries,categories,key){
  const choices=new Map();
  for(const entry of [...entries].sort((a,b)=>(b.date??'').localeCompare(a.date??'')||b.start_minute-a.start_minute)){
    const name=entry[key]?.trim(),normalized=name?.toLowerCase();
    if(!normalized)continue;
    const cat=categories.find(cat=>cat.id===entry.category_id);
    if(!cat||cat.archived_at)continue;
    if(!choices.has(normalized))choices.set(normalized,{label:name,entry,count:0,detail:key==='title'?
      `${cat.code} · ${hours((entry.end_minute-entry.start_minute)/60)}h${entry.person?' · '+entry.person:''}`:
      `${entry.title||cat.name} · ${cat.code}`});
    choices.get(normalized).count++;
  }
  return [...choices.values()].sort((a,b)=>b.count-a.count);
}

function showEntryDetails(dialogs,me,entry,range=timeRange){
  const dialog=modal(dialogs,entry.title||categoryLabel(me.categories.find(c=>c.id===entry.category_id)),
    `<p>${range(entry)}${entry.status?' · '+levelLabel[entry.status]:''}</p>
    ${activityStaffNames(me,entry)?`<p>Staff: ${esc(activityStaffNames(me,entry))}</p>`:''}
    ${entry.students?.length?`<div class="staff-row">${entry.students.map(student=>linkButton(student.name,'#team/students/'+student.id)).join('')}</div>`:
      entry.person?`<p>With ${esc(entry.person)}</p>`:''}${entry.event_id?linkButton('Open event','#events/'+entry.event_id):''}${entry.note?`<p class="staff-note">${esc(entry.note)}</p>`:''}`);
  dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();showDialog(dialog);
}

function weekColumns(start,row,parts,now){
  const marks=JSON.parse(row.day_statuses??'{}');
  return days.map((name,index)=>{
    const date=addDays(start,index);
    return {name,index,date,mark:marks[date]==='off'?'Off':marks[date]==='sick'?'Sick':'',current:date===now.date,showHours:true,entries:parts.filter(entry=>entry.date===date)};
  });
}

const pastTerms=me=>me.terms.filter(term=>term.participated&&!term.active&&term.start_date<=staffDay().date);
async function renderPastTerms(host,dialogs,id,weekValue,entryId,listen,active){
  const back=backLink('#team/sheet','Back to timesheet');
  host.innerHTML=back+'<p role="status">Loading past terms…</p>';
  let state,day,drawCalendar;
  small.addEventListener('change',()=>drawCalendar?.(),listen);
  async function load(canApply){
    const current=()=>active()&&(!canApply||canApply());
    const get=path=>api('staff/'+path,listen);
    try{
      const me=await get('me'),terms=pastTerms(me);
      if(!current())return;
      if(!id){
        if(canApply&&!staffDataChanged(state,terms))return;
        state=terms;
        const description=terms.length?'Choose a term to review your activities and timesheets by week.':'';
        const dateFormat=new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeZone:'UTC'});
        const rows=terms.map(term=>`<li><a href="#team/sheet/archive/${esc(term.id)}/1">
          <span><strong>${esc(term.name)}</strong><small>Started ${dateFormat.format(new Date(term.start_date+'T00:00:00Z'))}</small></span>
          ${icon('next')}</a></li>`).join('');
        redrawStaff(host,()=>{host.innerHTML=back+heading('Past terms',description)+(rows?`<ul class="staff-archive-list">${rows}</ul>`:empty('You have no past timesheets.'));});
        return;
      }
      const term=terms.find(t=>t.id===id),week=Number(weekValue||1);
      if(!term){
        state=null;drawCalendar=null;
        host.innerHTML=back+empty('Past term unavailable.');
        return;
      }
      const archiveWeek=n=>get(`archive/${term.id}/${n}`);
      const [row,prior]=await Promise.all([archiveWeek(week),week>1?archiveWeek(week-1):null]);
      if(!current())return;
      const latest=[term,row,prior,me.categories,me.settings,me.templates];
      if(canApply&&!staffDataChanged(state,latest))return;
      state=latest;
      const start=weekStart(term,week),now=staffDay();
      const parts=staffDayParts([...(prior?.entries??[]).filter(entry=>entry.end_minute>1680&&dayOf(entry)===6),...row.entries]);
      const columns=weekColumns(start,row,parts,now);
      const linkedDay=columns.find(col=>col.date===entryId||col.entries.some(entry=>entry.id===entryId));
      day??=linkedDay?.index??0;
      const left=host.querySelector('.staff-grid-overflow')?.scrollLeft??0;
      redrawStaff(host,()=>{
        host.innerHTML=linkButton('Past terms','#team/sheet/archive')+heading(term.name)+
        `<label class="field">Week<select aria-label="Week">${weekOptions(term,week)}</select></label><div data-archive-grid></div>`+
        weeklyReport(term,week,row,me);
        const calendar=host.querySelector('[data-archive-grid]');
        function drawGrid(){
          calendar.innerHTML=grid({columns,categories:me.categories,selected:new Set(),editable:false,day,phone:small.matches,
            zoom:clamp(Number(loadPref('zoom',defaultZoom))||defaultZoom,.3,4.8),now,format:me.settings.hour_format});
          const overflow=calendar.querySelector('.staff-grid-overflow'),head=calendar.querySelector('.staff-grid-head-clip');
          overflow.onscroll=()=>{head.scrollLeft=overflow.scrollLeft;};
        }
        drawCalendar=drawGrid;
        drawGrid();
        calendar.querySelector('.staff-grid-overflow').scrollLeft=left;
        calendar.onclick=event=>{
          const picker=event.target.closest('[data-act="day"]'),block=event.target.closest('[data-block]');
          if(picker){
            day=Number(picker.dataset.day);
            drawGrid();
            calendar.querySelector(`[data-day="${day}"]`).focus({preventScroll:true});
          }else if(block){
            const part=columns[Number(block.dataset.column)].entries.find(e=>e.id===block.dataset.block);
            const entry=part.whole??part;
            showEntryDetails(dialogs,me,entry);
          }
        };
        if(linkedDay&&!canApply){
          const block=calendar.querySelector(`[data-block="${CSS.escape(entryId)}"]`);
          if(block)block.focus();
          else calendar.querySelector(`[data-heading="${day}"]`)?.setAttribute('data-linked-day','');
        }
        host.querySelector('select').onchange=event=>{location.hash='#team/sheet/archive/'+term.id+'/'+event.target.value;};
      });
    }catch(error){
      if(current()&&(!canApply||[401,403,404].includes(error.status))){
        state=null;drawCalendar=null;
        host.innerHTML=back+empty(navigator.onLine?error.message:'Connect to view past terms.');
      }
    }
  }
  await load();
  watchStaff(host,{active,signal:listen.signal},load);
}

// Keep only the current account's workspace, in memory for this app session.
let workspace;
window.addEventListener('acs-staff-access',event=>{if(!event.detail)workspace=undefined;});
window.addEventListener('acs-staff-denied',()=>{workspace=undefined;forgetTeamHistory();});
window.addEventListener('acs-clear-team-history',forgetTeamHistory);
const backLink=(href,text)=>`<a class="staff-archive-back" href="${href}">${icon('back')}${esc(text)}</a>`;
export async function renderStaff(host,part,label='Team'){
  const account=staffDeviceAccount();
  if(!account||workspace?.account!==account)workspace={account};
  const session=workspace;
  const parts=part.replace(/^calendar\/team(?=\/|$)/,'team').split('/');
  let selectedTermId;
  if(parts[0]==='calendar'&&parts[1]==='term'){
    selectedTermId=parts[2];
    parts.splice(1,2);
  }else if(parts[0]==='calendar'&&parts[1]==='sheet'&&parts[2]===account&&parts[4]){
    // Own shared links use the same editor as the term picker.
    selectedTermId=parts[4];
    parts.splice(1,4,'week',parts[3]);
  }
  const [tab,item,detail,detailWeek,detailTerm,sheetEntry]=parts;
  const isTeam=tab==='team',showTemplate=item==='template';
  const screen=tab==='list'?'todo':['students','today','events','todo','coor'].includes(tab)?tab:isTeam?(showTemplate?'template':'team'):['settings','summary','template','sheet'].includes(item)&&tab==='calendar'?item:tab==='calendar'?'week':'today';
  const pagePath=part==='list'?'todo':part==='coor/calendar/today'?'coor/calendar':part;
  const shareTitle=sharedTeamPages.get(pagePath);
  const selected=new Set();
  const life=new AbortController(),listen={signal:life.signal};
  host.addEventListener('panelhide',()=>life.abort(),{once:true});
  host.classList.add('staff-portal');
  const content=document.createElement('div'),dialogs=document.createElement('div');
  const page=host.closest('#page-scroll');
  const gridView=()=>gridViewport(content,page);
  content.className='staff-content stack';
  host.replaceChildren(content,dialogs);
  const active=()=>host.isConnected&&!host.hidden&&!life.signal.aborted&&staffDeviceAccount()===account;
  if(tab==='calendar'&&item==='archive')return renderPastTerms(content,dialogs,detail,detailWeek,detailTerm,listen,active);
  let me,term,week,current,rows=[],vis,team,teamSchedule,other,studentDirectory=[],offline=false,queue={},syncBusy=false,busy=false;
  let namesRequest,fullWeeks=false;
  const zoneKey='timesheet-zone:'+account;
  const zonedView=['week','sheet','settings','today'].includes(screen);
  let deviceZone=detectedZone();
  let preference=loadPref(zoneKey,null);
  let display=timesheetClock(zonedView&&preference?.device===deviceZone&&preference.local?deviceZone:staffZone);
  // Today draws itself, so it supplies its own redraw for a time zone change.
  const zoned={get display(){return display;},controls:()=>zoneControls(),redraw:null};
  const redrawZone=()=>screen==='today'?zoned.redraw?.():draw();
  const zoneName=()=>deviceZone.replaceAll('_',' ');
  function zoneControls(){
    if(!zonedView||deviceZone===staffZone)return '';
    const local=display.zone!==staffZone;
    if(preference?.device!==deviceZone){
      return `<section class="staff-banner" aria-label="Timesheet time zone"><strong>Use ${esc(zoneName())} time for Today and your timesheet?</strong>
        <span>Activity times and deadlines will use your device’s time zone. Staff days still start at 4 AM in Atlanta.</span>
        <div class="staff-row">${button('Use local time','set-zone','data-value="local"','primary')}${button('Keep Atlanta time','set-zone','data-value="atlanta"')}</div></section>`;
    }
    if(screen==='settings')return `<section class="staff-section"><h2>Timesheet time zone</h2>
      <p>${local?esc(zoneName()):'Atlanta'} · Staff days start at 4 AM in Atlanta.</p>
      <div>${button(local?'Use Atlanta time':'Use '+zoneName()+' time','set-zone',local?'data-value="atlanta"':'data-value="local"')}</div></section>`;
    return local?`<small class="muted">${esc(zoneName())} time · Days start at 4 AM Atlanta time</small>`:'';
  }
  function activityStart(value,index,entry){
    const input=staffTime(value);
    if(display.zone===staffZone)return input;
    const date=addDays(weekStart(term,week),index);
    return display.start(date,input,date===entry.date?entry.start_minute:undefined);
  }
  const startValue=entry=>timeInput(display.minute(entry.date,entry.start_minute));
  const startLabel=()=>display.zone===staffZone?'Starts':'Starts ('+esc(zoneName())+')';
  const deadlineFor=n=>dueLabel(term,n,display.zone);
  let status='',failed=false,day=0,personColumn=0,zoom=clamp(Number(loadPref('zoom',defaultZoom))||defaultZoom,.3,4.8),gridScroll=null;
  let selecting=false,scope='mine',templateScope=isTeam?'team':'mine',templateId,period='average',personal=true,late=2,filter=false;
  const gridTaps={last:null};
  let pendingEditorClose=null;
  let lastWeekdayTap=null;
  let lastDay=0,cursor,clip,focusId='',overlapIndex=-1,dismissOverdue=false,preferredCategory=null;
  let editHistory,undo=[],redo=[],historyMessage='',historyTimer,replaySlot=null;
  let renderedSelection,pendingSelection;
  let focusStudentSearch=false;
  let creatingQuickId=null,quick=null,quickBase=null,quickDetails=null,detailPreview=null,weekNotes=null,refreshTimer;
  let lastTodayTap=-Infinity,todaySelection,teamDayDate,loading=false,refreshError;
  let openAtNow=tab==='calendar'&&item==='now';
  host.addEventListener('panelhide',()=>{
    if(screen==='week'&&term&&gridView()&&!offline){
      session.calendar={term:term.id,week,day,offset:gridView().offset(),
        left:content.querySelector('.staff-grid-overflow')?.scrollLeft??0,rows:fullWeeks?rows:undefined};
    }
  },{once:true});
  const getWeek=(n=week)=>rows.find(row=>row.week===n)??initialWeek(term,n);
  const storedRows=value=>{rows=rows.filter(row=>row.week!==value.week).concat(value);};
  const standard=()=>me.templates.find(template=>template.id===me.standard);
  const standardId=()=>me.templates.find(template=>template.id===me.settings.default_template_id)?.id
    ??me.templates.find(template=>template.owner_id===me.user)?.id
    ??me.templates.find(template=>template.team_default)?.id??me.templates.find(template=>!template.owner_id)?.id??null;
  const currentTemplate=()=>{
    const list=me.templates.filter(template=>templateScope==='team'?!template.owner_id:template.owner_id===me.user);
    return list.find(template=>template.id===templateId)??list.find(template=>template.id===me.standard)
      ??list.find(template=>template.team_default)??list[0];
  };
  const effectiveTemplate=()=>currentTemplate()??{id:null,owner_id:templateScope==='team'?null:me.user,name:templateScope==='team'?'Team week':'Regular week',revision:0,blocks:[]};
  const canTemplate=()=>!offline&&(templateScope==='mine'||me.coach);
  const canWeek=()=>!other&&scope==='mine'&&!getWeek().submitted_at&&(!offline||[current,current-1].includes(week))&&!busy;
  const lookup=id=>me.categories.find(category=>category.id===id);
  const ownRows=()=>rows.flatMap(row=>row.entries);
  const allHistory=()=>[...ownRows(),...me.templates.filter(template=>template.owner_id===me.user).flatMap(template=>template.blocks)];
  const calendarPage=(page,n,termId=selectedTermId)=>termId?`#team/sheet/term/${termId}/${page}/${n}`:`#team/sheet/${page}/${n}`;
  const calendarPath=(n=week)=>calendarPage('week',n);
  const launchSheet=(user,n=week)=>staffSheetRoute(user,term.id,n);
  const rememberCategory=id=>{preferredCategory=id;savePref('category:'+me.user,id);};
  const statusNode=()=>content.querySelector('[data-save-status]');
  const overdue=()=>rows.filter(row=>(screen!=='week'||row.week!==week)&&row.counted&&row.entries.length&&!row.submitted_at&&Date.now()>due(term,row.week))
    .sort((a,b)=>a.week-b.week);
  const inform=(message,error=false)=>{
    status=message;failed=error;
    const node=statusNode();
    if(node){node.textContent=message;node.classList.toggle('staff-error',error);}
  };
  const go=(hash)=>{location.hash=hash;};
  const restoreFocus=(overlapIds)=> {
    if(!focusId)return;
    const selector=`[data-block="${CSS.escape(focusId)}"]`;
    const node=content.querySelector(`[data-column="${day}"]`+selector)??content.querySelector(selector);
    if(node){
      const editor=content.querySelector('.staff-selection');
      if(overlapIds)node.closest('.staff-column').scrollIntoView({block:'nearest',inline:'nearest'});
      else if(quick?.id!==focusId)node.scrollIntoView({block:'nearest',inline:'nearest'});
      const viewport=gridView();
      if(viewport){
        const rect=node.getBoundingClientRect(),top=viewport.top()+8;
        const bottom=Math.min(viewport.bottom(),editor?editor.getBoundingClientRect().top:Infinity)-8;
        let start=rect.top,end=rect.bottom;
        if(overlapIds){
          const blocks=overlapIds.map(id=>node.closest('.staff-column').querySelector(`[data-block="${CSS.escape(id)}"]`).getBoundingClientRect());
          start=Math.min(...blocks.map(block=>block.top));
          end=Math.max(...blocks.map(block=>block.bottom));
          if(end-start>bottom-top){
            // A chain can span hours. Reveal the first time two activities coincide.
            start=blocks[1].top;
            end=Math.min(blocks[0].bottom,blocks[1].bottom);
          }
        }
        const delta=start<top?start-top:Math.max(0,Math.min(end-bottom,start-top));
        if(Math.abs(delta)>1){
          const smooth=quick?.id===focusId&&!overlapIds&&!matchMedia('(prefers-reduced-motion: reduce)').matches;
          page.scrollBy({top:delta,behavior:smooth?'smooth':'instant'});
        }
      }
      node.focus({preventScroll:true});
      node.classList.add('flash');
    }
    focusId='';
  };

  function portalHeader(){
    const share=shareTitle&&!offline?shareLinkButton(teamHref(pagePath),shareTitle,{label:'Share '+shareTitle}):'';
    return `<div class="staff-row staff-between staff-header">${heading(['students','events','todo'].includes(screen)?'Lists':screen==='today'?'Today':screen==='coor'?'Coordination':screen==='team'&&isTeam?'Submissions':screen==='template'&&isTeam?'Team template':'Timesheet')}
      <div class="staff-row">${term&&!['team','students','today','events','todo','coor'].includes(screen)&&!other?iconButton('search','Search team activities',{attributes:'data-act="search" title="Search (/)"'}):''}
      ${share}
      <span role="status" data-save-status class="muted ${failed?'staff-error':''}">${esc(status)}</span></div>
      ${term?.name?`<p class="staff-term-name muted">${esc(term.name)}</p>`:''}</div>`;
  }
  function weekPicker(){
    return `<div class="staff-row staff-week-picker">
      ${iconButton('back','Previous week',{attributes:`data-act="step-week" data-direction="-1" aria-keyshortcuts="[" ${week===1?'disabled':''}`})}
      ${calendarSelect(`<select aria-label="Week" data-act="pick-week">${weekOptions(term,week,small.matches)}</select>`)}
      ${iconButton('next','Next week',{attributes:`data-act="step-week" data-direction="1" aria-keyshortcuts="]" ${week===term.weeks?'disabled':''}`})}
      ${button('Today','current-week')}</div>`;
  }
  function weekTools(row){
    const editable=canWeek(),locked=row.submitted_at!=null,readOnly=other||scope==='team';
    const deadline=locked?'Submitted '+esc(formatTimestamp(row.submitted_at,display.zone))+' · '+(row.submitted_at<=due(term,week)?'On time':'Late'):'Due '+deadlineFor(week);
    const deadlineLabel=`<small class="muted staff-week-deadline">${deadline}</small>`;
    const navigation=!other&&me.coach&&!offline?`<nav class="staff-row" aria-label="Timesheet views">
      ${scope==='mine'?'':button('My week','calendar-mine')}${linkButton('Submissions','#team/sheet/submissions')}</nav>`:'';
    const options=scope==='mine'?`
          ${small.matches?deadlineLabel:''}${linkButton('Summary',calendarPage('summary',week))}${linkButton('Template',calendarPage('template',week))}
          ${linkButton('Settings',calendarPage('settings',week))}
          ${!other&&!offline?button('Link my timesheet','calendar-link'):''}
          ${editable?selectModeButton():''}
          ${!readOnly?`<label class="staff-check"><input type="checkbox" data-act="count-week" data-week="${week}" ${row.counted?'checked':''} ${editable&&!offline?'':'disabled'}> Count this week in averages</label>`:''}${button('Print weekly report','print-week')}`:'';
    return `<div class="staff-row staff-calendar-toolbar">
      <div class="staff-toolbar-actions">
      <details class="staff-menu"><summary aria-label="Timesheet options">${icon('settings')}</summary><div>${options}${scope==='team'&&!me.coach?button('My week','calendar-mine'):''}</div></details>
      ${!offline?button('Terms','choose-term','aria-haspopup="dialog"'):''}
      ${navigation}</div>
      ${small.matches?'':weekPicker()}
      ${scope==='mine'?`<div class="staff-row staff-week-actions">${small.matches?'':deadlineLabel}
        ${!readOnly?(locked?(!offline?button('Reopen week','unsubmit'):''):(editable?button('Review week','review-week'):'')):''}</div>`:''}</div>`;
  }
  function chooseTerm(){
    const rows=me.terms.map(choice=>{
      const selectedWeek=choice.id===term?.id&&week?week:currentWeek(choice);
      const href=calendarPage('week',selectedWeek,choice.id);
      const end=addDays(choice.start_date,choice.weeks*7-1);
      return `<li><a href="${esc(href)}"><span><strong>${esc(choice.name)}</strong>
        <small>${choice.active?'Active · ':''}${esc(choice.start_date)} – ${esc(end)}</small></span>${icon('next')}</a></li>`;
    });
    const dialog=modal(dialogs,'Terms',rows.length?`<ul class="staff-archive-list">${rows.join('')}</ul>`:empty('No terms are available.'));
    dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
    dialog.querySelector('ul')?.addEventListener('click',event=>{
      if(event.target.closest('a'))dialog.close();
    });
    showDialog(dialog);
  }
  async function calendarLinkDialog(){
    const dialog=modal(dialogs,'Link my timesheet',`<p>Subscribe in Apple Calendar or Google Calendar to see your activity titles and times. Anyone with the link can read them.</p>
      <div data-calendar-controls></div><p role="status">Loading…</p>`);
    const controls=dialog.querySelector('[data-calendar-controls]'),status=dialog.querySelector('[role=status]');
    dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
    showDialog(dialog);
    function render(path){
      status.textContent='';
      controls.innerHTML=path?`<p><a class="button outline" href="${esc(new URL(path,location.origin).href.replace(/^https?:/,'webcal:'))}">Subscribe in Apple Calendar</a></p>
        <label>Private subscription link<input readonly data-url></label>
        <p>In Google Calendar on a computer, choose Other calendars → From URL and paste this link.</p>
        <div class="staff-row"><button type="button" class="button outline" data-copy>Copy link</button>
        <button type="button" class="button danger" data-disable>Disable link</button></div>`:
        '<button type="button" class="button primary" data-enable>Create private link</button>';
      if(path)controls.querySelector('[data-url]').value=new URL(path,location.origin).href;
    }
    controls.onclick=async event=>{
      const control=event.target.closest('button');
      if(!control)return;
      control.disabled=true;
      try{
        if(control.hasAttribute('data-copy')){
          const input=controls.querySelector('[data-url]');
          input.select();
          await navigator.clipboard.writeText(input.value);
          status.textContent='Link copied.';
        }else if(control.hasAttribute('data-enable'))render((await write('calendar-link',{},'POST')).path);
        else if(await confirmAction('Disable calendar updates for every app using this link?',{label:'Disable link',danger:true}))
          render((await write('calendar-link',{},'DELETE')).path);
      }catch(error){status.textContent=control.hasAttribute('data-copy')?'Select and copy the private link above.':error.message;}
      finally{control.disabled=false;}
    };
    try{render((await read('calendar-link')).path);}
    catch(error){status.textContent=error.message;}
  }
  function zoomButtons(){
    return `<div class="staff-row staff-nowrap" role="group" aria-label="Timesheet zoom">${button('−','zoom-out','aria-label="Zoom out"')}
      ${button(Math.round(zoom/defaultZoom*100)+'%','zoom-reset','aria-label="Reset zoom"')}
      ${button('+','zoom-in','aria-label="Zoom in"')}</div>`;
  }
  function selectModeButton(){
    return button('Select several','select-mode',`aria-pressed="${selecting}"`);
  }
  let quickHistory,historyBase;
  function quickSnapshot(){
    const {open,...details}=quickDetails??initialQuickDetails();
    return {activity:{...quick},details};
  }
  function trackQuick(){
    if(!quick){historyBase=quickHistory=null;return;}
    if(historyBase!==quickBase){
      historyBase=quickBase;
      quickHistory=draftHistory(quickSnapshot());
    }else quickHistory.record(quickSnapshot());
  }
  function canReplay(direction){
    const available=!busy&&!other&&scope==='mine'&&(screen==='template'?canTemplate():Boolean(term)&&screen==='week');
    const pending=quickDirty()||Boolean(noteSave)||Boolean(noteBase&&weekNotes!==noteBase.notes);
    if(!available)return false;
    if(quick&&quickHistory?.can(direction==='undo'?-1:1))return true;
    return direction==='undo'?undo.length||pending:redo.length&&!pending;
  }
  function updateHistoryButtons(){
    trackQuick();
    const card=content.querySelector('.staff-history-note');
    if(card&&!historyMessage){card.textContent=sheetCard();card.hidden=!card.textContent;}
    for(const button of content.querySelectorAll('.staff-history button'))button.disabled=!canReplay(button.dataset.act);
  }
  function sheetDescription(change){
    if(!change)return '';
    const {kind,before,after}=change;
    if(kind==='day')return 'Day status · '+localDate(change.date)+' · '+(JSON.parse(after.day_statuses??'{}')[change.date]||'Scheduled');
    if(kind==='range')return 'Schedule · Weeks '+after.map(row=>row.week).join(', ');
    if(kind==='template')return 'Template · '+after.name;
    if(kind==='entries'){
      const edits=changesBetween(before.entries,after.entries);
      if(edits.length!==1)return edits.length+' activities · Week '+after.week;
      const edit=edits[0],old=before.entries.find(row=>row.id===edit.id);
      const item=edit.remove?old:edit;
      return (edit.remove?'Deleted':old?'Edited':'Added')+' · '+(item.title||lookup(item.category_id)?.name||'Activity')+' · '+display.range(item);
    }
    return (before.sickness!==after.sickness?'Sickness':before.fatigue!==after.fatigue?'Fatigue':before.counted!==after.counted?'Week inclusion':'Notes')+' · Week '+after.week;
  }
  function sheetCard(){
    return ['undo','redo'].map((action,i)=>canReplay(action)?(i?'Redo':'Undo')+' · '+
      (quick&&quickHistory?.can(i?1:-1)?'Activity draft':!i&&(noteSave||noteBase&&weekNotes!==noteBase.notes)?'Week notes':sheetDescription((i?redo:undo).at(-1))):'').filter(Boolean).join('\n');
  }
  function historyDock(){
    if(!['week','sheet','template'].includes(screen))return '';
    const description=historyMessage||sheetCard();
    const selection=small.matches&&(screen==='template'||term)?selectionBar(screen==='template'):'';
    const addDock=screen!=='template'&&term&&canWeek()&&me.categories.some(cat=>!cat.archived_at)
      ?`<div class="staff-dock staff-add-dock"><div class="staff-add-control">${iconButton('plus','Add activity',{attributes:'data-act="add-activity"'})}</div></div>`:'';
    return `${addDock}<div class="staff-dock">${selection}<div class="staff-history-note" role="status"${description?'':' hidden'}>${esc(description)}</div><div class="staff-history" role="group" aria-label="Edit history">
      ${iconButton('undo','Undo',{attributes:'data-act="undo"'+(canReplay('undo')?'':' disabled')})}
      ${iconButton('redo','Redo',{attributes:'data-act="redo"'+(canReplay('redo')?'':' disabled')})}
    </div></div>`;
  }
  function categoryKey(categories){
    if(!categories.some(category=>!category.archived_at))return '';
    const key=legend(categories);
    return small.matches?`<details class="staff-category-key"><summary>Activity colors</summary>${key}</details>`:key;
  }
  function weekParts(row,entries=row.entries){
    const prior=other?.carryIn??(other||week<=1?[]:getWeek(week-1).entries.filter(e=>e.end_minute>1680&&dayOf(e)===6));
    const start=weekStart(term,week),end=addDays(start,6);
    return staffDayParts([...prior.map(entry=>({...entry,shared:true})),...entries]).filter(e=>e.date>=start&&e.date<=end);
  }
  function teamColumns(date,now){
    const entries=staffDayParts(teamSchedule?.entries??[]).filter(entry=>entry.date===date);
    return (teamSchedule?.people??[]).map((person,index)=>({name:person.name,index,date,current:date===now.date,
      entries:entries.filter(entry=>entry.user_id===person.id)}));
  }
  async function showTeamDay(canApply){
    const {date}=staffDay();
    const latest=await api(`staff/calendar?from=${addDays(date,-1)}&to=${date}&scope=team`,listen);
    if(!active()||(canApply&&(!canApply()||teamDayDate===date&&!staffDataChanged(teamSchedule,latest))))return;
    teamSchedule=latest;
    teamDayDate=date;
    refreshError=null;
    zoned.redraw=drawTeamDay;
    drawTeamDay();
  }
  function drawTeamDay(){
    const now=staffDay(),columns=teamColumns(teamDayDate,now);
    const left=content.querySelector('.staff-grid-overflow')?.scrollLeft??0,top=page?.scrollTop??0;
    redrawStaff(content,()=>{
      content.innerHTML=portalHeader()+'<h2>Team’s day</h2>'+zoneControls()+
        (columns.length&&columns.every(column=>!column.entries.length)?'<p class="muted">No serving activities scheduled today.</p>':'')+
        grid({display,columns,categories:[],selected,editable:false,dayNames:false,zoom,now});
    });
    const calendar=content.querySelector('.staff-calendar');
    if(!calendar)return;
    alignTimeLabels(calendar);
    const overflow=calendar.querySelector('.staff-grid-overflow'),head=calendar.querySelector('.staff-grid-head-clip');
    overflow.addEventListener('scroll',()=>{head.scrollLeft=overflow.scrollLeft;},{passive:true});
    overflow.scrollLeft=head.scrollLeft=left;
    if(page)page.scrollTop=top;
    calendar.addEventListener('click',event=>{
      const id=event.target.closest('[data-block]')?.dataset.block;
      const entry=id&&teamSchedule.entries.find(row=>row.id===id);
      if(entry)entryDetails({...entry,title:entry.name});
    });
  }
  let templateRequests=[];
  function requestCards(){
    if(offline||other||scope!=='mine')return '';
    return templateRequests.map(request=>{
      const {from,through,mode,revision,weeks}=JSON.parse(request.proposal);
      const template=me.templates.find(t=>t.id===request.template_id&&t.revision===revision);
      const stale=fullWeeks&&weeks.some(review=>getWeek(review.week).revision!==review.revision);
      const blockList=template?.blocks.filter(b=>!lookup(b.category_id)?.archived_at).map(b=>
        `<li>${esc(days[b.weekday])} · ${timeRange(b)} · ${esc(b.title||categoryLabel(lookup(b.category_id)))}</li>`).join('');
      const range=from===through?'week '+from:'weeks '+from+'–'+through;
      const effect=mode==='replace-all'?'Replaces all your activities in the selected weeks.':mode==='replace-template'?
        'Replaces existing template activities and keeps manual activities.':'Fills eligible empty weeks.';
      return `<section class="staff-banner"><strong>${esc(request.coach)} requests “${esc(request.template_name)}” for ${range}</strong>
        <p>${effect} Shared activities stay on the calendar.</p>
        ${blockList?`<details><summary>Proposed activities</summary><ul>${blockList}</ul></details>`:''}
        <div class="staff-row">${stale||!template?'The week or template has changed. Ask your coach for an updated request.':button('Accept template','accept-template-request',`data-id="${request.id}"`)}
        ${button('Decline','decline-template-request',`data-id="${request.id}"`)}</div></section>`;
    }).join('');
  }
  function weekView(){
    const row=other??getWeek();
    const access=other?`<div class="staff-banner">Viewing <strong>${esc(other.name)}</strong> · ${me.coach&&!offline&&row.submitted_at==null?button('Apply team template…','apply'):'Read-only'} ${linkButton('Back to my timesheet',calendarPath())}
      ${me.coach?linkButton('Submissions','#team/sheet/submissions'):''}</div>`:'';
    const toolbar=access+zoneControls()+requestCards()+weekTools(row);
    if(scope==='team'){
      const date=addDays(weekStart(term,week),day);
      const now=staffDay(),persons=teamSchedule?.people??[],columns=teamColumns(date,now);
      const filters=`<div class="staff-row staff-team-filters"><label class="field">Day${calendarSelect(`<select data-act="pick-day">
        ${days.map((name,i)=>option(i,name+' '+localDate(addDays(weekStart(term,week),i)),day)).join('')}</select>`)}</label>
        ${small.matches&&persons.length?`<label class="field">Team member${calendarSelect(`<select data-act="team-person">${persons.map((person,i)=>option(i,person.name,personColumn)).join('')}</select>`)}</label>`:''}
        ${small.matches?iconButton('refresh','Refresh team timesheet',{attributes:'data-act="refresh-calendar"'}):button('Refresh','refresh-calendar')}</div>`;
      const inGrid=small.matches&&columns.length;
      return toolbar+(inGrid?'':(small.matches?weekPicker():'')+filters)+
        grid({display,columns,categories:[],selected,editable:false,phone:small.matches,day:personColumn,dayNames:false,zoom,now,
          headerControls:inGrid?weekPicker()+filters:''});
    }
    const cats=other?.categories??me.categories,prefs=other?.settings??me.settings;
    const preview=detailPreview??quick;
    const entries=preview?row.entries.map(entry=>entry.id===preview.id?preview:entry):row.entries;
    const total=totals(entries,cats),target=goals(total,cats),baseline=other?std({blocks:other.standard},cats):std(standard(),cats);
    const now=staffDay(),editable=canWeek(),start=weekStart(term,week);
    const parts=weekParts(row,entries);
    const cols=weekColumns(start,row,parts,now);
    const clashes=overlap(parts);
    const hasCategory=cats.some(category=>!category.archived_at),canEdit=editable&&hasCategory;
    return toolbar+
      (!other&&needsStandardSetup(me)?`<div class="staff-banner">Team categories haven’t been set up yet.
        ${me.admin&&!offline?standardSetupButton():'Ask an ACS administrator to load the standard setup.'}</div>`:'')+
      (!other&&row.submitted_at?`<p class="staff-banner">Submitted and locked. Reopen this week to make changes.</p>`:'')+
      (clashes.excess?button(`Overlapping activities · ${clashes.excess} min counted twice · ${clashes.clusters.length} ${clashes.clusters.length===1?'spot':'spots'}`,'overlaps'):'')+
      (!row.entries.length&&!other&&editable?`<div class="staff-banner"><strong>This week is empty.</strong>
        ${!hasCategory?'Ask an administrator to add team categories, or add a personal category in Settings.':!offline&&standard()?.blocks.length?
          button('Fill from template','fill','','primary')+button('Other template…','apply'):''}</div>`:'')+
      `<details class="staff-week-overview"><summary>Week overview &amp; activity colors</summary>
        <div class="staff-stats">${stat(hourLabel(total.serving,prefs.hour_format),'Serving · '+hourLabel(baseline.serving,prefs.hour_format)+' standard')}
      ${stat(minimumLabel(target),'Minimums met',target.met<target.of)}${stat(`${total.tard} · ${total.abs}`,'Tardies · absences')}</div>
        ${legend(cats)}</details>`+grid({display,columns:cols,categories:cats,selected,editable:canEdit,dayStatusAction:editable&&!offline,
        phone:small.matches,day,zoom,now,format:prefs.hour_format,headerControls:small.matches?weekPicker():''})+
      (small.matches?'':selectionBar(false))+`<section class="staff-section"><h2>Hours by activity</h2>${hoursTable(cats,total,baseline,prefs,{displayDays:true})}</section>
      <section class="staff-section"><h2>Week notes</h2>
      ${editable?`<form class="stack" data-week-note><label class="field"><span class="sr-only">Notes for this week</span>
      <textarea name="notes" maxlength="6000" placeholder="Anything to note about this week">${esc(weekNotes??row.notes)}</textarea></label>
      <small data-note-status role="status"></small></form>`:`<p class="staff-note">${esc(row.notes||'No notes.')}</p>`}</section>`;
  }
  function templateView(){
    const template=effectiveTemplate(),edit=canTemplate(),cats=me.categories.filter(c=>templateScope!=='team'||!c.owner_id);
    const canEdit=edit&&cats.some(c=>!c.archived_at);
    const modeLabel=(edit?'Editing ':'Viewing ')+(templateScope==='team'?'team template':'personal template');
    const templateHeader=`<div class="staff-template-mode">${icon('calendar')}<strong>${modeLabel}</strong><span>${esc(template.name)}</span></div>`;
    const preview=detailPreview??quick;
    const parts=staffDayParts(template.blocks.map(block=>block.id===preview?.id?preview:block));
    const cols=days.map((name,index)=>({name,index,entries:parts.filter(block=>block.weekday===index),showHours:true}));
    const managementActions=`${template.id&&edit?button('Rename','rename-template')+button('Duplicate','duplicate-template')+
        button('Delete template','delete-template','','danger')+(template.owner_id&&template.id!==me.standard?button('Make default','default-template'):''):''}
        ${!offline&&me.templates.some(t=>t.owner_id===me.user)&&me.templates.some(t=>!t.owner_id&&t.blocks.length)?button('Import into personal template…','import'):''}
        ${templateScope==='team'&&me.coach&&edit&&me.templates.some(t=>t.owner_id&&t.blocks.every(b=>!lookup(b.category_id)?.owner_id))?button('Replace with my template…','publish-template'):''}`.trim();
    return `<div class="staff-row">${isTeam?backLink('#team/sheet/submissions','Back to Submissions'):backLink(calendarPath(),'Back to timesheet')}</div>
      <section class="staff-section"><div class="staff-row staff-between"><h2>Schedule templates</h2>
      ${edit?button('+ Template','new-template'):''}</div>
      <p>Template edits take effect on a timesheet when you apply the template to a week.</p>
      <div class="staff-row" role="group" aria-label="Template library">${button('My templates','template-mine',`aria-pressed="${templateScope==='mine'}"`)}
      ${button('Team templates','template-team',`aria-pressed="${templateScope==='team'}"`)}</div>
      <div class="staff-row staff-templates" role="group" aria-label="Choose a template">${me.templates.filter(t=>templateScope==='team'?!t.owner_id:t.owner_id===me.user)
        .map(t=>button(t.name+(t.team_default||t.id===me.standard&&t.owner_id?' ★':''),'pick-template',`data-id="${t.id}" aria-pressed="${template.id===t.id}"`)).join('')}</div></section>
      <div class="staff-row staff-between"><h2>${esc(template.name)}</h2>
      <div class="staff-row">${template.id&&term&&!offline?button('Apply to weeks…','apply','','primary'):''}
      ${template.id&&templateScope==='team'&&me.coach&&term&&!offline?button('Apply to team…','apply-team'):''}</div></div>
      ${managementActions?`<details class="staff-template-management"><summary>Manage templates</summary>
      <div class="staff-row">${managementActions}</div></details>`:''}
      <div class="staff-row staff-template-actions" role="group" aria-label="Schedule view controls">${canEdit?selectModeButton():''}${zoomButtons()}</div>
      ${categoryKey(cats)}
      ${grid({columns:cols,categories:cats,selected,editable:canEdit,template:true,headerControls:templateHeader,phone:small.matches,day,zoom,format:me.settings.hour_format})}
      ${small.matches?'':selectionBar(true)}${templateTotals(template,me)}`;
  }
  function pressedState(entries,key,value){
    const matches=entries.filter(entry=>entry[key]===value).length;
    return matches===0?'false':matches===entries.length?'true':'mixed';
  }
  const typingField='textarea,input:not([type]),input[type=text],input[type=search],input[type=email],input[type=tel],input[type=url]';
  function keepCategoryInputFocused(event){
    if(event.target.closest('button[data-category-name]')&&host.contains(document.activeElement)&&document.activeElement.matches(typingField))
      event.preventDefault();
  }
  host.addEventListener('pointerdown',keepCategoryInputFocused,listen);
  host.addEventListener('mousedown',keepCategoryInputFocused,listen);
  let categoryNotice='',categoryNoticeAction,categoryNoticeTimer;
  function showCategoryName(control,action=control.dataset.act){
    if(!small.matches)return;
    categoryNotice=control.dataset.categoryName;
    categoryNoticeAction=action;
    const card=control.closest('.staff-category-attendance').querySelector('.staff-category-notice');
    if(card)card.textContent=categoryNotice;
    clearTimeout(categoryNoticeTimer);
    categoryNoticeTimer=setTimeout(()=>{
      categoryNotice='';
      for(const card of host.querySelectorAll('.staff-category-notice'))card.textContent='';
    },2400);
  }
  life.signal.addEventListener('abort',()=>clearTimeout(categoryNoticeTimer),{once:true});
  function editorChoices(template,entries,categoryAction,statusAction){
    const cats=me.categories.filter(c=>(!template||c.id!==appointmentCategoryId)&&(!template||templateScope!=='team'||!c.owner_id)&&
      (!c.archived_at||entries.some(entry=>entry.category_id===c.id)));
    const priority=new Map([['APT',0],['SHP',1],['GOS',2]]);
    cats.sort((a,b)=>(priority.get(a.code)??3)-(priority.get(b.code)??3));
    return `<div class="staff-category-attendance">${small.matches?`<span class="staff-category-notice" aria-hidden="true">${categoryNoticeAction===categoryAction?esc(categoryNotice):''}</span>`:''}<div class="staff-row staff-quick-categories" role="group" aria-label="Activity category">${cats.map(c=>
      button(c.code,categoryAction,`data-id="${esc(c.id)}" style="--activity:${color(c.color)}" aria-pressed="${pressedState(entries,'category_id',c.id)}"
        data-category-name="${esc(c.name)}" aria-label="${esc(categoryLabel(c))}" ${c.archived_at?'disabled':''}`)).join('')}</div>
      ${template||!statusAction?'':`<div class="staff-row staff-attendance" role="group" aria-label="Attendance">${attendanceMarks.map(level=>
        button(levelLabel[level],statusAction,`data-value="${level}" aria-pressed="${pressedState(entries,'status',level)}"`)).join('')}</div>`}</div>`;
  }
  function selectionBar(template){
    if((template?!canTemplate():!canWeek())||(!selected.size&&!selecting&&!quick))return '';
    const closeButton=iconButton('check','Close editor',{attributes:'data-act="close-editor"'});
    if(quick){
      const details=quickDetails?.id===quick.id?quickDetails:null;
      return `<div class="staff-selection staff-quick" style="--activity:${color(lookup(quick.category_id)?.color)}" role="group" aria-label="Edit activity"><div class="staff-row staff-quick-top">
        <div class="staff-quick-name">${quick.category_id===appointmentCategoryId?'<div data-quick-students></div>':`<div class="field"><input aria-label="Activity name" data-quick-title maxlength="160" value="${esc(quick.title)}" placeholder="Activity name (optional)"></div>`}
        ${iconButton('edit',details?.open?'Fewer details':'More details',{attributes:`data-act="quick-more" aria-expanded="${Boolean(details?.open)}" aria-controls="staff-inline-details"`})}</div>
        <div class="staff-row staff-quick-actions">${iconButton('trash','Delete activity',{attributes:'data-act="quick-delete"',danger:true})}
        ${closeButton}</div></div>
        ${editorChoices(template,[quick],'quick-category',creatingQuickId===quick.id?null:'quick-status')}
        <div id="staff-inline-details" class="staff-inline-details" ${details?.open?'':'inert'}><div>
        ${details?inlineDetailsFields(template,details):''}</div></div>
        ${quick.category_id!==appointmentCategoryId&&quick.students?.length?`<div class="staff-row">${quick.students.map(student=>linkButton(student.name,'#team/students/'+student.id)).join('')}</div>`:''}
        ${quick.event_id?linkButton('Open event','#events/'+quick.event_id):''}</div>`;
    }
    const count=selected.size,entries=selectedEntries(),category=entries[0]?.category_id;
    const tint=category&&entries.every(entry=>entry.category_id===category)?color(lookup(category)?.color):'var(--line)';
    return `<div class="staff-selection staff-batch" style="--activity:${tint}" role="group" aria-label="Selected activities">
      <div class="staff-quick-top"><div class="staff-quick-name"><strong>${count?count+' selected':'Select activities'}</strong>
      ${count===1?iconButton('edit','Edit selected activity',{attributes:'data-act="edit-selected" aria-haspopup="dialog"'}):
        count?iconButton('edit','Rename selected activities',{attributes:'data-act="rename-selected" aria-haspopup="dialog"'}):''}</div>
      <div class="staff-row staff-quick-actions">${button('All','select-all')}
      ${count?iconButton('trash','Delete selected activities',{attributes:'data-act="delete-selected"',danger:true}):''}
      ${closeButton}</div></div>
      ${count?editorChoices(template,entries,'batch-category','set-status'):''}
      ${count===1&&!template&&selectedEntries()[0]?.students?.length?`<div class="staff-row">${selectedEntries()[0].students.map(student=>
        linkButton(student.name,'#team/students/'+student.id)).join('')}</div>`:''}
      ${count===1&&!template&&selectedEntries()[0]?.event_id?linkButton('Open event','#events/'+selectedEntries()[0].event_id):''}
      <small>Arrows or H J K L · Shift to add · Alt to move · ${count===1?'Enter to edit · ':count>1?'Use the pencil to rename all selected activities · ':''}Delete · Ctrl/⌘ C and V</small></div>`;
  }

  function previewBlockLabels(entry){
    updateBlockLabels(content,entry,lookup(entry.category_id),screen==='template',me.settings.hour_format,display);
  }

  function draw({keepGrid=true,overlapIds}={}){
    if(!active())return;
    if(quick){
      const entry=getEntry(quick.id);
      if(!entry&&quickBase.revision!==0)clearSelection();
      else if(entry&&entry!==quickBase){
        const changes=Object.fromEntries(Object.entries(quick).filter(([key,value])=>value!==quickBase[key]));
        quickBase=entry;quick={...entry,...changes};
      }
    }
    renderedSelection=captureSelection();
    if(pendingSelection){
      pendingSelection.afterSelection=renderedSelection;
      pendingSelection=null;
      editHistory.save();
    }
    trackQuick();
    const previousGrid=gridView();
    if(keepGrid&&previousGrid)gridScroll=previousGrid.offset();
    const left=previousGrid?.calendar.querySelector('.staff-grid-overflow').scrollLeft??0;


    const openDetails=['.staff-menu','.staff-category-key','.staff-week-overview'].filter(selector=>content.querySelector(selector)?.open);
    const activeFold=loadPref('fold',{ring:true});
    let body;
    if(screen==='team')body=backLink(calendarPath(),'Back to timesheet')+(me.terms.length>1?`<label class="field">Term<select data-act="team-term">${me.terms.map(t=>option(t.id,t.name,term?.id)).join('')}</select></label>`:'')+teamView(team,filter)+managementView(me,vis,term);
    else if(screen==='template')body=templateView();
    else if(screen==='settings')body=backLink(calendarPath(),'Back to timesheet')+zoneControls()+(!offline?termsView(me):'')+settingsView(me,vis);
    else if(!term)body=empty(me.admin&&!offline?'The term hasn’t been set up yet.':
      'The term hasn’t been set up yet. Ask an ACS administrator to load the standard setup.',
      '<div class="staff-row">'+(me.admin&&!offline?standardSetupButton():'')+(me.coach&&!offline?linkButton('Submissions','#team/sheet/submissions'):'')+'</div>')+(!offline&&me.terms.length?button('Terms','choose-term','aria-haspopup="dialog"'):'');
    else if(screen==='summary')body=`${backLink(calendarPath(),'Back to timesheet')}<div class="staff-row staff-between"><h2>Semester summary</h2>
      <select data-act="pick-week" aria-label="Chart week">${weekOptions(term,week)}</select></div>`+
      summaryView({me,term,weeks:rows,week,current,period,personal,late,editable:!offline});
    else body=weekView();
    const loadError=screen==='team'&&team?.error?`<div class="staff-banner staff-error">${esc(team.error)} ${button('Try again','refresh-team')}</div>`:'';
    const lateWeeks=term&&['week','sheet','summary'].includes(screen)&&!other&&!dismissOverdue?overdue():[];
    const overdueBanner=lateWeeks.length?`<div class="staff-banner"><strong>${lateWeeks.length===1?
      'Week '+lateWeeks[0].week+' is overdue':lateWeeks.length+' weeks are overdue'}</strong>
      <small>${lateWeeks.length===1?'Due '+deadlineFor(lateWeeks[0].week):'Weeks '+lateWeeks.map(row=>row.week).join(', ')}</small>
      ${button('Go to week '+lateWeeks[0].week,'jump-week',`data-week="${lateWeeks[0].week}"`)}
      ${iconButton('x','Hide for now',{attributes:'data-act="dismiss-overdue"'})}</div>`:'';
    const offlineBanner=offline?`<div class="staff-banner">Offline · Your current and previous week are available here.</div>`:'';
    const pending=Object.values(queue);
    content.innerHTML=portalHeader()+offlineBanner+loadError+(pending.length?
      `<div class="staff-banner">${pending.length} ${pending.length===1?'week has':'weeks have'} unsynced week edits.
      ${!offline?button('Review sync','review-sync'):''}</div>`:'')+overdueBanner+body+historyDock();
    for(const selector of openDetails){
      const details=content.querySelector(selector);
      if(details)details.open=true;
    }
    for(const fold of content.querySelectorAll('[data-fold]')){
      fold.open=Boolean(activeFold[fold.dataset.fold]);
      fold.addEventListener('toggle',()=>{activeFold[fold.dataset.fold]=fold.open;savePref('fold',activeFold);});
    }
    const viewport=gridView();
    if(viewport){
      if(item==='date'&&addDays(weekStart(term,week),day)===detail){
        viewport.calendar.querySelector(`[data-heading="${day}"]`)?.setAttribute('data-linked-day','');
      }
      if(openAtNow){
        scrollToNow();
        openAtNow=false;
      }else viewport.jump(gridScroll??120*zoom);
      viewport.calendar.querySelector('.staff-grid-overflow').scrollLeft=left;
      viewport.calendar.querySelector('.staff-grid-head-clip').scrollLeft=left;
    }
    bindCharts(content);
    bindGrid(content,page,{display,
      taps:gridTaps,dismissSelection,category:lookup,newActivityColor:()=>color(quickCategory()?.color),
      editable:Boolean(content.querySelector('.staff-grid.editable')),entry:getEntry,selecting:()=>selecting,select:selectIds,
      dragEntries:entry=>selected.size>1&&selected.has(entry.id)?selectedEntries():[entry],
      add:openQuick,move:moveEntries,resize:resizeEntry,click:blockClick,zoom:setZoom,zoomValue:()=>zoom,cycleZoom,
      swipe:direction=>{if(!small.matches)return;if(scope==='team')pickDay(clamp(day+direction,0,6));else changeDay(direction);}
    });
    if(quick){
      const field=content.querySelector('[data-quick-title]');
      field?.addEventListener('input',()=>{
        quick.title=field.value;
        updateHistoryButtons();
        previewBlockLabels(quick);
      });
      field?.addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.defaultPrevented){event.preventDefault();closeEditor();}});
      if(quickDetails?.id===quick.id)bindInlineDetails();
      const picker=content.querySelector('[data-quick-students]');
      if(picker)mountStudentPicker(picker,quick.students??[],students=>{quick.students=students;updateHistoryButtons();},
        error=>inform(error.message,true),{compact:true,showAttendance:false,onReady:()=>{
          if(focusStudentSearch){focusStudentSearch=false;picker.querySelector('input')?.focus({preventScroll:true});}
        }});
      const editor=content.querySelector('.staff-quick');
      if(editor){
        editor.addEventListener('keydown',event=>{
          if(event.key==='Escape'&&!event.defaultPrevented&&!event.isComposing&&closeEditor())event.preventDefault();
        });
        protectInput(editor,{changed:()=>quickDirty()});
        if(field)suggestions(field,historySuggestions(allHistory(),me.categories,'title'),item=>{
          quick={...quick,title:item.entry.title,person:item.entry.person,category_id:item.entry.category_id,
            end_minute:Math.min(1680,quick.start_minute+item.entry.end_minute-item.entry.start_minute)};
          if(quickDetails?.id===quick.id)quickDetails.duration=quick.end_minute-quick.start_minute;
          draw();
        });
      }
    }
    const form=content.querySelector('[data-week-note]');
    if(form){
      const row=getWeek(),field=form.elements.notes;
      protectInput(form,{preserveOnNavigation:true,changed:()=>weekNotes!==null});
      field.oninput=()=>{
        weekNotes=field.value;
        noteBase??=getWeek(row.week);
        updateHistoryButtons();
        clearTimeout(noteTimer);
        noteTimer=setTimeout(()=>void flushNotes(),1000);
        setNoteStatus(row.week,'Unsaved');
      };
      field.onblur=()=>void flushNotes();
      // Saving redraws the week: show its latest note status in the new form too.
      if(noteStatus.week===row.week)form.querySelector('[data-note-status]').textContent=noteStatus.text;
    }
    restoreFocus(overlapIds);
    revealReplaySlot();
  }
  let noteTimer,noteBase,noteSave,noteStatus={};
  function setNoteStatus(week,text){
    noteStatus={week,text};
    const status=content.querySelector('[data-note-status]');
    if(status&&getWeekSafe()?.week===week)status.textContent=text;
  }
  async function persistWeekNotes(base,notes,{replaying=false}={}){
    if(base.notes===notes)return {message:'Saved',warning:false};
    const key=base.term_id+'/'+base.week;
    let message='Saved',warning=false;
    if(!offline&&navigator.onLine!==false&&!queue[key]){
      try{await patchWeek(base,{notes},{record:false});}
      catch(error){
        if(replaying){
          if(error.current)storedRows(error.current);
          throw error;
        }
        if(error.status===401||error.status===403)throw error;
        message=error.message;warning=true;
      }
    }else message='Saved on this device';
    if(replaying&&queue[key]?.error)throw new Error('Review this week’s unsynced edits before using edit history.');
    if(message!=='Saved'){
      const pending=queue[key]??{base,entries:base.entries};
      const next={...queue,[key]:{...pending,notes,...(warning?{error:message}:{})}};
      if(!await staffDeviceData(me.user,'queue',next))throw new Error('Could not retain these notes on this device.');
      queue=next;storedRows({...getWeek(base.week),notes});
      if(navigator.onLine===false)offline=true;
      if(warning)message='Notes saved on this device. Review unsynced edits.';
    }
    return {message,warning};
  }
  async function flushNotes(){
    clearTimeout(noteTimer);
    if(noteSave)return (await noteSave)&&flushNotes();
    if(!noteBase)return true;
    const base=noteBase,notes=weekNotes;
    setNoteStatus(base.week,'Saving…');
    inform('Saving…');
    noteSave=(async()=>{
      try{
        const {message,warning}=await persistWeekNotes(base,notes);
        if(base.notes!==notes)remember({kind:'notes',before:base,after:getWeek(base.week)});
        noteBase=weekNotes===notes?null:getWeek(base.week);
        if(!noteBase)weekNotes=null;
        setNoteStatus(base.week,message);
        inform(message,warning);
        return true;
      }catch(error){inform(error.message,true);setNoteStatus(base.week,error.message);return false;}
      finally{noteSave=null;updateHistoryButtons();}
    })();
    return noteSave;
  }
  life.signal.addEventListener('abort',()=>void flushNotes(),{once:true});

  function setZoom(next,y,anchorMinute){
    const viewport=gridView();
    const old=zoom;
    zoom=clamp(next,.3,4.8);
    savePref('zoom',zoom);
    if(viewport){
      const base=viewport.canvas.getBoundingClientRect().top;
      y??=Math.max(base,viewport.top())+page.clientHeight*.25;
      const pos=clamp(anchorMinute??(y-base)/old,0,1440);
      viewport.calendar.style.setProperty('--ppm',zoom+'px');
      alignTimeLabels(viewport.calendar);
      page.scrollTop+=viewport.canvas.getBoundingClientRect().top+pos*zoom-y;
      gridScroll=viewport.offset();
      const reset=content.querySelector('[data-act=zoom-reset]');
      if(reset)reset.textContent=Math.round(zoom/defaultZoom*100)+'%';
    }
  }
  function cycleZoom(y){
    const viewport=gridView();
    const fit=clamp(((viewport?.bottom()??page.getBoundingClientRect().bottom)-(viewport?.top()??0))/1440,.3,.6);
    const middle=Math.max(defaultZoom,fit*1.5);
    if(zoom<=fit*1.15)setZoom(middle,y);
    else if(zoom<(middle+4.8)/2)setZoom(4.8,y);
    else{setZoom(fit,y);gridView()?.jump(0);}
  }
  function getEntry(id){
    if(screen==='template')return effectiveTemplate().blocks.find(block=>block.id===id);
    if(scope==='team')return teamSchedule?.entries.find(entry=>entry.id===id);
    const found=(other??getWeek()).entries.find(entry=>entry.id===id);
    if(found||week<=1)return found;
    const prior=(other?other.carryIn:getWeek(week-1).entries)?.find(e=>e.id===id&&e.end_minute>1680&&dayOf(e)===6);
    return prior&&{...prior,shared:true};
  }
  const visibleEntries=()=>screen==='template'?effectiveTemplate().blocks:(other??getWeek()).entries;

  async function run(task){
    if(busy)return;
    busy=true;
    inform('Saving…');
    let saved=false;
    try{if(!await flushNotes())return;await task();saved=true;inform(offline?'Saved on this device':'Saved');}
    catch(error){inform(error.message,true);}
    finally{
      const close=pendingEditorClose;
      pendingEditorClose=null;
      busy=false;
      draw();
      if(saved&&close)closeEditor(close);
    }
  }
  function clearSelection(){creatingQuickId=null;pendingEditorClose=null;selected.clear();selecting=false;cursor=null;quick=null;quickDetails=null;}
  async function selectWeek(number,newDay){
    if(quickDirty()&&!await confirmAction('Discard quick-name edits?',{label:'Discard edits',danger:true}))return;
    if(!await flushNotes())return;
    number=clamp(number,1,term.weeks);
    if(other&&number!==week){
      const route=launchSheet(other.user_id,number);
      session.sheetView={route,day:newDay??day,offset:gridView()?.offset(),
        left:content.querySelector('.staff-grid-overflow')?.scrollLeft??0};
      host.dataset.nextGridRoute=route;
      go(route);
      return;
    }
    week=number;
    weekNotes=null;
    day=lastDay=newDay??day;
    clearSelection();
    overhaulHistory();
    if(scope==='team')await loadCalendar();
    draw();
    return true;
  }
  function overhaulHistory(){overlapIndex=-1;}
  function pickDay(value){
    day=value;lastDay=value;draw();
  }
  function dayStatusDialog(index){
    const row=getWeek(),date=addDays(weekStart(term,week),index);
    const mark=JSON.parse(row.day_statuses??'{}')[date]??'';
    const mobile=small.matches,choices=[['off','Off'],['sick','Sick']];
    let selectedMark=mark;
    const controls=mobile
      ? `<div class="staff-row">${choices.map(([value,label])=>`<button type="button" class="button outline" data-mark="${value}" aria-pressed="${value===mark}">${label}</button>`).join('')}</div>`
      : [['','Scheduled'],...choices].map(([value,label])=>
        `<label class="staff-check"><input type="radio" name="mark" value="${value}" ${mark===value?'checked':''}> ${label}</label>`).join('');
    formDialog(dialogs,days[index]+' · '+localDate(date),`<p>Serving activities starting on an Off or Sick day are excluded from timesheet totals.</p>
      <fieldset><legend>Day status</legend>${controls}</fieldset>`,async data=>{
      const status=mobile?selectedMark:data.get('mark');
      if(status===mark)return;
      const saved=await write(`weeks/${term.id}/${row.week}/day-status`,{revision:row.revision,date,status},'POST');
      storedRows(saved);
      remember({kind:'day',date,before:row,after:saved});
      if(active())draw();
      await cacheSnapshot();
    },{extra:()=>selectedMark,mount(form){
      const toggles=form.querySelectorAll('[data-mark]');
      for(const toggle of toggles)toggle.onclick=()=>{
        selectedMark=selectedMark===toggle.dataset.mark?'':toggle.dataset.mark;
        for(const button of toggles)button.setAttribute('aria-pressed',String(button.dataset.mark===selectedMark));
      };
    }});
  }
  function changeDay(offset){
    if(day+offset<0&&week>1&&screen!=='template')void selectWeek(week-1,6);
    else if(day+offset>6&&week<term?.weeks&&screen!=='template')void selectWeek(week+1,0);
    else pickDay(clamp(day+offset,0,6));
  }
  function nowJump(){
    if(!term||screen==='template'){
      gridView()?.jump(120*zoom);
      return;
    }
    void (async()=>{
      if(current!==week)await selectWeek(current);
      if(week!==current)return;
      pickDay(weekday(staffDay().date));
      scrollToNow();
    })();
  }
  async function applySheetJump(){
    if(!host.dataset.sheetNow||!active()||!term||!gridView()||content.inert)return;
    delete host.dataset.sheetNow;
    const today=staffDay(),target=currentWeek(term),targetDay=weekday(today.date);
    if(week!==target||day!==targetDay||scope!=='mine'){
      if(!await selectWeek(target,targetDay)||!active())return;
      if(scope!=='mine'){scope='mine';draw();}
    }
    scrollToNow();
  }
  host.addEventListener('sheetnow',applySheetJump,listen);
  function scrollToNow(){
    const viewport=gridView();
    if(viewport)viewport.jump(Math.max(0,(staffDay().minute-240)*zoom-(viewport.bottom()-viewport.top())*.35));
  }
  function focusEntry(entry,overlapIds,focusDay=dayOf(entry)){
    day=focusDay;cursor=entry.id;lastDay=day;focusId=entry.id;draw({overlapIds});
  }
  async function showNextOverlap(){
    if(busy)return;
    if(quick){
      await run(()=>saveQuick({returnFocus:false}));
      if(quick||!active())return;
    }
    const clusters=overlap(screen==='template'?visibleEntries():weekParts(other??getWeek())).clusters;
    if(!clusters.length)return;
    overlapIndex=(overlapIndex+1)%clusters.length;
    const cluster=clusters[overlapIndex];
    selected.clear();
    cluster.ids.filter(id=>!getEntry(id)?.shared).forEach(id=>selected.add(id));
    inform(`Overlap ${overlapIndex+1} of ${clusters.length} · ${days[cluster.day]} ${display.label(cluster.start,term&&addDays(weekStart(term,week),cluster.day))}`);
    focusEntry(getEntry(cluster.ids[0]),cluster.ids,cluster.day);
  }
  function selectIds(ids){
    for(const id of ids)if(!getEntry(id)?.shared)selected.add(id);
    draw();
  }
  function blockClick(entry,entryDay,event){
    if(!entry)return;
    if(entry.shared){entryDetails(entry);return;}
    lastDay=entryDay;day=entryDay;
    if(scope==='team'){if(entry.students?.length)entryDetails(entry);return;}
    const template=screen==='template';
    if((template&&!canTemplate())||(!template&&!canWeek())){
      entryDetails(entry);return;
    }
    const additive=selecting||event.shiftKey||event.metaKey||event.ctrlKey;
    if(busy)return;
    if(appointmentNeedsStudent()&&(quick.id!==entry.id||additive)){closeEditor({returnFocus:false});return;}
    if(!template&&quick&&quick.id!==entry.id&&quickDirty()){
      void run(saveQuick).then(()=>{if(!quick)blockClick(getEntry(entry.id),entryDay,event);});
      return;
    }
    if(!template){
      if(additive)quick=null;
      else if(quick?.id!==entry.id){creatingQuickId=null;quickDetails=null;quickBase=entry;quick={...entry};}
    }
    if(!additive)selected.clear();
    if(additive&&selected.has(entry.id))selected.delete(entry.id);
    else selected.add(entry.id);
    cursor=entry.id;focusId=entry.id;
    draw();
  }

  async function cacheSnapshot(){
    if(!me||!term||term.id!==me.term?.id||!fullWeeks||offline||navigator.onLine===false)return;
    if(!session.names&&!session.snapshotNames){
      session.snapshotNames=staffDeviceData(me.user,'snapshot').then(saved=>saved?.students??[]).catch(()=>[]);
    }
    const students=session.names??await session.snapshotNames;
    const weeks=rows.filter(row=>row.week===current||row.week===current-1);
    const snapshot={me,students:me.intern?[]:students,weeks:me.intern?
      weeks.map(row=>({...row,entries:row.entries.map(entry=>({...entry,students:[]}))})):weeks};
    await staffDeviceData(me.user,'snapshot',snapshot).catch(()=>null);
  }
  async function commitEntries(base,entries,{record=true,expected=base.revision}={}){
    const changes=changesBetween(base.entries,entries);
    if(!changes.length)return base;
    if(changes.some(edit=>base.entries.find(entry=>entry.id===edit.id)?.shared))throw new Error('Only the organizer can edit this shared activity.');
    if(changes.some(change=>!change.remove&&change.category_id===appointmentCategoryId&&!entries.find(e=>e.id===change.id)?.students?.length)){
      throw new Error('Select at least one student for Appointment.');
    }
    const body={term_id:term.id,week:base.week,revision:expected,changes};
    if(offline||navigator.onLine===false){
      const key=term.id+'/'+base.week;
      const marks=JSON.parse(base.day_statuses??'{}');
      entries=entries.map(entry=>({...entry,day_status:
        (me.categories.find(category=>category.id===entry.category_id)??entry).counts_serving?marks[entry.date]??null:null}));
      const pending=queue[key]??{base,entries:[]};
      const next={...queue,[key]:{...pending,entries}};
      if(!await staffDeviceData(me.user,'queue',next))throw new Error('This device could not retain the offline edit.');
      queue=next;offline=true;
      const local={...base,entries:entries.map(entry=>({...entry,revision:entry.revision??0}))};
      storedRows(local);
      if(record)remember({kind:'entries',before:base,after:local});
      return local;
    }
    const key=term.id+'/'+base.week;
    if(queue[key]?.error)throw new Error('Review this week’s saved device edits before saving another activity.');
    let value;
    try{value=await write('entries/batch',body,'POST');}
    catch(error){
      if(!record&&error.current){
        storedRows(error.current);
        throw new Error('The week changed. Review the latest activities before using edit history.');
      }
      if(error.status!==409||!error.current||error.current.revision===expected)throw error;
      const pending=queue[key]??{base};
      const next={...queue,[key]:{...pending,entries,error:'The server week changed before your activities were saved.'}};
      if(!await staffDeviceData(me.user,'queue',next))throw new Error('The week changed and this device could not retain your edits.');
      queue=next;
      storedRows(error.current);
      draw();
      throw new Error('Your activity edits are saved on this device. Open Review sync to restore them to the updated week.');
    }
    storedRows(value);
    if(record)remember({kind:'entries',before:base,after:value});
    void cacheSnapshot();
    return value;
  }
  const entryMutation=(base,entries)=>commitEntries(base,entries);
  function captureSelection(){
    if(other||scope!=='mine'||(screen!=='template'&&(screen!=='week'||!term)))return null;
    const template=screen==='template'?effectiveTemplate():null;
    const entries=template?.blocks??getWeek().entries;
    const items=entries.filter(entry=>selected.has(entry.id)&&!entry.shared).map(entry=>
      template?{id:entry.id,repeat:entry.repeat_id,day:entry.weekday}:{id:entry.id});
    return {screen,week,template:template?.id,items,cursor,selecting,day,quickId:quick?.id};
  }
  function restoreSelection(state){
    if(!state||state.screen!==screen||scope!=='mine'||other)return;
    const template=screen==='template'?effectiveTemplate():null;
    if(template?template.id!==state.template:week!==state.week)return;
    clearSelection();
    const entries=template?.blocks??getWeek().entries;
    for(const item of state.items){
      // Recreating a template block assigns a fresh server ID.
      const entry=entries.find(e=>e.id===item.id)??(template&&entries.find(e=>e.repeat_id===item.repeat&&e.weekday===item.day));
      if(!entry||entry.shared)continue;
      selected.add(entry.id);
      if(item.id===state.cursor)cursor=entry.id;
      if(item.id===state.quickId){quickBase=entry;quick={...entry};}
    }
    selecting=state.selecting;
    cursor??=selected.values().next().value;
    focusId=cursor??'';
    day=lastDay=state.day;
    if(selected.size)replaySlot=null;
  }
  function remember(change){
    if(change.kind!=='notes'&&renderedSelection){
      change.beforeSelection=renderedSelection;
      change.afterSelection=captureSelection();
      pendingSelection=change;
    }
    editHistory.record(change);
  }
  async function syncQueue(){
    if(syncBusy||offline||!active())return;
    syncBusy=true;
    try{
      const next={...queue};
      for(const [key,change] of Object.entries(queue)){
        const base=change.base;
        try{
          const currentRow=await read(`weeks/${base.term_id}/${base.week}`);
          const changes=changesBetween(base.entries,change.entries);
          if(currentRow.revision!==base.revision){
            // A request may have committed before the device lost its connection.
            const alreadySaved=!changesBetween(currentRow.entries,change.entries).length;
            if(!alreadySaved||(change.notes!==undefined&&change.notes!==currentRow.notes))throw Object.assign(new Error('The server week changed. Review both copies.'),{status:409});
            if(base.term_id===term?.id)storedRows(currentRow);
          }else if(changes.length||change.notes!==undefined){
            const saved=await write('entries/batch',{term_id:base.term_id,week:base.week,revision:base.revision,changes,notes:change.notes},'POST');
            if(base.term_id===term?.id)storedRows(saved);
          }
          delete next[key];
          await staffDeviceData(me.user,'queue',next);
        }catch(error){
          if(error.status===401||error.status===403)throw error;
          next[key]={...change,error:error.message};
        }
      }
      queue=next;
      await cacheSnapshot();
    }finally{syncBusy=false;}
  }
  function reviewSync(){
    const dialog=modal(dialogs,'Unsynced activity edits',Object.entries(queue).map(([key,value])=>
      `<section><h3>Week ${value.base.week}</h3><p>${esc(value.error??'Waiting to sync')}</p>${value.notes!==undefined?`<p>Week notes: ${esc(value.notes)}</p>`:''}<ul>${changesBetween(value.base.entries,value.entries).map(entry=>{
        const item=entry.remove?value.base.entries.find(old=>old.id===entry.id):entry;
        return `<li>${entry.remove?'Delete':'Save'} ${esc(item.title||categoryLabel(lookup(item.category_id)))} · ${localDate(item.date)} ·
          ${display.range(item)} · ${esc(item.status)}${item.note?' · '+esc(item.note):''}</li>`;
      }).join('')}</ul>${button('Open server week','show-server',`data-key="${key}"`)}
      ${value.error?button('Restore my edits to latest week','keep-device',`data-key="${key}"`):''}
      ${button('Discard these device edits','discard-sync',`data-key="${key}"`,'danger')}</section>`).join('')+
      '<p role="status" data-sync-status></p>'+button('Retry sync','retry-sync','','primary'));
    dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
    dialog.addEventListener('click',async event=>{
      const btn=event.target.closest('[data-act]');if(!btn)return;
      const action=btn.dataset.act,value=queue[btn.dataset.key];
      if(action==='retry-sync'){
        dialog.close();await run(syncQueue);
      }else if(action==='show-server'&&value?.base.term_id===term?.id){
        dialog.close();go(calendarPath(value.base.week));
      }else if(action==='keep-device'&&value){
        btn.disabled=true;
        try{
          const {base,entries}=value,current=await read(`weeks/${base.term_id}/${base.week}`);
          const latest=new Map(current.entries.map(entry=>[entry.id,entry]));
          if(current.submitted_at)throw new Error('Unsubmit the server week before applying device edits.');
          const changes=changesBetween(base.entries,entries).filter(change=>!change.remove||latest.has(change.id))
            .map(change=>({...change,revision:latest.get(change.id)?.revision??0}));
          if(!await confirmAction(`Restore your edits to week ${base.week}? This applies ${changes.length} activity changes${value.notes!==undefined?' and your week notes':''}. Other activities stay on the timesheet.`,
            {label:'Restore my edits'})){btn.disabled=false;return;}
          if(changes.length||value.notes!==undefined){
            const saved=await write('entries/batch',{term_id:base.term_id,week:base.week,revision:current.revision,changes,notes:value.notes},'POST');
            if(base.term_id===term?.id)storedRows(saved);
          }
          const next={...queue};delete next[btn.dataset.key];
          await staffDeviceData(me.user,'queue',next);
          queue=next;dialog.close();void cacheSnapshot();draw();
        }catch(error){dialog.querySelector('[data-sync-status]').textContent=error.message;btn.disabled=false;}
      }else if(action==='discard-sync'&&value&&await confirmAction('Discard this week’s unsynced week edits?',{label:'Discard edits',danger:true})){
        const next={...queue};delete next[btn.dataset.key];
        try{
          await staffDeviceData(me.user,'queue',next);
          queue=next;dialog.close();draw();
        }catch(error){inform(error.message,true);}
      }
    });
    showDialog(dialog);
  }
  async function patchWeek(row,patch,{record=true}={}){
    let saved;
    try{saved=await write(`weeks/${term.id}/${row.week}`,{...weekFields(row),...patch});}
    catch(error){
      if(error.current)storedRows(error.current);
      throw error;
    }
    storedRows(saved);if(record)remember({kind:'week',before:row,after:saved});
    void cacheSnapshot();return saved;
  }
  async function lock(row,action){
    let saved;
    try{saved=await write(`weeks/${term.id}/${row.week}/${action}`,{revision:row.revision},'POST');}
    catch(error){
      if(error.current)storedRows(error.current);
      throw error;
    }
    storedRows(saved);
    clearSelection();
    void cacheSnapshot();
    return saved;
  }
  function revealReplaySlot(){
    if(!replaySlot)return;
    const item=replaySlot;
    replaySlot=null;
    const column=content.querySelector(`[data-grid-column="${dayOf(item)}"]`);
    const viewport=gridView();
    if(!column||!viewport)return;
    let marker=column.querySelector(`[data-block="${CSS.escape(item.id)}"]`);
    if(!marker){
      marker=document.createElement('span');
      marker.className='staff-replay-slot';
      marker.setAttribute('aria-hidden','true');
      marker.style.setProperty('--start',item.start_minute-240);
      marker.style.setProperty('--length',item.end_minute-item.start_minute);
      column.append(marker);
    }
    marker.classList.add('staff-replay-highlight');
    marker.scrollIntoView({block:'nearest',inline:'nearest'});
    const rect=marker.getBoundingClientRect(),top=viewport.top()+12,bottom=viewport.bottom()-12;
    if(rect.top<top||rect.bottom>bottom)page.scrollTop+=rect.top-top-Math.max(0,(bottom-top-rect.height)/2);
  }
  function reportReplay(direction,kind,from,to){
    let slot,slotWeek,description;
    if(kind==='entries'){
      const edits=changesBetween(from.entries,to.entries);
      const first=edits.find(edit=>!edit.remove)??edits[0];
      slot=first?.remove?from.entries.find(entry=>entry.id===first.id):first;
      slotWeek=to.week;
      if(edits.length===1){
        const edit=edits[0],old=from.entries.find(item=>item.id===edit.id);
        const item=edit.remove?old:edit;
        const action=edit.remove?'Removed':!old?'Added':old.start_minute!==item.start_minute||old.date!==item.date?'Moved':
          old.end_minute!==item.end_minute?'Resized':'Updated';
        description=`${action} ${item.title||lookup(item.category_id)?.name||'activity'}`;
      }else description=`${edits.length} activities updated`;
    }else if(kind==='range'){
      description='Applied schedule change · Weeks '+to.map(row=>row.week).join(', ');
      const index=to.findIndex((row,i)=>changesBetween(from[i].entries,row.entries).length);
      if(index>=0){
        const row=to[index],before=from[index].entries;
        const edit=changesBetween(before,row.entries)[0];
        slot=edit.remove?before.find(entry=>entry.id===edit.id):edit;
        slotWeek=row.week;
      }
    }else if(kind==='template'){
      description=`${to.removed?'Removed':'Updated'} template · ${to.name}`;
      const before=from.removed?[]:from.blocks,after=to.removed?[]:to.blocks;
      const matches=(a,b)=>a.weekday===b.weekday&&a.repeat_id===b.repeat_id&&sameBlock(a,b);
      slot=after.find(item=>!before.some(old=>matches(item,old)))??before.find(old=>!after.some(item=>matches(item,old)));
      if(screen==='template'&&!to.removed)templateScope=to.owner_id?'mine':'team';
    }else{
      const field=kind==='day'?'Day status':from.sickness!==to.sickness?'Sickness':from.fatigue!==to.fatigue?'Fatigue':from.counted!==to.counted?'Week inclusion':'Week notes';
      description=`${field} updated · Week ${to.week}`;
    }
    if(slot){
      const weekdayIndex=dayOf(slot);
      description+=' · '+days[weekdayIndex]+(slot.date?' '+localDate(slot.date):'')+' · '+display.range(slot);
      const showWeek=screen==='week'&&slotWeek&&!quickDirty();
      const showTemplate=screen==='template'&&kind==='template'&&!to.removed;
      if(showWeek||showTemplate){
        if(slotWeek&&slotWeek!==week){week=slotWeek;clearSelection();weekNotes=null;}
        day=lastDay=weekdayIndex;
        replaySlot=slot;
      }
    }
    historyMessage=(direction==='Undo'?'Undone':'Redone')+' · '+description;
    clearTimeout(historyTimer);
    historyTimer=setTimeout(()=>{
      historyMessage='';
      content.querySelectorAll('.staff-replay-slot').forEach(node=>node.remove());
      content.querySelector('.staff-replay-highlight')?.classList.remove('staff-replay-highlight');
      const note=content.querySelector('.staff-history-note');
      if(note){note.textContent=sheetCard();note.hidden=!note.textContent;}
    },3500);
  }
  async function replay(stack,destination,direction){
    if(busy)return;
    if((noteBase||noteSave)&&!await flushNotes())return;
    const step=direction==='Undo'?-1:1;
    const draft=quick&&quickHistory?.peek(step);
    if(draft){
      if(!await confirmStatusChange([quick],draft.activity.status))return;
      quickHistory.move(step);
      const open=Boolean(quickDetails?.open);
      quick={...draft.activity};
      quickDetails={...draft.details,open};
      draw();
      return;
    }
    if(quickDirty()){
      if(direction!=='Undo')return;
      const previous=stack.at(-1);
      await run(async()=>{
        const saved=await persistQuick();
        quickBase=saved;quick={...saved};
      });
      if(stack.at(-1)===previous||quickDirty())return;
    }
    const change=stack.at(-1);
    if(!change)return;
    const target=direction==='Undo'?change.before:change.after,reference=direction==='Undo'?change.after:change.before;
    const selection=direction==='Undo'?change.beforeSelection:change.afterSelection;
    if(change.kind==='range'){
      if(offline){inform('Connect to undo or redo a change across multiple weeks.',true);return;}
      const removesMarks=reference.some((row,i)=>row.entries.some(entry=>removesMark(entry.status,
        target[i].entries.find(item=>item.id===entry.id)?.status)));
      if(removesMarks&&!await confirmAction(`${direction} this change and remove attendance marks?`,{label:direction}))return;
      await run(async()=>{
        const weeks=target.map((row,i)=>{
          const current=getWeek(row.week);
          if(current.submitted_at||changesBetween(current.entries,reference[i].entries).length)
            throw new Error('One of these weeks changed. Review the weeks before trying again.');
          return {week:row.week,revision:current.revision,changes:changesBetween(current.entries,row.entries)};
        }).filter(row=>row.changes.length);
        let saved;
        try{saved=weeks.length?await write('entries/weeks',{term_id:term.id,weeks},'POST'):[];}
        catch(error){
          if(error.current)for(const row of [].concat(error.current))storedRows(row);
          throw error;
        }
        for(const row of Array.isArray(saved)?saved:[saved])storedRows(row);
        stack.pop();
        destination.push(change);
        editHistory.save();
        reportReplay(direction,change.kind,reference,target);
        restoreSelection(selection);
        void cacheSnapshot();
      });
      return;
    }
    const warn=change.kind==='template'&&!reference.owner_id||change.kind==='entries'&&
      reference.entries.some(old=>removesMark(old.status,target.entries.find(c=>c.id===old.id)?.status));
    if(warn&&!await confirmAction(`${direction} this change? It affects attendance marks or a team template.`,{label:direction}))return;
    await run(async()=>{
      let saved;
      if(change.kind==='template'){
        const live=me.templates.find(template=>template.id===reference.id);
        const blocks=template=>JSON.stringify((template?.blocks??[]).map(({weekday,start_minute,end_minute,category_id,title,note,person,repeat_id})=>
          [weekday,start_minute,end_minute,category_id,title,note,person,repeat_id]).sort());
        if(Boolean(live)===Boolean(reference.removed)||live&&(live.name!==reference.name||blocks(live)!==blocks(reference)))
          throw new Error('The template changed. Refresh it before editing.');
        saved=await storeTemplate(target,{record:false,expected:live?.revision??0});
      }else{
        if(week!==target.week&&screen==='week'){
          await selectWeek(target.week);
          if(week!==target.week)return;
        }
        const current=getWeek(target.week);
        const fieldsMatch=['sickness','fatigue','notes','counted'].every(key=>current[key]===reference[key]);
        if(current.submitted_at)throw new Error('Reopen the week before using edit history.');
        if(!fieldsMatch||changesBetween(current.entries,reference.entries).length)
          throw new Error('The week changed. Refresh it before editing.');
        if(change.kind==='day'){
          const date=change.date,mark=row=>JSON.parse(row.day_statuses??'{}')[date]??'';
          if(mark(current)!==mark(reference))throw new Error('The day status changed. Refresh your week.');
          saved=await write('weeks/'+term.id+'/'+current.week+'/day-status',{revision:current.revision,date,status:mark(target)},'POST');
          storedRows(saved);
          void cacheSnapshot();
        }
        if(change.kind==='entries'){
          saved=await commitEntries(current,target.entries,{record:false});
        }
        if(change.kind==='notes'){
          await persistWeekNotes(current,target.notes,{replaying:true});
          saved=getWeek(target.week);
        }
        if(change.kind==='week')saved=await patchWeek(current,{...weekFields(target),revision:current.revision},{record:false});
      }
      if(!saved)return;
      if(quick&&!getEntry(quick.id))clearSelection();
      stack.pop();
      destination.push(direction==='Undo'?{...change,before:saved}:{...change,after:saved});
      editHistory.save();
      reportReplay(direction,change.kind,reference,saved);
      restoreSelection(selection);
    });
  }

  function quickCategory(){
    const cats=me.categories.filter(cat=>!cat.archived_at&&(screen!=='template'||cat.id!==appointmentCategoryId)&&(screen!=='template'||templateScope==='mine'||!cat.owner_id));
    return cats.find(cat=>cat.id===preferredCategory)??cats[0];
  }
  function openQuick(sourceDay,start,end){
    if(busy||(screen==='template'?!canTemplate():!canWeek()))return;
    const category=quickCategory();
    if(!category){inform('Add an activity category first.',true);return;}
    const editor=content.querySelector('.staff-quick');
    if(editor)editor.hidden=true;
    const item={id:uuid(),revision:0,start_minute:start,end_minute:end,category_id:category.id,title:'',person:'',note:'',
      status:'planned',source:'manual',weekday:sourceDay,...(term?{date:addDays(weekStart(term,week),sourceDay)}:{})};
    return run(async()=>{
      if(quickDirty())await saveQuick({returnFocus:false});
      clearSelection();
      day=lastDay=sourceDay;
      if(category.id===appointmentCategoryId){startAppointmentDraft(item);return;}
      const saved=await saveEntry(item,[sourceDay],null);
      creatingQuickId=saved.id;quickBase=saved;quick={...saved};
      selected.add(saved.id);
      cursor=saved.id;focusId=saved.id;
    }).then(()=>{if(!small.matches)content.querySelector('[data-quick-title]')?.focus({preventScroll:true});});
  }
  function startAppointmentDraft(item){
    clearSelection();
    creatingQuickId=item.id;quickBase=item;quick={...item};
    selected.add(item.id);cursor=item.id;day=lastDay=dayOf(item);
    focusStudentSearch=true;
  }
  function weeklyRepeatField(endWeek=week){
    if(week>=term.weeks)return '';
    const choices=[option(week,'Does not repeat',endWeek)];
    for(let n=week+1;n<=term.weeks;n++){
      choices.push(option(n,'Weekly through '+weekLabel(term,n),endWeek));
    }
    return `<label class="field">Repeat<select name="repeatThrough">${choices.join('')}</select></label>`;
  }
  function inlineDetailsFields(template,d){
    return `<div class="stack staff-inline-fields">
      <label class="field">With (optional)<input name="person" maxlength="120" value="${esc(quick.person)}"></label>
      ${!template&&quick.category_id!==appointmentCategoryId&&lookup(quick.category_id)?.is_appointment?'<fieldset><legend>Students in this appointment</legend><div data-pick-students></div></fieldset>':''}
      ${template?'':additionalStaffField(me,quick.staffIds)}
      ${activityDayFields(template,d.day,d.days)}
      ${!template&&creatingQuickId===quick.id?weeklyRepeatField(d.repeatThrough):''}
      ${template&&d.originalDays.length>1?`<label class="field">Change repeated activity<select name="scope">
        ${option('all','All selected days',d.only?'one':'all')}${option('one','Only '+days[d.day],d.only?'one':'all')}</select></label>`:''}
      <div class="staff-fields"><label class="field">${startLabel()}<input type="time" name="start" step="300" value="${esc(d.start)}" required></label>
      <label class="field">Duration<select name="duration">${durationOptions(d.duration)}</select></label></div>
      <label class="field">Notes (optional)<textarea name="note" maxlength="3000" rows="3">${esc(quick.note)}</textarea></label>
      ${!template&&creatingQuickId!==quick.id?'<small class="muted">Tardy is under 15 minutes late. Absent is more than 15 minutes late or missed.</small>':''}
    </div>`;
  }
  function initialQuickDetails(){
    const day=dayOf(quick);
    const repeatDays=screen==='template'?effectiveTemplate().blocks.filter(b=>b.repeat_id===quick.repeat_id).map(dayOf):[day];
    return {id:quick.id,open:false,repeatThrough:week,day,days:repeatDays,originalDays:repeatDays,only:false,start:startValue(quick),duration:quick.end_minute-quick.start_minute};
  }
  function toggleQuickDetails(control){
    const region=content.querySelector('#staff-inline-details');
    if(quickDetails?.id!==quick.id){
      quickDetails=initialQuickDetails();
      region.firstElementChild.innerHTML=inlineDetailsFields(screen==='template',quickDetails);
      bindInlineDetails();
    }
    const open=quickDetails.open=!quickDetails.open;
    control.setAttribute('aria-expanded',String(open));
    control.setAttribute('aria-label',open?'Fewer details':'More details');
    control.title=control.getAttribute('aria-label');
    region.inert=!open;
  }
  function bindInlineDetails(){
    const region=content.querySelector('#staff-inline-details'),d=quickDetails;
    const capture=event=>{
      const field=event.target;
      switch(field.name){
        case 'additionalStaff': quick.staffIds=[...region.querySelectorAll('[name=additionalStaff]:checked')].map(box=>box.value);break;
        case 'person': case 'note': quick[field.name]=field.value;break;
        case 'start': d.start=field.value;break;
        case 'duration': d.duration=Number(field.value);break;
        case 'repeatThrough': d.repeatThrough=Number(field.value);break;
        case 'day': d.day=Number(field.value);break;
        case 'scope': d.only=field.value==='one';break;
        case 'days': d.days=[...region.querySelectorAll('[name=days]:checked')].map(box=>Number(box.value));break;
        default:return;
      }
      updateHistoryButtons();
    };
    bindStaffPicker(region);
    region.addEventListener('input',capture);
    const person=region.querySelector('[name=person]');
    suggestions(person,historySuggestions(allHistory(),me.categories,'person'),item=>{
      quick.person=person.value=item.entry.person;
      if(!quick.title){quick.title=item.entry.title;quick.category_id=item.entry.category_id;d.duration=item.entry.end_minute-item.entry.start_minute;}
      draw();
    });
    const picker=region.querySelector('[data-pick-students]');
    if(picker)mountStudentPicker(picker,quick.students??[],students=>{quick.students=students;updateHistoryButtons();},error=>inform(error.message,true));
  }
  async function mountStudentPicker(host,selected,onChange,onError,{showAttendance=true,compact=false,onReady}={}){
    let pendingNames;
    if(!offline&&(!session.names||Date.now()>=session.namesUntil)){
      if(compact){
        pendingNames=[];
        const setStudents=studentPicker(host,{students:pendingNames,selected,onChange,showAttendance,compact});
        onReady?.(setStudents);
      }else host.textContent='Loading student names…';
      try{
        namesRequest??=read('students?names=1').then(value=>value.students).finally(()=>{namesRequest=null;});
        const names=await namesRequest;
        if(!active())return;
        session.names=names;session.snapshotNames=Promise.resolve(names);
        session.namesUntil=Date.now()+10000;
        void cacheSnapshot();
      }catch(error){
        if(host.isConnected){host.textContent='';const retry=document.createElement('button');
          retry.type='button';retry.className='button outline';retry.textContent='Retry student names';
          retry.onclick=()=>mountStudentPicker(host,selected,onChange,onError,{showAttendance,compact,onReady});
          host.append(retry);onError(error);}
        return;
      }
      if(!active()||!host.isConnected)return;
    }
    if(!offline)studentDirectory=session.names;
    if(pendingNames){
      pendingNames.push(...studentDirectory);
      host.querySelector('[data-student-query]')?.dispatchEvent(new Event('input'));
      return;
    }
    const setStudents=studentPicker(host,{students:studentDirectory,selected,onChange,showAttendance,compact,addNew:offline||compact?null:async (add,name)=>{
      try{
        const data=await read('options');
        studentEditor(dialogs,{...data,user:me.user,coach:false},null,student=>{
          if(!studentDirectory.some(item=>item.id===student.id))studentDirectory.push({id:student.id,name:student.name});
          add(student);void cacheSnapshot();
        },{compact:true,name});
      }catch(error){onError(error);}
    }});
    onReady?.(setStudents);
  }
  function quickScheduleChanged(){
    const d=quickDetails;
    return d?.id===quick.id&&(d.start!==startValue(quickBase)||d.duration!==quickBase.end_minute-quickBase.start_minute||
      (d.repeatThrough??week)!==week||d.day!==dayOf(quickBase)||d.days.length!==d.originalDays.length||d.days.some(value=>!d.originalDays.includes(value)));
  }
  async function persistQuick(){
    const d=quickDetails?.id===quick.id?quickDetails:null;
    if(!d)return saveEntry(quick,[dayOf(quick)],getEntry(quick.id));
    const start=activityStart(d.start,d.day,quick),end=start+d.duration,days=screen==='template'&&!d.only?d.days:[d.day];
    if(!d.start||!Number.isFinite(start)||start%5||end-start>1440)throw new Error('Use 5-minute times and a duration of up to 24 hours.');
    if(!days.length)throw new Error('Pick at least one day.');
    const activity={...quick,start_minute:start,end_minute:end,students:lookup(quick.category_id)?.is_appointment?quick.students:[]};
    const scheduleChanged=quickScheduleChanged();
    const saved=await saveEntry(activity,days,getEntry(quick.id),{only:d.only,repeatThrough:d.repeatThrough});
    day=dayOf(saved);
    if(scheduleChanged)quickDetails=null;
    return saved;
  }
  function quickDirty(){
    if(quick&&creatingQuickId===quick.id&&quick.category_id===appointmentCategoryId&&quick.students?.length&&!getEntry(quick.id))return true;
    return quick&&(['title','person','note','category_id','end_minute','status','students','staffIds'].some(key=>quickBase[key]!==quick[key])||quickScheduleChanged());
  }
  function appointmentNeedsStudent(){
    return quick?.category_id===appointmentCategoryId&&!quick.students?.length;
  }
  async function resolveMissingStudent({returnFocus=true}={}){
    const draft=quick;
    const remove=await confirmEmptyAppointmentDelete(content.querySelector('[data-quick-students]'));
    if(!remove||!active()||quick!==draft)return;
    const entry=getEntry(draft.id);
    if(entry)await run(()=>deleteEntries([entry],{confirmed:true}));
    else{clearSelection();draw();}
    if(returnFocus&&!quick)content.querySelector('.staff-grid-overflow')?.focus({preventScroll:true});
  }
  function dismissSelection(){
    return closeEditor({returnFocus:false});
  }
  function closeEditor({returnFocus=true}={}){
    if(!active()||!content.querySelector('.staff-selection')||document.querySelector('dialog[open]'))return false;
    if(busy){
      pendingEditorClose={returnFocus};
      return true;
    }
    if(appointmentNeedsStudent()){
      void resolveMissingStudent({returnFocus});
    }else if(quick&&quickDirty()){
      void run(()=>saveQuick({returnFocus}));
    }else{
      focusId=returnFocus?(quick?.id||cursor||selected.values().next().value||''):'';
      const focusGrid=returnFocus&&!focusId;
      clearSelection();
      draw();
      if(focusGrid)content.querySelector('.staff-grid-overflow')?.focus({preventScroll:true});
    }
    return true;
  }
  async function saveQuick({returnFocus=true}={}){
    if(!quick)return;
    const saved=quickDirty()?await persistQuick():quick;
    focusId=returnFocus?saved.id:'';
    clearSelection();
  }
  function entryDetails(entry){
    showEntryDetails(dialogs,me,entry,display.range);
  }
  function activityDayFields(template,weekdayValue,origDays){
    return template?`<fieldset><legend>Repeats on</legend><div class="staff-row">
      ${days.map((name,i)=>`<label class="staff-check"><input type="checkbox" name="days" value="${i}" ${origDays.includes(i)?'checked':''}> ${esc(name)}</label>`).join('')}</div></fieldset>`:
      `<label class="field">Day<select name="day">${days.map((name,i)=>option(i,name+' '+localDate(addDays(weekStart(term,week),i)),weekdayValue)).join('')}</select></label>`;
  }
  function entryDialog(original,draft=original){
    if(!draft)return;
    const template=screen==='template',fresh=!original;
    if(draft.shared||(template?!canTemplate():!canWeek()))return entryDetails(draft);
    const weekdayValue=dayOf(draft),origDays=template&&original?effectiveTemplate().blocks.filter(block=>block.repeat_id===original.repeat_id)
      .map(block=>block.weekday):[weekdayValue];
    const cats=me.categories.filter(cat=>!template||templateScope==='mine'||!cat.owner_id);
    let students=[...(draft.students??[])],detailCategory=draft.category_id,detailStatus=draft.status??'planned';
    const row=template?null:getWeek();
    const baseline=template?effectiveTemplate():null;
    formDialog(dialogs,(fresh?'Add ':'Edit ')+(template?'template activity':'activity'),`
      <div class="staff-fields"><label class="field">Activity<input name="title" value="${esc(draft.title)}" maxlength="160" placeholder="e.g. Appointment"></label>
      <label class="field">With (optional)<input name="person" value="${esc(draft.person)}" maxlength="120"></label></div>
      <input type="hidden" name="category" value="${esc(draft.category_id)}">
      ${template?'':`<input type="hidden" name="status" value="${esc(draft.status??'planned')}">`}
      ${editorChoices(template,[draft],'detail-category',fresh?null:'detail-status')}
      ${template?'':'<fieldset data-appointment-picker hidden><legend>Students in this appointment</legend><div data-pick-students></div></fieldset>'}
      ${template?'':additionalStaffField(me,draft.staffIds)}
      ${activityDayFields(template,weekdayValue,origDays)}
      ${!template&&fresh?weeklyRepeatField():''}<div class="staff-fields"><label class="field">${startLabel()}<input type="time" name="start" step="300" value="${startValue(draft)}" required></label>
      <label class="field">Duration<select name="duration">${durationOptions(draft.end_minute-draft.start_minute)}</select></label></div>
      <label class="field">Notes (optional)<textarea name="note" maxlength="3000" rows="3">${esc(draft.note)}</textarea></label>
      ${template||fresh?'':`<small class="muted">Tardy is under 15 minutes late. Absent is more than 15 minutes late or missed. Shorten a tardy activity to the time attended.</small>`}
      ${template&&origDays.length>1?`<label class="field">Change repeated activity<select name="scope">
      ${option('all','All selected days','all')}${option('one','Only '+days[weekdayValue])}</select></label>`:''}`,
      async data=>{
        const start=activityStart(data.get('start'),Number(data.get('day')),draft),end=start+Number(data.get('duration'));
        if(!Number.isFinite(start)||start%5||end-start>1440)throw new Error('Use 5-minute times and a duration of up to 24 hours.');
        const only=data.get('scope')==='one';
        const selectedDays=template?(only?[weekdayValue]:data.getAll('days').map(Number)):[Number(data.get('day'))];
        if(!selectedDays.length)throw new Error('Pick at least one day.');
        const activity={...draft,...(!template?{staffIds:data.getAll('additionalStaff')} : {}),title:data.get('title').trim(),person:data.get('person').trim(),note:data.get('note').trim(),category_id:data.get('category'),
          start_minute:start,end_minute:end,status:data.get('status')||(draft.status==='done'?'done':'planned'),
          students:!template&&lookup(data.get('category'))?.is_appointment?students:[]};
        const saved=await saveEntry(activity,selectedDays,original,{only,row,baseline,repeatThrough:Number(data.get('repeatThrough'))});
        rememberCategory(activity.category_id);
        clearSelection();
        day=selectedDays[0];
        focusId=saved.id;
        draw();
      },{label:fresh?'Add':'Save',submitIcon:'check',headerSubmitLabel:fresh?'Add activity':'Save activity',actions:
          iconButton('undo','Undo',{attributes:'data-draft-undo disabled'})+
          iconButton('redo','Redo',{attributes:'data-draft-redo disabled'})+
          (original?iconButton('trash','Delete activity',{danger:true,attributes:'data-act="delete-form-entry"'}):''),
        extra:()=>[students,detailCategory,detailStatus],
        mount(form,dialog){
          dialog.classList.add('staff-activity-dialog');
          const outside=event=>{
            const r=dialog.getBoundingClientRect();
            return event.target===dialog&&(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom);
          };
          let pressedOutside=false;
          dialog.addEventListener('pointerdown',event=>{pressedOutside=event.isPrimary&&event.button===0&&outside(event);});
          dialog.addEventListener('click',event=>{
            if(!fresh&&pressedOutside&&outside(event))form.requestSubmit();
            pressedOutside=false;
          });
          const appointment=dialog.querySelector('[data-appointment-picker]');
          // Only named activity fields belong to the draft. Picker searches are transient.
          const fields=[...form.querySelectorAll('input[name],select[name],textarea[name]')];
          const snapshot=()=>({values:fields.map(field=>field.type==='checkbox'?field.checked:field.value),students});
          const history=draftHistory(snapshot());
          let restoreStudents,pickerMounted=false;
          const back=form.querySelector('[data-draft-undo]'),forward=form.querySelector('[data-draft-redo]');
          const historyButtons=()=>{
            back.disabled=!history.can(-1);
            forward.disabled=!history.can(1);
          };
          const checkpoint=()=>{
            history.record(snapshot());
            historyButtons();
          };
          const restore=async step=>{
            if(form.querySelector('[type=submit]').disabled)return;
            const next=history.peek(step);
            if(!next)return;
            if(!template&&!await confirmStatusChange([{...draft,status:detailStatus}],next.values[fields.indexOf(form.elements.status)]))return;
            history.move(step);
            fields.forEach((field,i)=>{
              if(field.type==='checkbox')field.checked=next.values[i];
              else field.value=next.values[i];
            });
            students=next.students;
            restoreStudents?.(students);
            refreshStaffPicker(form);
            updatePicker();
            historyButtons();
          };
          back.onclick=()=>restore(-1);
          forward.onclick=()=>restore(1);
          form.addEventListener('input',checkpoint);
          form.addEventListener('change',checkpoint);
          dialog.addEventListener('keydown',event=>{
            if(!keyboardShortcutsEnabled()||event.defaultPrevented||event.isComposing||event.altKey||
              !(event.metaKey||event.ctrlKey)||event.target.closest('input,textarea,[contenteditable]'))return;
            const key=event.key.toLowerCase();
            if(key!=='z'&&key!=='y')return;
            event.preventDefault();
            if(!event.repeat)restore(key==='y'||event.shiftKey?1:-1);
          });
          const updatePicker=()=>{
            const category=lookup(form.elements.category.value);
            detailCategory=form.elements.category.value;
            detailStatus=form.elements.status?.value??'planned';
            detailPreview={...draft,title:form.elements.title.value,category_id:detailCategory,status:detailStatus};
            dialog.style.setProperty('--activity',color(category?.color));
            for(const chip of form.querySelectorAll('[data-act=detail-category]'))chip.setAttribute('aria-pressed',String(chip.dataset.id===detailCategory));
            for(const mark of form.querySelectorAll('[data-act=detail-status]'))mark.setAttribute('aria-pressed',String(mark.dataset.value===detailStatus));
            if(appointment)appointment.hidden=appointment.disabled=!category?.is_appointment;
            if(appointment&&category?.is_appointment&&!pickerMounted){
              pickerMounted=true;
              mountStudentPicker(appointment.querySelector('[data-pick-students]'),students,
                linked=>{students=linked;checkpoint();},error=>{form.querySelector('[role=status]').textContent=error.message;},{showAttendance:!fresh,onReady:setStudents=>{restoreStudents=setStudents;}});
            }
            draw();
          };
          form.addEventListener('click',async event=>{
            const choice=event.target.closest('[data-act=detail-category],[data-act=detail-status]');
            if(!choice)return;
            if(fresh&&!template&&choice.dataset.id===appointmentCategoryId){
              const data=new FormData(form),selectedDay=Number(data.get('day'));
              let start;
              try{start=activityStart(data.get('start'),selectedDay,draft);}
              catch(error){form.querySelector('[role=status]').textContent=error.message;return;}
              if(!Number.isFinite(start)){form.elements.start.reportValidity();return;}
              const item={...draft,category_id:appointmentCategoryId,title:data.get('title'),note:data.get('note'),person:data.get('person'),
                staffIds:data.getAll('additionalStaff'),students:[...students],status:detailStatus,weekday:selectedDay,
                date:addDays(weekStart(term,week),selectedDay),start_minute:start,end_minute:start+Number(data.get('duration'))};
              showCategoryName(choice,'quick-category');
              detailPreview=null;
              rememberCategory(appointmentCategoryId);dialog.close();startAppointmentDraft(item);
              quickDetails={...initialQuickDetails(),repeatThrough:Number(data.get('repeatThrough'))||week};
              draw();return;
            }
            if(choice.dataset.act==='detail-category'){
              showCategoryName(choice);form.elements.category.value=choice.dataset.id;
            }else{
              const next=detailStatus===choice.dataset.value?'planned':choice.dataset.value;
              if(!await confirmStatusChange([{...draft,status:detailStatus}],next))return;
              form.elements.status.value=next;
            }
            updatePicker();checkpoint();
          });
          form.elements.title.addEventListener('input',()=>{
            detailPreview.title=form.elements.title.value;
            previewBlockLabels(detailPreview);
          });
          dialog.addEventListener('close',()=>{
            if(!detailPreview)return;
            detailPreview=null;
            if(active())draw();
          },{once:true});
          updatePicker();
          const fill=item=>{
            form.elements.category.value=item.entry.category_id;
            form.elements.duration.value=item.entry.end_minute-item.entry.start_minute;
            updatePicker();
          };
          suggestions(form.elements.title,historySuggestions(allHistory(),cats,'title'),item=>{
            fill(item);if(!form.elements.person.value)form.elements.person.value=item.entry.person||'';checkpoint();
          });
          suggestions(form.elements.person,historySuggestions(allHistory(),cats,'person'),item=>{
            if(!form.elements.title.value){form.elements.title.value=item.entry.title||'';fill(item);}checkpoint();
          });
          const del=dialog.querySelector('[data-act=delete-form-entry]');
          if(del)del.onclick=async()=>{
            try{if(await deleteEntries([original])){dialog.close();draw();}}
            catch(error){form.querySelector('[role=status]').textContent=error.message;}
          };
        }
      });
  }
  async function saveEntry(activity,selectedDays,original,{only=false,row=getWeekSafe(),baseline=effectiveTemplate(),repeatThrough=week}={}){
    if(activity.students?.some(student=>student.attendance==='rescheduled'&&!student.rescheduled_at))throw new Error('Enter a rescheduled date and time for each rescheduled student.');
    if(screen==='template'){
      const repeat=only||!original?uuid():original.repeat_id;
      const blocks=baseline.blocks.filter(block=>!original||block.repeat_id!==original.repeat_id||only&&block.id!==original.id);
      for(const weekday of selectedDays)blocks.push({...activity,id:original?.id??activity.id,weekday,repeat_id:repeat});
      const saved=await storeTemplate({...baseline,blocks});
      return saved.blocks.find(block=>block.repeat_id===repeat&&block.weekday===selectedDays[0]);
    }else{
      const date=addDays(weekStart(term,row.week),selectedDays[0]);
      const occurrence={...activity,date};
      if(repeatThrough>row.week)return saveWeeklyActivity(row,occurrence,repeatThrough);
      const entries=row.entries.filter(entry=>entry.id!==activity.id).concat(occurrence);
      const saved=await entryMutation(row,entries);
      return saved.entries.find(entry=>entry.id===activity.id);
    }
  }
  async function saveWeeklyActivity(firstWeek,activity,endWeek){
    if(offline||navigator.onLine===false)throw new Error('Connect to save a recurring activity across weeks.');
    if(!fullWeeks)throw new Error('Wait for the timesheet weeks to finish loading.');
    const before=[],weeks=[];
    for(let n=firstWeek.week;n<=endWeek;n++){
      const first=n===firstWeek.week;
      const base=first?firstWeek:getWeek(n);
      if(base.submitted_at)throw new Error(`Week ${n} is submitted. Choose an earlier end week or unsubmit it first.`);
      if(queue[term.id+'/'+n])throw new Error(`Sync the saved edits for week ${n} first.`);
      const occurrence=first?activity:{...activity,id:uuid(),status:'planned',date:addDays(activity.date,7*(n-firstWeek.week)),
        students:activity.students?.map(student=>({...student,attendance:null,rescheduled_at:null}))};
      // The quick editor can already have saved the first occurrence.
      const [change]=changesBetween([],[occurrence]);
      if(first)change.revision=base.entries.find(entry=>entry.id===activity.id)?.revision??0;
      weeks.push({week:n,revision:base.revision,changes:[change]});
      before.push(base);
    }
    const after=await write('entries/weeks',{term_id:term.id,weeks},'POST');
    after.forEach(storedRows);
    remember({kind:'range',before,after});
    void cacheSnapshot();
    return after[0].entries.find(entry=>entry.id===activity.id);
  }
  function getWeekSafe(){return term?getWeek():null;}
  async function deleteEntries(entries,{confirmed=false}={}){
    if(!entries.length)return false;
    const template=screen==='template';
    const baseline=effectiveTemplate();
    let ids=new Set(entries.map(entry=>entry.id));
    if(template&&entries.length===1){
      const entry=entries[0],repeat=baseline.blocks.filter(block=>block.repeat_id===entry.repeat_id);
      if(repeat.length>1){
        const only=await repeatScope(entry,'Delete');
        if(only===null)return false;
        if(!only)ids=new Set(repeat.map(block=>block.id));
      }else if(!await confirmDelete(1))return false;
    }else if(!confirmed&&!await confirmDelete(ids.size))return false;
    if(template)await storeTemplate({...baseline,blocks:baseline.blocks.filter(block=>!ids.has(block.id))});
    else{const row=getWeek();await entryMutation(row,row.entries.filter(entry=>!ids.has(entry.id)));}
    clearSelection();inform('Deleted · Undo is available');return true;
  }
  const confirmDelete=count=>confirmAction(`Delete ${count} ${count===1?'activity':'activities'}? You can undo this.`,{label:'Delete',danger:true});
  function repeatScope(entry,verb){
    return new Promise(resolve=>{
      let scope=null;
      const dialog=modal(dialogs,`${verb} repeating activity`,`<div class="stack">
        ${button(verb+' only '+days[entry.weekday],'repeat-one','','primary')}${button(verb+' all days','repeat-all')}
        ${button('Cancel','repeat-cancel')}</div>`);
      dialog.onclick=event=>{
        const action=event.target.closest('[data-act]')?.dataset.act;
        if(action==='repeat-one'||action==='repeat-all')scope=action==='repeat-one';
        if(action||event.target.closest('[data-dismiss]'))dialog.close();
      };
      dialog.addEventListener('close',()=>resolve(scope),{once:true});showDialog(dialog);
    });
  }

  async function moveEntries(entry,origin,delta,minutes,copy,{keyboard=false}={}){
    if(busy)return;
    if(quick&&quickScheduleChanged()){
      await run(()=>saveQuick({returnFocus:false}));
      if(quick)return;
      entry=getEntry(entry.id);
      if(!entry)return;
    }
    const template=screen==='template',baseline=effectiveTemplate(),row=getWeekSafe(),editedWeek=week;
    const closeEditor=!keyboard&&!selecting&&!(selected.size>1&&selected.has(entry.id));
    const all=closeEditor&&quickDirty()?visibleEntries().map(item=>item.id===quick.id?quick:item):visibleEntries();
    let entries=selected.has(entry.id)&&selected.size>1?all.filter(item=>selected.has(item.id)):all.filter(item=>item.id===entry.id);
    let split=false;
    if(template&&entries.length===1&&!copy){
      const repeat=baseline.blocks.filter(block=>block.repeat_id===entry.repeat_id);
      if(repeat.length>1){
        const only=await repeatScope(entry,'Move');
        if(only===null)return;
        entries=only?[entry]:repeat;
        split=only;
      }
    }
    if(busy)return;
    const ids=new Set(entries.map(item=>item.id));
    const offset=keyboard&&entries.every(e=>e.end_minute<=1680)?clamp(delta,-Math.min(...entries.map(dayOf)),6-Math.max(...entries.map(dayOf)))*1440+
      clamp(minutes,240-Math.min(...entries.map(e=>e.start_minute)),1680-Math.max(...entries.map(e=>e.end_minute))):
      staffDragOffset(entries,delta,minutes);
    if(offset===null){inform('The activities must start within this week.',true);return;}
    if(!offset)return;
    const repeatIds=new Map();
    const moved=entries.map(item=>{
      const time=dayOf(item)*1440+item.start_minute-240+offset;
      const day=Math.floor(time/1440),start=240+time%1440;
      if(template&&(copy||split)&&!repeatIds.has(item.repeat_id))repeatIds.set(item.repeat_id,uuid());
      return {...item,id:copy?uuid():item.id,
        ...(template?{weekday:day,repeat_id:repeatIds.get(item.repeat_id)??item.repeat_id}:{date:addDays(weekStart(term,week),day),...(copy?{status:'planned',source:'manual',event_id:null,revision:0}:{})}),
        start_minute:start,end_minute:start+item.end_minute-item.start_minute};
    });
    const destination=moved[entries.findIndex(item=>item.id===entry.id)];
    const span=moved.find(item=>item.end_minute>1680);
    if(span){
      const verb=copy?'Copy':'Move',what=entries.length===1?(entry.title||'this activity'):entries.length+' activities';
      const civilDay=minute=>days[(dayOf(span)+Math.floor(minute/1440))%7];
      const message=verb+' '+what+' across the 4 AM boundary? '+(entries.length>1?(span.title||'One activity')+' spans ':'')+
        civilDay(span.start_minute)+' '+clock(span.start_minute)+' to '+civilDay(span.end_minute)+' '+clock(span.end_minute)+'.';
      if(!await confirmAction(message,{label:verb})||!active()||week!==editedWeek)return;
    }
    const next=all.filter(item=>copy||!ids.has(item.id)).concat(moved);
    const changedDays=new Set([...entries,...moved].map(dayOf));
    previewGridEdit(content,next,changedDays,{display,dayOf,categories:me.categories,selected,template,format:me.settings.hour_format});
    await run(async()=>{
      if(template){
        const saved=await storeTemplate({...baseline,blocks:next});
        if(copy)for(const item of moved)item.id=saved.blocks.find(b=>b.repeat_id===item.repeat_id&&b.weekday===item.weekday).id;
      }else await entryMutation(row,next);
      if(week!==editedWeek)return;
      day=lastDay=dayOf(destination);
      if(closeEditor)clearSelection();
      else if(selected.size||selecting){
        selected.clear();
        moved.forEach(item=>selected.add(item.id));
        cursor=destination.id;
      }
      if(keyboard&&!template)focusId=moved[0].id;
    });
  }
  async function resizeEntry(entry,origin,end){
    if(busy)return;
    const template=screen==='template',baseline=effectiveTemplate();
    let ids=new Set([entry.id]),split=false;
    if(template){
      const repeat=baseline.blocks.filter(block=>block.repeat_id===entry.repeat_id);
      if(repeat.length>1){
        const only=await repeatScope(entry,'Resize');
        if(only===null)return;
        if(only)split=true;
        else ids=new Set(repeat.map(block=>block.id));
      }
    }
    if(busy)return;
    const editedWeek=week,repeat=split?uuid():entry.repeat_id;
    const entries=visibleEntries().map(item=>ids.has(item.id)?{...item,end_minute:Math.max(item.start_minute+5,end),...(template?{repeat_id:repeat}:{})}:item);
    const changedDays=new Set(entries.filter(item=>ids.has(item.id)).map(dayOf));
    previewGridEdit(content,entries,changedDays,{display,dayOf,categories:me.categories,selected,template,format:me.settings.hour_format});
    await run(async()=>{
      if(template)await storeTemplate({...baseline,blocks:entries});
      else await entryMutation(getWeek(editedWeek),entries);
    });
  }

  async function storeTemplate(value,{record=true,expected=value.revision}={}){
    const id=value.id??uuid();
    const before=me.templates.find(template=>template.id===id)??{...value,id,revision:0,blocks:[],removed:true};
    const scope=value.owner_id?'mine':'team';
    let saved;
    try{saved=await write('templates/'+id,{name:value.name,scope,revision:expected,blocks:value.blocks,remove:value.removed});}
    catch(error){
      if(error.status===409&&error.current!==undefined){
        me.templates=me.templates.filter(template=>template.id!==id);
        if(error.current)me.templates.push(error.current);
        me.standard=standardId();
      }
      throw error;
    }
    me.templates=me.templates.filter(template=>template.id!==id);
    if(saved.removed){
      if(me.settings.default_template_id===id)me={...me,settings:{...me.settings,default_template_id:null}};
    }else me.templates.push(saved);
    me.standard=standardId();
    templateId=saved.removed?null:saved.id;
    if(record)remember({kind:'template',before,after:{...value,...saved,id,revision:saved.revision??0}});
    void cacheSnapshot();
    return {...value,...saved,id,revision:saved.revision??0};
  }
  function templateNameDialog(create){
    const source=effectiveTemplate();
    function baseGroup(label,templates){
      if(!templates.length)return '';
      return `<optgroup label="${label}">${templates.map(template=>{
        const unavailable=template.blocks.some(block=>{
          const category=lookup(block.category_id);
          return !category||category.archived_at;
        });
        const personal=templateScope==='team'&&template.blocks.some(block=>lookup(block.category_id)?.owner_id);
        const reason=unavailable?'unavailable category':personal?'personal category':'';
        return reason?`<option disabled>${esc(template.name)} (${reason})</option>`:option(template.id,template.name);
      }).join('')}</optgroup>`;
    }
    formDialog(dialogs,create?'Create template':'Rename template',`
      <label class="field">Name<input maxlength="60" required name="name" value="${create?'':esc(source.name)}" placeholder="e.g. Finals week"></label>
      ${create?`<label class="field">Start with<select name="base">${option('blank','Empty template')}
        ${baseGroup('Personal templates',me.templates.filter(t=>t.owner_id===me.user))}
        ${baseGroup('Team templates',me.templates.filter(t=>!t.owner_id))}</select></label>`:''}`,
      async values=>{
        const base=me.templates.find(template=>template.id===values.get('base'));
        await storeTemplate(create?{id:null,owner_id:source.owner_id,revision:0,name:values.get('name'),blocks:base?cloneBlocks(base.blocks):[]}:
          {...source,name:values.get('name')});
        clearSelection();draw();
      },{label:create?'Create':'Save'});
  }
  function cloneBlocks(blocks){
    const repeats=new Map();
    return blocks.map(block=>{
      if(!repeats.has(block.repeat_id))repeats.set(block.repeat_id,uuid());
      return {...block,id:uuid(),repeat_id:repeats.get(block.repeat_id)};
    });
  }
  function importTemplate(publish=false){
    const meTemplates=me.templates.filter(t=>t.owner_id===me.user);
    const teamTemplates=me.templates.filter(t=>!t.owner_id&&t.blocks.length);
    const target=effectiveTemplate();
    const source=publish?meTemplates.filter(t=>t.blocks.every(b=>!lookup(b.category_id)?.owner_id)):teamTemplates;
    if(!source.length)return;
    formDialog(dialogs,publish?'Replace team template':'Import into personal template',`<label class="field">${publish?'My template':'From team template'}<select name="source">
      ${source.map(t=>option(t.id,t.name,t.id===target.id?t.id:null)).join('')}</select></label>
      ${publish?'':`<label class="field">Into<select name="destination">
        ${meTemplates.map(t=>option(t.id,t.name,t.id===target.id?t.id:null)).join('')}</select></label>
      <label class="field">Mode<select name="mode">${option('replace','Replace the template activities')}${option('append','Add to the existing template')}</select></label>`}
      <p class="muted">Weeks you have already filled are kept.</p>`,async values=>{
      const from=source.find(t=>t.id===values.get('source')),into=publish?target:meTemplates.find(t=>t.id===values.get('destination'));
      const replace=publish||values.get('mode')==='replace';
      if(into?.blocks.length&&replace&&!await confirmAction(`Replace activities in ${into.name}?`,{label:'Replace',danger:true}))throw new Error('Existing activities kept.');
      const copied=cloneBlocks(from.blocks.filter(block=>!lookup(block.category_id)?.archived_at));
      await storeTemplate({...into,blocks:[...(replace?[]:into.blocks),...copied]});
      templateScope=publish?'team':'mine';clearSelection();draw();
    },{label:publish?'Replace':'Import'});
  }
  async function applyTeamDialog(){
    const template=currentTemplate();
    if(!template||template.owner_id||!me.coach)return;
    if(!template.blocks.some(block=>!lookup(block.category_id)?.archived_at)){
      inform('Add activities with active categories to this template first.',true);return;
    }
    const report=await read('team/template-preview?term='+term.id);
    if(!active())return;
    const reviewedTerm=report.term;
    const chosen=(data)=>report.people.filter(person=>data.getAll('person').includes(person.id));
    const range=(person,data)=>person.weeks.filter(row=>row.week>=Number(data.get('from'))&&row.week<=Number(data.get('through')));
    const eligible=(row,mode)=>row.submitted_at==null&&(mode!=='empty-only'||row.entry_count===0);
    formDialog(dialogs,'Apply template to team',`
      <p><strong>${esc(template.name)}</strong> · ${esc(reviewedTerm.name)}</p>
      <div class="staff-fields"><label class="field">From<select name="from">${weekOptions(reviewedTerm,1)}</select></label>
      <label class="field">Through<select name="through">${weekOptions(reviewedTerm,reviewedTerm.weeks)}</select></label></div>
      <label class="field">Apply mode<select name="mode">${option('empty-only','Only empty weeks')}
      ${option('replace-template','Replace template activities and their marks')}${option('replace-all','Replace all activities')}</select></label>
      <fieldset><legend>Team members</legend>${report.people.map(person=>`<label class="staff-check"><input type="checkbox" name="person"
        value="${esc(person.id)}" checked> ${esc(person.name)}</label>`).join('')}</fieldset>
      <p data-preview aria-live="polite"></p><p class="muted">Submitted weeks are skipped. Members review replacements and scheduling overlaps on their own timesheets.</p>`,
      async(data,form)=>{
        const mode=data.get('mode'),people=chosen(data),results=[];
        if(!people.length||Number(data.get('from'))>Number(data.get('through')))throw new Error('Choose team members and a valid week range.');
        if(!people.some(person=>range(person,data).some(row=>eligible(row,mode))))throw new Error('No eligible weeks in this selection.');
        if(mode!=='empty-only'&&!await confirmAction('Apply this replacement mode to the selected timesheets? Your own eligible weeks will update immediately if selected.',{label:'Apply to team',danger:true}))throw new Error('No changes made.');
        for(const field of form.querySelectorAll('input,select'))field.disabled=true;
        for(const person of people){
          if(!active())break;
          const weeks=range(person,data);
          let outcome='No eligible weeks';
          if(weeks.some(row=>eligible(row,mode))){
            form.querySelector('[role=status]').textContent='Applying to '+person.name+'…';
            try{
              const result=await write(`templates/${template.id}/apply`,{term_id:reviewedTerm.id,term_revision:reviewedTerm.revision,
                user_id:person.id,revision:template.revision,from:weeks[0].week,through:weeks.at(-1).week,mode,
                weeks:weeks.map(({week,revision})=>({week,revision}))},'POST');
              outcome=result.requested?'Approval requested':`Updated ${result.applied.length} weeks`;
              if(person.id===me.user){result.applied.forEach(storedRows);delete session.calendar;void cacheSnapshot();}
            }catch(error){outcome=error.message;}
          }
          results.push(`<li>${esc(person.name)} · ${esc(outcome)}</li>`);
        }
        if(active()){
          const summary=modal(dialogs,'Team template results','<ul>'+results.join('')+'</ul>');
          summary.querySelector('[data-dismiss]').onclick=()=>summary.close();showDialog(summary);
        }
      },{label:'Apply to team',mount(form){
        const update=()=>{
          const data=new FormData(form),weeks=chosen(data).flatMap(person=>range(person,data));
          const count=weeks.filter(row=>eligible(row,data.get('mode'))).length;
          form.querySelector('[data-preview]').textContent=count+' eligible member-weeks across '+chosen(data).length+' selected members.';
        };
        form.addEventListener('change',update);update();
      }});
  }
  function applyDialog(quickFill=false){
    const target=other;
    const eligible=me.templates.filter(t=>(!target||!t.owner_id)&&t.blocks.some(b=>!lookup(b.category_id)?.archived_at));
    if(!eligible.length){inform(target?'No team templates have active activities.':'Add activities to a template first.',true);return;}
    const defaultId=screen==='template'?currentTemplate()?.id:me.standard;
    const selected=eligible.find(t=>t.id===defaultId)??eligible[0];
    const from=screen==='template'?Math.min(current+1,term.weeks):week;
    const through=screen==='template'?term.weeks:week;
    const preview=(start,end,mode)=>{
      const range=target?[target]:Array.from({length:Math.abs(end-start)+1},(_,i)=>getWeek(Math.min(start,end)+i));
      const accepted=range.filter(row=>!row.submitted_at&&(mode!=='empty-only'||!row.entries.length));
      const replacing=accepted.reduce((sum,row)=>sum+row.entries.filter(e=>!e.shared&&(mode==='replace-all'||mode==='replace-template'&&e.source==='template')).length,0);
      return {range,accepted,replacing,skipped:range.filter(row=>row.submitted_at).length};
    };
    const apply=async (template,start,end,mode)=>{
      const {range,replacing,accepted}=preview(start,end,mode);
      if(!accepted.length)throw new Error('No unlocked weeks match this mode.');
      if(!target&&replacing&&!await confirmAction(`Replace ${replacing} existing ${replacing===1?'activity':'activities'}?`,{label:'Replace activities',danger:true}))throw new Error('Existing activities kept.');
      const result=await write(`templates/${template.id}/apply`,{term_id:term.id,revision:template.revision,from:start,through:end,mode,
        ...(target?{user_id:target.user_id}:{}),weeks:range.map(({week,revision})=>({week,revision}))},'POST');
      if(target){
        await refresh();
        inform(result.requested?`Request sent to ${target.name}. Their week is unchanged.`:`Applied ${template.name} to ${target.name}’s week ${target.week}.`);
        return;
      }
      result.applied.forEach(storedRows);
      const before=result.applied.map(saved=>range.find(row=>row.week===saved.week));
      if(before.length===1)remember({kind:'entries',before:before[0],after:result.applied[0]});
      else if(before.length)remember({kind:'range',before,after:result.applied});
      inform(`Updated ${result.applied.length} ${result.applied.length===1?'week':'weeks'}`);
      void cacheSnapshot();
      draw();
    };
    if(quickFill){void run(()=>apply(selected,week,week,'empty-only'));return;}
    formDialog(dialogs,'Apply schedule template',`
      <label class="field">Template<select name="template">${eligible.map(t=>option(t.id,t.name,selected.id)).join('')}</select></label>
      ${target?`<p>${esc(target.name)} · Week ${target.week}. Replacements and scheduling overlaps require their approval.</p>`:`<div class="staff-fields"><label class="field">From<select name="from">${weekOptions(term,from)}</select></label>
      <label class="field">Through<select name="through">${weekOptions(term,through)}</select></label></div>`}
      <label class="field">Apply mode<select name="mode">${option('empty-only','Only empty weeks')}
        ${option('replace-template','Replace template activities and their marks',target?.entries.length?'replace-template':null)}${option('replace-all','Replace all activities')}</select></label>
      <p data-preview class="muted" aria-live="polite"></p>`,values=>apply(eligible.find(t=>t.id===values.get('template')),
        target?.week??Number(values.get('from')),target?.week??Number(values.get('through')),values.get('mode')),{label:target?'Apply or send request':'Apply',mount(form){
          const update=()=>{
            const {accepted,replacing,skipped}=preview(target?.week??Number(form.elements.from.value),target?.week??Number(form.elements.through.value),form.elements.mode.value);
            form.querySelector('[data-preview]').textContent=(accepted.length?'Updates weeks '+accepted.map(row=>row.week).join(', ')+'.':'No weeks match.')+
              (replacing?` Replaces ${replacing} existing activities.`:'')+(skipped?` Skips ${skipped} submitted ${skipped===1?'week':'weeks'}.`:'');
          };
          form.addEventListener('change',update);update();
        }});
  }
  function searchDialog(person,studentId){
    const list=other?.entries??ownRows();
    const resultTitle=entry=>entry.title||categoryLabel(lookup(entry.category_id));
    const orders=[['schedule','Current and upcoming first'],['earliest','Earliest first'],['latest','Latest first'],
      ['name','Activity name (A–Z)'],['duration','Longest duration first']];
    const dialog=modal(dialogs,person||'Search team activities',`${person?'':`<label class="field">Activity, person, note or category
      <input type="search" data-query autofocus></label>`}<label class="field">Sort by
      <select data-sort>${orders.map(([value,label])=>option(value,label,session.activitySearchSort??'schedule')).join('')}</select></label><div data-results class="stack"></div>`);
    const query=dialog.querySelector('[data-query]'),output=dialog.querySelector('[data-results]');
    const sort=dialog.querySelector('[data-sort]');
    function results(){
      const text=person?.trim().toLowerCase()??query.value.trim().toLowerCase();
      const matches=text?list.filter(entry=>person?(studentId?entry.students?.some(student=>student.id===studentId):entry.person.trim().toLowerCase()===text):
        [entry.title,entry.note,entry.person,lookup(entry.category_id)?.name,lookup(entry.category_id)?.code,...(entry.students??[]).map(student=>student.name)].some(field=>field?.toLowerCase().includes(text))):[];
      const entries=sortActivityResults(matches,sort.value,resultTitle);
      output.innerHTML=text&&entries.length?`<p class="muted">${!person&&entries.length>60?'First 60 of ':''}${entries.length} ${entries.length===1?'match':'matches'}</p>`+
        entries.slice(0,person?entries.length:60).map(entry=>`<button type="button" data-result="${entry.id}" class="staff-result">
          <strong>${esc(resultTitle(entry))}</strong>
          <small>${localDate(entry.date)} · ${display.range(entry)}${entry.person?' · '+esc(entry.person):''} · ${levelLabel[entry.status]}</small>
          ${entry.note?`<span class="staff-note">${esc(entry.note)}</span>`:''}</button>`).join(''):
        `<p class="muted">${text?'No matches.':'Search every week in this term.'}</p>`;
    }
    sort.addEventListener('change',()=>{session.activitySearchSort=sort.value;results();});
    query?.addEventListener('input',results);
    output.onclick=event=>{
      const id=event.target.closest('[data-result]')?.dataset.result;
      const entry=list.find(e=>e.id===id);
      if(!entry)return;
      const target=rows.find(row=>row.entries.some(item=>item.id===id));
      dialog.close();
      if(screen!=='week'){go(`${calendarPath(target?.week??week)}/${id}`);return;}
      void (async()=>{
        await selectWeek(target?.week??week,weekday(entry.date));
        if(week===target?.week){selected.clear();selected.add(entry.id);focusEntry(entry);}
      })();
    };
    dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
    results();showDialog(dialog);
  }
  async function saveCategory(value){
    const saved=await write('categories',value);
    me.categories=me.categories.filter(category=>category.id!==saved.id).concat(saved).sort((a,b)=>a.position-b.position||a.code.localeCompare(b.code));
    void cacheSnapshot();draw();return saved;
  }
  async function reorderCategory(id,direction){
    const entry=lookup(id);
    const siblings=me.categories.filter(c=>!c.archived_at&&c.owner_id===entry.owner_id&&c.group_name===entry.group_name)
      .sort((a,b)=>a.position-b.position||a.code.localeCompare(b.code));
    const i=siblings.indexOf(entry),neighbor=siblings[i+direction];
    if(neighbor){
      const updated=await write('categories/order',{scope:entry.owner_id?'mine':'team',
        items:[{id:entry.id,revision:entry.revision,position:neighbor.position},{id:neighbor.id,revision:neighbor.revision,position:entry.position}]});
      me.categories=me.categories.map(c=>updated.find(value=>value.id===c.id)??c).sort((a,b)=>a.position-b.position||a.code.localeCompare(b.code));
      void cacheSnapshot();
    }
  }
  async function updateSettings(value){
    me.settings=await write('settings',value);
    me.standard=standardId();
    void cacheSnapshot();draw();
  }
  async function loadCalendar(){
    const start=weekStart(term,week),from=addDays(start,-1),to=addDays(start,6);
    try{teamSchedule=await read(`calendar?from=${from}&to=${to}&scope=team`);}
    catch(error){teamSchedule=null;inform(error.message,true);}
  }
  async function loadTeam(){
    try{team=await read('team'+(term?'?term='+term.id:''));}
    catch(error){team={error:error.message};}
  }
  async function load(){
    loading=true;
    refreshError=null;
    content.innerHTML=heading(label)+'<p role="status" class="muted">Loading '+esc(label.toLowerCase())+'…</p>';
    try{
      if(navigator.onLine===false&&staffDeviceAccount()){
        const snapshot=await staffDeviceData(staffDeviceAccount(),'snapshot');
        if(snapshot){
          me=snapshot.me;
          for(const row of snapshot.weeks)row.entries=restoreAttendance(row.entries);
          // Older snapshots predate role-aware student visibility.
          rows=me.intern===false?snapshot.weeks:snapshot.weeks.map(row=>({...row,entries:row.entries.map(entry=>({...entry,students:[]}))}));
          studentDirectory=me.intern===false?snapshot.students??[]:[];
          offline=true;
        }
      }
      if(!me){
        if(!session.profile||Date.now()>=session.profileUntil){
          session.profileUntil=Date.now()+60000;
          session.profile=read('me').catch(error=>{session.profile=null;throw error;});
        }
        me=await session.profile;
      }
      if(!active())return;
      preferredCategory=loadPref('category:'+me.user,null);
      if(screen==='template'&&!isTeam&&!me.templates.some(template=>template.owner_id===me.user)
        &&me.templates.some(template=>template.team_default))templateScope='team';
      if(isTeam&&!me.coach){
        content.innerHTML=portalHeader()+empty('Player-coach access is required to view Team.');return;
      }
      if(offline&&(screen==='team'||screen==='sheet')){
        content.innerHTML=portalHeader()+empty('Connect to view team timesheets.');return;
      }
      if(selectedTermId){
        term=me.terms.find(choice=>choice.id===selectedTermId);
        if(!term)throw new Error('This timesheet term is unavailable.');
        if(offline&&term.id!==me.term?.id){
          content.innerHTML=portalHeader()+empty('Connect to open this term’s timesheet.',linkButton('Open active timesheet','#team/sheet'));
          return;
        }
      }else term=(screen==='sheet'&&detailTerm?me.terms.find(term=>term.id===detailTerm):screen==='team'&&item?me.terms.find(t=>t.id===item):null)??me.term;
      if(screen==='sheet'&&detailTerm&&term?.id!==detailTerm)throw new Error('This timesheet term is unavailable.');
      if(screen==='sheet'&&detailWeek&&!(Number(detailWeek)>=1&&Number(detailWeek)<=term?.weeks))throw new Error('This timesheet week is unavailable.');
      editHistory=staffEditHistory(me.user,term?.id);
      ({undo,redo}=editHistory);
      for(const stack of [undo,redo]){
        const edits=stack.filter(change=>change.kind!=='lock');
        if(edits.length!==stack.length){stack.splice(0,stack.length,...edits);editHistory.save();}
      }
      if(['students','today','events','todo','coor'].includes(screen)){
        if(screen==='students')session.names=null;
        if(offline){content.innerHTML=portalHeader()+empty('Connect to open this part of the team portal.',linkButton('Open Timesheet','#team/sheet'));return;}
        if(screen==='today'&&item==='team')await showTeamDay();
        else if(screen==='coor'){
          const {renderCoord}=await import('./staff-coord.js');
          if(active())await renderCoord(content,dialogs,{item,detail,documentField:detailWeek,me,title:portalHeader,active,session,host,listen});
        }
        else if(screen==='todo'){
          const {renderTodos}=await import('./staff-todos.js');
          if(active())await renderTodos(content,dialogs,{header:portalHeader,item,active,me,signal:life.signal});
        }
        else if(screen==='students')await renderStudents(content,dialogs,{item,me,signal:life.signal,title:portalHeader,active,session});
        else{
          const {renderStaffDashboard}=await import('./staff-dashboard.js');
          if(active())await renderStaffDashboard(content,dialogs,{screen,me,signal:life.signal,title:portalHeader,active,session,zoned});
        }
        return;
      }
      current=term?currentWeek(term):1;
      const date=tab==='calendar'&&item==='date'?detail:null;
      const dateWeek=date&&term?weekOfDate(term,date):null;
      if(item==='date'&&(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!(dateWeek>=1&&dateWeek<=term?.weeks)))
        throw new Error('No active timesheet covers this date.');
      if(date&&offline&&![current,current-1].includes(dateWeek))throw new Error('Connect to open this timesheet.');
      const requested=dateWeek??Number(screen==='sheet'?detailWeek:item==='week'||['template','settings','summary'].includes(screen)?detail:item);
      const previous=screen==='week'&&!openAtNow&&!offline&&session.calendar?.term===term?.id?session.calendar:null;
      week=clamp(requested||previous?.week||current,1,term?.weeks??1);
      if(offline&&![current,current-1].includes(week))week=current;
      day=date?weekday(date):week===current?weekday(staffDay().date):0;
      if(previous?.week===week&&!detailWeek&&!date){day=previous.day;gridScroll=previous.offset;}
      const sheetView=screen==='sheet'&&session.sheetView?.route===launchSheet(detail,week)?session.sheetView:null;
      delete session.sheetView;
      if(sheetView){day=sheetView.day;gridScroll=sheetView.offset;}
      lastDay=day;
      let touched=false;
      const rememberInteraction=()=>{touched=true;};

      const queueRead=staffDeviceData(me.user,'queue').catch(()=>null);
      if(previous?.rows){
        rows=previous.rows;
        fullWeeks=true;
        draw({keepGrid:false});
        const overflow=content.querySelector('.staff-grid-overflow');
        if(overflow&&previous.week===week)overflow.scrollLeft=previous.left;
        for(const type of ['pointerdown','keydown','input','change'])
          content.addEventListener(type,rememberInteraction,{once:true,capture:true,...listen});
      }
      queue=(await queueRead)??{};
      for(const pending of Object.values(queue)){
        pending.base.entries=restoreAttendance(pending.base.entries);
        pending.entries=restoreAttendance(pending.entries);
      }
      if(!active())return;
      if(!offline){
        const jobs=[];
        if(term&&screen==='week')jobs.push(read('template-requests?term='+term.id).then(value=>{templateRequests=value;}));
        if(term){
          if(screen==='sheet'){
            if(!/^[a-f0-9-]{36}$/.test(detail??''))throw new Error('Choose a team member’s timesheet.');
            jobs.push(read(`team/${detail}/weeks/${term.id}/${week}`).then(value=>{other=value;}));
          }else{
            let loadingHistory=true;
            if(screen==='week'&&!previous?.rows){
              // A small week can paint before history. Either response can finish first.
              void read(`weeks/${term.id}/${week}`).then(visible=>{
                if(!active()||!loadingHistory)return;
                rows=[visible];
                content.inert=true;
                draw({keepGrid:false});
              }).catch(()=>{}); // The full history request also contains this week.
            }
            jobs.push(read('weeks/'+term.id).then(value=>{
              // Keep the revision an open editor was based on until its edit is resolved.
              if(touched||quick||busy||noteBase||noteSave){
                touched=true;
                const keep=new Set([week,...rows.filter(row=>!previous?.rows.includes(row)).map(row=>row.week)]);
                rows=value.filter(row=>!keep.has(row.week)).concat(rows.filter(row=>keep.has(row.week)));
              }else rows=value;
              fullWeeks=true;
            }).finally(()=>{loadingHistory=false;}));
          }
        }
        if(screen==='team')jobs.push(loadTeam());
        if(['team','settings'].includes(screen))jobs.push(read('visibility').then(value=>{vis=value;}));
        await Promise.all(jobs);
      }
      if(offline&&term){
        for(const pending of Object.values(queue)){
          if(pending.base.term_id===term.id&&[current,current-1].includes(pending.base.week))
            storedRows({...pending.base,...(pending.notes!==undefined?{notes:pending.notes}:{}),entries:pending.entries});
        }
      }
      if(active()){
        if(screen==='sheet'&&sheetEntry){
          const entry=getEntry(sheetEntry);
          if(entry){focusId=entry.id;day=dayOf(entry);}
          else status='This activity is unavailable.';
        }
        if(screen==='week'&&detailWeek&&item==='week'){
          const entry=getEntry(detailWeek);
          if(entry){focusId=entry.id;day=dayOf(entry);if(!entry.shared)selected.add(entry.id);}
        }
        content.inert=false;
        if(!touched)draw();
        const overflow=sheetView&&content.querySelector('.staff-grid-overflow');
        if(overflow)overflow.scrollLeft=sheetView.left;
        void cacheSnapshot();
        if(!offline&&Object.keys(queue).length){await syncQueue();draw();}
        await applySheetJump();
      }
    }catch(error){
      if(!active())return;
      content.inert=false;
      const denied=error.status===403||error.status===401;
      if(!denied&&screen==='week'&&fullWeeks&&gridView()){
        inform('Could not refresh the timesheet. '+error.message,true);
        return;
      }
      if(denied&&!me&&staffDeviceAccount()){
        const account=staffDeviceAccount();
        void Promise.allSettled(['snapshot','queue'].map(kind=>staffDeviceData(account,kind,null)));
      }
      content.innerHTML=heading(label)+empty(denied?'Team access is required to open this area.':error.message,
        denied?linkButton('Open Profile','#profile'):button('Try again','reload'));
    }finally{loading=false;}
  }

  async function refresh(profile){
    session.profile=profile?Promise.resolve(profile):null;
    session.profileUntil=Date.now()+60000;
    me=null;other=null;offline=false;
    await load();
  }
  async function refreshCalendarView(canApply){
    if(screen==='today')return showTeamDay(canApply);
    const get=path=>api('staff/'+path,listen);
    const profile=await get('me');
    if(!canApply())return;
    if(isTeam&&!profile.coach){
      if(me?.coach!==false||refreshError)await refresh(profile);
      return;
    }
    const pinned=selectedTermId||(screen==='sheet'?detailTerm:screen==='team'?item:null);
    const nextTerm=pinned?profile.terms.find(choice=>choice.id===pinned):profile.term;
    if(!me||!week||nextTerm?.id!==term?.id||week>nextTerm?.weeks||isTeam&&profile.coach!==me.coach){
      await refresh(profile);
      return;
    }
    const start=nextTerm&&weekStart(nextTerm,week);
    const [latestRows,sheet,report,visibility,requests,schedule]=await Promise.all([
      nextTerm&&screen!=='sheet'&&['week','summary'].includes(screen)?get('weeks/'+nextTerm.id):rows,
      start&&screen==='sheet'?get(`team/${detail}/weeks/${nextTerm.id}/${week}`):other,
      screen==='team'?get('team'+(nextTerm?'?term='+nextTerm.id:'')):team,
      ['team','settings'].includes(screen)?get('visibility'):vis,
      start&&screen==='week'?get('template-requests?term='+nextTerm.id):templateRequests,
      start&&scope==='team'?get(`calendar?from=${addDays(start,-1)}&to=${addDays(start,6)}&scope=team`):teamSchedule
    ]);
    if(!canApply())return;
    session.profile=Promise.resolve(profile);
    session.profileUntil=Date.now()+60000;
    const nextRows=latestRows.map(row=>queue[row.term_id+'/'+row.week]?getWeek(row.week):row);
    for(const row of rows)if(queue[row.term_id+'/'+row.week]&&!nextRows.some(value=>value.week===row.week))nextRows.push(row);
    const next=[profile,nextRows,sheet,report,visibility,requests,schedule];
    if(!refreshError&&!staffDataChanged([me,rows,other,team,vis,templateRequests,teamSchedule],next))return;
    refreshError=null;
    [me,rows,other,team,vis,templateRequests,teamSchedule]=next;
    term=nextTerm;
    current=term?currentWeek(term):1;
    redrawStaff(content,draw);
    void cacheSnapshot();
  }
  function selectedEntries(){return visibleEntries().filter(entry=>selected.has(entry.id));}
  function updateSelected(ids,fields){
    const entries=visibleEntries().map(entry=>ids.has(entry.id)?{...entry,...fields}:entry);
    return screen==='template'?storeTemplate({...effectiveTemplate(),blocks:entries}):entryMutation(getWeek(),entries);
  }
  async function setQuickStatus(value){
    const entry=quick,next=entry.status===value?'planned':value;
    if(await confirmStatusChange([entry],next)&&quick===entry){quick.status=next;draw();}
  }
  async function setStatuses(ids,value){
    const row=getWeek(),entries=row.entries.filter(entry=>ids.has(entry.id));
    if(!entries.length)return;
    if(entries.every(entry=>entry.status===value))value='planned';
    if(!await confirmStatusChange(entries,value))return;
    return entryMutation(row,row.entries.map(entry=>ids.has(entry.id)?{...entry,status:value}:entry));
  }
  async function prepareWeekAction(){
    if(quickDirty())await run(()=>saveQuick({returnFocus:false}));
    return !quickDirty()&&await flushNotes()&&active()&&canWeek();
  }
  async function addActivity(){
    if(!await prepareWeekAction())return;
    const category=quickCategory();
    if(!category)return;
    const date=addDays(weekStart(term,week),day),now=staffDay();
    const start=date===now.date?Math.min(1650,Math.floor(now.minute/5)*5):540;
    const draft={id:uuid(),weekday:day,date,start_minute:start,end_minute:start+30,category_id:category.id,
      revision:0,status:'planned',source:'manual',title:'',person:'',note:''};
    if(category.id===appointmentCategoryId){startAppointmentDraft(draft);draw();}
    else entryDialog(null,draft);
  }
  async function reviewWeek(){
    if(!await prepareWeekAction())return;
    const row=getWeek(),total=totals(row.entries,me.categories),clashes=overlap(weekParts(row));
    const pending=queue[term.id+'/'+row.week];
    const hold=offline?'Connect to submit this week.':pending?'Sync your device edits before submitting this week.':'';
    const dialog=modal(dialogs,'Review week',`<p><strong>${esc(weekLabel(term,week))}</strong> · Due ${deadlineFor(week)}</p>
      <div class="staff-stats">${stat(hourLabel(total.serving,me.settings.hour_format),'Serving')}
      ${stat(hourLabel(total.personal,me.settings.hour_format),'Personal')}${stat(hourLabel(total.all,me.settings.hour_format),'Total')}</div>
      <p>${clashes.excess?`${clashes.excess} overlapping minutes counted twice.`:'No overlapping activities.'}</p>
      <h3>Week notes</h3><p class="staff-note">${esc(row.notes||'No notes for this week.')}</p>
      <p>${hold||'Submitting locks this week until you reopen it.'}</p>
      <div class="staff-row">${button('Back to week','review-back')}${hold?'':button('Submit week','submit','','primary')}</div>`);
    for(const control of dialog.querySelectorAll('[data-dismiss],[data-act=review-back]'))control.onclick=()=>dialog.close();
    const submit=dialog.querySelector('[data-act=submit]');
    if(submit)submit.onclick=()=>{
      dialog.close();
      if(active()&&canWeek()&&row.week===week&&!offline&&!queue[term.id+'/'+week])void run(()=>lock(row,'submit'));
    };
    showDialog(dialog);
  }
  function addAtVisibleTime(){
    const offset=gridView()?.offset()??0;
    const start=clamp(Math.round((offset>0?240+offset/zoom:360)/5)*5,240,1675);
    openQuick(day,start,start+5);
  }
  // Actions are delegated so focus and scroll can be restored after an atomic save.
  content.addEventListener('click',event=>{
    const control=event.target.closest('button[data-act]');
    if(control?.dataset.act!=='day')lastWeekdayTap=null;
    if(!control)return;
    const {act,id,value,...data}=control.dataset;
    const row=term?getWeek():null,template=screen==='template';
    const editable=template?canTemplate():term&&canWeek();
    const n=Number(data.week);
    switch(act){
      case 'reload': void refresh();break;
      case 'set-zone': {
        if(!zonedView||busy)break;
        if(quick){inform('Finish editing the activity before changing time zones.',true);break;}
        preference={device:deviceZone,local:value==='local'};
        savePref(zoneKey,preference);
        display=timesheetClock(preference.local?deviceZone:staffZone);
        redrawZone();
        break;
      }
      case 'choose-term': if(!offline)chooseTerm();break;
      case 'step-week': void selectWeek(week+Number(data.direction));break;
      case 'jump-week': screen==='week'?void selectWeek(n):go(calendarPath(n));break;
      case 'current-week': {
        const tap=performance.now();
        if(tap-lastTodayTap<400){
          lastTodayTap=-Infinity;
          void todaySelection.then(selected=>{if(selected&&active()&&week===current)scrollToNow();});
        }else{
          lastTodayTap=tap;
          todaySelection=selectWeek(current,weekday(staffDay().date));
        }
        break;
      }
      case 'dismiss-overdue': dismissOverdue=true;draw();break;
      case 'search': searchDialog();break;
      case 'person': searchDialog(data.person,data.student);break;
      case 'zoom-in': setZoom(zoom*1.25);break;
      case 'zoom-out': setZoom(zoom/1.25);break;
      case 'zoom-reset': setZoom(defaultZoom);break;
      case 'day': {
        const next=Number(data.day);
        const time=performance.now(),selectedWeek=week;
        const doubleTap=lastWeekdayTap?.week===week&&lastWeekdayTap.day===next&&time-lastWeekdayTap.time<400;
        lastWeekdayTap=doubleTap?null:{week,day:next,time};
        if(day!==next)pickDay(next);
        if(doubleTap&&screen==='week'&&canWeek()&&!offline){
          void prepareWeekAction().then(ready=>{if(ready&&week===selectedWeek&&day===next)dayStatusDialog(next);});
        }
        break;
      }
      case 'select-mode': if(editable){const menu=control.closest('details');if(menu)menu.open=false;quick=null;selecting=!selecting;draw();}break;
      case 'quick-category':
        if(quick){
          showCategoryName(control);
          const field=document.activeElement,editing=field.matches(typingField)&&field.closest('.staff-quick');
          const previousCategory=quick.category_id;
          rememberCategory(id);quick.category_id=id;
          if(editing&&(id===previousCategory||
            id!==appointmentCategoryId&&previousCategory!==appointmentCategoryId&&
            (!quickDetails||Boolean(lookup(id)?.is_appointment)===Boolean(lookup(previousCategory)?.is_appointment)))){
            editing.style.setProperty('--activity',color(lookup(id)?.color));
            for(const chip of editing.querySelectorAll('[data-act=quick-category]'))
              chip.setAttribute('aria-pressed',String(chip.dataset.id===id));
            previewBlockLabels(quick);
            updateHistoryButtons();
            break;
          }
          const selector=editing&&field.name?`[name="${CSS.escape(field.name)}"]`:null;
          const caret=editing?[field.selectionStart,field.selectionEnd]:null;
          focusStudentSearch=id===appointmentCategoryId&&!selector;
          draw();
          if(editing){
            const editor=content.querySelector('.staff-quick');
            const next=selector?editor?.querySelector(selector):null;
            const target=next||editor?.querySelector('[data-quick-title],[data-student-query]');
            if(target){
              target.focus({preventScroll:true});
              if(caret[0]!==null&&(next||field.hasAttribute('data-quick-title')&&target.hasAttribute('data-quick-title')))
                target.setSelectionRange(...caret);
            }
          }
        }
        break;
      case 'quick-status':
        if(quick&&screen==='week'&&editable)void setQuickStatus(value);
        break;
      case 'close-editor': closeEditor();break;
      case 'quick-delete':
        if(quick&&!getEntry(quick.id)){clearSelection();draw();}
        else if(quick)void run(()=>deleteEntries([getEntry(quick.id)]));
        break;
      case 'quick-more': if(quick)toggleQuickDetails(control);break;
      case 'select-all': selectIds(visibleEntries().map(entry=>entry.id));break;
      case 'batch-category':
        if(editable){
          showCategoryName(control);
          void run(()=>updateSelected(selected,{category_id:id,...(!lookup(id)?.is_appointment?{students:[]}:{})}));
        }
        break;
      case 'rename-selected': if(editable){
        const ids=new Set(selected),entries=selectedEntries();
        const title=entries.every(entry=>entry.title===entries[0]?.title)?entries[0]?.title:'';
        formDialog(dialogs,'Rename '+ids.size+(screen==='template'?' template activities':' activities'),`<label class="field">Activity name<input name="title" maxlength="160" value="${esc(title)}"></label>`,
          async data=>{await updateSelected(ids,{title:data.get('title').trim()});draw();},{submitIcon:'check',headerSubmitLabel:'Save activity names'});
      }break;
      case 'edit-selected': entryDialog(selectedEntries()[0]);break;
      case 'edit-block': entryDialog(getEntry(id));break;
      case 'delete-selected': if(editable)void run(()=>deleteEntries(selectedEntries()));break;
      case 'set-status': if(editable)void run(()=>setStatuses(selected,value));break;
      case 'overlaps': void showNextOverlap();break;
      case 'review-week': if(editable)void reviewWeek();break;
      case 'add-activity': if(editable)void addActivity();break;
      case 'unsubmit': if(!other&&!offline)void (async()=>{
        if(await confirmAction(`Reopen week ${week} for editing? A new submission records a new submission time.`,{label:'Reopen week'}))await run(()=>lock(row,'unsubmit'));
      })();break;
      case 'undo': void replay(undo,redo,'Undo');break;
      case 'redo': void replay(redo,undo,'Redo');break;
      case 'apply': if(term&&!offline)applyDialog();break;
      case 'apply-team': if(term&&!offline)void applyTeamDialog().catch(error=>inform(error.message,true));break;
      case 'fill': if(editable&&!offline)applyDialog(true);break;
      case 'csv-mine': personalCsv(term,rows,me);break;
      case 'print-week': {
        const prefs=other?{categories:other.categories,settings:other.settings,standard:'read-only',templates:[{id:'read-only',blocks:other.standard}]}:me;
        reportDialog(dialogs,{term,week,heading:'Weekly report',render:n=>weeklyReport(term,n,other&&n===week?other:getWeek(n),prefs,other?.name,display)});
        if(other)dialogs.querySelector('select').disabled=true;
        break;
      }
      case 'print-team': if(team?.term)reportDialog(dialogs,{term,week:Math.max(1,current-1),heading:'Team report',render:n=>teamPrint(team,n)});break;
      case 'open-sheet': if(term)go(launchSheet(data.user,n||current));break;
      case 'refresh-team': void (async()=>{inform('Refreshing…');await loadTeam();inform('');draw();})();break;
      case 'calendar-mine':scope='mine';clearSelection();draw();break;
      case 'calendar-team':
      case 'refresh-calendar': if(term&&!offline)void (async()=>{
        if(!await flushNotes())return;
        if(quickDirty()&&!await confirmAction('Discard quick-name edits?',{label:'Discard edits',danger:true}))return;
        if(act==='calendar-team')control.closest('details').open=false;
        weekNotes=null;scope='team';clearSelection();await loadCalendar();draw();
      })();break;
      case 'accept-template-request':
      case 'decline-template-request': void run(async()=>{
        const accept=act==='accept-template-request';
        if(accept&&!await confirmAction('Apply this template to the requested weeks?',{label:'Accept template'}))return;
        const result=await write(`template-requests/${id}/${accept?'accept':'decline'}`,{},'POST');
        result.applied?.forEach(storedRows);
        templateRequests=templateRequests.filter(request=>request.id!==id);
        void cacheSnapshot();
      });break;
      case 'review-sync': reviewSync();break;
      case 'template-mine': case 'template-team': case 'pick-template': void (async()=>{
        if(quickDirty()&&!await confirmAction('Discard quick-name edits?',{label:'Discard edits',danger:true}))return;
        if(act!=='pick-template')templateScope=act==='template-mine'?'mine':'team';
        templateId=act==='pick-template'?id:null;clearSelection();draw();
      })();break;
      case 'new-template': if(editable)templateNameDialog(true);break;
      case 'rename-template': if(editable)templateNameDialog(false);break;
      case 'duplicate-template': if(editable)void run(async()=>{
        const t=effectiveTemplate();await storeTemplate({...t,id:null,revision:0,name:(t.name+' copy').slice(0,60),blocks:cloneBlocks(t.blocks)});clearSelection();
      });break;
      case 'delete-template': if(editable)void (async()=>{
        const t=effectiveTemplate();
        if(await confirmAction(`Delete “${t.name}”? Previously filled weeks are kept.`,{label:'Delete template',danger:true}))
          await run(async()=>{await storeTemplate({...t,removed:true});clearSelection();});
      })();break;
      case 'default-template': if(editable)void run(()=>updateSettings({...me.settings,default_template_id:effectiveTemplate().id}));break;
      case 'import': if(!offline)importTemplate();break;
      case 'publish-template': if(editable&&me.coach)importTemplate(true);break;
      case 'calendar-link': if(!other&&!offline)void calendarLinkDialog();break;
      case 'edit-settings': if(!offline)preferencesDialog(dialogs,me.settings,updateSettings);break;
      case 'new-category': if(!offline)categoryDialog(dialogs,me,null,false,saveCategory);break;
      case 'new-team-category': if(me.admin)categoryDialog(dialogs,me,null,true,saveCategory);break;
      case 'edit-category': if(!offline){const c=lookup(id);if(c)categoryDialog(dialogs,me,c,!c.owner_id,saveCategory,body=>write('categories/change',body,'POST'),refresh);}break;
      case 'order-category': if(!offline)void run(()=>reorderCategory(id,Number(data.direction)));break;
      case 'standard-setup': if(me.admin&&!offline&&needsStandardSetup(me))standardSetupDialog(dialogs,me.term,async value=>{
        await write('setup',value,'POST');await refresh();
      });break;
      case 'term-presets': if(me.coach&&!offline&&term)termPresetsDialog(dialogs,me,term,async value=>{
        await write('terms/'+term.id+'/presets',value);await refresh();
      });break;
      case 'new-term':
      case 'edit-term': {
        const selected=me.terms.find(term=>term.id===id);
        if(offline||(act==='new-term'?!me.admin:!selected))break;
        termDialog(dialogs,me,selected,async value=>{
          await write('terms',value);await refresh();
        });break;
      }
      case 'bulk-visibility': if(me.coach&&!offline&&vis?.people?.length)void (async()=>{
        const revisions=Object.fromEntries(vis.people.map(person=>[person.id,person.revision]));
        const access=value==='team'?'Everyone on the team will be able to read every timesheet.'
          :'Team members will see only their own timesheets. Player-coaches and administrators can still read every timesheet.';
        if(!await confirmAction(`${access} Replace individual visibility settings for all ${vis.people.length} current team members?`,{label:'Apply to everyone'})||!active())return;
        await run(async()=>{
          try{vis=await write('visibility',{level:value,revisions});}
          catch(error){if(error.current?.people)vis=error.current;throw error;}
        });
      })();break;
      case 'edit-visibility': if(me.coach)visibilityDialog(dialogs,vis.people.find(p=>p.id===id),vis,async (person,value)=>{
        vis=await write('visibility/'+person,value);draw();
      });break;
    }
  },listen);
  content.addEventListener('change',event=>{
    const control=event.target,{act,week:n}=control.dataset;
    switch(act){
      case 'pick-week': void selectWeek(Number(control.value));break;
      case 'pick-day': pickDay(Number(control.value));break;
      case 'team-person': personColumn=Number(control.value);draw();break;
      case 'team-filter': filter=control.checked;draw();break;
      case 'team-term': go('#team/sheet/submissions/'+control.value);break;
      case 'ring-period':
      case 'ring-personal':
        if(act==='ring-period')period=control.value;
        else personal=control.checked;
        draw();
        content.querySelector(act==='ring-period'?'[data-act=ring-period]:checked':'[data-act=ring-personal]')?.focus({preventScroll:true});
        break;
      case 'late-weeks': late=Number(control.value);draw();break;
      case 'count-week': {
        const row=getWeek(Number(n));
        if(!row.submitted_at&&!other&&!offline)void run(()=>patchWeek(row,{counted:Number(control.checked)}));
        break;
      }
    }
  },listen);
  let outsideActivity;
  document.addEventListener('pointerdown',event=>{
    outsideActivity=quick&&event.isPrimary&&event.button===0&&!event.target.closest('.staff-quick,.staff-history,dialog,.staff-block,[data-act=overlaps]')?quick.id:null;
    for(const menu of content.querySelectorAll('.staff-menu[open]')){
      if(!menu.contains(event.target))menu.open=false;
    }
  },listen);
  document.addEventListener('click',event=>{
    const outside=outsideActivity;
    outsideActivity=null;
    if(!outside||outside!==quick?.id||event.target.closest('.staff-quick,.staff-history,dialog')||!closeEditor({returnFocus:false}))return;
    event.preventDefault();
    event.stopPropagation();
  },{capture:true,...listen});
  let tappedHeading=null,headingTapTime=0;
  content.addEventListener('click',event=>{
    const heading=event.target.closest('.staff-day-heading');
    if(!heading||screen==='week'||!heading.classList.contains('today')||event.target.closest('button')){
      tappedHeading=null;
      return;
    }
    const time=performance.now();
    if(heading===tappedHeading&&time-headingTapTime<400){
      tappedHeading=null;
      nowJump();
    }else{
      tappedHeading=heading;
      headingTapTime=time;
    }
  },listen);
  function navigateEntry(dx,dy,extend){
    const entries=visibleEntries().filter(entry=>!entry.shared),first=entries.find(entry=>entry.id===cursor);
    const byTime=(a,b)=>a.start_minute-b.start_minute||a.id.localeCompare(b.id);
    let next=first;
    if(!first)next=entries.filter(entry=>dayOf(entry)===lastDay).sort(byTime)[0]??entries[0];
    else if(dy){
      const today=entries.filter(entry=>dayOf(entry)===dayOf(first)).sort(byTime);
      next=today[today.indexOf(first)+dy]??first;
    }else{
      for(let d=dayOf(first)+dx;d>=0&&d<7;d+=dx){
        const pool=entries.filter(entry=>dayOf(entry)===d).sort((a,b)=>Math.abs(a.start_minute-first.start_minute)-Math.abs(b.start_minute-first.start_minute));
        if(pool.length){next=pool[0];break;}
      }
    }
    if(next){
      if(appointmentNeedsStudent()){closeEditor();return;}
      if(quick&&quickDirty()){
        void run(saveQuick).then(()=>{if(!quick){selected.add(next.id);focusEntry(next);}});
        return;
      }
      quick=null;
      if(!extend)selected.clear();
      selected.add(next.id);focusEntry(next);
    }
  }
  document.addEventListener('keydown',event=>{
    if(!keyboardShortcutsEnabled()||content.inert||!active()||!me||event.defaultPrevented||event.isComposing||document.querySelector('dialog[open]'))return;
    const key=event.key.toLowerCase(),mod=event.metaKey||event.ctrlKey;
    if(event.target.closest?.(editControl))return;
    if(!mod&&!event.altKey&&!event.shiftKey&&(key==='['||key===']')){
      const step=content.querySelector(`[data-act="step-week"][aria-keyshortcuts="${key}"]`);
      if(step){
        event.preventDefault();
        if(!event.repeat)step.click();
      }
      return;
    }
    if(!mod&&key==='/'&&term&&!other&&!['team','students','today','events','todo','coor'].includes(screen)){event.preventDefault();searchDialog();return;}
    if(!mod&&key==='escape'){
      const menu=content.querySelector('.staff-menu[open]');
      if(menu){event.preventDefault();menu.open=false;menu.querySelector('summary').focus();return;}
    }
    if(!mod&&key==='escape'&&(selected.size||selecting||quick)){event.preventDefault();closeEditor();return;}
    const template=screen==='template';
    if((!template&&screen!=='week')||other||scope!=='mine'||!term&&!template)return;
    const editable=template?canTemplate():canWeek();
    if(!mod&&!event.altKey&&!template&&(key==='w'||key==='t'&&!selected.size)){
      event.preventDefault();
      if(key==='w')void selectWeek(current);else nowJump();
      return;
    }
    if(mod&&['z','y'].includes(key)){
      event.preventDefault();
      if(!event.repeat)(key==='y'||event.shiftKey)?void replay(redo,undo,'Redo'):void replay(undo,redo,'Undo');
      return;
    }
    if(mod&&key==='c'&&selected.size&&!String(getSelection())){
      event.preventDefault();
      clip={template,entries:selectedEntries()};inform(`Copied ${clip.entries.length} activities`);
      return;
    }
    if(mod&&key==='v'&&clip?.template===template&&editable){
      event.preventDefault();void run(async()=>{
        const min=Math.min(...clip.entries.map(dayOf)),max=Math.max(...clip.entries.map(dayOf)),offset=clamp(lastDay-min,-min,6-max);
        const copied=(template?cloneBlocks(clip.entries):clip.entries).map(entry=>template?
          {...entry,weekday:entry.weekday+offset}:{...entry,id:uuid(),revision:0,date:addDays(weekStart(term,week),dayOf(entry)+offset),status:'planned',source:'manual',event_id:null});
        if(template){
          const saved=await storeTemplate({...effectiveTemplate(),blocks:visibleEntries().concat(copied)});
          for(const item of copied)item.id=saved.blocks.find(b=>b.repeat_id===item.repeat_id&&b.weekday===item.weekday).id;
        }
        else await entryMutation(getWeek(),visibleEntries().concat(copied));
        selected.clear();copied.forEach(entry=>selected.add(entry.id));focusId=copied[0]?.id;
      });return;
    }
    if(mod)return;
    if(editable&&key==='enter'&&event.target.matches('.staff-grid-overflow')){
      event.preventDefault();addAtVisibleTime();return;
    }
    const vector={arrowup:[0,-1],k:[0,-1],arrowdown:[0,1],j:[0,1],arrowleft:[-1,0],h:[-1,0],arrowright:[1,0],l:[1,0]}[key];
    if(vector){
      event.preventDefault();
      if(event.altKey&&editable&&selected.size){
        const entry=getEntry(cursor)??selectedEntries()[0];
        void moveEntries(entry,dayOf(entry),vector[0],vector[1]*5,false,{keyboard:true});
      }else if(!event.altKey)navigateEntry(...vector,event.shiftKey);
    }else if(key==='enter'&&selected.size===1&&(event.target.closest?.('[data-block]')||event.target===document.body)){
      event.preventDefault();
      if(quick)content.querySelector('[data-quick-title],[data-quick-students] input')?.focus();
      else if(!template&&editable)blockClick(selectedEntries()[0],dayOf(selectedEntries()[0]),{});
      else entryDialog(selectedEntries()[0]);
    }else if(editable&&selected.size&&!event.altKey&&['delete','backspace','t','a','u'].includes(key)){
      if(template&&['t','a','u'].includes(key))return;
      event.preventDefault();
      if(key==='delete'||key==='backspace')void run(()=>deleteEntries(selectedEntries()));
      else if(!event.repeat){
        const value={t:'tardy',a:'absent',u:'planned'}[key];
        if(quick&&quick.status!==quickBase.status)void setQuickStatus(value);
        else void run(()=>setStatuses(selected,value));
      }
    }
  },{capture:true,...listen});
  small.addEventListener('change',()=>{if(active()&&me&&!['today','events','students','todo','coor'].includes(screen))draw();},listen);
  window.addEventListener('online',()=>{if(offline&&active())void refresh();},listen);
  function detectTravel(){
    if(!zonedView||!active()||!term||quick||busy||noteBase||noteSave||dialogs.querySelector('dialog[open]'))return;
    const next=detectedZone();
    if(next===deviceZone)return;
    deviceZone=next;
    display=timesheetClock(preference?.device===next&&preference.local?next:staffZone);
    redrawZone();
  }
  window.addEventListener('focus',detectTravel,listen);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)detectTravel();},listen);
  let displayedDate=staffDay().date;
  refreshTimer=setInterval(()=>{
    if(!active()){clearInterval(refreshTimer);return;}
    if(!term||screen!=='week')return;
    detectTravel();
    const now=staffDay();
    if(now.date!==displayedDate){
      displayedDate=now.date;current=currentWeek(term);draw();return;
    }
    const time=content.querySelector('.staff-now-label time');
    if(time){
      time.closest('.staff-calendar').style.setProperty('--now-start',now.minute-240);
      time.textContent=display.label(now.minute,now.date);
      time.setAttribute('aria-label','Current time: '+time.textContent);
      alignTimeLabels(time.closest('.staff-calendar'));
    }
  },30000);
  life.signal.addEventListener('abort',()=>{clearInterval(refreshTimer);clearTimeout(historyTimer);},{once:true});
  await load();
  if(active()&&me&&!offline&&['today','todo','events','students','coor'].includes(screen)){
    mountTeamHistory(host,{active,signal:life.signal,part,refresh:async()=>{
      const top=page?.scrollTop;
      life.abort();
      delete session.studentList;
      await renderStaff(host,part,label);
      if(page&&top!=null&&host.isConnected)page.scrollTop=top;
    }});
  }
  if(screen==='today'&&item==='team'||!['today','events','students','todo','coor'].includes(screen)){
    watchStaff(content,{active,signal:life.signal,ready:()=>!loading&&!offline&&!busy&&!syncBusy&&!quickDirty()&&!noteBase&&!noteSave},async canApply=>{
      try{await refreshCalendarView(canApply);}
      catch(error){
        if(!canApply()||![401,403,404].includes(error.status))return;
        session.profile=null;
        if(refreshError===error.message)return;
        refreshError=error.message;
        if(screen==='today'){teamDayDate=null;zoned.redraw=null;}
        content.innerHTML=heading(label)+empty(error.message,button('Try again','reload'));
      }
    });
  }
}
