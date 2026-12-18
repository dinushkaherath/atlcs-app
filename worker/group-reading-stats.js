import {RequestError} from './common.js';
import {json} from './http.js';
import {communityUsersSQL} from './community-membership.js';
import {expandGetRootedReading} from '../public/bible-references.js';
import {getRootedStart,getRootedWeeks} from '../public/get-rooted-schedule.js';

const dayMs=86400000;
export const readingCelebrationSender='@reading-plan';
const isoDay=timestamp=>new Date(timestamp).toISOString().slice(0,10);
const dayNumber=date=>Date.parse(date+'T00:00:00Z');

async function groupPlan(db,group){
  const id=group.reading_plan_id;
  if(id==='get-rooted'){
    const defaults=getRootedWeeks.flatMap((days,week)=>days.map((reading,day)=>
      [isoDay(getRootedStart+(week*7+day)*dayMs),reading]));
    const {results}=await db.prepare('SELECT date,reading FROM reading_schedule').all();
    return {name:'Get Rooted',entries:[...defaults,...results.map(row=>[row.date,row.reading])]};
  }
  if(id.startsWith('preset:')){
    const row=await db.prepare('SELECT name,entries FROM reading_plans WHERE id=?').bind(id.slice(7)).first();
    return row?{name:row.name,entries:JSON.parse(row.entries)}:null;
  }
  const row=await db.prepare("SELECT value FROM account_content WHERE user_id=? AND kind='reading-plan' AND item=?").bind(group.owner,id).first();
  return JSON.parse(row?.value??'null');
}

function streak(readings,today,complete){
  let count=0;
  for(let i=readings.length-1;i>=0;i--){
    const {date}=readings[i];
    if(date>today||date===today&&!complete(date))continue;
    if(!complete(date))break;
    count++;
  }
  return count;
}

async function collectGroupStats(db,group,user,asset){
  if(!group.joined)throw new RequestError('Join this group to view its reading progress.',403);
  if(!group.reading_plan_id)throw new RequestError('This group has no reading plan.',404);
  const plan=await groupPlan(db,group);
  if(!plan)return {stats:{available:false},mineDates:new Set()};
  const zone=group.zone||'America/New_York';
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(Date.now()).map(p=>[p.type,p.value]));
  const today=parts.year+'-'+parts.month+'-'+parts.day;
  const books=await asset('books');
  const readings=[...new Map(plan.entries)].sort(([a],[b])=>a.localeCompare(b)).flatMap(([date,label])=>{
    const marks=[...new Set(expandGetRootedReading(label,books).map(({book,chapter})=>book+':'+chapter))];
    return marks.length?[{date,label,marks}]:[];
  });
  const due=readings.filter(r=>r.date<=today);
  const recent=readings.filter(r=>r.date<today).slice(-7);
  // Only complete scheduled days for this plan and current eligible members.
  // Individual completion dates remain internal; only today's status and aggregate totals are returned.
  const schedule=readings.map(({date,marks})=>({date,marks}));
  const {results}=await db.prepare(`WITH people AS (
      SELECT m.user_id,COALESCE(NULLIF(p.name,''),'ACS member') AS name,m.user_id=? AS mine
      FROM members m JOIN (${communityUsersSQL}) eligible USING(user_id) LEFT JOIN profiles p USING(user_id)
      WHERE m.group_id=? AND EXISTS(SELECT 1 FROM members WHERE group_id=? AND user_id=?)
    ), schedule AS (
      SELECT value->>'$.date' AS date,value->'$.marks' AS marks FROM json_each(?)
    ), completed AS (
      SELECT p.user_id,s.date FROM people p JOIN account_content c ON c.user_id=p.user_id AND c.kind='reading-progress'
      JOIN schedule s ON c.item=?||'|'||s.date
      WHERE NOT EXISTS(SELECT 1 FROM json_each(s.marks) k WHERE COALESCE(json_extract(c.value,'$."'||k.value||'"'),0)=0)
    )
    SELECT p.name,p.mine,JSON_GROUP_ARRAY(c.date) FILTER (WHERE c.date IS NOT NULL) AS dates
      FROM people p LEFT JOIN completed c USING(user_id)
      GROUP BY p.user_id ORDER BY p.mine DESC,p.name COLLATE NOCASE,p.user_id`)
    .bind(user,group.id,group.id,user,JSON.stringify(schedule),group.reading_plan_id).all();
  if(!results.length||!results.some(row=>row.mine))throw new RequestError('Join this group to view its reading progress.',403);
  const members=results.length;
  const counts=new Map();
  let mineDates=new Set();
  const todayMembers=results.map(row=>{
    const dates=new Set(JSON.parse(row.dates));
    for(const date of dates)counts.set(date,(counts.get(date)??0)+1);
    if(row.mine)mineDates=dates;
    return {name:row.name,mine:Boolean(row.mine),completed:dates.has(today)};
  });
  const count=date=>counts.get(date)??0;
  const complete=date=>count(date)===members;
  const metric=days=>({completed:days.reduce((sum,{date})=>sum+count(date),0),total:members*days.length});
  const progress=metric(readings);
  const reading=readings.find(r=>r.date===today);
  const start=dayNumber(today)-new Date(dayNumber(today)).getUTCDay()*dayMs;
  const weekDays=Array.from({length:7},(_,i)=>isoDay(start+i*dayMs));
  const weekReadings=readings.filter(r=>weekDays.includes(r.date));
  const priorStart=isoDay(start-7*dayMs),priorEnd=isoDay(dayNumber(today)-7*dayMs);
  const thisWeekToDate=metric(weekReadings.filter(r=>r.date<=today));
  const previousWeekToDate=metric(readings.filter(r=>r.date>=priorStart&&r.date<=priorEnd));
  return {mineDates,stats:{available:true,name:plan.name,date:today,zone,
    today:reading?{label:reading.label,completed:count(today),members:todayMembers}:null,
    progress,throughToday:metric(due),consistency:{...metric(recent),days:recent.length},
    memberCount:members,groupStreak:streak(readings,today,complete),
    personalStreak:streak(readings,today,date=>mineDates.has(date)),
    perfectDays:due.filter(r=>complete(r.date)).length,
    chapters:readings.reduce((sum,r)=>sum+count(r.date)*r.marks.length,0),
    remainingDays:readings.filter(r=>r.date>today).length,
    weekly:{...metric(weekReadings),days:weekDays.map(date=>({date,
      scheduled:weekReadings.some(r=>r.date===date),completed:count(date)})),
      throughToday:thisWeekToDate,previousThroughToday:previousWeekToDate}}};
}

