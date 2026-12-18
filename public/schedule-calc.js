import {addDays,clock,days as weekdays,weekday} from './staff-calc.js';
import {validDate} from './coord-calc.js';

// A Team Library schedule: {start, days, categories, entries, skip?, tracks?}. Entries are keyed by ID so two
// people can add or change different activities at once. Days run from 4 AM to 4 AM, as on the timesheet.
// `days` counts every day from the first to the last, and `skip` lists the ones left out between sets of days.
// `tracks` are schedules that run side by side. An entry without a track belongs to all of them.
export const scheduleLimits={days:31,span:366,tracks:6,entries:600,categories:24,title:160,who:200,where:200,note:3000};
export const dayStart=240,dayEnd=1680;
const texts=['title','who','where','note'];
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const idPattern=/^[a-z0-9-]{1,36}$/;

export const newSchedule=()=>({start:null,days:3,categories:[
  {id:'meeting',name:'Meeting',color:'#3b74c4'},{id:'meal',name:'Meal',color:'#c9782b'},
  {id:'activity',name:'Activity',color:'#2f8f5b'},{id:'travel',name:'Travel',color:'#8050bf'},
  {id:'free',name:'Free time',color:'#7d8894'},{id:'setup',name:'Setup',color:'#b03a5b'}],entries:{}});

const only=(object,keys,optional=[])=>object&&typeof object==='object'&&!Array.isArray(object)&&
  keys.every(key=>Object.hasOwn(object,key))&&Object.keys(object).every(key=>keys.includes(key)||optional.includes(key));
