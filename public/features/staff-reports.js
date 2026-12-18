import {esc,showDialog} from '../ui.js';
import {csvRows} from '../csv.js';
import {dueLabel,goals,groups,hours,semester,shortDays,submission,totals,waking} from '../staff-calc.js';
import {button,color,download,hourLabel,localDate,low,modal,option,stat,table,timeRange,tr,weekOptions} from './staff-ui.js';

export const minimumLabel=goal=>goal?`${goal.met}/${goal.of}`:'–';
const groupRows=(categories,makeGroup,makeCategory)=>groups.map(([id,name])=>{
  const list=categories.filter(category=>category.group_name===id);
  return list.length?makeGroup(id,name,list)+list.map(makeCategory).join(''):'';
}).join('');
const categoryTitle=c=>`<span class="staff-dot" style="--activity:${color(c.color)}"></span> ${esc(c.name)} <small>(${esc(c.code)})</small>`;
const labelFor=week=>({ 'On time':'✓',Late:'L',Missing:'✕','Not due':'·',Empty:'',Excluded:'–' })[week.submission];
export function hoursTable(categories,total,standard,settings,{displayDays=false}={}){
  const format=value=>hours(value,settings.hour_format),awake=waking(settings.sleep);
  const daily=displayDays?shortDays:[],sp=daily.map(()=> '');
  const rows=groupRows(categories,(id,name,list)=>tr([name,...daily.map((_,i)=>format(list.reduce((sum,c)=>sum+(total.by[c.id]?.[i]??0),0))),
    format(total.grp[id]),'',format(standard.grp[id])],'class="staff-group-row"'),category=>{
    const value=total.tot[category.id]??0,min=category.archived_at?null:category.min_hours;
    return tr([categoryTitle(category),...daily.map((_,i)=>format(total.by[category.id]?.[i]||null)),low(format(value),min>value),
      format(min||null),format(standard.tot[category.id]??0)]);
  })+tr(['Total (serving)',...sp,format(total.serving),'',format(standard.serving)],'class="staff-group-row"')+
    tr(['All activities',...sp,format(total.all),'',format(standard.all)])+
    tr([`Unscheduled waking hours (${format(awake)} awake)`,...sp,format(awake-total.all),'',format(awake-standard.all)]);
  return table(['Activity',...daily,'Hours','Minimum','Standard'],rows);
}

function reportsSummary(model,format,current){
  const {rows,average,standard,minimums,submitted,onTime}=model;
  const line=(label,fn,total='')=>tr([label,'','',...rows.map(row=>fn(row)),total,'']);
  const percentage=(value,standard)=>value!==null&&standard>0?Math.round(value/standard*100)+'%':'–';
  function amounts(select,min=0){
    const base=select(standard),avg=average(select);
    return [format(base),format(min||null),...rows.map(row=>row.total?low(format(select(row.total)),row.counted&&select(row.total)<min):'–'),
      low(format(avg),avg!==null&&avg<min),percentage(avg,base)];
  }
  return (categories,term,editable)=>table(['Activity','Standard','Minimum',...rows.map(({week})=>
    `<button class="staff-text-link ${week===current?'staff-current':''}" data-act="jump-week" data-week="${week}">Wk ${week}</button>`),'Average','% of std'],
  groupRows(categories,(group,name)=>tr([name,...amounts(total=>total.grp[group])],'class="staff-group-row"'),
    category=>tr([categoryTitle(category),...amounts(total=>total.tot[category.id]??0,category.archived_at?0:category.min_hours)]))+
    tr(['Total (serving)',...amounts(total=>total.serving)],'class="staff-group-row"')+
    line('Tardies',row=>row.total?.tard??'–',model.tardies)+line('Absences',row=>row.total?.abs??'–',model.absences)+
    line('Sickness',row=>row.row?.sickness??'–',rows.reduce((sum,row)=>sum+(row.row?.sickness??0),0))+
    line('Fatigue',row=>row.row?.fatigue??'–',rows.reduce((sum,row)=>sum+(row.row?.fatigue??0),0))+
    line('Minimums met',row=>row.total?minimumLabel(goals(row.total,categories)):'–',percentage(minimums,1))+
    line('Submitted',row=>row.row?.submitted_at?esc(new Date(row.row.submitted_at).toLocaleDateString()):row.week<current?'No':'–',submitted.length)+
    line('On time',row=>row.row?.submitted_at?submission(term,row.week,{submitted_at:row.row.submitted_at}):'–',onTime)+
    line('Count in averages',({week,counted,row})=>`<input type="checkbox" aria-label="Count week ${week} in averages" data-act="count-week" data-week="${week}"
      ${counted?'checked':''} ${editable&&!row?.submitted_at?'':'disabled'}>`));
}

