import {addDays,dayDistance} from './staff-calc.js';

export const calendarApprovalsRequired=2;

export const stages=[
  ['not_started','Not started'],['planning','Planning'],['ready','Ready'],['underway','Underway'],['done','Done']
];
export const stageLabel=key=>stages.find(([id])=>id===key)?.[1]??'Not started';
const rank=key=>Math.max(0,stages.findIndex(([id])=>id===key));
export const milestones=[
  ['plan_date','Begin planning'],['promote_date','Begin promoting'],['start_date','Starts'],['end_date','Ends']
];
export const soonDays=21;
const isoDate=/^\d{4}-\d{2}-\d{2}$/;
export const validDate=value=>typeof value==='string'&&isoDate.test(value)&&Number.isFinite(Date.parse(value))&&addDays(value,0)===value;

// Reasons a project needs the team's attention on `today` (an ISO date in Atlanta).
export function attention(project,today,tasks=project.tasks_overdue??0){
  if(project.archived_at||project.stage==='done')return [];
  const reasons=[],stage=rank(project.stage);
  const {plan_date,promote_date,start_date,end_date}=project;
  if(end_date&&end_date<today)reasons.push('Ended '+shortDate(end_date)+' · mark it Done');
  else if(start_date&&start_date<=today&&stage<rank('underway'))reasons.push('Started '+shortDate(start_date)+' · not marked Underway');
  else if(start_date&&stage<rank('ready')&&dayDistance(today,start_date)<=soonDays)reasons.push(`Starts in ${dayDistance(today,start_date)} days · not Ready`);
  else if(promote_date&&promote_date<=today&&stage<rank('ready'))reasons.push('Promoting began '+shortDate(promote_date)+' · not Ready');
  else if(plan_date&&plan_date<=today&&stage<rank('planning'))reasons.push('Planning began '+shortDate(plan_date)+' · not started');
  if(tasks>0)reasons.push(tasks===1?'1 overdue to-do':tasks+' overdue to-dos');
  return reasons;
}

// The next date the team should look at, given the project's stage.
export function nextMilestone(project,today){
  const stage=rank(project.stage);
  const relevant=milestones.filter(([field])=>project[field]&&
    !(field==='plan_date'&&stage>=rank('planning'))&&!(field==='promote_date'&&stage>=rank('ready'))&&
    !(field==='start_date'&&stage>=rank('underway')));
  const upcoming=relevant.filter(([field])=>project[field]>=today).sort((a,b)=>project[a[0]].localeCompare(project[b[0]]));
  const pick=upcoming[0]??relevant.at(-1);
  return pick?{field:pick[0],label:pick[1],date:project[pick[0]]}:null;
}

export function planningGroups(projects,today){
  const groups={attention:[],underway:[],upcoming:[],undated:[],done:[]};
  for(const project of projects){
    const reasons=attention(project,today);
    const item={project,reasons,next:nextMilestone(project,today)};
    if(project.stage==='done')groups.done.push(item);
    else if(reasons.length)groups.attention.push(item);
    else if(project.stage==='underway')groups.underway.push(item);
    else if(item.next)groups.upcoming.push(item);
    else groups.undated.push(item);
  }
  const byNext=(a,b)=>(a.next?.date??'9999').localeCompare(b.next?.date??'9999')||a.project.title.localeCompare(b.project.title);
  for(const key of ['attention','underway','upcoming'])groups[key].sort(byNext);
  groups.undated.sort((a,b)=>a.project.title.localeCompare(b.project.title));
  groups.done.sort((a,b)=>(b.project.end_date??'').localeCompare(a.project.end_date??'')||a.project.title.localeCompare(b.project.title));
  return groups;
}

export function shortDate(value){
  if(!value)return '';
  const [year,month,day]=value.split('-').map(Number);
  return new Date(Date.UTC(year,month-1,day)).toLocaleDateString('en-US',{timeZone:'UTC',month:'short',day:'numeric'});
}
export const longDate=value=>{
  if(!value)return '';
  const [year,month,day]=value.split('-').map(Number);
  return new Date(Date.UTC(year,month-1,day)).toLocaleDateString('en-US',{timeZone:'UTC',month:'short',day:'numeric',year:'numeric'});
};

