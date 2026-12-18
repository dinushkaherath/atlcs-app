import {timesheetClock} from './timesheet-zone.js';
import {esc} from '../ui.js';
import {duration,shortDays,weekday,staffDayParts,staffDragOffset} from '../staff-calc.js';
import {color,hourLabel,localDate} from './staff-ui.js';

export const snap=(value,round=Math.round)=>round(value/5)*5;
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
const defaultClock=timesheetClock();
const pinchSensitivity=1.75;
const minute=(y,column)=>{
  const bounds=column.getBoundingClientRect();
  return 240+1440*(y-bounds.top)/bounds.height;
};
const titleCase=value=>value[0].toUpperCase()+value.slice(1);
const marks={planned:'',done:'✓ ',tardy:'T ',absent:'A '};
export function lanes(entries){
  const sequence=[...entries].sort((a,b)=>a.start_minute-b.start_minute||b.end_minute-a.end_minute);
  const results=[];
  let cluster=[],ends=[],end=-1;
  function flush(){
    for(const item of cluster)results.push({...item,lanes:ends.length});
    cluster=[];ends=[];
  }
  for(const entry of sequence){
    if(entry.start_minute>=end)flush();
    const free=ends.findIndex(last=>last<=entry.start_minute),lane=free<0?ends.length:free;
    ends[lane]=entry.end_minute;
    end=Math.max(end,entry.end_minute);
    cluster.push({entry,lane});
  }
  flush();
  return results;
}
export function blockName(entry,category){
  return entry.title||entry.students?.map(student=>student.name).join(', ')||category?.name||entry.name||'Busy';
}
function blockLabels(entry,category,template,format,display){
  const name=blockName(entry,category);
  const status=entry.status??'planned',statusLabel=template||!entry.status?'':` · ${titleCase(status)}`;
  const people=entry.students?.map(student=>student.name).join(', ')||entry.person||'';
  const secondary=people===name?'':people;
  const categoryDetail=category?.name&&category.name!==name?' · '+category.name:'';
  const details=`${entry.continuation?'Continued · ':''}${name}${categoryDetail}${secondary?' · '+secondary:''} · ${display.range(entry.whole??entry)}${statusLabel}${entry.note?'\n'+entry.note:''}`;
  const summary=display.summary?.(entry)??`${category?.code??entry.code??''} · ${display.label(entry.start_minute,entry.date,true)} · ${hourLabel(duration(entry),format)}${secondary?' · '+secondary:''}`;
  return {name:(entry.continuation?'↳ ':'')+name,details,summary};
}
export function updateBlockLabels(root,entry,category,template,format,display=defaultClock){
  const parts=staffDayParts([entry]);
  for(const block of root.querySelectorAll(`.staff-block[data-block="${CSS.escape(entry.id)}"]`)){
    const part=parts[Number(block.hasAttribute('data-continuation'))];
    if(!part)continue;
    const {name,details,summary}=blockLabels(part,category,template,format,display);
    block.style.setProperty('--activity',color(category?.color??part.color));
    block.setAttribute('aria-label',details);
    block.title=details;
    block.querySelector('.staff-block-name').textContent=name;
    block.querySelector('small').textContent=summary;
  }
}
function entryBlock(item,column,category,selected,editable,template,format,display){
  const {entry,lane,lanes:count}=item;
  const {name,details,summary}=blockLabels(entry,category,template,format,display);
  const status=entry.status??'planned';
  editable=editable&&!entry.shared;
  return `<button type="button" class="staff-block ${status} ${count>1?'overlap':''} ${selected?'selected':''}" data-block="${esc(entry.id)}" data-column="${column}" ${entry.continuation?'data-continuation':''} ${entry.span?'data-span':''}
    ${editable?`aria-pressed="${selected}"`:''} aria-label="${esc(details)}" title="${esc(details)}"
    style="--start:${entry.start_minute-240};--length:${entry.end_minute-entry.start_minute};--lane:${lane};--lanes:${count/(entry.span??1)};--activity:${color(category?.color??entry.color)}">
    <strong>${marks[status]?`<span class="staff-mark" aria-hidden="true">${marks[status]}</span>`:''}<span class="staff-block-name">${esc(name)}</span>${entry.note?' · ✎':''}</strong>
    <small>${esc(summary)}</small>
    ${editable&&(!entry.whole||entry.continuation)?'<span class="staff-resize" title="Drag to resize" aria-hidden="true"></span>':''}</button>`;
}
function columnBlocks(entries,index,categories,selected,editable,template,format,display){
  return lanes(entries).map(item=>entryBlock(item,index,categories.get(item.entry.category_id),selected.has(item.entry.id),editable,template,format,display)).join('');
}

