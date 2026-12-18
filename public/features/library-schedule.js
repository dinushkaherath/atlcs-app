import {confirmAction,esc,icon,iconButton,keyboardShortcutsEnabled} from '../ui.js';
import {clock,dayDistance,shortDays,weekday} from '../staff-calc.js';
import {validDate} from '../coord-calc.js';
import {addTrack,agenda,applyChange,byTime,dayDate,dayEnd,dayLabel,dayList,dayName,dayStart,insertDay,joinChanges,ownSets,placeSets,printLayout,removeDay,removeTrack,scheduleChange,scheduleLimits,shiftEntries,skipDay,timeSpan,withTrack} from '../schedule-calc.js';
import {alignTimeLabels,bindGrid,grid,gridViewport,lanes,updateBlockLabels} from './staff-grid.js';
import {timesheetClock} from './timesheet-zone.js';
import {color,formDialog,localDate,option,staffTime,timeInput} from './staff-ui.js';
import {openMenu} from './library-files.js';
import {openPrintTab} from './library-print-tab.js';

const defaultZoom=1,clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
const editing='input,textarea,select,[contenteditable=true]';
const swatch=value=>`<i class="schedule-dot" style="--activity:${color(value)}"></i>`;
// Copied activities stay available after switching to another schedule.
let clip=null;