// Move a date into the next planning year: 52 weeks keeps the weekday, a calendar year keeps the date.
export function shiftDate(value,mode='weekday'){
  if(!value)return null;
  if(mode==='weekday')return addDays(value,364);
  const [year,month,day]=value.split('-').map(Number);
  const next=new Date(Date.UTC(year+1,month-1,day));
  // 29 February becomes 28 February.
  if(next.getUTCMonth()!==month-1)next.setUTCDate(0);
  return next.toISOString().slice(0,10);
}

// RFC 4180 CSV parsing, tolerant of the bare quotes Google Sheets writes in exported cells.
export function parseCsv(text){
  const rows=[];let row=[],cell='',quoted=false;
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(quoted){
      if(ch==='"'&&text[i+1]==='"'){cell+='"';i++;}
      else if(ch==='"')quoted=false;
      else cell+=ch;
    }else if(ch==='"'&&cell==='')quoted=true;
    else if(ch===','){row.push(cell);cell='';}
    else if(ch==='\n'||ch==='\r'){
      if(ch==='\r'&&text[i+1]==='\n')i++;
      row.push(cell);rows.push(row);row=[];cell='';
    }else cell+=ch;
  }
  if(cell!==''||row.length){row.push(cell);rows.push(row);}
  return rows;
}