export async function groupReadingStats(db,group,user,asset){
  return json((await collectGroupStats(db,group,user,asset)).stats);
}

// Called after an actual progress sync. Use a reserved sender (never an account)
// and the existing unique message token to make concurrent completions idempotent.
export async function celebrateReadingProgress(db,user,changedItems,asset){
  const plans=new Map();
  for(const item of changedItems){
    const split=item.lastIndexOf('|'),plan=item.slice(0,split);
    if(!plans.has(plan))plans.set(plan,new Set());
    plans.get(plan).add(item.slice(split+1));
  }
  const {results:groups}=await db.prepare(`SELECT g.*,r.plan_id AS reading_plan_id,1 AS joined
    FROM members m JOIN groups g ON g.id=m.group_id JOIN reading_plan_groups r ON r.group_id=g.id
    WHERE m.user_id=? AND m.user_id IN (${communityUsersSQL}) AND r.plan_id IN (SELECT value FROM json_each(?))`)
    .bind(user,JSON.stringify([...plans.keys()])).all();
  for(const group of groups){
    try{
      const {stats,mineDates}=await collectGroupStats(db,group,user,asset);
      const changed=plans.get(group.reading_plan_id);
      if(!stats.available||stats.memberCount<2||![...changed].some(date=>mineDates.has(date)))continue;
      const events=[];
      if(stats.progress.total&&stats.progress.completed===stats.progress.total)
        events.push(['finished','The whole group has completed the reading plan! Well done reading together.']);
      // Pick only the highest reached milestone, including batched/concurrent syncs.
      const n=stats.progress.completed;
      const milestone=n>=100?Math.floor(n/100)*100:n>=50?50:n>=25?25:0;
      if(milestone)events.push(['milestone:'+milestone,'Together, the group has reached '+milestone+' daily readings. Keep reading together!',milestone]);
      if(changed.has(stats.date)&&stats.today?.completed===stats.memberCount)
        events.push(['day:'+stats.date,'Everyone marked today’s reading complete!']);
      for(const [key,body,level] of events){
        const prefix='reading:'+group.id+':milestone:';
        await db.prepare(`INSERT INTO messages(group_id,user_id,body,created,client_token)
          SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM members WHERE group_id=? AND user_id=?)
          AND ? IN (${communityUsersSQL})
          ${level?`AND NOT EXISTS(SELECT 1 FROM messages WHERE group_id=? AND user_id=?
            AND client_token GLOB ? AND CAST(substr(client_token,?) AS INTEGER)>=?)`:''}
          ON CONFLICT(user_id,client_token) DO NOTHING`).bind(group.id,readingCelebrationSender,body,Date.now(),
          'reading:'+group.id+':'+key,group.id,user,user,
          ...(level?[group.id,readingCelebrationSender,prefix+'*',prefix.length+1,level]:[])).run();
      }
    }catch(error){console.warn('Reading group celebration failed.',error.name);}
  }
}