function weekBars(model,categories,format){
  const max=Math.max(1,model.standard.serving,...model.rows.map(row=>row.total?.serving??0))*1.18;
  const active=categories.filter(c=>c.counts_serving&&model.rows.some(row=>row.total?.tot[c.id]>0));
  return `<div class="staff-bar-scroll"><div class="staff-bars" aria-label="Serving hours by week" style="--bar-count:${model.rows.length}">
    <span class="staff-standard" style="--percent:${100*model.standard.serving/max}%">Standard ${format(model.standard.serving)}h</span>
    ${model.rows.map(row=>`<div class="staff-bar"><div class="staff-stack" style="--percent:${100*(row.total?.serving??0)/max}%">
      ${row.total?`<span class="staff-bar-number ${row.counted&&row.total.serving<model.standard.serving?'staff-low':''}">${format(row.total.serving)}</span>`:''}
      ${active.filter(c=>row.total?.tot[c.id]>0).map(c=>`<button type="button" aria-label="Week ${row.week}, ${esc(c.name)}, ${format(row.total.tot[c.id])} hours"
        title="${esc(c.name)} · ${format(row.total.tot[c.id])}h" data-highlight="${c.id}" style="--activity:${color(c.color)};flex-grow:${row.total.tot[c.id]}"></button>`).join('')}</div><small>${row.week}</small></div>`).join('')}</div></div>
    <div class="staff-legend">${active.map(c=>`<button type="button" data-highlight="${c.id}"><i style="--activity:${color(c.color)}"></i>${esc(c.code)}</button>`).join('')}</div>`;
}
function ringPath(from,to,inner,outer){
  const length=Math.min(to-from,Math.PI*2-0.00001),end=from+length,large=Number(length>Math.PI);
  const point=(angle,r)=>[100+r*Math.sin(angle),100-r*Math.cos(angle)].map(n=>n.toFixed(3)).join(' ');
  return `M${point(from,outer)} A${outer} ${outer} 0 ${large} 1 ${point(end,outer)} L${point(end,inner)} A${inner} ${inner} 0 ${large} 0 ${point(from,inner)} Z`;
}
const ringPalette={
  dlp:['#868e96','#fa5252','#fcc419','#40c057','#339af0','#fd7e14','#845ef7'],
  serving:['#343a40','#e03131','#f59f00','#2f9e44','#1971c2','#e8590c','#6741d9'],
  church:['#adb5bd','#ff8787','#ffd43b','#69db7c','#74c0fc','#ffa94d','#b197fc'],
  personal:['#dee2e6','#ffc9c9','#ffec99','#b2f2bb','#a5d8ff','#ffd8a8','#d0bfff']
};
function ringControls(period,week,personal){
  const choices=[['average','Semester average'],['week','Week '+week],['std','Standard']];
  return `<div class="staff-ring-controls"><div role="radiogroup" aria-label="Chart period">${choices.map(([value,label])=>
    `<label><input type="radio" name="staff-ring-period" data-act="ring-period" value="${value}" ${value===period?'checked':''}><span>${label}</span></label>`).join('')}</div>
    <label class="staff-check"><input type="checkbox" data-act="ring-personal" ${personal?'checked':''}> Include personal activities</label></div>`;
}
function hoursRing(model,categories,formatHours,period,week,personal){
  const source=period==='std'?model.standard:model.rows[week-1]?.total;
  const value=id=>period==='average'?model.average(total=>total.tot[id]??0)??0:source?.tot[id]??0;
  const used=categories.filter(c=>personal||c.group_name!=='personal');
  const total=used.reduce((sum,c)=>sum+value(c.id),0);
  if(!total)return '<p class="muted">There are no hours for this period.</p>';
  const pct=(h,denominator)=>Math.round(h/denominator*1000)/10+'%';
  let angle=0,arcs='',rows='';
  function segment(key,label,h,start,end,paint,groupShare='',groupName='',code=''){
    const share=pct(h,total),amount=formatHours(h),group=!groupShare;
    const detail=[code?code+' · '+label:label,amount+(period==='week'?'':' a week'),groupShare&&groupShare+' of '+groupName].filter(Boolean).join('\n');
    const hint=label+' · '+amount+' ('+share+' of all'+(groupShare?', '+groupShare+' of '+groupName:'')+')';
    arcs+=`<path d="${ringPath(start,end,group?40:65,group?63:97)}" fill="${paint}" data-highlight="${esc(key)}"><title>${esc(hint)}</title></path>`;
    return `<button type="button" class="staff-ring-key ${group?'staff-ring-group':''}" data-highlight="${esc(key)}" data-ring="${esc(detail)}" data-share="${share}" aria-label="${esc(hint)}">
      <span><i style="--activity:${paint}"></i><span><b>${esc(code||label)}</b>${code?' '+esc(label):''}</span></span><span>${amount}</span><span>${share}</span><strong>${groupShare}</strong></button>`;
  }
  for(const [group,name] of groups){
    const cats=used.filter(c=>c.group_name===group);
    const subtotal=cats.reduce((sum,c)=>sum+value(c.id),0);
    if(!subtotal)continue;
    const start=angle,[paint,...shades]=ringPalette[group];
    const items=cats.map((c,index)=>{
      const h=value(c.id);
      if(!h)return '';
      const end=angle+h/total*2*Math.PI;
      const row=segment('activity-'+c.id,c.name,h,angle,end,shades[index%shades.length],pct(h,subtotal),name,c.code);
      angle=end;
      return row;
    }).join('');
    rows+=`<div class="staff-ring-heading"><span></span><span>Hours</span><span>Of all</span><span>Of group</span></div>`+
      segment(group,name,subtotal,start,angle,paint)+items;
  }
  const caption=period==='average'?`average week\n${model.counted.length} week${model.counted.length===1?'':'s'}`:period==='std'?'standard week':'this week';
  return `<div class="staff-ring-layout"><figure><svg viewBox="0 0 200 200" role="img" aria-label="Hours by group and activity">${arcs}</svg>
    <figcaption data-ring-center><strong data-default="${formatHours(total)}">${formatHours(total)}</strong><span data-default="${caption}">${caption}</span></figcaption>
    </figure><div>${rows}</div></div><p class="muted staff-ring-hint">The inner ring shows groups and the outer ring shows activities. Hover, tap or drag to highlight a section. Absences aren’t counted.</p>`;
}

