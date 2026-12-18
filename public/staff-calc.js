import {defaultQuietHours,timeParts} from './quiet-hours.js';

export const appointmentCategoryId='ceaee8ee-b456-4686-8f62-ff068c4ec339';
export const staffZone=defaultQuietHours.zone;
export const groups=[
  ['dlp','Daily life practices'],['serving','Serving'],['church','Church life'],['personal','Personal activities']
];
export const days=["Lord's Day",'Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
export const shortDays=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const dayMs=86400000;
const midnight=date=>Date.parse(date+'T00:00:00Z');
export const addDays=(date,offset)=>new Date(midnight(date)+offset*dayMs).toISOString().slice(0,10);
export const dayDistance=(from,to)=>(midnight(to)-midnight(from))/dayMs;
export const weekStart=(term,week)=>addDays(term.start_date,(week-1)*7);
export const weekday=date=>new Date(midnight(date)).getUTCDay();
function civilDay(now=Date.now()){
  const {year,month,day,hour,minute}=timeParts(staffZone,now,true);
  return {date:[year,month,day].map(value=>String(value).padStart(2,'0')).join('-'),minute:hour*60+minute};
}
export function staffDay(timestamp=Date.now()){
  const day=civilDay(timestamp);
  return day.minute<240?{date:addDays(day.date,-1),minute:day.minute+1440}:day;
}
export function sortActivityResults(entries,order,titleFor,now=staffDay()){
  const results=entries.map(entry=>{
    // Use Atlanta wall-clock minutes so an overnight entry can span two staff days.
    const start=dayDistance(now.date,entry.date)*1440+entry.start_minute;
    const length=entry.end_minute-entry.start_minute;
    let group=2;
    if(entry.status!=='done'&&entry.status!=='absent'){
      if(start>now.minute)group=1;
      else if(start+length>now.minute)group=0;
    }
    return {entry,start,length,group,title:titleFor(entry)};
  });
  results.sort((a,b)=>{
    const byDate=a.start-b.start;
    let difference;
    switch(order){
      case 'earliest': difference=byDate;break;
      case 'latest': difference=-byDate;break;
      case 'name': difference=a.title.localeCompare(b.title,'en',{sensitivity:'base',numeric:true});break;
      case 'duration': difference=b.length-a.length;break;
      default: difference=a.group-b.group||(a.group===2?-byDate:byDate);
    }
    return difference||byDate||a.entry.id.localeCompare(b.entry.id);
  });
  return results.map(result=>result.entry);
}
export const currentWeek=(term,now)=>Math.max(1,Math.min(term.weeks,Math.floor(dayDistance(term.start_date,staffDay(now).date)/7)+1));
export function due(term,week){
  const date=addDays(weekStart(term,week),7+term.due_weekday);
  const wall=midnight(date)+(term.due_minute+(term.due_minute<240?1440:0))*60000;
  // Resolve the wall-clock time in Atlanta, including DST and the final second of the due minute.
  let clock=wall;
  for(let i=0;i<3;i++){
    const local=civilDay(clock);
    clock+=wall-(midnight(local.date)+local.minute*60000);
  }
  if(civilDay(clock).minute!==term.due_minute) clock+=3600000;
  return clock+59999;
}
export const dueLabel=(term,week,zone=staffZone)=>new Intl.DateTimeFormat('en-US',{
  timeZone:zone,month:'short',day:'numeric',hour:'numeric',minute:'2-digit'
}).format(due(term,week));
export const attendance=['planned','done','tardy','absent'];
export const duration=entry=>(entry.end_minute-entry.start_minute)/60;
export function totals(entries,categories){
  const categoryMap=new Map(categories.map(category=>[category.id,category]));
  const by=Object.fromEntries(categories.map(category=>[category.id,Array(7).fill(0)]));
  const tot=Object.fromEntries(categories.map(category=>[category.id,0]));
  const grp=Object.fromEntries(groups.map(([key])=>[key,0]));
  let serving=0,personal=0,tard=0,abs=0;
  for(const entry of entries){
    if(entry.day_status)continue;
    if(entry.status==='absent'){abs++;continue;}
    if(entry.status==='tardy')tard++;
    const hours=duration(entry),category=categoryMap.get(entry.category_id)??entry;
    const day=entry.weekday??weekday(entry.date),key=entry.category_id;
    const spill=Math.max(0,entry.end_minute-1680)/60;
    (by[key]??=Array(7).fill(0))[day]+=hours-spill;
    by[key][(day+1)%7]+=spill;
    tot[key]=(tot[key]??0)+hours;
    const group=category?.group_name??'personal';
    grp[group]=(grp[group]??0)+hours;
    if(category?.counts_serving)serving+=hours;
    else personal+=hours;
  }
  return {by,tot,grp,serving,personal,all:serving+personal,tard,abs};
}
export const std=(template,categories)=>totals(template?.blocks??[],categories);
export function goals(totals,categories){
  const targets=categories.filter(category=>category.min_hours>0&&!category.archived_at);
  return {met:targets.filter(category=>(totals.tot[category.id]??0)>=category.min_hours).length,of:targets.length};
}
export const waking=sleep=>7*(24-sleep);
export const hours=(value,format='dec')=>{
  if(value==null)return '–';
  if(format!=='hm')return String(Math.round(value*100)/100);
  const minutes=Math.round(Math.abs(value)*60);
  return (value<0?'−':'')+Math.floor(minutes/60)+':'+String(minutes%60).padStart(2,'0');
};
export const clock=minute=>Math.floor(minute/60)%12+(Math.floor(minute/60)%12?0:12)+':'+String(minute%60).padStart(2,'0')+(minute%1440>=720?' PM':' AM');
// A staff day starts at 4 AM. Keep a spanning activity as one editable record.
export function staffDragOffset(entries,dayShift,minutes,span=7){
  const offset=dayShift*1440+minutes;
  return entries.every(entry=>{
    const start=(entry.weekday??weekday(entry.date))*1440+entry.start_minute-240+offset;
    return start>=0&&start<span*1440;
  })?offset:null;
}
export function staffDayParts(entries){
  return entries.flatMap(entry=>{
    if(entry.end_minute<=1680)return [entry];
    const next=entry.date?{date:addDays(entry.date,1)}:{};
    if(entry.weekday!=null)next.weekday=(entry.weekday+1)%7;
    return [{...entry,end_minute:1680,whole:entry},
      {...entry,...next,start_minute:240,end_minute:entry.end_minute-1440,whole:entry,continuation:true}];
  });
}
export function overlap(entries){
  const clusters=[];
  let excess=0;
  const sorted=staffDayParts(entries).filter(entry=>!entry.day_status&&entry.status!=='absent').sort((a,b)=>
    (a.weekday??weekday(a.date))-(b.weekday??weekday(b.date))||a.start_minute-b.start_minute);
  let cluster;
  for(const entry of sorted){
    const day=entry.weekday??weekday(entry.date);
    if(!cluster||cluster.day!==day||entry.start_minute>=cluster.end){
      cluster={day,start:entry.start_minute,end:entry.end_minute,ids:[]};
      clusters.push(cluster);
    }else{
      excess+=Math.min(cluster.end,entry.end_minute)-entry.start_minute;
      cluster.end=Math.max(cluster.end,entry.end_minute);
    }
    cluster.ids.push(entry.id);
  }
  return {excess,clusters:clusters.filter(group=>group.ids.length>1)};
}
export function peopleStats(entries,now=Date.now()){
  const map=new Map(),today=staffDay(now).date;
  for(const entry of entries){
    if(entry.day_status||entry.date>today)continue;
    // Linked students are keyed by record ID, including identical names.
    const linked=entry.students?.length?entry.students:(entry.person?.trim()?[{name:entry.person.trim()}]:[]);
    for(const {id,name,attendance} of linked){
      if(attendance?attendance!=='present':entry.status==='absent')continue;
      const key=id??name.toLowerCase();
      if(!map.has(key))map.set(key,{...(id?{id}:{}),name,count:0,hours:0,last:entry.date,notes:0});
      const person=map.get(key);
      person.count++;
      person.hours+=duration(entry);
      if(entry.note)person.notes++;
      if(entry.date>person.last)person.last=entry.date;
    }
  }
  return [...map.values()].map(person=>({...person,days:dayDistance(person.last,today)}))
    .sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name));
}
export function submission(term,week,row,now=Date.now()){
  if(row?.counted===0)return 'Excluded';
  if(row?.submitted_at!=null)return row.submitted_at<=due(term,week)?'On time':'Late';
  if(now<=due(term,week))return 'Not due';
  return row?.entries?.length?'Missing':'Empty';
}
export function semester(term,weeks,categories,template,now=Date.now()){
  const index=new Map(weeks.map(week=>[week.week,week]));
  const rows=Array.from({length:term.weeks},(_,i)=>{
    const week=i+1,row=index.get(week),entries=row?.entries??[];
    return {week,row,entries,counted:row?.counted!==0,total:entries.length?totals(entries,categories):null};
  });
  const counted=rows.filter(row=>row.total&&row.counted);
  const elapsed=rows.filter(row=>row.counted&&weekStart(term,row.week)<=staffDay(now).date);
  const submitted=elapsed.filter(item=>item.row?.submitted_at!=null);
  const average=select=>counted.length?counted.reduce((sum,row)=>sum+select(row.total),0)/counted.length:null;
  const minimums=average(total=>{const target=goals(total,categories);return target.of?target.met/target.of:0;});
  return {rows,counted,elapsed,submitted,onTime:submitted.filter(item=>submission(term,item.week,item.row,now)==='On time').length,
    average,minimums,standard:std(template,categories),people:peopleStats(rows.flatMap(row=>row.entries),now),
    tardies:rows.reduce((sum,row)=>sum+(row.total?.tard??0),0),absences:rows.reduce((sum,row)=>sum+(row.total?.abs??0),0)};
}

export function eventSlot(event){
  const start=staffDay(event.starts),end=event.ends==null?null:staffDay(event.ends);
  const start_minute=Math.floor(start.minute/5)*5;
  const roundedEnd=end?(end.date===start.date?Math.ceil(end.minute/5)*5:1680):start_minute+60;
  return {date:start.date,start_minute,end_minute:Math.min(1680,Math.max(start_minute+5,roundedEnd))};
}
export const weekOfDate=(term,date)=>Math.floor(dayDistance(term.start_date,date)/7)+1;