export function previewGridEdit(root,entries,changedDays,{dayOf,categories,selected,template,format,display=defaultClock}){
  const cats=new Map(categories.map(category=>[category.id,category]));
  for(const column of root.querySelectorAll('.staff-column')){
    const index=Number(column.dataset.gridColumn);
    if(!changedDays.has(index)&&!changedDays.has((index+6)%7))continue;
    const blocks=columnBlocks(staffDayParts(entries).filter(entry=>dayOf(entry)===index),index,cats,selected,true,template,format,display);
    for(const old of column.querySelectorAll('[data-block]'))old.remove();
    column.insertAdjacentHTML('beforeend',blocks);
  }
}

export function grid({columns,categories,selected,editable,template,zoom,day,phone,now,format,dayNames=true,headerControls='',dayStatusAction=false,dayMenu='',heads='',label,display=defaultClock}){
  const visible=phone?[columns[day]??columns[0]].filter(Boolean):columns;
  if(!visible.length)return '<p class="empty">There are no team schedules to show.</p>';
  const cats=new Map(categories.map(category=>[category.id,category]));
  const showNow=now&&visible.some(column=>column.date===now.date);
  const heading=column=>{
    const total=column.entries.reduce((sum,entry)=>sum+(entry.day_status||entry.status==='absent'?0:duration(entry)),0);
    const tag=dayStatusAction||dayMenu?'button':'div';
    const popup=dayMenu?`aria-haspopup="menu" title="${esc(dayMenu)}"`:'aria-haspopup="dialog" title="Double-tap to mark Off or Sick"';
    return `<${tag} ${tag==='button'?`type="button" data-act="day" data-day="${column.index}" ${popup}`:''} class="staff-day-heading ${column.current?'today':''} ${column.className??''}" data-heading="${column.index}"><div><strong>${esc(column.name)}${phone&&column.mark?' · '+esc(column.mark):''}</strong>
      ${column.date?`<small>${localDate(column.date)}${column.showHours?' · '+hourLabel(total,format):''}</small>`:column.showHours?`<small>${hourLabel(total,format)}</small>`:''}</div>
      ${!phone&&column.mark?`<strong class="staff-day-status">${esc(column.mark)}</strong>`:''}</${tag}>`;
  };
  const pinnedDays=phone&&dayNames&&!template;
  const dayButtons=phone&&dayNames?`<div class="staff-days" role="group" aria-label="Day">${columns.map(column=>{
    const total=column.entries.reduce((sum,entry)=>sum+(entry.day_status||entry.status==='absent'?0:duration(entry)),0);
    const label=pinnedDays?'LMTWRFS'[column.index]:shortDays[column.index];
    const date=column.date?localDate(column.date):'';
    const displayDate=pinnedDays?date.replace(/\b0/g,''):date;
    const hours=total?hourLabel(pinnedDays&&format!=='hm'?Math.round(total*10)/10:total,format):'–';
    return `<button type="button" aria-label="${esc(column.name)} ${date} ${hours} ${esc(column.mark||'')}" ${dayStatusAction?'aria-haspopup="dialog" title="Double-tap to mark Off or Sick"':''} data-act="day" data-day="${column.index}" aria-pressed="${column.index===day}" ${column.current?'aria-current="date"':''}>
      ${label}<small>${displayDate}</small><small>${column.mark||hours}</small></button>`;
  }).join('')}</div>`:'';
  return `<div class="staff-calendar ${dayNames?'':'staff-team-grid'}" style="--cols:${visible.length};--ppm:${zoom}px${showNow?`;--now-start:${now.minute-240}`:''}">`
  +`${pinnedDays?headerControls:''}<div class="staff-grid-head${pinnedDays?' staff-week-days-head':''}">${pinnedDays?'':headerControls}${dayButtons}
  <div class="staff-grid-head-clip"><div class="staff-grid-track"><div class="staff-time-head"></div>${heads||visible.map(heading).join('')}</div></div></div>
  <div class="staff-grid-overflow" tabindex="0" aria-label="${label??(template?'Template grid':'Timesheet grid')}">
   <div class="staff-grid staff-grid-track ${editable?'editable':''}">
   <div class="staff-times">${Array.from({length:25},(_,i)=>`<span style="--start:${i*60}" ${i===24?'class="staff-end-time"':''}>${display.label(240+i*60,visible[0].date).replace(':00','')}</span>`).join('')}
     ${showNow?`<span class="staff-now-label"><time title="Current time" aria-label="Current time: ${display.label(now.minute,now.date)}">${display.label(now.minute,now.date)}</time></span>`:''}</div>
   ${visible.map(column=>`<div class="staff-column ${column.className??''}" data-grid-column="${column.index}" data-date="${esc(column.date??'')}" aria-label="${esc(column.name)}">
     ${now&&column.date===now.date?`<span class="staff-now" aria-hidden="true"></span>`:''}
     ${columnBlocks(column.entries,column.index,cats,selected,editable,template,format,display)}
   </div>`).join('')}</div></div></div>`;
}