export function summaryView({me,term,weeks,week,current,period,personal,late,editable}){
  const format=value=>hours(value,me.settings.hour_format),formatHours=value=>hourLabel(value,me.settings.hour_format);
  const model=semester(term,weeks,me.categories,me.templates.find(template=>template.id===me.standard));
  const average=model.average(total=>total.serving);
  const cards=stat(formatHours(average),`average hours a week · standard ${formatHours(model.standard.serving)}`,average!==null&&average<model.standard.serving)+
    stat(model.minimums===null?'–':Math.round(model.minimums*100)+'%','of minimums met, on average')+
    stat(`${model.submitted.length}/${model.elapsed.length}`,`weeks submitted so far · ${model.onTime} on time`)+stat(`${model.tardies} · ${model.absences}`,'tardies · absences this term');
  const overdue=model.people.filter(person=>person.days>=late*7).sort((a,b)=>b.days-a.days);
  const personButton=person=>`<button class="staff-text-link" data-act="person" data-person="${esc(person.name)}" ${person.id?`data-student="${person.id}"`:''}>${esc(person.name)}</button>`;
  return `<div class="staff-stats staff-summary-stats">${cards}</div>
    <details class="staff-ring-section" data-fold="ring" open><summary>Where the time goes</summary>${ringControls(period,week,personal)}<div class="staff-highlight">${hoursRing(model,me.categories,formatHours,period,week,personal)}</div></details>
    <details class="staff-section" data-fold="bars"><summary>Hours by week</summary><div class="staff-highlight">${weekBars(model,me.categories,format)}</div></details>
    <details class="staff-section" data-fold="matrix"><summary>Semester summary</summary><div class="staff-row">${button('Weekly report','print-week')}${button('Download CSV','csv-mine')}</div>
      ${reportsSummary(model,format,current)(me.categories,term,editable)}</details>
    <details class="staff-section" data-fold="people"><summary>People met</summary>
      <div class="staff-row staff-between"><h3>Haven’t met lately</h3><label class="field">Last met<select data-act="late-weeks">${[2,3,4].map(n=>option(n,n+' weeks',late)).join('')}</select></label></div>
      <div class="staff-row">${overdue.map(person=>`<span class="staff-person">${personButton(person)} <small>${person.days} days ago</small></span>`).join('')||
        '<p class="muted">No meetings outside this interval.</p>'}</div>
      ${model.people.length?table(['Person','Times','Hours','Last met','Notes'],model.people.map(person=>tr([personButton(person),person.count,
        format(person.hours),`${localDate(person.last)} · ${person.days===0?'today':person.days===1?'yesterday':person.days+' days ago'}`,person.notes||'–'])).join('')):
        '<p class="muted">Link students to an appointment to track meetings.</p>'}</details>`;
}