const within=(value,min,max)=>Number.isInteger(value)&&value>=min&&value<=max;
export function validSchedule(value){
  if(!only(value,['start','days','categories','entries'],['skip','tracks']))return false;
  const {start,days,categories,entries,skip=[],tracks=[]}=value;
  if(start!==null&&!validDate(start)||!within(days,1,scheduleLimits.span))return false;
  if(!Array.isArray(skip)||!skip.every((day,i)=>within(day,i?skip[i-1]+1:1,days-2)))return false;
  // Two people can each add days at once, so a merged schedule may pass the editor's limit.
  if(days-skip.length>scheduleLimits.days*2)return false;
  if(!Array.isArray(tracks)||tracks.length>scheduleLimits.tracks*2||new Set(tracks.map(item=>item?.id)).size!==tracks.length||
    !tracks.every(item=>only(item,['id','name'])&&idPattern.test(item.id)&&typeof item.name==='string'&&item.name.length<=60))return false;
  if(!Array.isArray(categories)||!categories.length||categories.length>scheduleLimits.categories||
    new Set(categories.map(item=>item?.id)).size!==categories.length||
    !categories.every(item=>only(item,['id','name','color'])&&idPattern.test(item.id)&&typeof item.name==='string'&&item.name.length<=60&&/^#[0-9a-f]{6}$/i.test(item.color)))return false;
  if(!entries||typeof entries!=='object'||Array.isArray(entries))return false;
  const rows=Object.entries(entries);
  return rows.length<=scheduleLimits.entries&&rows.every(([id,entry])=>idPattern.test(id)&&
    only(entry,['day','start','end','category',...texts],['track'])&&within(entry.day,0,days-1)&&!skip.includes(entry.day)&&
    (!Object.hasOwn(entry,'track')||tracks.some(item=>item.id===entry.track))&&within(entry.start,dayStart,dayEnd-1)&&
    within(entry.end,entry.start+1,entry.start+1440)&&typeof entry.category==='string'&&entry.category.length<=36&&
    texts.every(key=>typeof entry[key]==='string'&&entry[key].length<=scheduleLimits[key]));
}

export const dayList=schedule=>{
  const skip=new Set(schedule.skip);
  return Array.from({length:schedule.days},(_,day)=>day).filter(day=>!skip.has(day));
};
export function daySets(schedule){
  const sets=[];
  for(const day of dayList(schedule)){
    const last=sets.at(-1);
    if(last&&last.first+last.days===day)last.days++;else sets.push({first:day,days:1});
  }
  return sets;
}
function showDays(schedule,list){
  const shown=new Set(list),days=Math.max(...shown)+1,skip=Array.from({length:days},(_,day)=>day).filter(day=>!shown.has(day));
  schedule.days=days;
  if(skip.length)schedule.skip=skip;else delete schedule.skip;
}
// Undefined means every schedule.
export function withTrack({track:_,...entry},track){return track?{...entry,track}:entry;}

const pick=(base,local,remote)=>same(base,local)?remote:local;
// Keep everything either person added. A change wins over a deletion, so work is never lost silently.
function mergeItems(base,local,remote,combine){
  const merged={};
  for(const id of new Set([...Object.keys(local),...Object.keys(remote)])){
    const [b,l,r]=[base[id],local[id],remote[id]];
    const item=l&&r?combine(b??{},l,r):l?(same(b,l)?undefined:l):same(b,r)?undefined:r;
    if(item)merged[id]=item;
  }
  return merged;
}
const times=({day,start,end})=>({day,start,end});
export function mergeSchedule(base,local,remote){
  const entries=mergeItems(base.entries,local.entries,remote.entries,(b,l,r)=>({
    // A move and a resize together could produce a time neither person chose.
    ...pick(times(b),times(l),times(r)),
    ...Object.fromEntries(['category',...texts].map(key=>[key,pick(b[key],l[key],r[key])])),
    ...withTrack({},pick(b.track,l.track,r.track))}));
  const index=list=>Object.fromEntries(list.map(item=>[item.id,item]));
  let {categories}=remote;
  if(!same(base.categories,local.categories)){
    const merged=mergeItems(index(base.categories),index(local.categories),index(remote.categories),(b,l,r)=>
      ({id:l.id,name:pick(b.name,l.name,r.name),color:pick(b.color,l.color,r.color)}));
    categories=[...new Set([...local.categories,...remote.categories].map(item=>item.id))].map(id=>merged[id]).filter(Boolean);
    if(!categories.length)({categories}=local);
  }
  const merged={start:pick(base.start,local.start,remote.start),days:pick(base.days,local.days,remote.days),categories,entries};
  const all=[base,local,remote];
  if(all.some(item=>item.skip)){
    const shown=all.map(item=>new Set(dayList(item)));
    showDays(merged,Array.from({length:Math.max(...all.map(item=>item.days))},(_,day)=>day).filter(day=>pick(...shown.map(set=>set.has(day)))));
  }
  const lists=all.map(item=>item.tracks??[]),known=Object.assign({},...lists.map(index));
  const kept=same(lists[0],lists[1])?index(lists[2]):mergeItems(...lists.map(index),(b,l,r)=>({id:l.id,name:pick(b.name,l.name,r.name)}));
  // Adding to a schedule outlives someone else removing it.
  for(const {track} of Object.values(entries))if(track&&!kept[track])kept[track]=known[track];
  const tracks=[...new Set([...lists[1],...lists[2],...lists[0]].map(item=>item.id))].map(id=>kept[id]).filter(Boolean);
  if(tracks.length)merged.tracks=tracks;
  return fitDays(merged);
}
// Another edit can remove a day or a schedule while someone adds to it.
export function fitDays(schedule){
  showDays(schedule,[...dayList(schedule),...Object.values(schedule.entries).map(entry=>entry.day)]);
  for(const [id,entry] of Object.entries(schedule.entries))
    if(entry.track&&!schedule.tracks?.some(item=>item.id===entry.track))schedule.entries[id]=withTrack(entry);
  return schedule;
}

// Undo stores only what one step changed, so it leaves a colleague's later edits alone.
const settings=['start','days','skip','categories','tracks'];
export function scheduleChange(before,after){
  const change={before:{entries:{}},after:{entries:{}}};
  let found=false;
  for(const key of settings)if(!same(before[key],after[key])){
    change.before[key]=before[key];change.after[key]=structuredClone(after[key]);found=true;
  }
  for(const id of new Set([...Object.keys(before.entries),...Object.keys(after.entries)]))if(!same(before.entries[id],after.entries[id])){
    change.before.entries[id]=before.entries[id]??null;change.after.entries[id]=structuredClone(after.entries[id]??null);found=true;
  }
  return found?change:null;
}
export function joinChanges(first,next){
  const join=(a,b)=>({...a,...b,entries:{...a.entries,...b.entries}});
  return {before:join(next.before,first.before),after:join(first.after,next.after)};
}
// Returns the IDs it changed, or null when someone has since changed everything it would restore.
export function applyChange(schedule,expected,target){
  const ids=[];
  let applied=false;
  for(const key of settings)if(Object.hasOwn(target,key)&&same(schedule[key],expected[key])){
    if(target[key]===undefined)delete schedule[key];else schedule[key]=structuredClone(target[key]);
    applied=true;
  }
  for(const [id,entry] of Object.entries(target.entries)){
    if(!same(schedule.entries[id]??null,expected.entries[id]??null))continue;
    if(entry)schedule.entries[id]=structuredClone(entry);
    else delete schedule.entries[id];
    ids.push(id);applied=true;
  }
  if(applied)fitDays(schedule);
  return applied?ids:null;
}

// Shift activities together. `days` and `tracks` count columns, so a move can cross skipped days.
// Null means one would start outside the schedule.
export function shiftEntries(schedule,ids,minutes,{days=0,tracks=0}={}){
  const list=dayList(schedule),order=(schedule.tracks??[]).map(item=>item.id);
  const moved=ids.map(id=>{
    const entry=schedule.entries[id],over=Math.floor((entry.start-dayStart+minutes)/1440);
    const day=list[list.indexOf(entry.day)+days]+over,start=entry.start+minutes-over*1440;
    const next={...entry,day,start,end:start+entry.end-entry.start};
    return [id,tracks&&entry.track?{...next,track:order[order.indexOf(entry.track)+tracks]}:next];
  });
  return moved.every(([,entry])=>list.includes(entry.day)&&(!Object.hasOwn(entry,'track')||entry.track))?moved:null;
}
// Rebuild the days from `sets` of {from, first, days}. `from` is the set's current first day, and `place` can
// rearrange the days in it. Activities follow their set. False means the sets overlap or cover too much.
export function placeSets(schedule,sets){
  const order=[...sets].sort((a,b)=>a.first-b.first);
  if(!order.length)return false;
  const shift=order[0].first,end=order.at(-1).first+order.at(-1).days-shift;
  if(order.some((set,i)=>set.days<1||i&&set.first<order[i-1].first+order[i-1].days)||end>scheduleLimits.span||
    order.reduce((sum,set)=>sum+set.days,0)>Math.max(scheduleLimits.days,dayList(schedule).length))return false;
  const old=daySets(schedule);
  for(const [id,entry] of Object.entries(schedule.entries)){
    const {first}=old.find(set=>entry.day<set.first+set.days),set=sets.find(each=>each.from===first);
    const at=set?(set.place??(day=>day))(entry.day-first):null;
    if(at===null||at>=set.days)delete schedule.entries[id];else entry.day=set.first+at-shift;
  }
  showDays(schedule,order.flatMap(set=>Array.from({length:set.days},(_,i)=>set.first+i-shift)));
  if(schedule.start)schedule.start=addDays(schedule.start,shift);
  return true;
}
export const ownSets=schedule=>daySets(schedule).map(set=>({...set,from:set.first}));
// Later days in the same set move by one, into the gap before the next set. A new or deleted first day
// changes when the set starts, so its other dates stay put.
function resizeSet(schedule,day,change){
  return placeSets(schedule,ownSets(schedule).map(set=>day>=set.first&&day<set.first+set.days?{...set,...change(set,day-set.first)}:set).filter(set=>set.days));
}
export const insertDay=(schedule,day,after=false)=>resizeSet(schedule,day,(set,at)=>{
  if(after)at++;
  return {first:set.first-(at?0:1),days:set.days+1,place:i=>i<at?i:i+1};
});
export const removeDay=(schedule,day)=>resizeSet(schedule,day,(set,at)=>
  ({first:set.first+(at?0:1),days:set.days-1,place:i=>i===at?null:i<at?i:i-1}));
// Leave one day out. Every other date stays the same.
export function skipDay(schedule,day){
  for(const [id,entry] of Object.entries(schedule.entries))if(entry.day===day)delete schedule.entries[id];
  showDays(schedule,dayList(schedule).filter(each=>each!==day));
}

// Add a schedule beside the others. The first time, what is already planned goes to the first one unless it
// is shared. `copy` is the ID of a schedule to start from, or true for the first.
export function addTrack(schedule,{name,first,share=false,copy=null}){
  const id=crypto.randomUUID(),tracks=schedule.tracks??[];
  if(tracks.length<2){
    const own={id:tracks[0]?.id??crypto.randomUUID(),name:first};
    tracks[0]=own;
    if(copy===true)copy=own.id;
    if(!share)for(const [key,entry] of Object.entries(schedule.entries))schedule.entries[key]=withTrack(entry,own.id);
  }
  schedule.tracks=[...tracks,{id,name}];
  if(copy)for(const entry of Object.values(schedule.entries))
    if(entry.track===copy)schedule.entries[crypto.randomUUID()]=withTrack(structuredClone(entry),id);
  return id;
}
export function removeTrack(schedule,id){
  schedule.tracks=schedule.tracks.filter(item=>item.id!==id);
  const single=schedule.tracks.length<2;
  for(const [key,entry] of Object.entries(schedule.entries)){
    if(entry.track===id)delete schedule.entries[key];
    else if(single)schedule.entries[key]=withTrack(entry);
  }
  if(single)delete schedule.tracks;
}

export const dayDate=(schedule,day)=>schedule.start?addDays(schedule.start,day):null;
export const dayName=(schedule,day)=>schedule.start?weekdays[weekday(dayDate(schedule,day))]:'Day '+(day+1);
const longDate=new Intl.DateTimeFormat('en-US',{timeZone:'UTC',month:'long',day:'numeric',year:'numeric'});
export const dayLabel=(schedule,day)=>dayName(schedule,day)+(schedule.start?', '+longDate.format(Date.parse(dayDate(schedule,day)+'T00:00:00Z')):'');
export function timeSpan({start,end}){
  const from=clock(start),to=clock(end);
  return (from.slice(-2)===to.slice(-2)&&end-start<720?from.slice(0,-3):from)+' – '+to;
}
export const byTime=([idA,a],[idB,b])=>a.day-b.day||a.start-b.start||b.end-a.end||idA.localeCompare(idB);
export function agenda(schedule){
  const order=new Map(schedule.tracks?.map((item,i)=>[item.id,i+1])),rank=([,entry])=>order.get(entry.track)??0;
  return dayList(schedule).map(day=>({day,label:dayLabel(schedule,day),entries:Object.entries(schedule.entries).filter(([,entry])=>entry.day===day)
    .sort((a,b)=>a[1].start-b[1].start||rank(a)-rank(b)||byTime(a,b))}));
}
// A printed calendar shows whole hours around what is planned, at least eight, and up to seven days a page.
// Days with `tracks` schedules side by side take more room. A day never splits across pages.
export function printLayout(days,parts,tracks=1){
  let from=Math.floor(Math.min(...parts.map(part=>part.start_minute),dayEnd)/60)*60;
  let to=Math.ceil(Math.max(...parts.map(part=>part.end_minute),dayStart)/60)*60;
  if(!parts.length)[from,to]=[480,1320];
  to=Math.min(dayEnd,Math.max(to,from+480));from=Math.min(from,to-480);
  const pages=Math.ceil(days/(tracks>1?Math.max(1,Math.floor(8/tracks)):7)),size=Math.ceil(days/pages);
  return {from,to,pages:Array.from({length:pages},(_,i)=>({first:i*size,last:Math.min(days,(i+1)*size)})).filter(page=>page.first<page.last)};
}
export function scheduleRows(schedule){
  const types=new Map(schedule.categories.map(item=>[item.id,item.name]));
  const tracks=schedule.tracks?.length>1?new Map(schedule.tracks.map(item=>[item.id,item.name])):null;
  return [['Day','Date',...(tracks?['Schedule']:[]),'Start','End','Activity','Type','Who','Where','Notes'],...agenda(schedule).flatMap(({day,entries})=>entries.map(([,entry])=>
    [dayName(schedule,day),dayDate(schedule,day)??'',...(tracks?[tracks.get(entry.track)??'All']:[]),clock(entry.start),clock(entry.end),entry.title||types.get(entry.category)||'',types.get(entry.category)??'',entry.who,entry.where,entry.note]))];
}