export function alignTimeLabels(calendar){
  const current=calendar.querySelector('.staff-now-label');
  if(!current)return;
  const bounds=current.getBoundingClientRect();
  for(const tick of current.parentElement.querySelectorAll('span:not(.staff-now-label)')){
    const r=tick.getBoundingClientRect();
    tick.style.visibility=r.top<bounds.bottom+1&&r.bottom>bounds.top-1?'hidden':'';
  }
}

export function gridViewport(root,page){
  const calendar=root.querySelector('.staff-calendar');
  if(!calendar)return null;
  const head=calendar.querySelector('.staff-grid-head'),canvas=calendar.querySelector('.staff-grid');
  const dock=root.querySelector('.staff-dock');
  const top=()=>page.getBoundingClientRect().top+head.offsetHeight;
  const bottom=()=>Math.min(page.getBoundingClientRect().bottom,dock?.getBoundingClientRect().top??Infinity);
  const offset=()=>top()-canvas.getBoundingClientRect().top;
  const jump=value=>{page.scrollTop+=value-offset();};
  return {calendar,canvas,top,bottom,offset,jump};
}

export function bindGrid(root,page,handlers){
  const viewport=gridViewport(root,page);
  if(!viewport)return;
  const {calendar,canvas,top,bottom}=viewport;
  const display=handlers.display??defaultClock;
  // A timesheet or template covers one week. A schedule sets its own columns with `place`.
  const {dayName=day=>shortDays[day%7]}=handlers;
  alignTimeLabels(calendar);
  const overflow=calendar.querySelector('.staff-grid-overflow');
  const headings=calendar.querySelector('.staff-grid-head-clip');
  overflow.addEventListener('scroll',()=>{headings.scrollLeft=overflow.scrollLeft;},{passive:true});
  let gesture=null,hover=null,pressTimer,panTimer,pinch,trackpadPinch;
  // A block can reach across the columns beside its own.
  function locate(x,y){
    const hit=document.elementFromPoint(x,y)?.closest('[data-grid-column]');
    return hit&&([...hit.parentElement.children].find(column=>{
      const bounds=column.getBoundingClientRect();
      return column.dataset.gridColumn&&x>=bounds.left&&x<bounds.right;
    })??hit);
  }
  // Where each dragged entry would land, or null if one would leave the calendar.
  const place=handlers.place??((entries,from,to,minutes)=>{
    const shift=staffDragOffset(entries,to-from,minutes);
    return shift===null?null:entries.map(entry=>{
      const at=(entry.weekday??weekday(entry.date))*1440+entry.start_minute-240+shift,day=Math.floor(at/1440);
      return {entry,day,start:240+at%1440,next:day===6&&entry.weekday!=null?0:day+1};
    });
  });
  const preview=document.createElement('div');
  preview.className='staff-grid-preview';
  const touchTime=document.createElement('span');
  touchTime.className='staff-touch-time';
  touchTime.setAttribute('aria-hidden','true');
  const timeLabel=document.createElement('span');
  touchTime.append(timeLabel);
  let touchColumn,touchY;
  function updateTouchTime(){
    if(!touchColumn?.isConnected){hideTouchTime();return;}
    const bounds=touchColumn.getBoundingClientRect();
    const value=240+1440*(touchY-bounds.top)/bounds.height;
    const time=gesture?.kind==='resize'?clamp(snap(value),gesture.continued?240:gesture.entry.start_minute+5,gesture.continued?gesture.entry.start_minute:1680):clamp(snap(value,Math.floor),240,1675);
    const y=bounds.top+(time-240)*bounds.height/1440;
    const track=overflow.getBoundingClientRect();
    timeLabel.textContent=display.label(time,touchColumn.dataset.date);
    Object.assign(touchTime.style,{left:track.left+'px',top:y+'px'});
    touchTime.hidden=y<top()||y>page.getBoundingClientRect().bottom;
  }
  function showTouchTime(point,column){
    touchColumn=column;touchY=point.clientY;
    if(!touchTime.isConnected){
      root.append(touchTime);
      page.addEventListener('scroll',updateTouchTime,{passive:true});
    }
    updateTouchTime();
  }
  function hideTouchTime(){
    page.removeEventListener('scroll',updateTouchTime);
    touchColumn=null;
    touchTime.remove();
  }

  function mark(block,selected){
    if(block.classList.contains('selected')===selected)return;
    block.classList.toggle('selected',selected);
    block.setAttribute('aria-pressed',String(selected));
  }
  const moveSummary=document.createElement('div');
  moveSummary.className='staff-drag-summary';
  function clearMove(g){
    for(const node of g.moveNodes??[])node.remove();
    g.moveNodes=[];
    moveSummary.remove();
    moveSummary.replaceChildren();
  }
  function drawMove(g,places,offset,copy){
    if(g.drawnOffset===offset&&g.drawnCopy===copy)return;
    clearMove(g);
    g.drawnOffset=offset;g.drawnCopy=copy;
    const parts=[];
    for(const {entry,day,start,next,span:wide} of places){
      const end=start+entry.end_minute-entry.start_minute;
      const category=handlers.category(entry.category_id);
      const name=blockName(entry,category),activity=color(category?.color??entry.color);
      parts.push({id:entry.id,day,wide,name,activity,start_minute:start,end_minute:Math.min(end,1680)});
      if(end>1680&&next!==null)parts.push({id:entry.id,day:next,wide,name,activity,start_minute:240,end_minute:end-1440,continued:true});
    }
    for(const day of new Set(parts.map(part=>part.day))){
      const target=canvas.querySelector(`[data-grid-column="${day}"]`);
      for(const {entry:part,lane,lanes:count} of lanes(parts.filter(part=>part.day===day))){
        const range=display.label(part.start_minute,target?.dataset.date)+' – '+display.label(part.end_minute,target?.dataset.date);
        if(!target||part.continued){
          const line=document.createElement('div');
          line.textContent=dayName(day)+' · '+part.name+' · '+range;
          moveSummary.append(line);
        }
        if(!target)continue;
        const node=document.createElement('div');
        node.className='staff-grid-preview';
        node.dataset.previewBlock=part.id;
        node.style.setProperty('--activity',part.activity);
        Object.assign(node.style,{left:g.entries.length===1?g.blockLeft:`calc(${100*lane/count}% + 1px)`,
          width:g.entries.length===1?g.blockWidth:`calc(${100/count*(count===1?part.wide??1:1)}% - 2px)`,
          top:(part.start_minute-240)/14.4+'%',height:(part.end_minute-part.start_minute)/14.4+'%'});
        node.textContent=(part.continued?'↳ ':'')+part.name+' · '+(copy?'Copy':'Move')+' · '+range;
        target.append(node);
        g.moveNodes.push(node);
      }
    }
    if(moveSummary.childElementCount)calendar.querySelector('.staff-grid-head').append(moveSummary);
  }
  function clear(){
    if(gesture?.blocks)for(const {block,selected} of gesture.blocks)mark(block,selected);
    clearTimeout(pressTimer);
    clearInterval(panTimer);panTimer=null;
    preview.remove();
    if(gesture?.kind==='move')clearMove(gesture);
    if(gesture?.kind==='resize'){
      gesture.block.style.removeProperty('--resize-length');
      delete gesture.block.dataset.resizeLabel;
    }
    gesture=null;
    canvas.classList.remove('dragging','creating');
  }
  function draw(event){
    const g=gesture;
    if(!g)return;
    const current=locate(event.clientX,event.clientY)??g.column;
    const at=clamp(snap(minute(event.clientY,g.column),Math.floor),240,1675);
    const snappedEnd=snap(minute(event.clientY,g.column));
    const end=g.continued?1440+clamp(snappedEnd,240,g.entry.start_minute):
      clamp(snappedEnd,(g.entry?.start_minute??240)+5,1680);
    const day=Number(current.dataset.gridColumn),origin=Number(g.column.dataset.gridColumn);
    const offset=(g.kind==='move'?snap(minute(event.clientY,g.column),Math.floor):at)-g.at;
    if(g.touch&&touchTime.isConnected)showTouchTime(event,g.column);
    g.last=event;
    g.value={day,origin,at,end,offset,copy:event.altKey};
    if(g.kind==='resize'){
      const minutes=end-g.entry.start_minute;
      const hours=Math.floor(minutes/60),remainder=minutes%60;
      const length=[hours&&hours+' hr',remainder&&remainder+' min'].filter(Boolean).join(' ');
      g.block.style.setProperty('--resize-length',g.continued?end-1680:minutes);
      g.block.dataset.resizeLabel=`${display.label(g.entry.start_minute,g.entry.date)} – ${display.label(end,g.entry.date)} · ${length}`;
      return;
    }
    if(g.kind==='box'){
      const rect=canvas.getBoundingClientRect();
      const originX=g.canvasX+rect.left,originY=g.canvasY+rect.top;
      const x=Math.min(originX,event.clientX),y=Math.min(originY,event.clientY);
      canvas.append(preview);
      preview.classList.add('marquee');
      g.blocks??=[...canvas.querySelectorAll('[data-block]')].map(block=>({block,selected:block.classList.contains('selected')}));
      const right=Math.max(originX,event.clientX),bottom=Math.max(originY,event.clientY);
      g.selection=[];
      for(const {block,selected} of g.blocks){
        const r=block.getBoundingClientRect();
        const inside=r.top<bottom&&r.bottom>y&&r.left<right&&r.right>x;
        mark(block,selected||inside);
        if(inside)g.selection.push(block.dataset.block);
      }
      preview.textContent='';
      Object.assign(preview.style,{left:x-rect.left+'px',top:y-rect.top+'px',width:Math.abs(event.clientX-originX)+'px',
        height:Math.abs(event.clientY-originY)+'px'});
      return;
    }
    const move=g.kind==='move';
    const places=move?place(g.entries,origin,day,offset,g.entry):null;
    if(places){
      preview.remove();
      drawMove(g,places,(day-origin)*1440+offset,event.altKey);
      return;
    }
    if(move){
      clearMove(g);
      g.drawnOffset=null;
    }
    (move?current:g.column).append(preview);
    const start=move?clamp(g.entry.start_minute+offset,240,1675):Math.min(g.at,at);
    const finish=move?Math.min(1680,start+g.entry.end_minute-g.entry.start_minute):Math.max(g.at,at)+5;
    preview.classList.remove('marquee');
    Object.assign(preview.style,{left:g.blockLeft,width:g.blockWidth,top:(start-240)/14.4+'%',height:(finish-start)/14.4+'%'});
    preview.textContent=move?(handlers.place?'Outside this schedule':'Outside this week'):display.label(start,g.column.dataset.date)+' – '+display.label(finish,g.column.dataset.date);
  }
  function begin(event,touch=false,secondTap=false){
    if(!handlers.editable||event.button>0||gesture)return;
    const column=event.target.closest('[data-grid-column]');
    if(!column)return;
    const block=event.target.closest('[data-block]');
    if(!secondTap&&block&&(event.shiftKey||event.ctrlKey||event.metaKey||handlers.selecting()&&!block.classList.contains('selected'))&&!event.target.closest('.staff-resize'))return;
    const entry=block?handlers.entry(block.dataset.block):null;
    if(entry?.shared)return;
    const kind=secondTap?'box':entry?(event.target.closest('.staff-resize')?'resize':'move'):(event.shiftKey||handlers.selecting()?'box':'add');
    if(kind==='box')preview.style.removeProperty('--activity');
    else preview.style.setProperty('--activity',block?block.style.getPropertyValue('--activity'):handlers.newActivityColor());
    const rect=canvas.getBoundingClientRect();
    const blockRect=block?.getBoundingClientRect();
    gesture={column,block,entry,kind,continued:block?.hasAttribute('data-continuation'),entries:kind==='move'?handlers.dragEntries(entry):[],mouse:event.pointerType==='mouse',
      blockLeft:blockRect?(blockRect.left-column.getBoundingClientRect().left-column.clientLeft)+'px':'1px',
      blockWidth:blockRect?blockRect.width+'px':'calc(100% - 2px)',x:event.clientX,y:event.clientY,canvasX:event.clientX-rect.left,canvasY:event.clientY-rect.top,touch,
      at:clamp(snap(minute(event.clientY,column),Math.floor),240,1675),active:false};
    if(touch||kind==='add'){
      pressTimer=setTimeout(()=>{
        if(!gesture||!canvas.isConnected){clear();return;}
        gesture.active=true;
        if(kind==='add'){hover?.remove();canvas.classList.add('creating');}
        canvas.classList.add('dragging');
        draw(event);
        if(kind!=='add')edgeLoop();
      },secondTap?220:kind==='resize'?400:450);
    }
    if(touch)return;
    if(!block){
      event.preventDefault();
      canvas.setPointerCapture(event.pointerId);
    }else block.setPointerCapture(event.pointerId);
  }
  function edgeLoop(){
    clearInterval(panTimer);
    panTimer=setInterval(()=>{
      if(!canvas.isConnected||!gesture?.active||!gesture.last){clearInterval(panTimer);return;}
      const edge=bottom(),bounds=canvas.getBoundingClientRect(),event=gesture.last;
      const delta=event.clientY>edge-26&&bounds.bottom>edge?12:
        event.clientY<top()+26&&bounds.top<top()?-12:0;
      if(delta){page.scrollTop+=delta;draw(event);}
    },30);
  }
  function move(event){
    const g=gesture;
    if(!g)return;
    const distance=Math.hypot(event.clientX-g.x,event.clientY-g.y);
    if(!g.active&&(g.touch||g.kind==='add'&&!g.mouse)){
      if(distance>10)clear();
      return;
    }
    if(!g.active&&!g.touch&&distance>5){
      clearTimeout(pressTimer);
      g.active=true;
      if(g.kind==='add'){hover?.remove();canvas.classList.add('creating');}
      canvas.classList.add('dragging');edgeLoop();
    }
    if(g.active){
      event.preventDefault();draw(event);
      if(g.kind==='add'&&distance>5&&!panTimer)edgeLoop();
    }
  }
  function finish(event){
    const g=gesture;
    if(!g)return;
    if(g.active)draw(event);
    // Keep the released time range visible until the save renders its editable block.
    const pending=g.active&&g.kind==='add'?preview.cloneNode(true):null;
    if(pending)g.column.append(pending);
    const selection=g.selection;
    clear();
    if(g.active||!g.entry){
      handlers.taps.suppressClick=true;
      if(g.touch)event.preventDefault();
    }
    if(selection){handlers.select(selection);return;}
    if(!g.active){
      if(!g.touch&&!g.entry&&Math.hypot(event.clientX-g.x,event.clientY-g.y)<10)handlers.dismissSelection();
      return;
    }
    const {day,origin,at,end,offset,copy}=g.value;
    if(g.kind==='add')Promise.resolve(handlers.add(origin,Math.min(g.at,at),Math.max(g.at,at)+5)).finally(()=>pending.remove());
    if(g.kind==='move'&&(day!==origin||offset))handlers.move(g.entry,origin,day-origin,offset,copy);
    if(g.kind==='resize'&&end!==g.entry.end_minute)handlers.resize(g.entry,origin,end);
  }
  canvas.addEventListener('click',event=>{
    if(event.detail&&handlers.taps.suppressClick){event.stopImmediatePropagation();return;}
    const block=event.target.closest('[data-block]');
    if(block)handlers.click(handlers.entry(block.dataset.block),Number(block.dataset.column),event);
  });
  let mouseDown;
  canvas.addEventListener('pointerdown',event=>{
    mouseDown=event.pointerType==='mouse'&&event.button===0&&!event.shiftKey&&!event.ctrlKey&&!event.metaKey&&!event.altKey
      ?{x:event.clientX,y:event.clientY}:null;
    handlers.taps.suppressClick=false;
    if(event.pointerType!=='touch')begin(event);
  });
  canvas.addEventListener('pointermove',event=>{
    if(event.pointerType==='touch'||gesture?.touch)return;
    move(event);
    const column=event.target.closest('[data-grid-column]');
    if(!handlers.editable||gesture||!column||event.target.closest('[data-block]')){hover?.remove();return;}
    hover??=document.createElement('span');
    hover.className='staff-hover';
    const value=clamp(snap(minute(event.clientY,column),Math.floor),240,1675);
    hover.style.setProperty('--start',value-240);
    hover.textContent=display.label(value,column.dataset.date);
    column.append(hover);
  });
  canvas.addEventListener('pointerleave',()=>hover?.remove());
  canvas.addEventListener('pointerup',event=>{
    if(event.pointerType==='touch'||gesture?.touch)return;
    const tap=mouseDown&&event.button===0&&!gesture?.active&&Math.hypot(event.clientX-mouseDown.x,event.clientY-mouseDown.y)<=5;
    mouseDown=null;
    const last=handlers.taps.mouse;
    const now=performance.now();
    // Selection can replace the canvas after the first click, before a native dblclick fires.
    if(tap&&last&&now-last.time<500&&Math.hypot(event.clientX-last.x,event.clientY-last.y)<=5){
      handlers.taps.mouse=null;
      handlers.taps.suppressClick=true;
      clear();
      handlers.cycleZoom(event.clientY);
      return;
    }
    handlers.taps.mouse=tap?{time:now,x:event.clientX,y:event.clientY}:null;
    finish(event);
  });
  canvas.addEventListener('lostpointercapture',()=>{if(!gesture?.touch)clear();});
  canvas.addEventListener('pointercancel',()=>{if(!gesture?.touch)clear();});
  const touch=(event,point,target=event.target)=>({clientX:point.clientX,clientY:point.clientY,target,preventDefault:()=>event.preventDefault()});
  // A block tap redraws the grid, so keep its position across bindings.
  const taps=handlers.taps;
  let touchStart,touchBlock,secondTap=false;
  canvas.addEventListener('touchstart',event=>{
    if(event.touches.length>=2){
      event.preventDefault();
      hideTouchTime();clear();
      taps.last=null;taps.suppressClick=true;secondTap=false;touchStart=null;touchBlock=null;
      trackpadPinch=null;
      if(pinch||event.touches.length!==2)return;
      const [a,b]=event.touches;
      pinch={distance:Math.max(1,Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)),zoom:handlers.zoomValue(),
        fingers:[a.identifier,b.identifier],minute:minute((a.clientY+b.clientY)/2,canvas)-240};
      return;
    }
    if(event.touches.length!==1)return;
    const point=event.touches[0];
    touchStart=point;
    const last=taps.last;
    // Mobile browsers can retarget a touch in an empty slot to a nearby button.
    const hit=document.elementFromPoint(point.clientX,point.clientY);
    const target=canvas.contains(hit)?hit:canvas;
    touchBlock=target.closest('[data-block]');
    secondTap=Boolean(last&&Date.now()-last.time<330&&
      Math.hypot(point.clientX-last.x,point.clientY-last.y)<35);
    taps.last=null;
    begin(touch(event,point,target),true,secondTap);
    const column=target.closest('[data-grid-column]');
    if(column)showTouchTime(point,column);
  },{passive:false});
  canvas.addEventListener('touchmove',event=>{
    if(pinch){
      event.preventDefault();
      if(event.touches.length!==2)return;
      const [a,b]=event.touches;
      if(![a,b].every(point=>pinch.fingers.includes(point.identifier)))return;
      handlers.zoom(pinch.zoom*(Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)/pinch.distance)**pinchSensitivity,(a.clientY+b.clientY)/2,pinch.minute);
    }else if(event.touches.length===1){
      const point=event.touches[0];
      move(touch(event,point));
      if(!gesture?.active&&touchColumn)showTouchTime(point,touchColumn);
    }
  },{passive:false});
  canvas.addEventListener('touchend',event=>{
    hideTouchTime();
    if(pinch){event.preventDefault();if(!event.touches.length)pinch=null;return;}
    const to=event.changedTouches[0];
    const x=to.clientX,y=to.clientY;
    if(touchStart&&!gesture?.active&&Math.abs(x-touchStart.clientX)>65&&Math.abs(x-touchStart.clientX)>1.5*Math.abs(y-touchStart.clientY)){
      clear();handlers.swipe(x<touchStart.clientX?1:-1);touchStart=null;return;
    }
    const block=touchBlock?.dataset.block;
    const tapped=!gesture?.active&&touchStart&&Math.hypot(x-touchStart.clientX,y-touchStart.clientY)<10;
    if(tapped){
      clear();
      event.preventDefault();
      if(secondTap)handlers.cycleZoom(y);
      else{
        const tap={x,y,time:Date.now()};
        taps.last=tap;
        if(block){
          const column=Number(touchBlock.dataset.column);
          const select=()=>handlers.click(handlers.entry(block),column,event);
          if(handlers.selecting())select();
          else setTimeout(()=>{
            if(taps.last===tap&&canvas.isConnected)select();
          },330);
        }else handlers.dismissSelection();
      }
    }else finish(touch(event,to));
    touchStart=null;
  },{passive:false});
  canvas.addEventListener('touchcancel',()=>{hideTouchTime();clear();pinch=null;touchStart=null;taps.last=null;});
  // Safari trackpads emit gesture events without screen touches.
  canvas.addEventListener('gesturestart',event=>{
    event.preventDefault();
    if(!pinch&&!touchStart)trackpadPinch={zoom:handlers.zoomValue(),minute:minute(event.clientY,canvas)-240};
  },{passive:false});
  canvas.addEventListener('gesturechange',event=>{
    event.preventDefault();
    if(trackpadPinch&&!pinch)handlers.zoom(trackpadPinch.zoom*event.scale**pinchSensitivity,event.clientY,trackpadPinch.minute);
  },{passive:false});
  canvas.addEventListener('gestureend',event=>{event.preventDefault();trackpadPinch=null;},{passive:false});
  canvas.addEventListener('selectstart',event=>event.preventDefault());
  canvas.addEventListener('contextmenu',event=>{if(matchMedia('(pointer: coarse)').matches)event.preventDefault();});
  canvas.addEventListener('wheel',event=>{
    if(!event.ctrlKey&&!event.metaKey)return;
    event.preventDefault();
    if(pinch||trackpadPinch)return;
    handlers.zoom(handlers.zoomValue()*Math.exp(-event.deltaY*(event.deltaMode===1?.05:.008)*pinchSensitivity),event.clientY);
  },{passive:false});
}