export function bindCharts(root){
  for(const chart of root.querySelectorAll('.staff-highlight')){
    let selected=null,dragging=false,dragStart=null,dragged=false;
    function highlight(key){
      chart.classList.toggle('highlighted',Boolean(key));
      chart.querySelectorAll('[data-highlight]').forEach(item=>item.classList.toggle('current',item.dataset.highlight===key));
      const center=chart.querySelector('[data-ring-center]');
      if(center){
        const item=chart.querySelector('button[data-ring].current');
        const [amount,detail]=center.children;
        amount.textContent=item?.dataset.share??amount.dataset.default;
        detail.textContent=item?.dataset.ring??detail.dataset.default;
      }
    }
    chart.addEventListener('pointermove',event=>{
      if(event.pointerType!=='mouse'&&!dragging)return;
      const hit=document.elementFromPoint(event.clientX,event.clientY)?.closest('[data-highlight]');
      if(dragging&&event.pointerType!=='mouse'&&hit&&chart.contains(hit)){
        dragged ||= hit.dataset.highlight!==dragStart;
        if(dragged)selected=hit.dataset.highlight;
      }
      highlight(hit?.dataset.highlight??selected);
    });
    chart.addEventListener('pointerleave',()=>{dragging=false;highlight(selected);});
    chart.addEventListener('pointerdown',event=>{
      const item=event.target.closest('[data-highlight]');
      dragging=Boolean(item);
      dragStart=item?.dataset.highlight;
      dragged=false;
      if(dragging)highlight(item.dataset.highlight);
    });
    chart.addEventListener('pointerup',()=>{dragging=false;});
    chart.addEventListener('pointercancel',()=>{dragging=false;dragged=false;highlight(selected);});
    chart.addEventListener('focusout',()=>highlight(selected));
    chart.addEventListener('focusin',event=>highlight(event.target.closest('[data-highlight]')?.dataset.highlight??selected));
    chart.addEventListener('click',event=>{
      if(dragged){dragged=false;return;}
      const key=event.target.closest('[data-highlight]')?.dataset.highlight;
      selected=key===selected?null:key;
      highlight(selected);
    });
  }
}