// Split a multi-tab text export ("## Sheet name: …") into named sections; a plain CSV is one section.
export function agendaSections(text){
  const parts=text.split(/^## Sheet name:\s*(.*)$/m);
  if(parts.length===1)return [{name:'CSV',text}];
  const sections=[];
  for(let i=1;i<parts.length;i+=2)sections.push({name:parts[i].trim(),text:parts[i+1]??''});
  return sections.filter(section=>headerIndex(parseCsv(section.text.trim()))>=0);
}
const normal=value=>String(value??'').trim().toLowerCase().replace(/\s+/g,' ');
function headerIndex(rows){
  return rows.findIndex(row=>row.some(cell=>normal(cell)==='event')&&row.some(cell=>normal(cell)==='begin planning'));
}
export function sheetDate(value){
  const match=String(value??'').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if(!match)return null;
  const iso=`${match[3]}-${match[1].padStart(2,'0')}-${match[2].padStart(2,'0')}`;
  return validDate(iso)?iso:null;
}
const flag=value=>normal(value)==='true';
export function stageFromFlags({begun,ready,started,ended,completed}){
  if(ended||completed)return 'done';
  if(started)return 'underway';
  if(ready)return 'ready';
  if(begun)return 'planning';
  return 'not_started';
}

// Match committee names to staff by full name, unique first name, or unique prefix of a first name.
export function matchMembers(text,staff){
  const names=String(text??'').split(/,|&|\/|\band\b/i).map(name=>name.replace(/\(.*?\)/g,'').trim()).filter(name=>name&&name!=='-');
  const people=staff.map(person=>({...person,full:normal(person.name),first:normal(person.name).split(' ')[0]}));
  const members=[],seen=new Set();
  for(const name of names){
    const key=normal(name);
    const exact=people.filter(person=>person.full===key);
    const first=people.filter(person=>person.first===key||person.first===key.split(' ')[0]&&key.split(' ').length===1);
    const prefix=key.length>=3?people.filter(person=>person.first.startsWith(key)||key.startsWith(person.first)&&person.first.length>=3):[];
    const match=exact.length===1?exact[0]:first.length===1?first[0]:prefix.length===1?prefix[0]:null;
    const member=match?{id:match.id}:{name:name.slice(0,80)};
    const token=match?'id:'+match.id:'name:'+key;
    if(seen.has(token))continue;
    seen.add(token);members.push(member);
  }
  return members.slice(0,20);
}

// Parse an Annual Agenda tab into project drafts with warnings, without saving anything.
export function parseAgenda(text,staff){
  const rows=parseCsv(text.trim()),start=headerIndex(rows);
  if(start<0)return {projects:[],error:'No header row with “Event” and “Begin Planning” columns was found.'};
  const header=rows[start].map(normal),col=name=>header.indexOf(name);
  const c={title:col('event'),folder:col('folder'),begun:col('begun'),ready:col('ready'),started:col('started'),ended:col('ended'),
    completed:col('completed'),plan:col('begin planning'),promote:col('begin promoting'),start:col('event start'),end:col('event end'),committee:col('committee')};
  const cell=(row,index)=>index>=0?String(row[index]??'').trim():'';
  const projects=[],seen=new Set();
  for(const row of rows.slice(start+1)){
    const title=cell(row,c.title).slice(0,160);
    if(!title)continue;
    const warnings=[];
    if(seen.has(normal(title))){warnings.push('Duplicate title · skipped');}
    seen.add(normal(title));
    const dates={};
    for(const [field,index] of [['plan_date',c.plan],['promote_date',c.promote],['start_date',c.start],['end_date',c.end]]){
      const raw=cell(row,index);
      dates[field]=sheetDate(raw);
      if(raw&&!dates[field])warnings.push(`“${raw}” is not a date`);
    }
    if(dates.start_date&&dates.end_date&&dates.end_date<dates.start_date){
      warnings.push(`Ends ${shortDate(dates.end_date)} before it starts ${shortDate(dates.start_date)} · end date left blank`);
      dates.end_date=null;
    }
    const folder=cell(row,c.folder);
    projects.push({title,...dates,
      stage:stageFromFlags({begun:flag(cell(row,c.begun)),ready:flag(cell(row,c.ready)),started:flag(cell(row,c.started)),ended:flag(cell(row,c.ended)),completed:flag(cell(row,c.completed))}),
      members:matchMembers(cell(row,c.committee),staff),
      folder_url:/^https?:\/\//i.test(folder)?folder:null,
      skip:warnings.some(warning=>warning.endsWith('skipped')),warnings});
  }
  return {projects};
}

export const calendarCategories=['Conf./Trainings','Bible Study','Trips','Holiday','Other'];

export function calendarWeekend(date){
  const day=new Date(date+'T00:00:00Z').getUTCDay();
  return day===0||day===6;
}
export const defaultDayStatus=date=>calendarWeekend(date)?'None':'On';

export function calendarPeriods(year){
  return [
    [year+'-08-01',year+'-08-31'],
    [year+'-09-01',(year+1)+'-07-31'],
    [(year+1)+'-08-01',(year+1)+'-08-31']
  ];
}

export function calendarTotals(year,statuses){
  const totals={On:0,Off:0};
  for(let date=year+'-08-01';date<(year+1)+'-08-01';date=addDays(date,1)){
    const status=statuses[date]??defaultDayStatus(date);
    if(status!=='None')totals[status]++;
  }
  return totals;
}

export function calendarAgendaEntry(entry){
  return entry.category!=='Bible Study'&&!/\b(?:bible[\s-]+study|upper[\s-]+room)\b/i.test(entry.title??'');
}

export function calendarAgenda(year,entries,statuses,filter){
  const rows=[];
  const matching=entries.filter(entry=>calendarAgendaEntry(entry)&&(!filter||entry.category===filter));
  const dayCategory=filter==='On'?'On':'Off';
  for(const [first,last] of calendarPeriods(year)){
    for(const entry of matching){
      if(entry.start_date>last||entry.end_date<first)continue;
      const start=entry.start_date<first?first:entry.start_date;
      rows.push({...entry,date:start,start_date:start,end_date:entry.end_date>last?last:entry.end_date});
    }
    if(filter&&filter!==dayCategory)continue;
    let range;
    for(let date=first;date<=last;date=addDays(date,1)){
      if((statuses[date]??defaultDayStatus(date))!==dayCategory){
        range=null;
        continue;
      }
      if(range)range.end_date=date;
      else{
        range={date,start_date:date,end_date:date,category:dayCategory};
        rows.push(range);
      }
    }
  }
  return rows.sort((a,b)=>a.date.localeCompare(b.date)||a.start_date.localeCompare(b.start_date)||
    (a.title||a.category).localeCompare(b.title||b.category));
}