// The timesheet's calendar with any number of days. `content` is edited in place; `changed` starts the autosave.
export function mountSchedule(root,{content,editable,changed,say,dialog,host,bar,view,setView,name}){
  const life=new AbortController(),listen={signal:life.signal};
  const wide=matchMedia('(min-width:900px)'),phone=matchMedia('(max-width:700px)');
  root.innerHTML=`<div class="schedule-page" data-mode tabindex="-1"><div data-stage-view></div></div>
    ${editable?'<section class="schedule-panel" aria-label="Schedule details"></section>':''}<section class="schedule-print"></section>`;
  const page=root.querySelector('.schedule-page'),stage=page.firstElementChild,panel=root.querySelector('.schedule-panel');
  let mode=editable?view.schedule:'list',zoom=clamp(Number(view.zoom)||defaultZoom,.3,4.8);
  let selected=new Set(),cursor=null,day=0,selecting=false,showDetails=false,showMore=false,lastType=null,placed=false,escapedAt=0;
  // The one schedule on show, or null for all of them side by side. `lastTrack` is the one used last.
  let focus=null,lastTrack=null;
  let undo=[],redo=[],printing=null;
  const taps={},pointers=new Set();
  const entry=id=>content.entries[id];
  const type=id=>content.categories.find(item=>item.id===id);
  const display={...timesheetClock(),summary:item=>[timeSpan(item.whole??item),item.person].filter(Boolean).join(' · ')};
  const label=(id,item=entry(id))=>item.title||type(item.category)?.name||'Activity';
  const count=n=>n+(n===1?' activity':' activities');
  const days=()=>dayList(content);
  const tracks=()=>content.tracks?.length>1?content.tracks:[];
  const trackName=id=>tracks().find(item=>item.id===id)?.name||'Untitled';
  // Each day has one column, or one for each schedule on show.
  const columnTracks=()=>tracks().length?(focus?[focus]:tracks().map(item=>item.id)):[undefined];
  const visible=item=>!focus||!item.track||item.track===focus;
  const shownIds=test=>Object.entries(content.entries).filter(([,item])=>visible(item)&&test(item)).sort(byTime).map(([id])=>id);
  const place=column=>{const size=columnTracks().length;return {day:days()[Math.floor(column/size)],track:columnTracks()[column%size]};};
  const trackFor=()=>{
    const known=tracks().some(item=>item.id===lastTrack);
    return !tracks().length?undefined:focus??(entry(cursor)?entry(cursor).track:known?lastTrack:tracks()[0].id);
  };
  // The shared calendar reads timesheet fields.
  const block=(id,item=entry(id))=>({id,weekday:item.day,start:item.start,end:item.end,start_minute:item.start,end_minute:item.end,
    category_id:item.category,title:item.title,person:[item.who,item.where].filter(Boolean).join(' · '),note:item.note});
  // `room` is the least height an activity needs, in minutes.
  function columns(now,room=0){
    const list=days(),own=columnTracks(),parts=new Map(list.map(index=>[index,[]]));
    for(const [id,item] of Object.entries(content.entries)){
      if(!visible(item))continue;
      const whole=block(id),{track}=item;
      if(whole.end_minute<=dayEnd){parts.get(item.day).push({...whole,track});continue;}
      parts.get(item.day).push({...whole,track,end_minute:dayEnd,whole});
      parts.get(item.day+1)?.push({...whole,track,start_minute:dayStart,end_minute:item.end-1440,whole,continuation:true});
    }
    const low=part=>Math.max(part.end_minute,part.start_minute+room);
    return list.flatMap((index,i)=>own.map((track,lane)=>{
      const date=dayDate(content,index),all=parts.get(index);
      const entries=all.filter(part=>{
        if(own.length<2)return true;
        if(part.track)return part.track===track;
        // A shared activity reaches across the day when nothing else needs the space. Otherwise each schedule shows it.
        part.wide??=!all.some(other=>other!==part&&other.start_minute<low(part)&&low(other)>part.start_minute);
        return !part.wide||!lane;
      }).map(part=>part.wide?{...part,span:own.length}:part);
      return {index:i*own.length+lane,day:index,track,name:dayName(content,index)+(track&&own.length>1?' · '+trackName(track):''),date,current:Boolean(now)&&date===now.date,entries,
        className:(i&&!lane&&index>list[i-1]+1?'after-gap ':'')+(lane?'schedule-beside':'')};
    }));
  }
  function dayHeads(list){
    const size=columnTracks().length,tag=editable?'button type="button"':'div',end=editable?'button':'div';
    return list.filter((_,i)=>i%size===0).map(column=>`<${tag} ${editable?`data-act="day" data-day="${column.index}" aria-haspopup="menu" title="Day options"`:''} class="staff-day-heading ${column.current?'today':''} ${column.className}" style="grid-column:span ${size}">
      <div><strong>${esc(dayName(content,column.day))}</strong>${column.date?`<small>${localDate(column.date)}</small>`:''}</div></${end}>`).join('')+
      list.map(column=>`<${tag} ${editable?`data-track-head="${column.index}" aria-haspopup="menu" aria-label="${esc(column.name)}"`:''} class="schedule-track-head ${column.className}">${esc(trackName(column.track))}</${end}>`).join('');
  }
  const showBar=()=>tracks().length?`<div class="schedule-tabs schedule-show" role="group" aria-label="Show">${[{id:'',name:'All'},...tracks()].map(item=>
    `<button type="button" data-show="${esc(item.id)}" aria-pressed="${(focus??'')===item.id}">${esc(item.name||'Untitled')}</button>`).join('')}</div>`:'';
  const tagFor=item=>tracks().length&&!focus?` <em class="schedule-tag">${item.track?esc(trackName(item.track)):'All'}</em>`:'';
  // People on a trip read this device's clock. A schedule day still ends at 4 AM.
  function clockNow(){
    const now=new Date(),minute=now.getHours()*60+now.getMinutes(),early=minute<dayStart;
    if(early)now.setDate(now.getDate()-1);
    return {date:[now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-'),minute:minute+(early?1440:0)};
  }

  function commit(edit,key){
    const before=structuredClone(content);
    edit(content);
    const change=scheduleChange(before,content);
    if(!change)return false;
    const last=undo.at(-1);
    // One run of typing is one step.
    if(key&&last?.key===key&&Date.now()-last.time<4000)undo[undo.length-1]={...joinChanges(last,change),key,time:Date.now()};
    else undo.push({...change,key,time:Date.now()});
    if(undo.length>100)undo.shift();
    redo=[];
    changed();
    return true;
  }
  function replay(from,to,verb){
    const change=from.pop();
    if(!change)return;
    const [expected,target]=verb==='Undone'?[change.after,change.before]:[change.before,change.after];
    const ids=applyChange(content,expected,target);
    if(!ids)say('Someone has changed that since. Nothing was '+verb.toLowerCase()+'.');
    else{
      to.push({...change,key:null});
      const present=ids.filter(entry);
      selected=new Set(present);cursor=present[0]??null;
      if(cursor)day=entry(cursor).day;
      changed();
    }
    draw();reveal(cursor);
  }
  const full=extra=>{
    if(Object.keys(content.entries).length+extra<=scheduleLimits.entries)return false;
    say('A schedule holds up to '+scheduleLimits.entries+' activities.');return true;
  };

  const port=()=>gridViewport(stage,page);
  function listView(){
    return `<div class="schedule-list">${showBar()}${agenda(content).map(({day:index,label:title,entries:all},_,__,entries=all.filter(([,item])=>visible(item)))=>`<section>
      <div class="schedule-list-day"><h3>${esc(title)}</h3>${editable?iconButton('plus','Add an activity to '+title,{attributes:`data-add-day="${index}"`}):''}</div>
      ${entries.length?`<ul>${entries.map(([id,item])=>{
        const tag=editable?'button type="button"':'div';
        return `<li><${tag} class="schedule-row${selected.has(id)?' selected':''}" data-entry="${esc(id)}" ${editable?`aria-pressed="${selected.has(id)}"`:''}>
          <time>${timeSpan(item)}</time><span class="schedule-what">${swatch(type(item.category)?.color)}<span><strong>${esc(label(id))}${tagFor(item)}</strong>
          ${item.who||item.where?`<small>${esc([item.who,item.where].filter(Boolean).join(' · '))}</small>`:''}${item.note?`<small class="schedule-note">${esc(item.note)}</small>`:''}</span></span></${editable?'button':'div'}></li>`;
      }).join('')}</ul>`:'<p class="muted">Nothing planned yet.</p>'}</section>`).join('')}</div>`;
  }
  // Sizes are in points so the sheet fits one landscape page, Letter or A4. Text shrinks a little where that gives a second line.
  function printedCalendar(){
    const size=columnTracks().length,count=days().length,height=size>1?472:485;
    const {from,to,pages}=printLayout(count,columns().flatMap(item=>item.entries),size),scale=height/(to-from);
    // Very short activities need room for a line of text, so neighbors move beside them.
    const room=6.6/scale,list=columns(null,room),used=new Set(Object.values(content.entries).filter(visible).map(item=>item.category));
    const hours=Array.from({length:(to-from)/60},(_,i)=>from+i*60);
    const key=content.categories.filter(item=>used.has(item.id)).map(item=>`<span>${swatch(item.color)}${esc(item.name)}</span>`).join('');
    const part=({entry:item,lane,lanes:count})=>{
      const tall=(item.end_minute-item.start_minute)*scale-.6,size=tall>=14&&tall<20.6?(tall-1)/2.31:clamp(tall*.78,5.2,8.5),lines=Math.max(1,Math.floor((tall-1)/(size*1.15)));
      const {id}=item,{who,where,note}=entry(id),gap=lines>1?'<br>':' · ';
      return `<div style="top:${((item.start_minute-from)*scale).toFixed(1)}pt;height:${tall.toFixed(1)}pt;left:${(lane/count*100).toFixed(3)}%;width:${(100*(item.span??1)/count).toFixed(3)}%;${item.span?'z-index:1;':''}font-size:${size.toFixed(1)}pt;--activity:${color(type(item.category_id)?.color)}">
        <p style="-webkit-line-clamp:${lines}"><strong>${item.continuation?'↳ ':''}${esc(label(id))}</strong>${gap}${[timeSpan(item.whole??item),...[where,who].filter(Boolean).map(esc)].join(' · ')}${note&&lines>2?gap+esc(note):''}</p></div>`;
    };
    const blocks=entries=>lanes(entries.map(item=>({...item,whole:item.whole??item,end_minute:Math.max(item.end_minute,item.start_minute+room)}))).map(part).join('');
    return pages.map(({first,last})=>{
      const part=list.slice(first*size,last*size);
      return `<section class="schedule-sheet" style="--days:${part.length}"><header><h1>${esc(title())}</h1><div>${key}</div></header>
      <div class="schedule-sheet-days"><span></span>${part.filter((_,i)=>i%size===0).map(item=>`<strong class="${item.className}" style="grid-column:span ${size}">${esc(dayName(content,item.day))}${item.date?`<small>${localDate(item.date)}</small>`:''}</strong>`).join('')}
      ${size>1?'<span></span>'+part.map(item=>`<em class="${item.className}">${esc(trackName(item.track))}</em>`).join(''):''}</div>
      <div class="schedule-sheet-grid" style="height:${height}pt;--hour:${60*scale}pt"><div>${hours.map(minute=>`<time style="top:${(minute-from)*scale}pt">${clock(minute).replace(':00','')}</time>`).join('')}</div>
      ${part.map(item=>`<div class="${item.className}">${hours.map(minute=>`<i style="top:${(minute-from)*scale}pt"></i>`).join('')}${blocks(item.entries)}</div>`).join('')}</div></section>`;
    }).join('');
  }
  const title=()=>name()+(focus?' · '+trackName(focus):'');
  // Printing from the browser follows the view on screen.
  function preparePrint(){
    const section=root.querySelector('.schedule-print');
    section.dataset.print=printing??mode;
    section.innerHTML=section.dataset.print==='calendar'?printedCalendar():printed();
  }
  function printed(){
    return `<h1>${esc(title())}</h1>`+agenda(content).map(item=>({...item,entries:item.entries.filter(([,each])=>visible(each))})).filter(item=>item.entries.length).map(({label:title,entries})=>`<h2>${esc(title)}</h2>
      <table>${entries.map(([id,item])=>`<tr><th scope="row">${timeSpan(item)}</th><td><strong>${swatch(type(item.category)?.color)}${esc(label(id))}</strong>${tagFor(item)}${item.note?'<p>'+esc(item.note)+'</p>':''}</td>
        <td>${esc(item.where)}</td><td>${esc(item.who)}</td></tr>`).join('')}</table>`).join('');
  }
  function draw({keepPanel=false}={}){
    const list=days();
    if(!list.includes(day))day=list.findLast(each=>each<=day)??list[0];
    if(!tracks().some(item=>item.id===focus))focus=null;
    for(const id of selected)if(!entry(id)||!visible(entry(id)))selected.delete(id);
    if(!entry(cursor)||!visible(entry(cursor)))cursor=[...selected][0]??null;
    const focused=stage.contains(document.activeElement)&&document.activeElement.closest('[data-block],[data-entry]');
    const focusId=focused&&(focused.dataset.block||focused.dataset.entry),top=page.scrollTop;
    const left=stage.querySelector('.staff-grid-overflow')?.scrollLeft??0,calendar=mode==='calendar';
    page.dataset.mode=mode;
    if(calendar){
      const now=clockNow();
      const tabs=phone.matches&&list.length>1?`<div class="schedule-tabs" role="group" aria-label="Day">${list.map((i,at)=>{
        const date=dayDate(content,i);
        return `<button type="button" ${at&&i>list[at-1]+1?'class="after-gap"':''} data-day-tab="${i}" aria-pressed="${i===day}" aria-label="${esc(dayLabel(content,i))}">${date?shortDays[weekday(date)]+'<small>'+localDate(date)+'</small>':i+1}</button>`;
      }).join('')}</div>`:'';
      const all=columns(now).filter(column=>!phone.matches||column.day===day);
      stage.innerHTML=grid({columns:all,heads:columnTracks().length>1?dayHeads(all):'',categories:content.categories,selected,editable,zoom,now,format:'dec',dayNames:false,
        dayMenu:editable?'Day options':'',headerControls:showBar()+tabs,label:'Schedule calendar',display});
      for(const part of stage.querySelectorAll('.staff-block:not([data-continuation])'))part.dataset.main='';
      page.scrollTop=top;
      const overflow=stage.querySelector('.staff-grid-overflow');
      overflow.scrollLeft=left;stage.querySelector('.staff-grid-head-clip').scrollLeft=left;
      if(!placed&&page.clientHeight){
        const starts=Object.values(content.entries).filter(item=>visible(item)&&(!phone.matches||item.day===day)).map(item=>item.start);
        port().jump((Math.min(...(starts.length?starts:[450]))-30-dayStart)*zoom);placed=true;
      }
      bindGrid(stage,page,handlers);
      const tab=stage.querySelector('[data-day-tab][aria-pressed=true]');
      if(tab)tab.parentElement.scrollLeft=tab.offsetLeft-tab.parentElement.clientWidth/2+tab.clientWidth/2;
    }else{stage.innerHTML=listView();page.scrollTop=top;}
    if(focusId)focusEntry(focusId);
    if(!keepPanel)drawPanel();
    for(const [command,on] of [['calendar',calendar],['list',!calendar],['select',selecting],['details',showDetails&&!selected.size]])
      bar.querySelector(`[data-command=${command}]`)?.setAttribute('aria-pressed',String(on));
    for(const command of ['zoom-in','zoom-out']){const control=bar.querySelector(`[data-command=${command}]`);if(control)control.disabled=!calendar;}
    buttons();
    // Redrawing can remove the focused control. Keep Esc and the other keys working here.
    if(dialog.open&&document.activeElement===document.body)page.focus({preventScroll:true});
  }
  function buttons(){
    for(const [command,steps] of [['undo',undo],['redo',redo]]){const control=bar.querySelector(`[data-command=${command}]`);if(control)control.disabled=!steps.length;}
  }
  const node=id=>stage.querySelector(`[data-main][data-block="${CSS.escape(id??'')}"],[data-entry="${CSS.escape(id??'')}"]`);
  const focusEntry=id=>node(id)?.focus({preventScroll:true});
  function reveal(id){
    const target=node(id);
    if(!target)return;
    const rect=target.getBoundingClientRect(),view=port();
    const top=view?.top()??page.getBoundingClientRect().top,bottom=page.getBoundingClientRect().bottom;
    if(rect.top<top)page.scrollTop-=top-rect.top+12;
    else if(rect.bottom>bottom)page.scrollTop+=Math.min(rect.bottom-bottom+12,rect.top-top-12);
    if(view){
      const overflow=stage.querySelector('.staff-grid-overflow'),bounds=overflow.getBoundingClientRect(),times=stage.querySelector('.staff-times').offsetWidth;
      if(rect.left<bounds.left+times)overflow.scrollLeft-=bounds.left+times-rect.left+4;
      else if(rect.right>bounds.right)overflow.scrollLeft+=rect.right-bounds.right+4;
    }
  }

  function choose(ids,{extend=false,move=true}={}){
    if(!extend)selected.clear();
    for(const id of ids)if(entry(id))selected.add(id);
    cursor=ids.at(-1)??null;
    if(cursor&&entry(cursor)){day=entry(cursor).day;lastTrack=entry(cursor).track??lastTrack;}
    draw();
    if(move)focusEntry(cursor);
  }
  function clear(){
    if(!selected.size&&!selecting&&!(showDetails&&!wide.matches))return false;
    const last=cursor;
    selected.clear();cursor=null;selecting=false;showDetails=false;
    draw();focusEntry(last);
    return true;
  }
  function press(id,event){
    if(!editable||!entry(id))return;
    if(!(selecting||event.shiftKey||event.metaKey||event.ctrlKey))return choose([id]);
    if(selected.has(id)){selected.delete(id);day=entry(id).day;cursor=[...selected].at(-1)??null;draw();focusEntry(id);}
    else choose([id],{extend:true});
  }
  function add(on,start,end,track=trackFor()){
    if(full(1))return;
    const id=crypto.randomUUID(),category=type(lastType)?.id??content.categories[0].id;
    // A press without a drag starts with an hour.
    if(end-start<=5)end=Math.min(start+60,dayEnd);
    commit(()=>{content.entries[id]=withTrack({day:on,start,end,category,title:'',who:'',where:'',note:''},track);});
    selecting=false;
    choose([id]);reveal(id);
    if(matchMedia('(pointer:fine)').matches)panel.querySelector('[data-part=title]')?.focus({preventScroll:true});
  }
  // After the selected activity, or at the end of the day in view.
  function addNext(on=day,track=trackFor()){
    const current=entry(cursor)?.day===on&&entry(cursor).track===track?entry(cursor):null;
    const after=current?current.end:Math.max(540,...Object.values(content.entries).filter(item=>item.day===on&&(!track||!item.track||item.track===track)).map(item=>item.end));
    const start=clamp(Math.ceil(after/5)*5,dayStart,dayEnd-60);
    add(on,start,start+60,track);
  }
  // From one column to another. A shared activity only changes its day.
  function across(id,from,to){
    const size=columnTracks().length,by=Math.floor(to/size)-Math.floor(from/size),all=tracks().map(item=>item.id);
    const index=column=>all.indexOf(place(column).track);
    return {days:by,tracks:size>1&&entry(id).track?index(((to%size)+size)%size)-index(from%size):0};
  }
  function shift(ids,minutes,{copy=false,...by}={}){
    const moved=shiftEntries(content,ids,minutes,by);
    if(!moved){say('Activities must start within this schedule.');return;}
    if(copy&&full(ids.length))return;
    const targets=moved.map(([id,item])=>[copy?crypto.randomUUID():id,item]);
    commit(()=>{for(const [id,item] of targets)content.entries[id]=item;});
    if(copy||ids.some(id=>selected.has(id)))choose(targets.map(([id])=>id));
    else{day=targets[0][1].day;draw();}
    reveal(targets[0][0]);
  }
  function remove(ids=[...selected]){
    if(!ids.length)return;
    commit(()=>{for(const id of ids)delete content.entries[id];});
    selected.clear();cursor=null;draw();
    say('Deleted '+count(ids.length)+' · Undo is available');
    page.focus({preventScroll:true});
  }
  function copyTo(ids,targets){
    if(!targets.length||full(ids.length*targets.length))return;
    // A group keeps its spacing. Parts that would fall past the last day are left out.
    const list=days(),at=id=>list.indexOf(entry(id).day),first=Math.min(...ids.map(at));
    let copied=0;
    commit(()=>{for(const target of targets)for(const id of ids){
      const on=list[list.indexOf(target)+at(id)-first];
      if(on===undefined)continue;
      content.entries[crypto.randomUUID()]={...structuredClone(entry(id)),day:on};copied++;
    }});
    draw();say('Copied '+count(copied));
  }
  function copyToTrack(ids,track){
    ids=ids.filter(id=>entry(id)?.track&&entry(id).track!==track);
    if(!ids.length){say('Those activities are already in '+trackName(track)+'.');return;}
    if(full(ids.length))return;
    commit(()=>{for(const id of ids)content.entries[crypto.randomUUID()]=withTrack(structuredClone(entry(id)),track);});
    draw();say('Copied '+count(ids.length)+' to '+trackName(track));
  }
  function paste(){
    if(!clip||full(clip.entries.length))return;
    // Copied days are columns, so a group keeps its shape across skipped days.
    const list=days(),first=Math.min(...clip.entries.map(item=>item.day)),last=Math.max(...clip.entries.map(item=>item.day));
    if(last-first>=list.length){say('This schedule needs at least '+(last-first+1)+' days for those activities.');return;}
    const offset=clamp(list.indexOf(day),0,list.length-1-last+first)-first,ids=[],target=trackFor();
    const known=new Set(tracks().map(item=>item.id)),single=new Set(clip.entries.map(item=>item.track)).size===1;
    commit(()=>{
      for(const category of clip.categories)if(!type(category.id)&&content.categories.length<scheduleLimits.categories)content.categories.push({...category});
      for(const item of clip.entries){
        const id=crypto.randomUUID(),track=item.track&&(focus&&single||!known.has(item.track))?target:item.track;
        ids.push(id);content.entries[id]=withTrack({...item,day:list[item.day+offset]},track);
      }
    });
    choose(ids);reveal(ids[0]);
  }

  // Change the sets of days. Asks first when activities would go with them.
  async function setDays(sets,label){
    const trial=structuredClone(content);
    if(!placeSets(trial,sets)){
      say(sets.reduce((sum,set)=>sum+set.days,0)>scheduleLimits.days?'A schedule holds up to '+scheduleLimits.days+' days.':'Sets of days can’t overlap, and must fit within a year.');
      drawPanel();return;
    }
    const lost=Object.keys(content.entries).length-Object.keys(trial.entries).length;
    if(lost&&!await confirmAction(`${label} and delete ${count(lost)} on ${sets.length<ownSets(content).length?'those':'the later'} days? You can undo this.`,{label:label.split(' ')[0],danger:true})){drawPanel();return;}
    if(life.signal.aborted)return;
    commit(()=>placeSets(content,sets));
    draw();
  }
  function changeSet(from,change,label='Move'){
    return setDays(ownSets(content).map(set=>set.from===from?{...set,...change}:set),label);
  }
  function addSet(){
    const sets=ownSets(content),last=sets.at(-1),left=scheduleLimits.days-days().length,size=Math.min(last.days,left);
    if(size<1){say('A schedule holds up to '+scheduleLimits.days+' days.');return;}
    // A week later, such as the next weekend.
    const first=Math.max(last.first+7,last.first+last.days+1);
    if(!commit(()=>placeSets(content,[...sets,{first,days:size}]))){say('Sets of days must fit within a year.');return;}
    selected.clear();cursor=null;day=first;draw();
    panel.querySelector(`[data-set="${first}"] input`)?.focus({preventScroll:true});
  }
  async function deleteDay(index,verb,edit){
    const lost=Object.values(content.entries).filter(item=>item.day===index).length;
    if(lost&&!await confirmAction(`${verb} ${dayLabel(content,index)} and delete its ${count(lost)}? You can undo this.`,{label:verb+' day',danger:true})||life.signal.aborted||days().length<2)return;
    commit(()=>edit(content,index));draw();
  }
  function dayMenu(index,anchor){
    const ids=shownIds(item=>item.day===index),list=days(),others=list.filter(i=>i!==index),room=list.length<scheduleLimits.days;
    const inside=list.includes(index-1)&&list.includes(index+1);
    openMenu(anchor,dayLabel(content,index),[
      {label:'Add activity',icon:icon('plus'),run:()=>addNext(index)},
      ...(ids.length?[{label:'Select all',note:count(ids.length),icon:icon('check'),run:()=>choose(ids)}]:[]),
      ...(ids.length&&others.length?[{label:'Copy day to…',icon:icon('copy'),run:()=>formDialog(host,'Copy '+dayLabel(content,index),
        `<fieldset><legend>Copy ${count(ids.length)} to</legend><div class="stack">${others.map(i=>`<label class="staff-check"><input type="checkbox" name="day" value="${i}"> ${esc(dayLabel(content,i))}</label>`).join('')}</div></fieldset>`,
        form=>{const targets=form.getAll('day').map(Number);if(!targets.length)throw new Error('Choose at least one day.');copyTo(ids.filter(entry),targets);},{label:'Copy'})}]:[]),
      ...(room?['-',{label:'Insert day before',icon:icon('back'),run:()=>{commit(()=>insertDay(content,index));day=index&&!list.includes(index-1)?index-1:index;draw();}},
        {label:'Insert day after',icon:icon('next'),run:()=>{commit(()=>insertDay(content,index,true));day=index+1;draw();}}]:[]),
      ...(others.length?['-',...(inside?[{label:'Skip this day',note:'Other dates stay the same',icon:icon('x'),run:()=>void deleteDay(index,'Skip',skipDay)}]:[]),
        {label:'Delete day',...(inside?{note:'Later days move up'}:{}),icon:icon('trash'),danger:true,run:()=>void deleteDay(index,'Delete',removeDay)}]:[])],dialog);
  }
  function trackMenu(column,anchor){
    const {day:on,track}=place(column),ids=shownIds(item=>item.day===on&&item.track===track);
    openMenu(anchor,trackName(track)+', '+dayLabel(content,on),[
      {label:'Add activity',icon:icon('plus'),run:()=>{cursor=null;addNext(on,track);}},
      {label:'Show only '+trackName(track),icon:icon('search'),run:()=>show(track)},
      ...(ids.length?[{label:'Select this day',note:count(ids.length),icon:icon('check'),run:()=>choose(ids)},'-',
        ...tracks().filter(item=>item.id!==track).map(item=>({label:'Copy this day to '+trackName(item.id),icon:icon('copy'),run:()=>copyToTrack(ids,item.id)}))]:[])],dialog);
  }
  function show(id){focus=id||null;draw();}
  function newTrack(){
    const own=tracks(),planned=Object.keys(content.entries).length,next=own.length?own.length+1:2;
    const start=!planned?'':own.length?`<label class="field">Start with<select name="start"><option value="empty">Nothing yet</option>${own.map(item=>option(item.id,'A copy of '+trackName(item.id))).join('')}</select></label>
      <small class="muted">Activities marked “All schedules” show here too.</small>`:
      `<fieldset><legend>What’s already planned</legend><div class="stack">${[['copy','Copy it to the new schedule'],['share','Show it in both schedules'],['empty','Keep it in the first schedule only']].map(([value,text],i)=>
        `<label class="staff-check"><input type="radio" name="start" value="${value}" ${i?'':'checked'}> ${text}</label>`).join('')}</div></fieldset>`;
    formDialog(host,'Add a schedule',`${own.length?'':`<label class="field">Name for the current schedule<input name="first" maxlength="60" required value="${esc(content.tracks?.[0]?.name||'Schedule 1')}"></label>`}
      <label class="field">Name for the new schedule<input name="name" maxlength="60" required value="Schedule ${next}"></label>${start}`,form=>{
      const from=form.get('start'),text=key=>String(form.get(key)??'').trim();
      if(!text('name')||!tracks().length&&!text('first'))throw new Error('Enter a name.');
      const copy=from==='copy'?true:tracks().some(item=>item.id===from)?from:null;
      if(copy){
        const extra=Object.values(content.entries).filter(item=>copy===true||item.track===copy).length;
        if(Object.keys(content.entries).length+extra>scheduleLimits.entries)throw new Error('That copy would pass '+scheduleLimits.entries+' activities.');
      }
      commit(()=>{lastTrack=addTrack(content,{name:text('name'),first:text('first'),share:from==='share',copy});});
      focus=null;draw();
    },{label:'Add'});
  }
  async function dropTrack(id){
    const used=Object.values(content.entries).filter(item=>item.track===id).length;
    if(used&&!await confirmAction(`Remove “${trackName(id)}” and its ${count(used)}? You can undo this.`,{label:'Remove schedule',danger:true})||life.signal.aborted||!tracks().some(item=>item.id===id))return;
    commit(()=>removeTrack(content,id));draw();
  }

  const chips=current=>`<div class="schedule-types" role="group" aria-label="Type">${content.categories.map(item=>
    `<button type="button" data-type="${esc(item.id)}" style="--activity:${color(item.color)}" aria-pressed="${item.id===current}">${esc(item.name||'Untitled')}</button>`).join('')}</div>`;
  const trackField=(current,mixed)=>tracks().length?`<label class="field">Schedule<select data-part="track">${mixed?'<option value="-" selected disabled>Several</option>':''}<option value="">All schedules</option>${
    tracks().map(item=>option(item.id,trackName(item.id),mixed?null:current)).join('')}</select></label>`:'';
  const copyField=()=>copyDay()+(tracks().length&&[...selected].some(id=>entry(id).track)?`<label class="field">Copy to another schedule<select data-copy-track><option value="">Choose a schedule…</option>
    ${tracks().filter(item=>selected.size>1||item.id!==entry(cursor).track).map(item=>option(item.id,trackName(item.id))).join('')}</select></label>`:'');
  const copyDay=()=>days().length>1?`<label class="field">Copy to another day<select data-copy-to><option value="">Choose a day…</option>
    ${selected.size===1?'<option value="all">Every other day</option>':''}${days().filter(i=>selected.size>1||i!==entry(cursor).day).map(i=>option(i,dayLabel(content,i))).join('')}</select></label>`:'';
  const known=key=>[...new Set(Object.values(content.entries).map(item=>item[key]).filter(Boolean))].sort().map(value=>`<option value="${esc(value)}"></option>`).join('');
  function setFields(){
    const sets=ownSets(content),several=sets.length>1;
    return `<fieldset class="schedule-sets"><legend>Days</legend>${sets.map((set,i)=>`<div data-set="${set.first}">
      <label class="field">${content.start?'First day':i?'Starts on day':'First day'}${i&&!content.start?`<input type="number" inputmode="numeric" data-setting="first" min="2" max="${scheduleLimits.span}" value="${set.first+1}">`:
        `<input type="date" data-setting="${i?'first':'start'}" value="${dayDate(content,set.first)??''}">`}</label>
      <label class="field">Days<input type="number" inputmode="numeric" data-setting="days" min="1" max="${scheduleLimits.days}" value="${set.days}"></label>
      ${several?iconButton('x',`Remove set ${i+1}`,{attributes:'data-set-remove'}):''}</div>`).join('')}
      ${content.start?several?'<small class="muted">Changing the first date moves every set.</small>':'':'<small class="muted">Without a date, days show as Day 1, Day 2 and so on.</small>'}
      ${days().length<scheduleLimits.days?'<button type="button" class="button outline" data-do="add-set">Add another set of days</button>':''}</fieldset>`;
  }
  function drawPanel(){
    if(!panel)return;
    const only=selected.size===1?cursor:null,details=!selected.size&&(wide.matches||showDetails);
    panel.hidden=!selected.size&&!details;
    panel.dataset.entry=only??'';
    const top=panel.scrollTop;
    const head=(title,actions='')=>`<div class="schedule-panel-head"><h3>${title}</h3>${actions}</div>`;
    if(only){
      const item=entry(only);
      panel.innerHTML=head('Activity',iconButton('copy','Duplicate',{attributes:'data-do="duplicate"'})+iconButton('trash','Delete activity',{danger:true,attributes:'data-do="delete"'})+iconButton('check','Done',{attributes:'data-do="done"'}))+`
        <label class="field">Name<input data-part="title" maxlength="${scheduleLimits.title}" autocomplete="off" placeholder="${esc(type(item.category)?.name||'Activity')}" value="${esc(item.title)}"></label>
        ${chips(item.category)}${trackField(item.track)}
        <div class="schedule-times"><label class="field">Start<input type="time" data-time="start" step="300" value="${timeInput(item.start)}"></label>
        <label class="field">End<input type="time" data-time="end" step="300" value="${timeInput(item.end)}"></label></div>
        <details class="schedule-more" ${wide.matches||showMore?'open':''}><summary>More details</summary><div class="stack">
        ${days().length>1?`<label class="field">Day<select data-part="day">${days().map(i=>option(i,dayLabel(content,i),item.day)).join('')}</select></label>`:''}
        <label class="field">Where<input data-part="where" list="schedule-where" maxlength="${scheduleLimits.where}" autocomplete="off" value="${esc(item.where)}"></label>
        <label class="field">Who<input data-part="who" list="schedule-who" maxlength="${scheduleLimits.who}" autocomplete="off" placeholder="Leader, driver, group…" value="${esc(item.who)}"></label>
        <label class="field">Notes<textarea data-part="note" rows="3" maxlength="${scheduleLimits.note}">${esc(item.note)}</textarea></label>
        ${copyField()}</div></details><datalist id="schedule-where">${known('where')}</datalist><datalist id="schedule-who">${known('who')}</datalist>`;
      panel.querySelector('.schedule-more').ontoggle=event=>{if(!wide.matches)showMore=event.target.open;};
    }else if(selected.size){
      const types=new Set([...selected].map(id=>entry(id).category)),own=new Set([...selected].map(id=>entry(id).track));
      panel.innerHTML=head(selected.size+' selected',iconButton('trash','Delete selected activities',{danger:true,attributes:'data-do="delete"'})+iconButton('check','Done',{attributes:'data-do="done"'}))+
        chips(types.size===1?[...types][0]:null)+trackField([...own][0],own.size>1)+`<div class="schedule-nudge" role="group" aria-label="Move selected activities"><button type="button" class="button outline" data-nudge="-15">15 min earlier</button>
        <button type="button" class="button outline" data-nudge="15">15 min later</button></div>`+copyField();
    }else if(details){
      panel.innerHTML=head('Schedule',wide.matches?'':iconButton('check','Done',{attributes:'data-do="done"'}))+`
        ${setFields()}
        <fieldset class="schedule-tracks"><legend>Side-by-side schedules</legend>${tracks().map((item,i)=>`<div data-track="${esc(item.id)}"><input data-track-name maxlength="60" value="${esc(item.name)}" aria-label="Schedule ${i+1} name">
          ${iconButton('x','Remove '+(item.name||'schedule '+(i+1)),{attributes:'data-track-remove'})}</div>`).join('')||'<small class="muted">Plan for two or more groups at once, or compare options.</small>'}
          ${tracks().length<scheduleLimits.tracks?`<button type="button" class="button outline" data-do="add-track">${tracks().length?'Add schedule':'Add a second schedule'}</button>`:''}</fieldset>
        <fieldset class="schedule-kinds"><legend>Types and colors</legend>${content.categories.map((item,i)=>`<div data-kind="${esc(item.id)}"><input type="color" data-kind-color value="${esc(item.color)}" aria-label="Color for ${esc(item.name)}">
          <input data-kind-name maxlength="60" value="${esc(item.name)}" aria-label="Type ${i+1} name">${content.categories.length>1?iconButton('x','Remove '+item.name,{attributes:'data-kind-remove'}):''}</div>`).join('')}
          ${content.categories.length<scheduleLimits.categories?'<button type="button" class="button outline" data-do="add-kind">Add type</button>':''}</fieldset>
        <p class="muted schedule-hint">${wide.matches?'Drag on the calendar to add an activity. Drag an activity to move it, or its lower edge to change when it ends. Hold Alt or Option to copy. Shift-click selects several. Pinch or double-click to zoom.':
          'Press and hold the calendar, then drag, to add an activity. Press and hold an activity to move it. Pinch or double-tap to zoom.'}</p>`;
    }else panel.innerHTML='';
    panel.scrollTop=top;
  }
  // Show a colleague's changes without touching the field being typed in.
  function refreshPanel(){
    const field=document.activeElement;
    if(!panel?.contains(field)||!field.matches(editing)||panel.dataset.entry&&!entry(panel.dataset.entry)||panel.dataset.entry!==(selected.size===1?cursor:'')){drawPanel();return;}
    const item=entry(panel.dataset.entry);
    if(!item)return;
    for(const part of panel.querySelectorAll('[data-part],[data-time]'))if(part!==field)
      part.value=part.dataset.time?timeInput(item[part.dataset.time]):item[part.dataset.part]??'';
    for(const chip of panel.querySelectorAll('[data-type]'))chip.setAttribute('aria-pressed',String(chip.dataset.type===item.category));
  }
  function setTime(field){
    const id=cursor,item=entry(id),value=staffTime(field.value);
    if(!field.value||!Number.isFinite(value)){field.value=timeInput(item[field.dataset.time]);return;}
    const at=Math.round(value/5)*5;
    commit(()=>{
      const next=content.entries[id]={...item};
      if(field.dataset.time==='start'){next.start=Math.min(at,dayEnd-5);next.end=next.start+item.end-item.start;}
      else next.end=at<=item.start?at+1440:at;
    });
    draw({keepPanel:true});refreshPanel();field.value=timeInput(entry(id)[field.dataset.time]);reveal(id);
  }
  // `event` is 'input' while typing and 'change' once a choice is complete.
  function field(target,event){
    const {part,time,setting}=target.dataset,typing=event==='input';
    if(part==='track'){
      if(typing)return;
      const ids=[...selected],track=target.value||undefined;
      commit(()=>{for(const id of ids)content.entries[id]=withTrack(entry(id),track);});
      lastTrack=track??lastTrack;
      // Follow the activity when only its old schedule is on show.
      if(focus&&track&&track!==focus)focus=track;
      draw();reveal(cursor);panel.querySelector('[data-part=track]')?.focus({preventScroll:true});
    }else if(part){
      if((part==='day')===typing)return;
      const id=cursor;
      if(!commit(()=>{content.entries[id]={...entry(id),[part]:part==='day'?Number(target.value):target.value};},part==='day'?null:id+part))return;
      if(part==='day'){day=entry(id).day;draw({keepPanel:true});reveal(id);}
      else if(mode==='calendar'){updateBlockLabels(stage,block(id),type(entry(id).category),false,'dec',display);buttons();}
      else draw({keepPanel:true});
    }else if(time){if(!typing)setTime(target);}
    else if(setting&&!typing){
      const from=Number(target.closest('[data-set]').dataset.set),{value}=target;
      if(setting==='start'){
        if(value&&!validDate(value))return;
        commit(()=>{content.start=value||null;});draw();
      }else if(setting==='days'){
        const set=ownSets(content).find(each=>each.from===from),next=clamp(Math.round(Number(value))||set.days,1,scheduleLimits.days);
        if(next!==set.days)void changeSet(from,{days:next},`Shorten to ${next} ${next===1?'day':'days'}`);else target.value=next;
      }else{
        const first=content.start?validDate(value)?dayDistance(content.start,value):null:Math.round(Number(value))-1;
        if(first===null||!content.start&&first<1){drawPanel();return;}
        if(first!==from)void changeSet(from,{first});
      }
    }else if(target.matches('[data-copy-to]')&&!typing&&target.value){
      const ids=[...selected],own=entry(cursor).day;
      copyTo(ids,target.value==='all'?days().filter(i=>i!==own):[Number(target.value)]);
    }else if(target.matches('[data-copy-track]')&&!typing&&target.value)copyToTrack([...selected],target.value);
    else if(target.matches('[data-track-name]')&&typing){
      const id=target.parentElement.dataset.track;
      commit(()=>{content.tracks=content.tracks.map(item=>item.id===id?{...item,name:target.value}:item);},id+'name');draw({keepPanel:true});
    }else if(target.matches('[data-kind-name],[data-kind-color]')&&typing){
      const {kind}=target.parentElement.dataset,key=target.matches('[data-kind-name]')?'name':'color';
      commit(()=>{type(kind)[key]=target.value;},kind+key);draw({keepPanel:true});
    }
  }
  panel?.addEventListener('input',event=>field(event.target,'input'),listen);
  panel?.addEventListener('change',event=>field(event.target,'change'),listen);
  panel?.addEventListener('click',event=>{
    const control=event.target.closest('button');
    if(!control)return;
    const {do:action,type:kind,nudge}=control.dataset,ids=[...selected];
    if(kind){
      lastType=kind;
      commit(()=>{for(const id of ids)content.entries[id]={...entry(id),category:kind};});
      draw();panel.querySelector(`[data-type="${CSS.escape(kind)}"]`)?.focus({preventScroll:true});
    }else if(nudge){shift(ids,Number(nudge));panel.querySelector(`[data-nudge="${nudge}"]`)?.focus({preventScroll:true});}
    else if(action==='delete')remove();
    else if(action==='done')clear();
    else if(action==='duplicate'){
      const item=entry(cursor),length=item.end-item.start,id=crypto.randomUUID();
      if(full(1))return;
      // Place it right after the original when it fits that day.
      const start=item.end<dayEnd?item.end:item.start;
      commit(()=>{content.entries[id]={...structuredClone(item),start,end:start+length};});
      choose([id]);reveal(id);
    }else if(action==='add-kind'){
      const id=crypto.randomUUID();
      commit(()=>{content.categories.push({id,name:'New type',color:'#0f8188'});});
      draw();panel.querySelector(`[data-kind="${id}"] [data-kind-name]`)?.select();
    }else if(action==='add-set')addSet();
    else if(action==='add-track')newTrack();
    else if(control.matches('[data-track-remove]'))void dropTrack(control.parentElement.dataset.track);
    else if(control.matches('[data-set-remove]')){
      const sets=ownSets(content),from=Number(control.parentElement.dataset.set);
      void setDays(sets.filter(set=>set.from!==from),'Remove this set');
    }else if(control.matches('[data-kind-remove]'))void removeKind(control.parentElement.dataset.kind);
  },listen);
  panel?.addEventListener('keydown',event=>{
    if(event.key==='Enter'&&!event.isComposing&&event.target.matches('input')&&!event.target.matches('[type=color]')){
      event.preventDefault();
      if(event.target.matches('[data-part]'))clear();else event.target.blur();
    }
  },listen);
  async function removeKind(id){
    const item=type(id),used=Object.values(content.entries).filter(each=>each.category===id).length,next=content.categories.find(each=>each.id!==id);
    if(!item||!next)return;
    if(used&&!await confirmAction(`Remove “${item.name}”? ${count(used)} will become “${next.name}”.`,{label:'Remove type'})||life.signal.aborted)return;
    commit(()=>{
      for(const each of Object.values(content.entries))if(each.category===id)each.category=next.id;
      content.categories=content.categories.filter(each=>each.id!==id);
    });
    draw();
  }

  stage.addEventListener('click',event=>{
    const heading=event.target.closest('[data-act=day]'),tab=event.target.closest('[data-day-tab]'),plus=event.target.closest('[data-add-day]'),line=event.target.closest('[data-entry]');
    const track=event.target.closest('[data-track-head]'),filter=event.target.closest('[data-show]');
    if(heading)dayMenu(place(Number(heading.dataset.day)).day,heading);
    else if(track)trackMenu(Number(track.dataset.trackHead),track);
    else if(filter){const id=filter.dataset.show;show(id);stage.querySelector(`[data-show="${CSS.escape(id)}"]`)?.focus({preventScroll:true});}
    else if(tab)goToDay(Number(tab.dataset.dayTab));
    else if(plus){cursor=null;addNext(Number(plus.dataset.addDay));}
    else if(line)press(line.dataset.entry,event);
  },listen);
  function goToDay(next){
    if(next===undefined)return;
    if(!selecting){selected.clear();cursor=null;}
    day=next;draw();
  }
  function setZoom(next,y,anchor){
    const view=port(),old=zoom;
    if(!view)return;
    zoom=clamp(next,.3,4.8);setView('zoom',zoom);
    const base=view.canvas.getBoundingClientRect().top;
    y??=Math.max(base,view.top())+page.clientHeight*.25;
    const at=clamp(anchor??(y-base)/old,0,1440);
    view.calendar.style.setProperty('--ppm',zoom+'px');
    alignTimeLabels(view.calendar);
    page.scrollTop+=view.canvas.getBoundingClientRect().top+at*zoom-y;
  }
  const handlers={display,taps,editable,dayName(column){const {day:on,track}=place(column);return on===undefined?'Another day':dayName(content,on)+(track&&columnTracks().length>1?' · '+trackName(track):'');},
    place(entries,from,to,minutes,held){
      const list=days(),own=columnTracks(),moved=shiftEntries(content,entries.map(item=>item.id),minutes,across(held.id,from,to));
      return moved&&moved.map(([id,item],i)=>{
        const at=list.indexOf(item.day),column=at*own.length+(item.track?Math.max(0,own.indexOf(item.track)):id===held.id?from%own.length:0);
        return {entry:entries[i],day:column,start:item.start,next:list[at+1]===item.day+1?column+own.length:null,span:item.track?1:own.length};
      });
    },
    category:type,newActivityColor:()=>color((type(lastType)??content.categories[0]).color),
    entry:id=>entry(id)&&block(id),selecting:()=>selecting,select:ids=>choose(ids,{extend:true}),dismissSelection:clear,
    dragEntries:item=>selected.size>1&&selected.has(item.id)?[...selected].map(id=>block(id)):[item],
    add:(column,start,end)=>{const {day:on,track}=place(column);add(on,start,end,track);},
    move:(item,origin,by,minutes,copy)=>shift(selected.size>1&&selected.has(item.id)?[...selected]:[item.id],minutes,{copy,...across(item.id,origin,origin+by)}),
    resize(item,origin,end){commit(()=>{content.entries[item.id]={...entry(item.id),end};});draw();},
    click:(item,column,event)=>{lastTrack=place(column).track??lastTrack;if(item)press(item.id,event);},
    zoom:setZoom,zoomValue:()=>zoom,
    cycleZoom(y){
      const view=port(),fit=clamp((view.bottom()-view.top())/1440,.3,.6),middle=Math.max(defaultZoom,fit*1.5);
      if(zoom<=fit*1.15)setZoom(middle,y);else if(zoom<2.4)setZoom(3.2,y);else{setZoom(fit,y);port().jump(0);}
    },
    swipe(direction){
      const overflow=stage.querySelector('.staff-grid-overflow'),list=days();
      // With several schedules, a swipe may be scrolling sideways instead.
      if(phone.matches&&overflow.scrollWidth<=overflow.clientWidth+1)goToDay(list[list.indexOf(day)+direction]);
    }
  };

  function step(dx,dy,extend){
    const rows=Object.entries(content.entries).filter(([,item])=>visible(item)).sort(byTime),first=entry(cursor);
    if(!rows.length)return;
    const list=days(),own=columnTracks(),size=own.length,at=first&&list.indexOf(first.day),lane=first?.track?Math.max(0,own.indexOf(first.track)):null;
    const column=index=>{const {day:on,track}=place(index);return rows.filter(([,item])=>item.day===on&&(!item.track||!track||item.track===track));};
    let next;
    if(!first)next=rows.find(([,item])=>item.day===day)??rows[0];
    else if(mode==='list'){
      const order=agenda(content).flatMap(item=>item.entries).filter(([,item])=>visible(item));
      next=order[order.findIndex(([id])=>id===cursor)+(dy||dx)];
    }else if(dy){const same=lane===null?rows.filter(([,item])=>item.day===first.day):column(at*size+lane);next=same[same.findIndex(([id])=>id===cursor)+dy];}
    // A shared activity is in every column of its day.
    else for(let on=at*size+(lane??(dx>0?size-1:0))+dx;on>=0&&on<list.length*size&&!next;on+=dx)
      next=column(on).filter(([id])=>id!==cursor).sort(([,a],[,b])=>Math.abs(a.start-first.start)-Math.abs(b.start-first.start))[0];
    if(next){choose([next[0]],{extend});reveal(next[0]);}
  }
  dialog.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||document.querySelector('.library-menu'))return;
    const key=event.key.toLowerCase(),mod=event.metaKey||event.ctrlKey,typing=event.target.closest?.(editing);
    if(key==='escape'){
      if(dialog.querySelector('.studio-download[open]'))return;
      const inPanel=typing&&panel?.contains(event.target)&&selected.size;
      if(inPanel)focusEntry(cursor);
      if(inPanel||clear()){event.preventDefault();escapedAt=performance.now();}
      return;
    }
    if(typing||!editable)return;
    let used=true;
    if(mod&&(key==='z'||key==='y'))key==='y'||event.shiftKey?replay(redo,undo,'Redone'):replay(undo,redo,'Undone');
    else if(mod&&key==='a')choose(shownIds(item=>!phone.matches||mode==='list'||item.day===day));
    else if(mod&&(key==='c'||key==='x')&&selected.size&&!String(getSelection())){
      const list=days();
      clip={entries:[...selected].map(id=>({...structuredClone(entry(id)),day:list.indexOf(entry(id).day)}))};
      clip.categories=content.categories.filter(item=>clip.entries.some(each=>each.category===item.id)).map(item=>({...item}));
      if(key==='x')remove();else say('Copied '+count(clip.entries.length));
    }else if(mod&&key==='v'&&clip)paste();
    else if(mod)used=false;
    else{
      const letters=keyboardShortcutsEnabled()?{k:[0,-1],j:[0,1],h:[-1,0],l:[1,0]}:{};
      const vector={arrowup:[0,-1],arrowdown:[0,1],arrowleft:[-1,0],arrowright:[1,0],...letters}[key];
      const onControl=event.target.closest?.('button:not([data-block],[data-entry]),a,summary');
      if(vector&&!onControl){
        if(event.altKey&&selected.size){
          const own=columnTracks(),from=days().indexOf(entry(cursor).day)*own.length+Math.max(0,own.indexOf(entry(cursor).track));
          shift([...selected],vector[1]*5,vector[0]?across(cursor,from,from+vector[0]*(entry(cursor).track?1:own.length)):{});
        }
        else if(!event.altKey)step(...vector,event.shiftKey);
      }else if(key==='enter'&&selected.size===1&&!onControl)panel.querySelector('[data-part=title]')?.focus();
      else if(key==='enter'&&!selected.size&&event.target.matches('.staff-grid-overflow'))addNext();
      else if((key==='delete'||key==='backspace')&&selected.size&&!onControl)remove();
      else used=false;
    }
    if(used)event.preventDefault();
  },listen);
  // Browsers can still ask to close the dialog after Esc has ended an edit.
  dialog.addEventListener('cancel',event=>{
    if(performance.now()-escapedAt<100){event.preventDefault();event.stopImmediatePropagation();}
  },{capture:true,...listen});
  root.addEventListener('pointerdown',event=>pointers.add(event.pointerId),listen);
  for(const name of ['pointerup','pointercancel'])window.addEventListener(name,event=>pointers.delete(event.pointerId),{capture:true,...listen});
  for(const query of [wide,phone])query.addEventListener('change',()=>draw(),listen);
  window.addEventListener('beforeprint',preparePrint,listen);
  window.addEventListener('afterprint',()=>{printing=null;},listen);
  const ticking=setInterval(()=>{
    const time=stage.querySelector('.staff-now-label time');
    if(!time)return;
    const now=clockNow(),calendar=time.closest('.staff-calendar');
    calendar.style.setProperty('--now-start',now.minute-dayStart);
    time.textContent=clock(now.minute);alignTimeLabels(calendar);
  },30000);
  life.signal.addEventListener('abort',()=>clearInterval(ticking),{once:true});

  const nowhere={left:-1e6,right:-1e6,top:-1e6,bottom:-1e6,width:0,height:0};
  draw();
  return {
    update(next){content=next;draw({keepPanel:true});refreshPanel();},
    busy:()=>pointers.size>0||Boolean(stage.querySelector('.staff-grid.dragging')),
    // The dialog can only measure its scroll area once it is open.
    opened(){if(!placed)draw();},
    destroy(){life.abort();},
    command(command){
      switch(command){
        case 'undo':replay(undo,redo,'Undone');break;
        case 'redo':replay(redo,undo,'Redone');break;
        case 'calendar':case 'list':
          if(mode===command)break;
          mode=command;if(editable)setView('schedule',mode);
          placed=false;page.scrollTop=0;draw();reveal(cursor);break;
        // A clean tab prints reliably, and the tab must open during the click.
        case 'print-calendar':case 'print-list':{
          printing=command.slice(6);preparePrint();
          let tab;
          try{tab=openPrintTab(name());}catch(error){printing=null;say(error.message);break;}
          const section=root.querySelector('.schedule-print');
          import('./library-export.js').then(({printSchedule})=>printSchedule(tab,name(),section)).catch(error=>{tab.close();say(error.message);}).finally(()=>{printing=null;});
          break;
        }
        case 'add-activity':addNext();break;
        case 'select':selecting=!selecting;if(!selecting)selected.clear();draw();if(selecting)say('Tap activities to select them.');break;
        case 'details':{const open=!showDetails||selected.size>0;selected.clear();cursor=null;selecting=false;showDetails=open;draw();if(open)panel.querySelector('input')?.focus({preventScroll:true});break;}
        case 'zoom-in':setZoom(zoom*1.3);break;
        case 'zoom-out':setZoom(zoom/1.3);break;
        default:return false;
      }
      return true;
    },
    presence:{
      // One number holds the day and the schedule: 0 for all of them, then 1, 2 and so on.
      selection(){const item=selected.size?entry(cursor):null;return {field:item?'block':'',index:item?item.day*16+tracks().findIndex(each=>each.id===item.track)+1:0,start:item?.start??0,end:item?.end??0};},
      measure(peer){
        const own=columnTracks(),track=tracks()[peer.index%16-1]?.id,at=days().indexOf(Math.floor(peer.index/16)),lane=track?own.indexOf(track):0;
        const find=on=>stage.querySelector(`[data-grid-column="${at*own.length+on}"]`),column=at<0||lane<0?null:find(lane),view=port();
        if(!column||!view)return {caret:nowhere,boxes:[]};
        const first=column.getBoundingClientRect(),end=(track?column:find(own.length-1)??column).getBoundingClientRect();
        const rect={left:first.left,right:end.right,top:first.top,height:first.height},clipped=stage.querySelector('.staff-grid-overflow').getBoundingClientRect();
        const scale=rect.height/1440,left=Math.max(rect.left,clipped.left+stage.querySelector('.staff-times').offsetWidth),right=Math.min(rect.right,clipped.right);
        const top=Math.max(rect.top+(peer.start-dayStart)*scale,view.top()),bottom=Math.min(rect.top+(Math.min(peer.end,dayEnd)-dayStart)*scale,page.getBoundingClientRect().bottom);
        if(right<=left||bottom<=top)return {caret:nowhere,boxes:[]};
        const box={left,top,right,bottom,width:right-left,height:bottom-top};
        return {caret:{...box,width:2},boxes:[box]};
      },
      reveal(peer){
        if(mode!=='calendar')return;
        const on=Math.floor(peer.index/16);
        if(phone.matches&&day!==on&&!selected.size&&days().includes(on)){day=on;draw();}
        const view=port(),top=(peer.start-dayStart)*zoom,seen=view.offset();
        if(top<seen||top>seen+page.clientHeight*.7)view.jump(top-page.clientHeight*.25);
      }
    }
  };
}