export function personalCsv(term,weeks,me){
  const model=semester(term,weeks,me.categories,me.templates.find(template=>template.id===me.standard));
  const {rows,standard}=model;
  const dec=value=>value==null?'':hours(value);
  const data=[['Group','Category','Code','Standard','Minimum',...rows.map(({week})=>'Week '+week)]];
  for(const [id,name] of groups){
    const list=me.categories.filter(category=>category.group_name===id);
    if(!list.length)continue;
    data.push([name,'Group total','',dec(standard.grp[id]),'',...rows.map(row=>dec(row.total?.grp[id]))]);
    for(const category of list)data.push([name,category.name,category.code,dec(standard.tot[category.id]),category.min_hours||'',
      ...rows.map(row=>dec(row.total?.tot[category.id]))]);
  }
  for(const [label,value] of [
    ['Total (serving)',row=>dec(row.total?.serving)],['Tardies',row=>row.total?.tard],['Absences',row=>row.total?.abs],
    ['Sickness',row=>row.row?.sickness],['Fatigue',row=>row.row?.fatigue],
    ['Submitted',row=>row.row?.submitted_at?new Date(row.row.submitted_at).toISOString():''],
    ['On time',row=>row.row?.submitted_at?submission(term,row.week,{submitted_at:row.row.submitted_at}):'']
  ])data.push(['',label,'',label==='Total (serving)'?dec(standard.serving):'','',...rows.map(value)]);
  download('acs-timesheet.csv','\uFEFF'+csvRows(data));
}

export function teamView(report,filter){
  if(!report?.term)return '<p class="empty">The term hasn’t been set up yet.</p>';
  const term=report.term,rows=report.people.filter(person=>!filter||person.last==='Not yet');
  const metrics=person=>{
    const {current}=person;
    return tr([esc(person.name),`${hours(current.hours)} / ${hours(current.standard)}`,
      low(minimumLabel(current.minimums),current.minimums&&current.minimums.met<current.minimums.of),person.last,
      hours(person.average),person.submitted+'/'+person.elapsed,`${person.tardies} · ${person.absences}`,person.people,person.categoriesMatch?'Match':'Differs',
      button('Open','open-sheet',`data-user="${person.id}" data-week="${report.week}"`)]);
  };
  return `<div class="staff-row staff-between"><h2>Submissions</h2><div class="staff-row">
    ${button('Print report','print-team')}<a class="button outline" href="/api/staff/team?term=${term.id}&amp;export=csv" download>Download CSV</a>
    ${button('Refresh','refresh-team')}</div></div>
    <label class="staff-check"><input type="checkbox" data-act="team-filter" ${filter?'checked':''}> Only people who haven’t submitted last week</label>
    ${table(['Person','Hours this week','Minimums met','Last week','Avg hours','Weeks submitted','Tardies · absences','People met','Categories',''],rows.map(metrics).join('')||
      '<tr><td colspan="10">No team members match this filter.</td></tr>')}
    <h2>Submissions by week</h2><p class="muted">✓ On time · L Late · ✕ Missing · · Not due · blank No entries · – Excluded</p>
    ${table(['Person',...Array.from({length:report.week},(_,i)=>i+1)],report.people.map(person=>tr([esc(person.name),
      ...person.weeks.slice(0,report.week).map(week=>button(labelFor(week),'open-sheet',`data-user="${person.id}" data-week="${week.week}" data-submission="${week.submission}"
        title="${esc(week.submission)}" aria-label="${esc(person.name)}, week ${week.week}, ${week.submission}"`)+
        (week.minimums&&week.minimums.met<week.minimums.of&&['On time','Late','Missing'].includes(week.submission)?'<span class="staff-grid-minimum" aria-label="Below minimum">•</span>':''))])).join(''))}`;
}

export function reportDialog(host,{term,week,heading,render}){
  const dialog=modal(host,heading,`<div class="staff-row staff-between"><label class="field">Week<select>${weekOptions(term,week)}</select></label>
    <div class="staff-row">${button('Download','report-download')}${button('Print','report-print','','primary')}</div></div>
    <div class="staff-report"></div>`);
  const output=dialog.querySelector('.staff-report'),picker=dialog.querySelector('select');
  const draw=()=>{output.innerHTML=render(Number(picker.value));};
  picker.onchange=draw;
  dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
  const printCss='body{font:14px system-ui;margin:24px;color:#111}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:6px;border-bottom:1px solid #ddd}.staff-low{color:#893d00}p{white-space:pre-wrap}@page{margin:12mm}';
  const doc=()=>`<!doctype html><html lang="en"><meta charset="utf-8"><title>${esc(heading)}</title><style>${printCss}</style><body>${output.innerHTML}</body></html>`;
  dialog.querySelector('[data-act=report-download]').onclick=()=>download(`acs-${heading.toLowerCase().replaceAll(' ','-')}-week-${picker.value}.html`,doc(),'text/html');
  dialog.querySelector('[data-act=report-print]').onclick=()=>{
    const report=document.createElement('section');
    report.className='staff-print';
    report.innerHTML=output.innerHTML;
    document.body.append(report);
    document.body.classList.add('staff-printing');
    const cleanup=()=>{report.remove();document.body.classList.remove('staff-printing');};
    window.addEventListener('afterprint',cleanup,{once:true});
    try{window.print();}finally{setTimeout(cleanup,60000);}
  };
  draw();
  showDialog(dialog);
}
export function weeklyReport(term,week,row,me,title='My timesheet',display){
  const activities=row?.entries??[],total=totals(activities,me.categories);
  const standard=totals(me.templates.find(template=>template.id===me.standard)?.blocks??[],me.categories);
  const status=submission(term,week,row),matches=new Map();
  for(const entry of activities){
    if(entry.day_status||entry.status==='absent')continue;
    for(const student of entry.students??(entry.person?.trim()?[{name:entry.person.trim()}]:[])){
      const key=student.id??student.name.toLowerCase(),person=matches.get(key)??{name:student.name,count:0,hours:0,notes:[]};
      person.count++;
      person.hours+=(entry.end_minute-entry.start_minute)/60;
      if(entry.note)person.notes.push(entry.note);
      matches.set(key,person);
    }
  }
  const marks=Object.entries(JSON.parse(row?.day_statuses??'{}')).sort().map(([date,mark])=>localDate(date)+' · '+(mark==='sick'?'Sick':'Off'));
  return `<h2>${esc(title)} · Week ${week}</h2><p>${esc(term.name)} · ${status} · Due ${dueLabel(term,week,display?.zone)}</p>
    <p>${total.tard} tardy · ${total.abs} absent · ${row?.sickness??0} sickness · ${row?.fatigue??0} fatigue</p>
    ${marks.length?'<p>'+esc(marks.join(' / '))+'</p>':''}
    ${hoursTable(me.categories,total,standard,me.settings)}
    ${matches.size?'<h3>People met</h3>'+table(['Person','Times','Hours','Notes'],[...matches.values()].map(person=>
      tr([esc(person.name),person.count,hours(person.hours,me.settings.hour_format),esc(person.notes.join('\n'))])).join('')):''}
    ${row?.notes?`<h3>Week notes</h3><p>${esc(row.notes)}</p>`:''}
    ${activities.some(entry=>entry.note)?'<h3>Activity notes</h3>'+table(['When','Activity','Note'],activities.filter(entry=>entry.note).map(entry=>
      tr([`${localDate(entry.date)} · ${(display?.range??timeRange)(entry)}`,esc(entry.title),esc(entry.note)])).join('')):''}`;
}
export function teamPrint(report,week){
  return `<h2>Team · Week ${week}</h2><p>${esc(report.term.name)} · ${report.people.length} team member${report.people.length===1?'':'s'}</p>`+
    table(['Person','Hours','Standard','Minimums','Tardies · absences','People met','Submitted'],report.people.map(person=>{
      const row=person.weeks[week-1];
      return tr([esc(person.name),hours(row.hours),hours(row.standard),minimumLabel(row.minimums),
        `${row.tardies} · ${row.absences}`,row.people,row.submission]);
    }).join(''));
}
