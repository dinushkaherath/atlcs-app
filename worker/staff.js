import {populateStaffTimesheets} from './staff-onboarding.js';
import {staffNoticeWrite} from './staff-notifications.js';
import {staffCoordRoute} from './staff-coord.js';
import {RequestError} from './common.js';
import {groupId,payload,short} from './http.js';
import {canManage,isStaff,isStaffCoach,requireManagement,staffRoleKeys} from './roles.js';
import {appointmentCategoryId,addDays,attendance,currentWeek,dayDistance,due,eventSlot,goals,groups,hours,staffDay,peopleStats,semester,submission,weekday,weekOfDate,weekStart} from '../public/staff-calc.js';
import {visibleStudent,appointmentProjection,withStudents,studentRecordId,staffStudentsRoute,lastMeetingSql,studentAssignedSql} from './staff-students.js';
import {csvRows} from '../public/csv.js';
import {standardCategories,standardSchedule} from './staff-standard.js';

const response=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store'}});
const conflict=current=>response({error:'This record changed. Review the current values and try again.',current},409);
const fail=(message,status=400)=>{throw new RequestError(message,status);};
const all=async(db,sql,...args)=>(await db.prepare(sql).bind(...args).all()).results;
const one=(db,sql,...args)=>db.prepare(sql).bind(...args).first();
const stmt=(db,sql,...args)=>db.prepare(sql).bind(...args);
const uuid=()=>crypto.randomUUID();
const endedEvent='published=1 AND archived_at IS NULL AND trashed_at IS NULL AND COALESCE(ends,starts)<?';
const id=value=>groupId.test(value??'')?value:fail('Invalid staff record ID.');
const integer=(value,min,max)=>Number.isInteger(value)&&value>=min&&value<=max?value:fail('A number is out of range.');
const revision=value=>integer(value,0,Number.MAX_SAFE_INTEGER-1);
const required=(value,max)=>short(value,max)||fail('Enter a name.');
const bool=value=>typeof value==='boolean'||value===0||value===1?Number(value):fail('Choose yes or no.');
const iso=value=>{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value))||addDays(value,0)!==value)fail('Choose a valid date.');
  return value;
};
const staffUsersSql=`SELECT a.user_id AS id,COALESCE(NULLIF(p.name,''), 'Staff '||substr(a.user_id,1,8)) AS name,
  EXISTS(SELECT 1 FROM media_admins WHERE user_id=a.user_id) AS admin,
  EXISTS(SELECT 1 FROM application_roles WHERE user_id=a.user_id AND role=?) AS coach
  FROM accounts a LEFT JOIN profiles p USING(user_id)
  WHERE EXISTS(SELECT 1 FROM application_roles WHERE user_id=a.user_id AND role IN (?,?,?))`;
const staffUsersArgs=[staffRoleKeys[2],...staffRoleKeys];
const staffUsers=db=>all(db,staffUsersSql+' ORDER BY name COLLATE NOCASE,id',...staffUsersArgs);
const participantTermsSql=`SELECT t.*, EXISTS(SELECT 1 FROM staff_weeks w WHERE w.term_id=t.id AND w.user_id=?)
  OR EXISTS(SELECT 1 FROM staff_schedule_entries e WHERE e.term_id=t.id AND e.user_id=?) AS participated
  FROM staff_terms t`;
const activeTerm=db=>one(db,'SELECT * FROM staff_terms WHERE active=1');
const termById=async(db,value)=>{
  const term=await one(db,'SELECT * FROM staff_terms WHERE id=?',id(value));
  if(!term)fail('The term could not be found.',404);
  return term;
};
const categories=(db,user)=>all(db,`SELECT * FROM staff_categories WHERE owner_id IS NULL OR owner_id=?
  ORDER BY CASE group_name WHEN 'dlp' THEN 0 WHEN 'serving' THEN 1 WHEN 'church' THEN 2 ELSE 3 END,position,code`,user);
const defaults={sleep:7.5,hour_format:'dec',default_template_id:null,revision:0};
const settings=async(db,user)=>await one(db,'SELECT user_id,sleep,hour_format,default_template_id,revision FROM staff_settings WHERE user_id=?',user)??defaults;
function joinBlocks(templates,blocks){
  const by=new Map(templates.map(template=>[template.id,{...template,blocks:[]}]));
  for(const block of blocks)by.get(block.template_id)?.blocks.push(block);
  return [...by.values()];
}
async function templates(db,user){
  const [parents,blocks]=await Promise.all([
    all(db,'SELECT * FROM staff_templates WHERE owner_id IS NULL OR owner_id=? ORDER BY owner_id,updated_at,id',user),
    all(db,`SELECT b.* FROM staff_template_blocks b JOIN staff_templates t ON t.id=b.template_id
      WHERE t.owner_id IS NULL OR t.owner_id=? ORDER BY weekday,start_minute,id`,user)
  ]);
  return joinBlocks(parents,blocks);
}
const defaultTemplate=(list,prefs,user)=>list.find(t=>t.id===prefs.default_template_id&&t.owner_id===user)
  ??list.find(t=>t.owner_id===user)??list.find(t=>t.team_default)??list.find(t=>!t.owner_id);
const blankWeek=(user,term,week)=>({user_id:user,term_id:term,week,sickness:0,fatigue:0,notes:'',counted:1,submitted_at:null,revision:0});
const selectSchedule=(extra='')=>`SELECT e.*,${extra}c.code,c.name,c.color,c.group_name,c.counts_serving,
  CASE WHEN c.counts_serving THEN (SELECT json_extract(w.day_statuses,'$."'||e.date||'"') FROM staff_weeks w
    WHERE w.user_id=e.user_id AND w.term_id=e.term_id AND w.week=e.week) END AS day_status,${appointmentProjection()}
  FROM staff_schedule_entries e LEFT JOIN staff_categories c ON c.id=e.category_id`;
const scheduleSelect=selectSchedule();
const weekRows=(db,user,term,viewer=user)=>db.batch([
  stmt(db,'SELECT * FROM staff_weeks WHERE user_id=? AND term_id=? ORDER BY week',user,term),
  stmt(db,`${scheduleSelect} WHERE e.user_id=? AND term_id=? ORDER BY e.date,e.start_minute,e.id`,viewer,user,term)
]).then(([weeks,entries])=>weeks.results.map(row=>({...row,entries:entries.results.filter(entry=>entry.week===row.week).map(withStudents)})));
async function readWeek(db,user,term,week){
  const [rows,entries]=await db.batch([
    stmt(db,'SELECT * FROM staff_weeks WHERE user_id=? AND term_id=? AND week=?',user,term,week),
    stmt(db,`${scheduleSelect} WHERE e.user_id=? AND term_id=? AND week=? ORDER BY e.date,e.start_minute,e.id`,user,user,term,week)
  ]);
  return {...(rows.results[0]??blankWeek(user,term,week)),entries:entries.results.map(withStudents)};
}

function validateTime(value){
  const start=integer(value.start_minute,240,1675),end=integer(value.end_minute,start+5,start+1440);
  if(start%5||end%5)fail('Use 5-minute times.');
  return [start,end];
}
function activity(value,allowed,previous){
  const [start_minute,end_minute]=validateTime(value);
  const category_id=id(value.category_id);
  if(!allowed.some(category=>category.id===category_id&&(!category.archived_at||previous?.category_id===category_id)))fail('Choose an available category.');
  return {start_minute,end_minute,category_id,title:short(value.title,160),note:short(value.note,3000),person:short(value.person,120)};
}
const categoryRevisionGuard=`NOT EXISTS(SELECT 1 FROM json_each(?) reviewed
  LEFT JOIN staff_categories c ON c.id=reviewed.key WHERE c.revision IS NOT reviewed.value)`;
function categoryRevisions(items,categories){
  const used=new Set(items.map(item=>item.category_id));
  return JSON.stringify(Object.fromEntries(categories.filter(c=>used.has(c.id)).map(c=>[c.id,c.revision])));
}
function seedWeek(db,keys,check='1',args=[]){
  return stmt(db,`INSERT INTO staff_weeks(user_id,term_id,week,revision) SELECT ?,?,?,0 WHERE ${check}
    ON CONFLICT(user_id,term_id,week) DO NOTHING`,...keys,...args);
}
function entryInsert(db,entries,check,args){
  return stmt(db,`INSERT INTO staff_entries(id,user_id,term_id,week,date,start_minute,end_minute,overnight_minutes,category_id,title,note,person,status,source,event_id,additional_staff,revision,updated_at)
    SELECT value->>'id',value->>'user_id',value->>'term_id',value->>'week',value->>'date',value->>'start_minute',min(1680,value->>'end_minute'),max(0,(value->>'end_minute')-1680),
      value->>'category_id',value->>'title',value->>'note',value->>'person',value->>'status',value->>'source',value->>'event_id',value->'staffIds',1,?
    FROM json_each(?) WHERE ${check}
    ON CONFLICT(id) DO UPDATE SET date=excluded.date,start_minute=excluded.start_minute,end_minute=excluded.end_minute,overnight_minutes=excluded.overnight_minutes,
      category_id=excluded.category_id,title=excluded.title,note=excluded.note,person=excluded.person,status=excluded.status,event_id=excluded.event_id,additional_staff=excluded.additional_staff,
      revision=staff_entries.revision+1,updated_at=excluded.updated_at
    WHERE staff_entries.user_id=excluded.user_id AND staff_entries.term_id=excluded.term_id AND staff_entries.week=excluded.week`,
  Date.now(),JSON.stringify(entries),...args);
}
function studentOutcome(value){
  const attendance=value?.attendance??null,rescheduled_at=value?.rescheduled_at??null;
  if(attendance!==null&&!['present','canceled','rescheduled'].includes(attendance))fail('Choose a valid student attendance status.');
  if(attendance==='rescheduled'){
    if(typeof rescheduled_at!=='string'||!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(rescheduled_at))fail('Enter the rescheduled date and time.');
    iso(rescheduled_at.slice(0,10));
  }else if(rescheduled_at!==null)fail('Choose Rescheduled to set a new date and time.');
  return {attendance,rescheduled_at};
}
async function validateEntryChanges(db,user,term,previous,changes,permitted){
  const {week}=previous;
  if(!Array.isArray(changes)||changes.length<1||changes.length>672)fail('Choose up to 672 activities.');
  const existing=new Map(previous.entries.map(entry=>[entry.id,entry]));
  const deleted=[],upsert=[],seen=new Set();
  for(const change of changes){
    const entryId=id(change?.id),old=existing.get(entryId);
    if(old&&old.organizer_id!==user)fail('Only the organizer can edit this shared activity.',403);
    const staffIds=change.staffIds??old?.staffIds??[];
    if(!Array.isArray(staffIds)||staffIds.length>30||staffIds.includes(user)||
      staffIds.some(person=>typeof person!=='string'||!groupId.test(person))||new Set(staffIds).size!==staffIds.length)fail('Choose up to 30 other staff members.');
    if(seen.has(entryId))fail('Each activity can be changed once.');
    seen.add(entryId);
    if(revision(change.revision)!==(old?.revision??0))return null;
    if(change.remove){if(!old)fail('Activity could not be found.',404);deleted.push(entryId);continue;}
    if(!attendance.includes(change.status))fail('Choose a valid attendance status.');
    const date=iso(change.date);
    if(weekOfDate(term,date)!==week)fail('Choose a day in this week.');
    const data=activity(change,permitted,old),category=permitted.find(item=>item.id===data.category_id);
    if(change.studentIds!==undefined&&(!Array.isArray(change.studentIds)||change.studentIds.length>30))fail('Choose up to 30 students per appointment.');
    const oldLinks=old?.students?.map(student=>student.id)??[];
    const studentIds=category.is_appointment?[...new Set((change.studentIds??oldLinks).map(studentRecordId))]:[];
    if(change.studentIds?.length&&!category.is_appointment)fail('Choose an appointment category to link students.');
    if(category.id===appointmentCategoryId&&!studentIds.length)fail('Select at least one student for Appointment.');
    const outcomes=change.studentOutcomes;
    if(outcomes!==undefined&&(!outcomes||typeof outcomes!=='object'||Array.isArray(outcomes)||
      Object.keys(outcomes).some(key=>!studentIds.includes(key))))fail('Choose a linked student for attendance.');
    const links=studentIds.map(student_id=>{
      const value=outcomes&&Object.hasOwn(outcomes,student_id)?outcomes[student_id]:old?.students?.find(student=>student.id===student_id);
      return {entry_id:entryId,student_id,...studentOutcome(value)};
    });
    const event_id=old?.event_id??(change.event_id?id(change.event_id):null);
    if(event_id&&!old?.event_id){
      const event=await one(db,'SELECT starts,ends FROM hub_events WHERE id=? AND published=1 AND archived_at IS NULL AND trashed_at IS NULL',event_id);
      if(!event||eventSlot(event).date!==date)fail('Choose a published event on this activity date.');
    }
    upsert.push({...data,id:entryId,user_id:user,term_id:term.id,week,date,event_id,
      status:change.status,links,staffIds,newStaff:staffIds.filter(person=>!old?.staffIds?.includes(person)),newStudents:studentIds.filter(id=>!oldLinks.includes(id)),
      source:old?.source??(change.restore_source==='template'?'template':'manual')});
  }
  if(previous.entries.length-deleted.length+upsert.filter(entry=>!existing.has(entry.id)).length>672)fail('This week has reached its activity limit.');
  return {deleted,upsert,fresh:upsert.filter(entry=>!existing.has(entry.id)).map(entry=>entry.id)};
}

// A staff member added to someone else's activity marks only their own status. Their
// projected revision is the activity's revision plus their own status revision.
async function setParticipantStatus(db,user,entryId,status,expected){
  const own=`(SELECT revision FROM staff_entry_participants WHERE entry_id=e.id AND user_id=?)`;
  const open=`EXISTS(SELECT 1 FROM staff_weeks w WHERE w.user_id=? AND w.term_id=e.term_id AND w.week=e.week AND w.submitted_at IS NULL)`;
  const [,write]=await db.batch([
    stmt(db,`INSERT INTO staff_entry_participants(entry_id,user_id,status,revision)
      SELECT e.id,?,'planned',0 FROM staff_entries e WHERE e.id=? AND ? IN (SELECT value FROM json_each(e.additional_staff))
      ON CONFLICT(entry_id,user_id) DO NOTHING`,user,entryId,user),
    stmt(db,`UPDATE staff_entry_participants SET status=?,revision=revision+1 WHERE entry_id=? AND user_id=? AND EXISTS(
      SELECT 1 FROM staff_entries e WHERE e.id=? AND e.revision+${own}=? AND ${open})`,status,entryId,user,entryId,user,expected,user),
    stmt(db,`UPDATE staff_weeks SET revision=revision+1 WHERE changes()=1 AND user_id=? AND (term_id,week) IN
      (SELECT term_id,week FROM staff_entries WHERE id=?)`,user,entryId)
  ]);
  if(write.meta.changes)return response({status,revision:expected+1});
  const current=await one(db,`SELECT e.status,e.revision,w.submitted_at FROM staff_schedule_entries e JOIN staff_weeks w USING(user_id,term_id,week)
    WHERE e.id=? AND e.user_id=?`,entryId,user);
  if(!current)fail('Activity could not be found.',404);
  if(current.submitted_at!=null)fail('Unsubmit the week before editing it.',423);
  return conflict(current);
}

async function setEntryStatus(db,user,entryId,body){
  if(!attendance.includes(body.status))fail('Choose a valid activity status.');
  const expected=revision(body.revision);
  const owner=await one(db,'SELECT user_id FROM staff_entries WHERE id=?',entryId);
  if(owner&&owner.user_id!==user)return setParticipantStatus(db,user,entryId,body.status,expected);
  const [write]=await db.batch([
    stmt(db,`UPDATE staff_entries SET status=?,revision=revision+1,updated_at=? WHERE id=? AND user_id=? AND revision=?
      AND EXISTS (SELECT 1 FROM staff_weeks w WHERE w.user_id=staff_entries.user_id AND w.term_id=staff_entries.term_id
        AND w.week=staff_entries.week AND w.submitted_at IS NULL)`,body.status,Date.now(),entryId,user,expected),
    stmt(db,`UPDATE staff_weeks SET revision=revision+1 WHERE changes()=1 AND user_id=? AND (term_id,week) IN
      (SELECT term_id,week FROM staff_entries WHERE id=? AND user_id=?)`,user,entryId,user)
  ]);
  if(write.meta.changes)return response({status:body.status,revision:expected+1});
  const current=await one(db,`SELECT e.status,e.revision,w.submitted_at FROM staff_entries e JOIN staff_weeks w USING(user_id,term_id,week)
    WHERE e.id=? AND e.user_id=?`,entryId,user);
  if(!current)fail('Activity could not be found.',404);
  if(current.submitted_at!=null)fail('Unsubmit the week before editing it.',423);
  return conflict(current);
}

async function markStudent(db,user,entryId,studentId,body){
  if(!Object.hasOwn(body,'attendance'))fail('Choose an attendance status.');
  const {attendance,rescheduled_at}=studentOutcome(body),expected=revision(body.revision);
  const [updated]=await db.batch([
    stmt(db,`UPDATE staff_entries SET revision=revision+1,updated_at=? WHERE id=? AND
      revision+(CASE WHEN user_id=? THEN 0 ELSE COALESCE((SELECT revision FROM staff_entry_participants WHERE entry_id=staff_entries.id AND user_id=?),0) END)=? AND
      (user_id=? OR ? IN (SELECT value FROM json_each(additional_staff)))
      AND EXISTS(SELECT 1 FROM staff_entry_students es JOIN staff_students s ON s.id=es.student_id WHERE es.entry_id=? AND s.id=? AND ${visibleStudent})
      AND EXISTS(SELECT 1 FROM staff_weeks w WHERE (w.user_id,w.term_id,w.week)=(staff_entries.user_id,staff_entries.term_id,staff_entries.week) AND submitted_at IS NULL)`,
      Date.now(),entryId,user,user,expected,user,user,entryId,studentId,user),
    stmt(db,'UPDATE staff_entry_students SET attendance=?,rescheduled_at=? WHERE entry_id=? AND student_id=? AND changes()=1',attendance,rescheduled_at,entryId,studentId),
    stmt(db,'UPDATE staff_weeks SET revision=revision+1 WHERE changes()=1 AND (user_id,term_id,week) IN (SELECT user_id,term_id,week FROM staff_entries WHERE id=?)',entryId)
  ]);
  if(!updated.meta.changes)fail('The appointment changed, is locked, or is unavailable. Refresh Today before trying again.',409);
  return response({revision:expected+1,attendance,rescheduled_at});
}

async function editEntryWeeks(db,user,term,patches,notify=()=>{}){
  if(!Array.isArray(patches)||!patches.length||patches.length>term.weeks)fail('Choose weeks in the current term.');
  const reviewed=patches.map(patch=>({
    week:integer(patch?.week,1,term.weeks),revision:revision(patch?.revision),changes:patch.changes,notes:patch.notes===undefined?null:short(patch.notes,6000)
  }));
  const weeks=reviewed.map(patch=>patch.week);
  if(new Set(weeks).size!==weeks.length)fail('Each week can be changed once.');
  const [stored,permitted]=await Promise.all([
    weeks.length===1?readWeek(db,user,term.id,weeks[0]).then(row=>[row]):weekRows(db,user,term.id),categories(db,user)
  ]);
  const rows=weeks.map(week=>stored.find(row=>row.week===week)??{...blankWeek(user,term.id,week),entries:[]});
  const single=rows.length===1;
  const current=()=>single?rows[0]:rows;
  if(reviewed.some((patch,i)=>patch.revision!==rows[i].revision))return conflict(current());
  if(rows.some(row=>row.submitted_at!==null))return response({error:'Unsubmit the week before editing it.',current:current()},423);

  const changes=await Promise.all(reviewed.map((patch,i)=>patch.notes!==null&&Array.isArray(patch.changes)&&!patch.changes.length?{deleted:[],upsert:[],fresh:[]}:validateEntryChanges(db,user,term,rows[i],patch.changes,permitted)));
  if(changes.some(change=>!change))return conflict(current());
  const deleted=changes.flatMap(change=>change.deleted),upsert=changes.flatMap(change=>change.upsert),fresh=changes.flatMap(change=>change.fresh);
  const newStaff=[...new Set(upsert.flatMap(entry=>entry.newStaff))];
  const studentIds=[...new Set(upsert.flatMap(entry=>entry.newStudents))];
  if(new Set(fresh).size!==fresh.length)fail('Each new activity needs its own ID.');
  const reviewedJson=JSON.stringify(reviewed.map(({week,revision,notes})=>({week,revision,notes})));
  const reviewedEvents=reviewed.flatMap(patch=>patch.changes.filter(change=>change.event_revision!==undefined)
    .map(change=>({id:id(change.event_id),revision:revision(change.event_revision)})));
  const eventGuard=reviewedEvents.length?`AND NOT EXISTS(SELECT 1 FROM json_each(?) r LEFT JOIN hub_events e ON e.id=r.value->>'id'
    WHERE e.revision IS NOT r.value->>'revision' OR e.published<>1 OR e.archived_at IS NOT NULL OR e.trashed_at IS NOT NULL)`:'';
  const guard=`${categoryRevisionGuard} ${eventGuard} AND EXISTS(SELECT 1 FROM staff_terms WHERE id=? AND revision=?)
    AND NOT EXISTS(SELECT 1 FROM json_each(?) AS review LEFT JOIN staff_weeks w
      ON w.user_id=? AND w.term_id=? AND w.week=review.value->>'week'
      WHERE COALESCE(w.revision,0)<>review.value->>'revision' OR w.submitted_at IS NOT NULL)
    AND NOT EXISTS(SELECT 1 FROM staff_entries WHERE id IN (SELECT value FROM json_each(?)))
    AND (SELECT count(*) FROM staff_students WHERE archived_at IS NULL AND id IN (SELECT value FROM json_each(?)))=?
    AND (SELECT count(DISTINCT user_id) FROM application_roles WHERE role IN (?,?,?) AND user_id IN (SELECT value FROM json_each(?)))=?`;
  const args=[categoryRevisions(upsert,permitted),...(reviewedEvents.length?[JSON.stringify(reviewedEvents)]:[]),term.id,term.revision,reviewedJson,user,term.id,JSON.stringify(fresh),JSON.stringify(studentIds),studentIds.length,...staffRoleKeys,JSON.stringify(newStaff),newStaff.length];
  const keys=[user,term.id];
  const range='user_id=? AND term_id=? AND week IN (SELECT value FROM json_each(?))';
  const weekList=JSON.stringify(weeks);
  const writes=[stmt(db,`INSERT INTO staff_weeks(user_id,term_id,week,revision) SELECT ?,?,value,0 FROM json_each(?) WHERE ${guard}
    ON CONFLICT(user_id,term_id,week) DO NOTHING`,...keys,weekList,...args)];
  if(deleted.length)writes.push(stmt(db,`DELETE FROM staff_entries WHERE ${range} AND id IN (SELECT value FROM json_each(?)) AND ${guard}`,
    ...keys,weekList,JSON.stringify(deleted),...args));
  const links=upsert.flatMap(entry=>entry.links);
  if(upsert.length)writes.push(stmt(db,`DELETE FROM staff_entry_students WHERE entry_id IN (
    SELECT id FROM staff_entries WHERE ${range} AND id IN (SELECT value FROM json_each(?))) AND (entry_id,student_id) NOT IN (
      SELECT value->>'entry_id',value->>'student_id' FROM json_each(?)) AND EXISTS(SELECT 1 FROM staff_students s WHERE s.id=staff_entry_students.student_id AND ${visibleStudent}) AND ${guard}`,
    ...keys,weekList,JSON.stringify(upsert.map(entry=>entry.id)),JSON.stringify(links),user,...args));
  const bump=writes.length;
  writes.push(stmt(db,`UPDATE staff_weeks SET revision=revision+1,notes=COALESCE((SELECT value->>'notes' FROM json_each(?) WHERE value->>'week'=staff_weeks.week),notes) WHERE ${range} AND ${guard}`,reviewedJson,...keys,weekList,...args));
  if(upsert.length){
    // All reviewed weeks were bumped together. A concurrent revision or ID
    // collision leaves the entire batch untouched, including student links.
    writes.push(entryInsert(db,upsert,'changes()=?',[weeks.length]));
    if(links.length)writes.push(stmt(db,`INSERT INTO staff_entry_students(entry_id,student_id,attendance,rescheduled_at)
      SELECT value->>'entry_id',value->>'student_id',value->>'attendance',value->>'rescheduled_at' FROM json_each(?) WHERE changes()>0
      ON CONFLICT(entry_id,student_id) DO UPDATE SET attendance=excluded.attendance,rescheduled_at=excluded.rescheduled_at`,JSON.stringify(links)));
  }
  const affected=new Set(),previousEntries=new Map(rows.flatMap(row=>row.entries.map(entry=>[entry.id,entry])));
  for(const key of deleted)for(const person of previousEntries.get(key)?.staffIds??[])affected.add(person);
  for(const entry of upsert){
    const old=previousEntries.get(entry.id),oldStaff=old?.staffIds??[];
    if(!entry.staffIds.length&&!oldStaff.length)continue;
    if(old&&['title','date','category_id','start_minute','end_minute','status'].every(key=>old[key]===entry[key])&&
      oldStaff.length===entry.staffIds.length&&oldStaff.every(person=>entry.staffIds.includes(person)))continue;
    for(const person of [...oldStaff,...entry.staffIds])affected.add(person);
  }
  let updatedWeeks;
  try{
    updatedWeeks=affected.size?await staffNoticeWrite(db,writes,notify,'team_schedule','Shared schedule updated',user,
      ' updated a shared timesheet activity.','#team/sheet','SELECT value AS user_id FROM json_each(?)',[JSON.stringify([...affected])],bump):
      (await db.batch(writes))[bump];
  }
  catch(error){
    if(/unique constraint.*staff_entries.user_id.*staff_entries.event_id/i.test(error.message))
      return response({error:'This event is already on your calendar.',current:current()},409);
    throw error;
  }
  const saved=single?[await readWeek(db,user,term.id,weeks[0])]:await weekRows(db,user,term.id);
  const updated=weeks.map(week=>saved.find(row=>row.week===week)??{...blankWeek(user,term.id,week),entries:[]});
  const result=single?updated[0]:updated;
  return updatedWeeks.meta.changes===weeks.length?response(result):conflict(result);
}

async function editWeek(db,user,term,week,body,action,notify){
  const previous=await readWeek(db,user,term.id,week),expected=revision(body.revision);
  if(previous.revision!==expected)return conflict(previous);
  if(previous.submitted_at!==null&&action!=='unsubmit')return response({error:'Unsubmit this week to edit it.',current:previous},423);
  if(action==='unsubmit'&&previous.submitted_at===null)return response(previous);
  const keys=[user,term.id,week];
  let fields,args;
  if(action==='submit'||action==='unsubmit'){
    fields=['submitted_at=?'];
    args=[action==='submit'?Date.now():null];
  }else if(action==='day-status'){
    const date=iso(body.date);
    if(weekOfDate(term,date)!==week||!['','off','sick'].includes(body.status))fail('Choose a day in this week and a valid day status.');
    const path='$."'+date+'"';
    fields=[body.status?'day_statuses=json_set(day_statuses,?,?)':'day_statuses=json_remove(day_statuses,?)'];
    args=body.status?[path,body.status]:[path];
  }else{
    fields=['sickness=?','fatigue=?','notes=?','counted=?'];
    args=[integer(body.sickness,0,999),integer(body.fatigue,0,999),short(body.notes,6000),bool(body.counted)];
  }
  const lock=action==='unsubmit'?'AND submitted_at IS NOT NULL':'AND submitted_at IS NULL';
  const writes=[seedWeek(db,keys),
    stmt(db,`UPDATE staff_weeks SET ${[...fields,'revision=revision+1'].join(',')} WHERE user_id=? AND term_id=? AND week=? AND revision=? ${lock}`,
      ...args,...keys,expected)];
  let result;
  if(action==='day-status'&&body.status&&!JSON.parse(previous.day_statuses??'{}')[body.date]){
    const {date,minute}=staffDay();
    const audience=pickupSource(`SELECT DISTINCT user_id FROM application_roles WHERE role IN (?,?,?)`);
    result=await staffNoticeWrite(db,writes,notify,'team_coverage','Appointment coverage needed',user,' needs appointment coverage on '+body.date+'. Open Today to review.','#team/today',
      `SELECT DISTINCT recipient.user_id ${audience} AND away.user_id=? AND e.date=? AND e.term_id=? AND e.week=?`,
      [...staffRoleKeys,date,date,minute,user,body.date,term.id,week]);
  }else result=(await db.batch(writes)).at(-1);
  const current=await readWeek(db,user,term.id,week);
  return result.meta.changes?response(current):conflict(current);
}

function termFields(body){
  const start=iso(body.start_date);
  if(weekday(start)!==0)fail('Week 1 must start on a Sunday.');
  return [required(body.name,100),start,integer(body.weeks,1,30)];
}

async function standardSetup(db,user,body){
  const fields=termFields(body),now=Date.now(),key=uuid();
  const presets=await checkedWeeklyPresets(db,body.presets??[],fields[2]);
  const noTerm='NOT EXISTS(SELECT 1 FROM staff_terms WHERE active=1)';
  const noCategories='NOT EXISTS(SELECT 1 FROM staff_categories WHERE owner_id IS NULL AND archived_at IS NULL)';
  const incomplete=`(${noTerm} OR ${noCategories})`;
  const cats=standardCategories.map(category=>({...category,id:category.code==='APT'?appointmentCategoryId:uuid()}));
  const blocks=standardSchedule.flatMap(({days,...activity})=>{
    const repeat_id=uuid();
    return days.map(weekday=>({...activity,id:uuid(),repeat_id,weekday}));
  });
  const results=await db.batch([
    stmt(db,`INSERT INTO staff_templates(id,name,revision,updated_at,team_default)
      SELECT ?,'Regular week',1,?,1 WHERE ${incomplete}
      AND NOT EXISTS(SELECT 1 FROM staff_templates WHERE team_default=1)`,key,now),
    stmt(db,`INSERT INTO staff_categories(id,code,name,group_name,color,min_hours,counts_serving,is_appointment,position,revision)
      SELECT value->>'id',value->>'code',value->>'name',value->>'group_name',value->>'color',
        value->>'min_hours',value->>'counts_serving',(value->>'code') IN ('SHP','APT'),value->>'position',1 FROM json_each(?) AS seed
      WHERE ${incomplete} AND NOT EXISTS(SELECT 1 FROM staff_categories c
        WHERE c.owner_id IS NULL AND c.archived_at IS NULL AND c.code=seed.value->>'code') ON CONFLICT(id) DO NOTHING`,JSON.stringify(cats)),
    stmt(db,`INSERT INTO staff_terms(id,name,start_date,weeks,active,revision,updated_at,updated_by,weekly_presets)
      SELECT ?,?,?,?,1,1,?,?,? WHERE ${noTerm} AND ${validPresets}`,uuid(),...fields,now,user,presets,presets),
    stmt(db,`INSERT INTO staff_template_blocks(id,template_id,weekday,start_minute,end_minute,category_id,title,note,person,repeat_id)
      SELECT value->>'id',?,value->>'weekday',value->>'start_minute',value->>'end_minute',c.id,
        value->>'title','','',value->>'repeat_id'
      FROM json_each(?) AS seed JOIN staff_categories c ON c.code=seed.value->>'code'
        AND c.owner_id IS NULL AND c.archived_at IS NULL
      WHERE EXISTS(SELECT 1 FROM staff_templates WHERE id=?)`,key,JSON.stringify(blocks),key),
    ...populateStaffTimesheets(db)
  ]);
  return response({created:results.some(result=>result.meta.changes>0)});
}

// Validate the shared-template references again in the write transaction.
const validPresets=`NOT EXISTS(SELECT 1 FROM json_each(?) p WHERE p.value<>'empty'
  AND NOT EXISTS(SELECT 1 FROM staff_templates t WHERE t.id=p.value AND t.owner_id IS NULL))`;
async function checkedWeeklyPresets(db,values,weeks){
  if(!Array.isArray(values)||values.length>weeks)fail('Choose a weekly preset for a week within the term.');
  const presets=JSON.stringify(values.map(value=>value===null||value==='empty'?value:id(value)));
  if(!(await one(db,`SELECT ${validPresets} AS valid`,presets)).valid)fail('Choose a shared team template for each weekly preset.');
  return presets;
}

async function saveTermPresets(db,user,key,body){
  const term=await termById(db,key),expected=revision(body.revision);
  if(term.revision!==expected)return conflict(term);
  const presets=await checkedWeeklyPresets(db,body.presets,term.weeks);
  const [result]=await db.batch([stmt(db,`UPDATE staff_terms SET weekly_presets=?,updated_at=?,updated_by=?,revision=revision+1
    WHERE id=? AND revision=? AND ${validPresets}`,presets,Date.now(),user,key,expected,presets),
    ...populateStaffTimesheets(db,null,key)]);
  const current=await termById(db,key);
  return result.meta.changes?response(current):conflict(current);
}

async function saveTerm(db,identity,body){
  const user=identity.userId;
  if(!identity.admin&&!body.id)fail('Administrator access required to create a term.',403);
  const key=body.id?id(body.id):uuid();
  const previous=await one(db,'SELECT * FROM staff_terms WHERE id=?',key);
  if(!previous&&!identity.admin)fail('Administrator access required to create a term.',403);
  const expected=revision(body.revision);
  if((previous?.revision??0)!==expected)return conflict(previous);
  if(!identity.admin&&(body.presets!==undefined||(body.active!==undefined&&Boolean(body.active)!==Boolean(previous.active))))
    fail('Administrator access required to change term activation or weekly presets here.',403);
  const [name,start,weeks]=termFields(body);
  const dueDay=integer(body.due_weekday??1,0,6),dueMinute=integer(body.due_minute??1439,0,1439),now=Date.now();
  const active=await activeTerm(db);
  const activate=identity.admin&&(body.active!==false||!active||active.id===key);
  if(activate&&(active?.id??null)!==(body.active_id??null))return conflict(active);
  const savedPresets=previous?.weekly_presets==null?null:JSON.stringify(JSON.parse(previous.weekly_presets).slice(0,weeks));
  const presets=body.presets===undefined?(previous?savedPresets:'[]'):await checkedWeeklyPresets(db,body.presets,weeks);
  const values=[name,start,weeks,dueDay,dueMinute,now,user,presets];
  const safe=`NOT EXISTS(SELECT 1 FROM staff_weeks WHERE term_id=? AND (week>? OR ?<>?))`;
  const activeCheck='(SELECT id FROM staff_terms WHERE active=1) IS ?';
  const writes=previous?[
    stmt(db,`UPDATE staff_terms SET name=?,start_date=?,weeks=?,due_weekday=?,due_minute=?,updated_at=?,updated_by=?,weekly_presets=?,revision=revision+1
      WHERE id=? AND revision=? AND ${validPresets} AND ${safe} ${activate?'AND '+activeCheck:''}`,...values,key,expected,presets,key,weeks,start,previous.start_date,...(activate?[active?.id??null]:[]))
  ]:[
    stmt(db,`INSERT INTO staff_terms(id,name,start_date,weeks,due_weekday,due_minute,updated_at,updated_by,weekly_presets,active,revision)
      SELECT ?,?,?,?,?,?,?,?,?,0,1 WHERE ${activeCheck} AND ${validPresets}`,key,...values,active?.id??null,presets)
  ];
  if(activate&&active?.id!==key){
    writes.push(stmt(db,'UPDATE staff_terms SET active=0,revision=revision+1,updated_at=?,updated_by=? WHERE active=1 AND changes()>0',now,user));
    // With no prior active row, the first insert is the only eligible term.
    writes.push(stmt(db,'UPDATE staff_terms SET active=1 WHERE id=? AND NOT EXISTS(SELECT 1 FROM staff_terms WHERE active=1)',key));
  }
  const [result]=await db.batch([...writes,...populateStaffTimesheets(db,null,key,!previous)]),current=await one(db,'SELECT * FROM staff_terms WHERE id=?',key);
  if(!result.meta.changes&&previous?.revision===current?.revision)return response({error:'A term with saved weeks must retain their dates and week numbers.',current},409);
  return result.meta.changes?response(current):conflict(current);
}

async function saveCategory(db,identity,body){
  const user=body.scope==='team'?null:identity.userId;
  const key=body.id?id(body.id):uuid(),expected=revision(body.revision);
  const previous=await one(db,'SELECT * FROM staff_categories WHERE id=? AND owner_id IS ?',key,user);
  if((previous?.revision??0)!==expected)return conflict(previous);
  const code=required(body.code,5).toUpperCase(),name=required(body.name,100),group=body.group_name;
  if(!/^[\p{L}\p{N}]{1,5}$/u.test(code)||!groups.some(([key])=>key===group)||!/^#[a-f0-9]{6}$/i.test(body.color))fail('Choose a valid code, group and color.');
  if(!identity.admin&&group!=='personal'&&group!==previous?.group_name)
    fail('Administrator access required to add categories outside Personal activities.',403);
  const min=body.min_hours;
  if(min!=null&&(!Number.isFinite(min)||min<0||min>168))fail('Minimum hours must be between 0 and 168.');
  const pos=integer(body.position,0,1000000),archived=body.archived?Date.now():null;
  if(key===appointmentCategoryId&&body.is_appointment!=null&&!bool(body.is_appointment))fail('Appointment requires student links.');
  const values=[code,name,group,body.color,min??null,Number(group!=='personal'),bool(body.is_appointment??previous?.is_appointment??0),pos,archived];
  let result;
  try{
    const change=previous?stmt(db,`UPDATE staff_categories SET code=?,name=?,group_name=?,color=?,min_hours=?,
      counts_serving=?,is_appointment=?,position=?,archived_at=?,revision=revision+1 WHERE id=? AND owner_id IS ? AND revision=?`,...values,key,user,expected)
      :stmt(db,`INSERT INTO staff_categories(code,name,group_name,color,min_hours,counts_serving,is_appointment,position,archived_at,id,owner_id,revision)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,1)`,...values,key,user);
    result=user===null&&previous?.archived_at&&!archived?(await db.batch([change,...populateStaffTimesheets(db)]))[0]:await change.run();
  }catch(error){if(/unique/i.test(error.message))fail('That category code is already in use.',409);throw error;}
  const current=await one(db,'SELECT * FROM staff_categories WHERE id=? AND owner_id IS ?',key,user);
  return result.meta.changes?response(current):conflict(current);
}

async function categoryChange(db,identity,body){
  const source=await one(db,'SELECT * FROM staff_categories WHERE id=?',id(body.source));
  if(!source||source.archived_at)fail('Choose an active source category.');
  if(source.owner_id?source.owner_id!==identity.userId:!identity.admin)fail('Category access required.',403);
  const split=body.mode==='split';
  if(split&&!identity.admin&&source.group_name!=='personal')fail('Administrator access required to split categories outside Personal activities.',403);
  if(!split&&body.mode!=='merge')fail('Choose merge or split.');
  const entries='FROM staff_entries e JOIN staff_weeks w USING(user_id,term_id,week) WHERE e.category_id=? AND (? IS NULL OR e.user_id=?)';
  const blocks='FROM staff_template_blocks b JOIN staff_templates t ON t.id=b.template_id WHERE b.category_id=? AND (? IS NULL OR t.owner_id=?)';
  const scope=[source.id,source.owner_id,source.owner_id];
  if(body.titlesOnly){
    const rows=await all(db,`SELECT e.title ${entries} UNION SELECT b.title ${blocks} ORDER BY title`,...scope,...scope);
    return response(rows.map(row=>row.title));
  }
  const target=split?null:await one(db,'SELECT * FROM staff_categories WHERE id=? AND archived_at IS NULL',id(body.target));
  if(!split&&(!target||target.id===source.id||target.owner_id!==source.owner_id))fail('Choose a destination in the same scope.');
  const code=value=>{
    const result=required(value,5).toUpperCase();
    if(!/^[\p{L}\p{N}]{1,5}$/u.test(result))fail('Choose a valid category code.');
    return result;
  };
  const minimum=value=>Number.isFinite(value)&&value>=0&&value<=168?value:fail('Choose minimum hours from 0 to 168.');
  const name=required(body.name,100),min=minimum(body.min);
  const keep=split?{name:required(body.keepName,100),code:code(body.keepCode),min:minimum(body.keepMin)}:null;
  const newCode=split?code(body.code):null;
  if(split&&(!Array.isArray(body.titles)||body.titles.some(t=>typeof t!=='string')||newCode===keep.code))fail('Review the titles and category codes.');
  const titles=JSON.stringify(split?body.titles:[]);
  const filter=split?' AND title IN (SELECT value FROM json_each(?))':'';
  const args=split?[...scope,titles]:scope;
  const es=entries+filter,bs=blocks+filter;
  // Include membership as well as parent revisions so newly matching rows invalidate review.
  // json() keeps each nested array as JSON; SQLite versions differ on carrying the JSON subtype out of a subquery.
  const snapshot=`SELECT json_array(
    json((SELECT json_group_array(json_array(id,revision) ORDER BY id) FROM staff_categories WHERE id IN (?,?))),
    json((SELECT json_group_array(json_array(e.id,e.revision,w.revision,w.submitted_at,e.user_id,e.term_id,e.week) ORDER BY e.id) ${es})),
    json((SELECT json_group_array(json_array(b.id,t.id,t.revision) ORDER BY b.id) ${bs}))) AS state`;
  const params=[source.id,target?.id??source.id,...args,...args];
  const {state}=await one(db,snapshot,...params);
  const [categories,activities,templateBlocks]=JSON.parse(state);
  if(!categories.some(([key,rev])=>key===source.id&&rev===source.revision)||
    target&&!categories.some(([key,rev])=>key===target.id&&rev===target.revision))return conflict(null);
  const weeks=new Map(activities.map(([, , ,locked,...key])=>[JSON.stringify(key),locked]));
  if(target?.id===appointmentCategoryId&&(templateBlocks.length||await one(db,`SELECT 1 ${es} AND NOT EXISTS(SELECT 1 FROM staff_entry_students es WHERE es.entry_id=e.id) LIMIT 1`,...args)))fail('Every Appointment needs a linked student.');
  const counts={weeks:weeks.size,entries:activities.length,submitted:[...weeks.values()].filter(v=>v!==null).length,
    templates:new Set(templateBlocks.map(([,key])=>key)).size};
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([state,name,min,keep,newCode,titles,body.mode,source.id,target?.id])));
  const token=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
  if(body.token===undefined)return response({counts,token});
  if(body.token!==token)return conflict(null);
  const destination=target?.id??uuid(),now=Date.now();
  // A stale snapshot makes the first statement fail, rolling back the whole D1 batch.
  const writes=[stmt(db,`SELECT CASE WHEN state=? THEN 1 ELSE json('stale category preview') END FROM (${snapshot})`,state,...params)];
  if(split){
    writes.push(stmt(db,'UPDATE staff_categories SET code=?,name=?,min_hours=?,revision=revision+1 WHERE id=?',keep.code,keep.name,keep.min,source.id),
      stmt(db,`INSERT INTO staff_categories(id,owner_id,code,name,min_hours,group_name,color,counts_serving,is_appointment,position,revision)
        SELECT ?,owner_id,?,?,?,group_name,color,counts_serving,is_appointment,position+1,1 FROM staff_categories WHERE id=?`,destination,newCode,name,min,source.id));
  }else{
    writes.push(stmt(db,'UPDATE staff_categories SET archived_at=?,revision=revision+1 WHERE id=?',now,source.id),
      stmt(db,'UPDATE staff_categories SET name=?,min_hours=?,revision=revision+1 WHERE id=?',name,min,destination));
  }
  writes.push(stmt(db,`UPDATE staff_weeks SET revision=revision+1 WHERE (user_id,term_id,week) IN (SELECT e.user_id,e.term_id,e.week ${es})`,...args),
    stmt(db,`UPDATE staff_templates SET updated_at=?,revision=revision+1 WHERE id IN (SELECT t.id ${bs})`,now,...args),
    stmt(db,`UPDATE staff_entries SET category_id=?,updated_at=?,revision=revision+1 WHERE id IN (SELECT e.id ${es})`,destination,now,...args),
    stmt(db,`UPDATE staff_template_blocks SET category_id=? WHERE id IN (SELECT b.id ${bs})`,destination,...args),
    stmt(db,'INSERT INTO management_audit(actor_id,target_id,action,detail,created) VALUES(?,?,?,?,?)',
      identity.userId,source.id,'staff_category_'+body.mode,JSON.stringify({destination,...counts}),now));
  try{await db.batch(writes);}catch(error){
    if(/malformed JSON|unique constraint/i.test(error.message))return conflict(null);
    throw error;
  }
  return response({counts});
}

async function orderCategories(db,owner,body){
  if(!Array.isArray(body.items)||body.items.length!==2)fail('Choose two categories.');
  const items=body.items.map(row=>({id:id(row.id),revision:revision(row.revision),position:integer(row.position,0,1000000)}));
  if(items[0].id===items[1].id)fail('Choose two different categories.');
  const data=JSON.stringify(items);
  const result=await stmt(db,`UPDATE staff_categories SET revision=revision+1,
    position=(SELECT value->>'position' FROM json_each(?) WHERE value->>'id'=staff_categories.id)
    WHERE owner_id IS ? AND id IN (SELECT value->>'id' FROM json_each(?))
    AND 2=(SELECT count(*) FROM json_each(?) i JOIN staff_categories c ON c.id=i.value->>'id'
      WHERE c.owner_id IS ? AND c.revision=i.value->>'revision' AND c.archived_at IS NULL)`,
    data,owner,data,data,owner).run();
  const current=await all(db,`SELECT * FROM staff_categories WHERE owner_id IS ? AND id IN (SELECT value->>'id' FROM json_each(?))`,owner,data);
  return result.meta.changes===2?response(current):conflict(current);
}

async function saveSettings(db,user,body){
  const expected=revision(body.revision),sleep=body.sleep,format=body.hour_format,template=body.default_template_id??null;
  if(!Number.isFinite(sleep)||sleep<0||sleep>14||!['dec','hm'].includes(format))fail('Choose valid sleep hours and time format.');
  if(template&&!await one(db,'SELECT id FROM staff_templates WHERE id=? AND owner_id=?',id(template),user))fail('Choose one of your templates.');
  const result=await stmt(db,`INSERT INTO staff_settings(user_id,sleep,hour_format,default_template_id,revision)
    SELECT ?,?,?,?,1 WHERE ?=0 OR EXISTS(SELECT 1 FROM staff_settings WHERE user_id=? AND revision=?)
    ON CONFLICT(user_id) DO UPDATE SET sleep=excluded.sleep,hour_format=excluded.hour_format,
      default_template_id=excluded.default_template_id,revision=staff_settings.revision+1 WHERE staff_settings.revision=?`,
  user,sleep,format,template,expected,user,expected,expected).run();
  const current=await settings(db,user);
  return result.meta.changes?response(current):conflict(current);
}

async function saveTemplate(db,identity,key,body){
  const owner=body.scope==='team'?null:identity.userId;
  if(owner===null&&!isStaffCoach(identity))fail('Player-coach access required.',403);
  const expected=revision(body.revision),list=await templates(db,identity.userId);
  const existing=list.find(item=>item.id===key);
  if(existing&&existing.owner_id!==owner)fail('You cannot change this template.',403);
  if((existing?.revision??0)!==expected)return conflict(existing??null);
  if(body.remove){
    if(!existing)fail('Template could not be found.',404);
    const referenced='SELECT 1 FROM staff_terms t,json_each(t.weekly_presets) p WHERE p.value=?';
    if(await one(db,referenced,key))fail('Choose another weekly preset for each term using this template before deleting it.',409);
    const change=stmt(db,`DELETE FROM staff_templates WHERE id=? AND owner_id IS ? AND revision=? AND NOT EXISTS(${referenced})`,key,owner,expected,key);
    const result=owner===null?(await db.batch([change,...populateStaffTimesheets(db)]))[0]:await change.run();
    return result.meta.changes?response({id:key,removed:true}):conflict((await templates(db,identity.userId)).find(t=>t.id===key)??null);
  }
  const name=required(body.name,60);
  if(!Array.isArray(body.blocks)||body.blocks.length>400)fail('Choose up to 400 template blocks.');
  const permitted=await categories(db,owner);
  const oldById=new Map((existing?.blocks??[]).map(block=>[block.id,block]));
  const usedIds=new Set();
  const blocks=body.blocks.map(block=>{
    const previous=oldById.get(block?.id),key=previous&&!usedIds.has(previous.id)?previous.id:uuid();
    usedIds.add(key);
    if(block.category_id===appointmentCategoryId)fail('Use Shepherding for template blocks. Choose Appointment and a student on the timesheet.');
    return {...activity(block,permitted,previous),id:key,weekday:integer(block.weekday,0,6),repeat_id:id(block.repeat_id)};
  });
  const now=Date.now();
  const checkedCategories=categoryRevisions(blocks,permitted);
  const first=existing
    ?stmt(db,`UPDATE staff_templates SET name=?,revision=revision+1,updated_at=? WHERE id=? AND owner_id IS ? AND revision=? AND ${categoryRevisionGuard}`,name,now,key,owner,expected,checkedCategories)
    :stmt(db,`INSERT INTO staff_templates(id,owner_id,name,revision,updated_at) SELECT ?,?,?,1,? WHERE ${categoryRevisionGuard} ON CONFLICT(id) DO NOTHING`,key,owner,name,now,checkedCategories);
  // With old blocks, a matching write always deletes at least one. With no
  // old blocks, insert before any delete so changes() still refers to the CAS.
  const hasBlocks=Boolean(existing?.blocks.length);
  const writes=[first];
  if(hasBlocks)writes.push(stmt(db,'DELETE FROM staff_template_blocks WHERE template_id=? AND changes()>0',key));
  if(blocks.length)writes.push(stmt(db,`INSERT INTO staff_template_blocks(id,template_id,weekday,start_minute,end_minute,category_id,title,note,person,repeat_id)
    SELECT value->>'id',?,value->>'weekday',value->>'start_minute',value->>'end_minute',value->>'category_id',
      value->>'title',value->>'note',value->>'person',value->>'repeat_id'
    FROM json_each(?) WHERE changes()>0`,key,JSON.stringify(blocks)));
  if(owner===null)writes.push(...populateStaffTimesheets(db));
  const [result]=await db.batch(writes),current=(await templates(db,identity.userId)).find(t=>t.id===key)??null;
  return result.meta.changes?response(current):conflict(current);
}

async function applyTemplate(db,identity,key,body,approval=null){
  const user=body.user_id===undefined?identity.userId:id(body.user_id);
  const delegated=user!==identity.userId;
  if(delegated){
    if(!isStaffCoach(identity))fail('Player-coach access required.',403);
    if(!(await staffUsers(db)).some(person=>person.id===user))fail('Staff account could not be found.',404);
  }
  const term=await termById(db,body.term_id),template=(await templates(db,user)).find(item=>item.id===key);
  if(body.term_revision!==undefined&&body.term_revision!==term.revision)return conflict(term);
  if(approval&&term.revision!==approval.term_revision)fail('The term changed. Ask your coach for a new request.',409);
  if(!template||(delegated&&template.owner_id))fail('Template could not be found.',404);
  if(template.revision!==revision(body.revision))return conflict(template);
  const mode=body.mode;
  if(!['empty-only','replace-template','replace-all'].includes(mode))fail('Choose an application mode.');
  const start=integer(body.from,1,term.weeks),end=integer(body.through,1,term.weeks);
  const rows=await weekRows(db,user,term.id,identity.userId),preview=new Map((Array.isArray(body.weeks)?body.weeks:[]).map(row=>[row.week,row.revision]));
  const range=Array.from({length:Math.abs(end-start)+1},(_,i)=>Math.min(start,end)+i);
  const before=range.map(week=>rows.find(item=>item.week===week)??{...blankWeek(user,term.id,week),entries:[]});
  if(before.some(row=>preview.get(row.week)!==row.revision))return conflict(before);
  const permitted=await categories(db,user);
  const blocks=template.blocks.filter(block=>permitted.some(category=>category.id===block.category_id&&!category.archived_at));
  if(!blocks.length)fail('Add activities with active categories to this template first.');
  const selected=before.filter(row=>row.submitted_at===null&&(mode!=='empty-only'||!row.entries.length));
  const skipped=before.filter(row=>row.submitted_at!==null).map(row=>row.week);
  if(!selected.length)return response({applied:[],skipped});
  if(selected.some(row=>blocks.length+row.entries.filter(entry=>entry.shared||mode==='replace-template'&&entry.source==='manual').length>672))fail('A week would exceed the activity limit.');
  const expected=JSON.stringify(before.map(({week,revision})=>({week,revision})));
  const weeks=JSON.stringify(selected.map(row=>row.week));
  let guard=`EXISTS(SELECT 1 FROM staff_terms WHERE id=? AND revision=?)
    AND EXISTS(SELECT 1 FROM staff_templates WHERE id=? AND revision=?)
    AND NOT EXISTS(SELECT 1 FROM json_each(?) AS review LEFT JOIN staff_weeks w
      ON w.user_id=? AND w.term_id=? AND w.week=review.value->>'week'
      WHERE COALESCE(w.revision,0)<>review.value->>'revision')`;
  const args=[term.id,term.revision,key,template.revision,expected,user,term.id];
  const dates=JSON.stringify(selected.map(({week})=>({week,start:weekStart(term,week)})));
  const batch=[];
  let proposal;
  if(delegated){
    proposal=JSON.stringify({term_id:term.id,revision:template.revision,from:start,through:end,mode,weeks:JSON.parse(expected)});
    // Decide inside the write transaction. Shared and overnight activities can
    // change without bumping the recipient's own week revision.
    const clash=`EXISTS(SELECT 1 FROM staff_schedule_entries e WHERE e.user_id=? AND (
      (e.term_id=? AND e.organizer_id=e.user_id AND e.week IN (SELECT value FROM json_each(?))
        AND (?='replace-all' OR (?='replace-template' AND e.source='template')))
      OR EXISTS(SELECT 1 FROM json_each(?) w JOIN staff_template_blocks b ON b.template_id=?
        JOIN staff_categories c ON c.id=b.category_id AND c.archived_at IS NULL
        WHERE e.date BETWEEN date(w.value->>'start','-1 day') AND date(w.value->>'start','+7 days')
        AND unixepoch(e.date)/60+e.start_minute < unixepoch(w.value->>'start')/60+1440*b.weekday+b.end_minute
        AND unixepoch(e.date)/60+e.end_minute > unixepoch(w.value->>'start')/60+1440*b.weekday+b.start_minute)))`;
    batch.push(stmt(db,`INSERT INTO staff_template_requests(id,user_id,coach_id,template_id,term_id,term_revision,proposal)
      SELECT ?,?,?,?,?,?,? WHERE ${guard} AND ${clash} ON CONFLICT DO NOTHING`,
      uuid(),user,identity.userId,key,term.id,term.revision,proposal,...args,user,term.id,weeks,mode,mode,dates,key));
    guard+=' AND NOT EXISTS(SELECT 1 FROM staff_template_requests WHERE user_id=? AND coach_id=? AND template_id=? AND term_revision=? AND proposal=?)';
    args.push(user,identity.userId,key,term.revision,proposal);
  }
  if(approval){
    guard+=' AND EXISTS(SELECT 1 FROM staff_template_requests WHERE id=? AND user_id=?)';
    args.push(approval.id,user);
  }
  const filter='user_id=? AND term_id=? AND week IN (SELECT value FROM json_each(?))';
  batch.push(stmt(db,`INSERT INTO staff_weeks(user_id,term_id,week,revision)
    SELECT ?,?,value,0 FROM json_each(?) WHERE ${guard} ON CONFLICT(user_id,term_id,week) DO NOTHING`,user,term.id,weeks,...args));
  if(mode!=='empty-only')batch.push(stmt(db,`DELETE FROM staff_entries WHERE ${filter}
    ${mode==='replace-template'?"AND source='template'":''} AND ${guard}`,user,term.id,weeks,...args));
  // Generate one v4 ID per expanded occurrence directly in the atomic batch.
  batch.push(stmt(db,`INSERT INTO staff_entries(id,user_id,term_id,week,date,start_minute,end_minute,overnight_minutes,category_id,title,note,person,status,source,revision,updated_at)
    SELECT lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-8'||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6))),
      ?,?,w.value->>'week',date(w.value->>'start','+'||b.weekday||' days'),b.start_minute,min(1680,b.end_minute),max(0,b.end_minute-1680),
      b.category_id,b.title,b.note,b.person,'planned','template',1,?
    FROM json_each(?) w CROSS JOIN staff_template_blocks b JOIN staff_categories c ON c.id=b.category_id
    WHERE b.template_id=? AND c.archived_at IS NULL AND ${guard}`,user,term.id,Date.now(),dates,key,...args));
  batch.push(stmt(db,`UPDATE staff_weeks SET revision=revision+1 WHERE ${filter} AND ${guard}`,user,term.id,weeks,...args));
  const updateIndex=batch.length-1;
  if(approval)batch.push(stmt(db,'DELETE FROM staff_template_requests WHERE id=? AND changes()=?',approval.id,selected.length));
  if(delegated)batch.push(stmt(db,'SELECT id FROM staff_template_requests WHERE user_id=? AND coach_id=? AND template_id=? AND term_revision=? AND proposal=?',user,identity.userId,key,term.revision,proposal));
  const results=await db.batch(batch);
  if(delegated&&results.at(-1).results.length)return response({requested:results.at(-1).results[0].id,applied:[],skipped});
  const current=await weekRows(db,user,term.id,identity.userId);
  return results[updateIndex].meta.changes===selected.length
    ?response({applied:current.filter(row=>selected.some(item=>item.week===row.week)),skipped})
    :conflict(current.filter(row=>range.includes(row.week)));
}

async function readVisibility(db,user){
  const [people,visibility,viewers]=await Promise.all([staffUsers(db),
    all(db,'SELECT user_id,level,revision FROM staff_timesheet_visibility'),
    all(db,'SELECT owner_id,viewer_id FROM staff_timesheet_viewers')]);
  const policy=person=>visibility.find(row=>row.user_id===person.id)??{user_id:person.id,level:'coaches',revision:0};
  const canSee=(owner,viewer)=>{
    const rule=policy(owner);
    return viewer.id===owner.id||viewer.admin||viewer.coach||rule.level==='team'||
      rule.level==='selected'&&viewers.some(row=>row.owner_id===owner.id&&row.viewer_id===viewer.id);
  };
  const own=people.find(person=>person.id===user);
  if(!own)fail('Staff access required.',403);
  const sample=person=>({id:person.id,name:person.name});
  return {
    visible:people.filter(person=>person.id!==user&&canSee(person,own)).map(sample),
    viewers:people.filter(person=>person.id!==user&&canSee(own,person)).map(sample),
    own:policy(own),
    ...(own.admin||own.coach?{people:people.map(person=>({...sample(person),...policy(person),
      selected:viewers.filter(row=>row.owner_id===person.id).map(row=>row.viewer_id)}))}:{})
  };
}

async function saveTeamVisibility(db,identity,body){
  const {level,revisions}=body;
  if(!['team','coaches'].includes(level)||!revisions||typeof revisions!=='object'||Array.isArray(revisions))
    fail('Choose a team visibility preset and review the team members.');
  const owners=Object.keys(revisions);
  if(!owners.length)fail('Choose a team with at least one member.');
  for(const owner of owners){id(owner);revision(revisions[owner]);}
  const reviewed=JSON.stringify(revisions),now=Date.now();
  // Compare the entire roster and its revisions before changing any policy.
  const [saved]=await db.batch([
    stmt(db,`WITH roster AS MATERIALIZED (
      SELECT p.id,COALESCE(v.revision,0) AS revision FROM (${staffUsersSql}) p
      LEFT JOIN staff_timesheet_visibility v ON v.user_id=p.id
    ), reviewed AS (SELECT key AS id,value AS revision FROM json_each(?))
    INSERT INTO staff_timesheet_visibility(user_id,level,revision,updated_at,updated_by)
      SELECT id,?,revision+1,?,? FROM roster WHERE (SELECT count(*) FROM roster)=?
      AND NOT EXISTS(SELECT id,revision FROM roster EXCEPT SELECT id,revision FROM reviewed)
      ON CONFLICT(user_id) DO UPDATE SET level=excluded.level,revision=excluded.revision,
        updated_at=excluded.updated_at,updated_by=excluded.updated_by`,
      ...staffUsersArgs,reviewed,level,now,identity.userId,owners.length),
    stmt(db,`INSERT INTO management_audit(actor_id,target_id,action,detail,created)
      SELECT ?,key,'staff_timesheet_visibility',?,? FROM json_each(?) WHERE changes()>0`,
      identity.userId,JSON.stringify({level,selected:[]}),now,reviewed),
    stmt(db,'DELETE FROM staff_timesheet_viewers WHERE changes()>0 AND owner_id IN (SELECT key FROM json_each(?))',reviewed)
  ]);
  const current=await readVisibility(db,identity.userId);
  return saved.meta.changes===owners.length?response(current):conflict(current);
}

async function saveVisibility(db,identity,user,body){
  const level=body.level,expected=revision(body.revision);
  if(!['coaches','team','selected'].includes(level)||!Array.isArray(body.selected)||body.selected.length>1000)fail('Choose a valid visibility setting.');
  const people=await staffUsers(db);
  if(!people.some(person=>person.id===user))fail('Staff account could not be found.',404);
  const selected=level==='selected'?[...new Set(body.selected.map(id))]:[];
  if(selected.some(viewer=>viewer===user||!people.some(person=>person.id===viewer)))fail('Choose other staff members.');
  const old=await one(db,'SELECT revision FROM staff_timesheet_visibility WHERE user_id=?',user);
  if((old?.revision??0)!==expected)return conflict(await readVisibility(db,identity.userId));
  const now=Date.now();
  const [,result]=await db.batch([
    stmt(db,`DELETE FROM staff_timesheet_viewers WHERE owner_id=? AND (SELECT revision FROM staff_timesheet_visibility WHERE user_id=?)=?`,user,user,expected),
    stmt(db,`INSERT INTO staff_timesheet_visibility(user_id,level,revision,updated_at,updated_by)
      SELECT ?,?,1,?,? WHERE ?=0 OR EXISTS(SELECT 1 FROM staff_timesheet_visibility WHERE user_id=? AND revision=?)
      ON CONFLICT(user_id) DO UPDATE SET level=excluded.level,revision=staff_timesheet_visibility.revision+1,
        updated_at=excluded.updated_at,updated_by=excluded.updated_by WHERE staff_timesheet_visibility.revision=?`,
    user,level,now,identity.userId,expected,user,expected,expected),
    stmt(db,`INSERT INTO management_audit(actor_id,target_id,action,detail,created)
      SELECT ?,?,'staff_timesheet_visibility',?,? WHERE changes()>0`,identity.userId,user,JSON.stringify({level,selected}),now),
    stmt(db,`INSERT INTO staff_timesheet_viewers(owner_id,viewer_id)
      SELECT ?,value FROM json_each(?) WHERE changes()>0`,user,JSON.stringify(selected))
  ]);
  const current=await readVisibility(db,identity.userId);
  return result.meta.changes?response(current):conflict(current);
}

async function visibleWeek(db,identity,user,term,week){
  const fullSheet=user===identity.userId||isStaffCoach(identity);
  const servingOnly=fullSheet?'':" AND c.group_name='serving'";
  const authorize=`SELECT 1 WHERE ? OR EXISTS(SELECT 1 FROM staff_timesheet_visibility v WHERE v.user_id=? AND
    (v.level='team' OR (v.level='selected' AND EXISTS(SELECT 1 FROM staff_timesheet_viewers WHERE owner_id=v.user_id AND viewer_id=?))))`;
  const [access,rows,entries,categoryRows]=await db.batch([
    stmt(db,authorize,Number(fullSheet),user,identity.userId),
    stmt(db,`SELECT w.*,COALESCE(p.name,'') AS name FROM staff_weeks w LEFT JOIN profiles p USING(user_id)
      WHERE w.user_id=? AND term_id=? AND week=?`,user,term.id,week),
    stmt(db,`${scheduleSelect} WHERE e.user_id=? AND term_id=? AND week=?${servingOnly} ORDER BY e.date,e.start_minute,e.id`,identity.userId,user,term.id,week),
    stmt(db,`SELECT c.* FROM staff_categories c WHERE (c.owner_id=? OR c.owner_id IS NULL)${servingOnly} ORDER BY position,code`,user)
  ]);
  if(!access.results.length)fail('This timesheet is private.',403);
  const [person,prefs,list,carryIn]=await Promise.all([
    one(db,'SELECT name FROM profiles WHERE user_id=?',user),settings(db,user),templates(db,user),
    all(db,`${scheduleSelect} WHERE e.user_id=? AND e.term_id=? AND e.date=? AND e.end_minute>1680${servingOnly}`,identity.userId,user,term.id,addDays(weekStart(term,week),-1))
  ]);
  const visibleCategories=new Set(categoryRows.results.map(category=>category.id));
  return response({
    ...(rows.results[0]??blankWeek(user,term.id,week)),name:person?.name||'Staff member',carryIn:carryIn.map(withStudents),
    entries:entries.results.map(withStudents),categories:categoryRows.results,settings:{sleep:prefs.sleep,hour_format:prefs.hour_format,default_template_id:prefs.default_template_id,revision:prefs.revision},standard:defaultTemplate(list,prefs,user)?.blocks?.filter(block=>fullSheet||visibleCategories.has(block.category_id)).map(({category_id,weekday,start_minute,end_minute})=>
      ({category_id,weekday,start_minute,end_minute}))??[]
  });
}

async function teamReport(db,term,exportCsv,viewer){
  const people=await staffUsers(db),today=Date.now(),week=currentWeek(term,today);
  const result=await Promise.all(people.map(async person=>{
    const [rows,cats,list,prefs]=await Promise.all([weekRows(db,person.id,term.id,viewer),categories(db,person.id),templates(db,person.id),settings(db,person.id)]);
    const report=semester(term,rows,cats,defaultTemplate(list,prefs,person.id),today);
    const weeks=report.rows.map(({week,row,total})=>({
      week,hours:total?.serving??null,standard:report.standard.serving,minimums:total?goals(total,cats):null,
      tardies:total?.tard??0,absences:total?.abs??0,submitted_at:row?.submitted_at??null,
      submission:submission(term,week,row,today),people:peopleStats(row?.entries??[],today).length
    }));
    const last=weeks[week-2];
    return {id:person.id,name:person.name,weeks,current:weeks[week-1],last:last?.submitted_at==null?(last?'Not yet':'–'):
      submission(term,last.week,{submitted_at:last.submitted_at},today),
      average:report.average(total=>total.serving),submitted:rows.filter(row=>row.submitted_at!=null).length,
      elapsed:report.elapsed.filter(row=>row.week<week).length,tardies:report.tardies,absences:report.absences,
      people:report.people.length,categoriesMatch:true};
  }));
  if(!exportCsv)return response({term,week,people:result});
  const rows=[['Person','Hours this week','Standard','Minimums met','Last week submitted','Average hours','Weeks submitted','Tardies','Absences','People met','Team categories'],
    ...result.map(person=>[person.name,person.current.hours==null?'':hours(person.current.hours),hours(person.current.standard),
      person.current.minimums?`${person.current.minimums.met}/${person.current.minimums.of}`:'',person.last,person.average==null?'':hours(person.average),
      person.submitted,person.tardies,person.absences,person.people,'Match'])];
  return new Response('\uFEFF'+csvRows(rows),{headers:{'Cache-Control':'private, no-store','Content-Type':'text/csv; charset=utf-8',
    'Content-Disposition':'attachment; filename="acs-team-timesheets.csv"'}});
}

// Both the Today card and the claim use live assignments, day marks and week locks.
const pickupSource=recipientSql=>`FROM staff_schedule_entries away JOIN staff_entries e ON e.id=away.id JOIN staff_terms t ON t.id=e.term_id AND t.active=1
  JOIN staff_categories c ON c.id=e.category_id AND c.id='${appointmentCategoryId}'
    AND EXISTS(SELECT 1 FROM staff_entry_students es WHERE es.entry_id=e.id)
  JOIN staff_weeks owner ON owner.user_id=e.user_id AND owner.term_id=e.term_id AND owner.week=e.week
  JOIN staff_weeks unavailable ON unavailable.user_id=away.user_id AND unavailable.term_id=e.term_id AND unavailable.week=e.week
  CROSS JOIN (${recipientSql}) recipient
  LEFT JOIN staff_weeks mine ON mine.user_id=recipient.user_id AND mine.term_id=e.term_id AND mine.week=e.week
  LEFT JOIN profiles p ON p.user_id=away.user_id
  WHERE away.user_id<>recipient.user_id AND e.user_id<>recipient.user_id AND e.status='planned' AND owner.submitted_at IS NULL AND mine.submitted_at IS NULL
    AND json_extract(unavailable.day_statuses,'$."'||e.date||'"') IN ('off','sick')
    AND json_extract(mine.day_statuses,'$."'||e.date||'"') IS NULL
    AND (e.date>? OR (e.date=? AND e.start_minute>=?))
    AND NOT EXISTS(SELECT 1 FROM staff_appointment_handoffs pending WHERE pending.entry_id=e.id)
    AND NOT EXISTS(SELECT 1 FROM staff_appointment_pickups picked WHERE picked.entry_id=e.id)
    AND NOT EXISTS(SELECT 1 FROM json_each(e.additional_staff) a JOIN staff_weeks w
      ON w.user_id=a.value AND w.term_id=e.term_id AND w.week=e.week WHERE w.submitted_at IS NOT NULL)
    AND (e.event_id IS NULL OR NOT EXISTS(SELECT 1 FROM staff_schedule_entries other
      WHERE other.user_id=recipient.user_id AND other.event_id=e.event_id AND other.id<>e.id))`;

const pickupFrom=pickupSource('SELECT ? AS user_id');

async function pickupAppointment(db,user,key,body,notify){
  const {date,minute}=staffDay();
  const write=stmt(db,`INSERT INTO staff_appointment_pickups(entry_id,staff_id,sender)
    SELECT e.id,recipient.user_id,away.user_id ${pickupFrom} AND e.id=? AND e.revision=? AND (? IS NULL OR away.user_id=?) ORDER BY (away.user_id=e.user_id) DESC,away.user_id LIMIT 1
    ON CONFLICT(entry_id) DO NOTHING`,user,date,date,minute,key,revision(body.revision),body.sender??null,body.sender??null);
  const result=await staffNoticeWrite(db,[write],notify,'team_coverage','Appointment picked up',user,' picked up your appointment.','#team/today',
    'SELECT sender AS user_id FROM staff_appointment_pickups WHERE entry_id=? AND staff_id=?',[key,user]);
  if(!result.meta.changes&&!await one(db,'SELECT 1 FROM staff_appointment_pickups WHERE entry_id=? AND staff_id=?',key,user)){
    fail('This appointment changed or is no longer available for pickup.',409);
  }
  return response({pickedUp:true});
}

const handoffEntries=`FROM staff_entries e JOIN staff_terms t ON t.id=e.term_id AND t.active=1
  JOIN staff_categories cat ON cat.id=e.category_id AND cat.id='${appointmentCategoryId}'
    AND EXISTS(SELECT 1 FROM staff_entry_students es WHERE es.entry_id=e.id)
  WHERE e.status='planned' AND (e.date>? OR (e.date=? AND e.start_minute>=?))
    AND NOT EXISTS(SELECT 1 FROM staff_weeks w WHERE w.term_id=e.term_id AND w.week=e.week AND w.submitted_at IS NOT NULL
      AND (w.user_id=e.user_id OR w.user_id IN (SELECT value FROM json_each(e.additional_staff))))`;
const availableRecipient=`AND NOT EXISTS(SELECT 1 FROM staff_weeks w WHERE w.user_id=? AND w.term_id=e.term_id AND w.week=e.week
  AND (w.submitted_at IS NOT NULL OR json_extract(w.day_statuses,'$."'||e.date||'"') IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM staff_schedule_entries other WHERE other.user_id=? AND other.event_id=e.event_id AND other.id<>e.id)`;
async function changeHandoff(db,user,key,action,body,notify){
  const {date,minute}=staffDay();
  let write,recipient,title,message;
  if(action!=='request'){
    const pending=await one(db,'SELECT sender,recipient FROM staff_appointment_handoffs WHERE id=?',key);
    recipient=action==='cancel'?pending?.recipient:pending?.sender;
  }
  if(action==='request'){
    recipient=id(body.recipient);
    title='Appointment handoff requested';message=' asked you to take an appointment. Open Today to accept or decline.';
    write=stmt(db,`INSERT INTO staff_appointment_handoffs(id,entry_id,sender,recipient,entry_revision)
      SELECT ?,e.id,e.user_id,?,e.revision ${handoffEntries} AND e.user_id=? AND e.id=? AND e.revision=?
      AND e.user_id<>? AND ? IN (SELECT id FROM (${staffUsersSql})) ${availableRecipient}
      ON CONFLICT(entry_id) DO NOTHING`,uuid(),recipient,date,date,minute,user,key,revision(body.revision),
      recipient,recipient,...staffUsersArgs,recipient,recipient);
  }else if(action==='accept'){
    title='Appointment handoff accepted';message=' accepted your appointment handoff.';
    write=stmt(db,`UPDATE staff_appointment_handoffs AS h SET accepted=1 WHERE h.id=? AND h.recipient=?
      AND EXISTS(SELECT 1 ${handoffEntries} AND e.id=h.entry_id AND e.user_id=h.sender AND e.revision=h.entry_revision
        ${availableRecipient})`,key,user,date,date,minute,user,user);
  }else if(action==='decline'||action==='cancel'){
    title=action==='cancel'?'Appointment handoff canceled':'Appointment handoff declined';
    message=action==='cancel'?' canceled the handoff request.':' declined your handoff. The appointment is still on your timesheet.';
    write=stmt(db,`DELETE FROM staff_appointment_handoffs WHERE id=? AND ${action==='cancel'?'sender':'recipient'}=?`,key,user);
  }else fail('Unknown handoff action.',404);
  const result=await staffNoticeWrite(db,[write],notify,'team_handoffs',title,user,message,'#team/today',
    'SELECT user_id FROM accounts WHERE user_id=?',[recipient??'']);
  if(!result.meta.changes&&action==='accept'&&await one(db,'SELECT 1 FROM staff_appointment_transfers WHERE id=? AND recipient=?',key,user))return response({ok:true});
  if(!result.meta.changes)fail('This handoff is no longer available. Refresh Today to see current appointments.',409);
  return response({ok:true});
}

const appointmentStudentNames=`(SELECT group_concat(s.name, ', ' ORDER BY s.name COLLATE NOCASE,s.id)
  FROM staff_entry_students es JOIN staff_students s ON s.id=es.student_id
  WHERE es.entry_id=e.id AND ${visibleStudent}) AS student_names`;

async function staffToday(db,identity,days){
  const now=Date.now(),{date,minute}=staffDay(now),user=identity.userId,term=await activeTerm(db);
  const week=term?weekOfDate(term,date):null;
  const [profile,schedule,overdueCandidates,students,events,carry,pickups,handoffOptions,handoffs]=await Promise.all([
    one(db,"SELECT name FROM profiles WHERE user_id=?",user),
    week&&week>=1&&week<=term.weeks?readWeek(db,user,term.id,week):null,
    term?all(db,`SELECT w.week FROM staff_weeks w WHERE user_id=? AND term_id=? AND counted=1 AND submitted_at IS NULL
      AND EXISTS(SELECT 1 FROM staff_schedule_entries e WHERE e.user_id=w.user_id AND e.term_id=w.term_id AND e.week=w.week)
      ORDER BY w.week`,user,term.id):[],
    all(db,`WITH last_meeting AS (
        SELECT s.id,s.name,s.photo_mime IS NOT NULL AS has_photo,s.photo_frame,s.revision,
          ${lastMeetingSql} AS last FROM staff_students s
        WHERE ${studentAssignedSql} AND s.archived_at IS NULL
      )
      SELECT * FROM last_meeting WHERE last IS NULL OR last<=?
      ORDER BY last IS NOT NULL,last,name COLLATE NOCASE,id LIMIT 100`,
    date,date,minute,user,user,addDays(date,-days)),
    all(db,`SELECT id,title,starts,ends,location FROM hub_events WHERE published=1 AND archived_at IS NULL AND trashed_at IS NULL
      AND COALESCE(ends,starts)>=? ORDER BY starts,id LIMIT 5`,now),
    week>=1&&week<=term?.weeks?all(db,`${selectSchedule('w.submitted_at AS locked,')}
      JOIN staff_weeks w ON w.user_id=e.user_id AND w.term_id=e.term_id AND w.week=e.week
      WHERE e.user_id=? AND e.term_id=? AND e.date=? AND e.end_minute>1680 ORDER BY e.start_minute,e.id`,user,user,term.id,addDays(date,-1)):[],
    all(db,`SELECT e.id,e.date,e.start_minute,e.end_minute+e.overnight_minutes AS end_minute,e.revision,
      ${appointmentStudentNames},away.user_id AS sender,COALESCE(NULLIF(p.name,''),'Staff member') AS organizer ${pickupFrom} ORDER BY e.date,e.start_minute,e.id`,user,user,date,date,minute),
    all(db,`SELECT e.id,e.date,e.start_minute,e.end_minute+e.overnight_minutes AS end_minute,e.title,e.revision,${appointmentStudentNames}
      ${handoffEntries} AND e.user_id=? AND NOT EXISTS(SELECT 1 FROM staff_appointment_handoffs h WHERE h.entry_id=e.id)
      ORDER BY e.date,e.start_minute,e.id`,user,date,date,minute,user),
    all(db,`SELECT h.id,h.sender,h.recipient,e.title,e.date,e.start_minute,e.end_minute+e.overnight_minutes AS end_minute,${appointmentStudentNames}
      FROM staff_appointment_handoffs h JOIN staff_entries e ON e.id=h.entry_id JOIN staff_terms t ON t.id=e.term_id AND t.active=1
      WHERE e.category_id='${appointmentCategoryId}' AND EXISTS(SELECT 1 FROM staff_entry_students es WHERE es.entry_id=e.id)
        AND (h.sender=? OR h.recipient=?) AND (e.date>? OR (e.date=? AND e.start_minute>=?))
      ORDER BY e.date,e.start_minute,h.id`,user,user,user,date,date,minute)
  ]);
  return response({date,pickups,handoffOptions,handoffs,name:profile?.name??'',term:term?.id??null,week:schedule?.week??null,revision:schedule?.revision??null,
    locked:Boolean(schedule?.submitted_at),entries:[...carry.map(withStudents).map(entry=>({...entry,
      start_minute:240,end_minute:entry.end_minute-1440,continuation:true})),...(schedule?.entries.filter(entry=>entry.date===date)??[])],
    overdue:overdueCandidates.filter(row=>now>due(term,row.week)).map(row=>row.week),students,events});
}

async function eventSeriesPreview(db,user,eventId){
  const term=await activeTerm(db);
  if(!term)fail('The term hasn’t been set up yet.',409);
  const anchor=await one(db,'SELECT series_id FROM hub_events WHERE id=? AND published=1 AND archived_at IS NULL AND trashed_at IS NULL',eventId);
  if(!anchor?.series_id)fail('This event series is unavailable.',404);
  const [events,weeks]=await Promise.all([
    all(db,`SELECT e.id,e.title,e.starts,e.ends,e.revision,entry.id AS existing,entry.revision AS entryRevision,
      entry.week AS entryWeek,entry.term_id AS entryTerm,entry.organizer_id AS organizer FROM hub_events e
      LEFT JOIN staff_schedule_entries entry ON entry.event_id=e.id AND entry.user_id=?
      WHERE e.series_id=? AND e.published=1 AND e.archived_at IS NULL AND e.trashed_at IS NULL ORDER BY e.starts,e.id`,user,anchor.series_id),
    all(db,'SELECT week,revision,submitted_at FROM staff_weeks WHERE user_id=? AND term_id=?',user,term.id)
  ]);
  const occurrences=events.flatMap(event=>{
    const slot=eventSlot(event),week=weekOfDate(term,slot.date);
    if(week<1||week>term.weeks)return [];
    const editWeek=event.entryWeek??week,sheet=weeks.find(row=>row.week===editWeek);
    const locked=event.existing&&event.organizer!==user?'Only the organizer can edit':
      event.existing&&event.entryTerm!==term.id?'Added in another term':sheet?.submitted_at?'Week submitted':'';
    return [{entryId:event.existing,entryRevision:event.entryRevision,locked,id:event.id,title:event.title,starts:event.starts,...slot,week:editWeek,revision:event.revision,weekRevision:sheet?.revision??0,
      unavailable:event.existing?'Already added':sheet?.submitted_at?'Week submitted':''}];
  });
  return response({term:term.id,occurrences});
}

async function addEvent(db,user,eventId,body){
  const [term,event]=await Promise.all([activeTerm(db),one(db,`SELECT id,title,starts,ends FROM hub_events
    WHERE id=? AND published=1 AND archived_at IS NULL AND trashed_at IS NULL`,eventId)]);
  if(!term)fail('The term hasn’t been set up yet.',409);
  if(!event)fail('This event is unavailable.',404);
  const slot=eventSlot(event),week=weekOfDate(term,slot.date);
  if(week<1||week>term.weeks)fail('This event is outside the active term.',409);
  if(body.term_id!==term.id||body.week!==week)fail('The term or event date changed. Reopen this event.',409);
  const existing=await one(db,'SELECT id,week,term_id FROM staff_schedule_entries WHERE user_id=? AND event_id=?',user,eventId);
  if(existing)return response({error:'This event is already on your calendar.',existing},409);
  const entryId=uuid();
  const saved=await editEntryWeeks(db,user,term,[{week,revision:body.revision,changes:[{
    ...slot,id:entryId,revision:0,category_id:body.category_id,event_id:eventId,title:event.title,status:'planned',
    note:body.note,start_minute:body.start_minute??slot.start_minute,end_minute:body.end_minute??slot.end_minute
  }]}]);
  if(!saved.ok)return saved;
  return response({id:entryId,term:term.id,week,row:await saved.json()},201);
}

async function recentEvents(db,identity){
  const now=Date.now(),manage=canManage(identity,'events');
  const events=await all(db,`SELECT e.id,e.title,e.starts,e.ends,e.location,e.series_id,
    COALESCE(r.reviewed,0) AS reviewed,COALESCE(r.revision,0) AS review_revision,${manage?'e.rsvp_questions':'NULL'} AS questions
    FROM hub_events e LEFT JOIN staff_event_reviews r ON r.event_id=e.id
    WHERE ${endedEvent} AND COALESCE(e.ends,e.starts)>=?
    ORDER BY e.starts DESC,e.id DESC`,now,now-30*86400000);
  return response({events:events.map(({reviewed,questions,...event})=>({
    ...event,reviewed:Boolean(reviewed),...(manage?{rsvpQuestions:JSON.parse(questions)}:{})
  }))});
}

async function setEventReviewed(db,identity,eventId,body){
  requireManagement(identity,'events');
  if(typeof body.reviewed!=='boolean')fail('Choose whether the event was reviewed.');
  const expected=body.revision===undefined?null:revision(body.revision);
  const result=await one(db,`INSERT INTO staff_event_reviews(event_id,reviewed,revision)
    SELECT id,?,1 FROM hub_events WHERE id=? AND ${endedEvent}
    AND (? IS NULL OR coalesce((SELECT revision FROM staff_event_reviews WHERE event_id=?),0)=?)
    ON CONFLICT(event_id) DO UPDATE SET reviewed=excluded.reviewed,revision=revision+1 RETURNING revision`,
    Number(body.reviewed),eventId,Date.now(),expected,eventId,expected);
  if(!result)fail('This event changed or is no longer available for review.',expected===null?404:409);
  return response({reviewed:body.reviewed,revision:result.revision});
}

export async function staffRoute(request,db,identity,notify=()=>{}){
  try{return await handleStaffRoute(request,db,identity,notify);}
  catch(error){
    if(/Shared event already logged/.test(error.message))fail('A participant already has this event on their calendar.',409);
    if(/Shared staff week submitted/.test(error.message))fail('A participating staff member has submitted this week. Unsubmit it before changing the shared activity.',423);
    throw error;
  }
}
async function handleStaffRoute(request,db,identity,notify){
  if(!isStaff(identity))fail('Staff access required.',403);
  const url=new URL(request.url),[route,a,b,c,d]=url.pathname.split('/').slice(3),method=request.method,user=identity.userId;
  if(url.pathname==='/api/staff/calendar-link'){
    if(method==='DELETE'){
      await stmt(db,'DELETE FROM staff_calendar_links WHERE user_id=?',user).run();
      return response({path:null});
    }
    if(method==='GET'||method==='POST'){
      if(method==='POST')await stmt(db,'INSERT INTO staff_calendar_links(user_id,token) VALUES(?,?) ON CONFLICT(user_id) DO NOTHING',user,uuid()).run();
      const link=await one(db,'SELECT token FROM staff_calendar_links WHERE user_id=?',user);
      return response({path:link?'/api/staff/calendar-feed/'+link.token+'.ics':null});
    }
  }
  if(route==='coord')return staffCoordRoute(request,db,identity,a,b,c);
  if(route==='template-requests'){
    if(method==='GET'&&!a)return response(await all(db,`SELECT r.id,r.proposal,r.template_id,t.name AS template_name,
      COALESCE(NULLIF(p.name,''),'Player-coach') AS coach FROM staff_template_requests r
      JOIN staff_templates t ON t.id=r.template_id LEFT JOIN profiles p ON p.user_id=r.coach_id
      WHERE r.user_id=? AND r.term_id=? ORDER BY r.rowid`,user,id(url.searchParams.get('term'))));
    if(method==='POST'&&a&&!c&&['accept','decline'].includes(b)){
      const pending=await one(db,'SELECT * FROM staff_template_requests WHERE id=? AND user_id=?',id(a),user);
      if(!pending)fail('This request is no longer available.',404);
      if(b==='accept')return applyTemplate(db,identity,pending.template_id,JSON.parse(pending.proposal),pending);
      const result=await stmt(db,'DELETE FROM staff_template_requests WHERE id=? AND user_id=?',pending.id,user).run();
      if(!result.meta.changes)fail('This request is no longer available.',404);
      return response({declined:true});
    }
  }
  if(route==='todos'&&!b){
    const fields='id,title,done,revision,assignee_id,due_at';
    const projectTasks=`SELECT t.id,t.text AS title,t.done_at IS NOT NULL AS done,t.assignee_id,t.assignee_name,
      t.due_date,t.revision,p.id AS project_id,p.title AS project_title FROM staff_coord_tasks t
      JOIN staff_coord_projects p ON p.id=t.project_id WHERE t.deleted_by IS NULL AND p.archived_at IS NULL`;
    if(method==='GET'&&a==='badges'){
      const counts=await one(db,`SELECT COUNT(CASE WHEN assignee_id=? THEN 1 END) AS mine,
        COUNT(CASE WHEN assignee_id<>? THEN 1 END) AS others FROM staff_todos
        WHERE deleted_by IS NULL AND done=0 AND due_at<=?`,user,user,Date.now()+86400000);
      const projectCounts=await one(db,`SELECT count(CASE WHEN assignee_id=? THEN 1 END) AS mine,
        count(CASE WHEN assignee_id<>? OR assignee_name IS NOT NULL THEN 1 END) AS others FROM (${projectTasks})
        WHERE done=0 AND due_date<=?`,user,user,staffDay().date);
      return response({mine:counts.mine+projectCounts.mine,others:counts.others+projectCounts.others});
    }
    if(method==='GET'&&!a){
      const [standalone,projects]=await Promise.all([all(db,`SELECT ${fields} FROM staff_todos WHERE deleted_by IS NULL ORDER BY done,due_at,id`),all(db,projectTasks)]);
      return response([...standalone,...projects]);
    }
    async function assignment(data){
      const assignee=id(data.assignee_id),deadline=integer(data.due_at,1,253402300799999);
      if(!await one(db,'SELECT 1 FROM application_roles WHERE user_id=? AND role IN (?,?,?)',assignee,...staffRoleKeys))
        fail('Choose a current staff member.');
      return [assignee,deadline];
    }
    if(method==='POST'&&!a){
      const data=await payload(request),taskId=id(data.id),title=typeof data.title==='string'?data.title.trim():'';
      if(!title||title.length>240)fail('Enter a task of up to 240 characters.');
      const [assignee,deadline]=await assignment(data);
      const task=await one(db,`INSERT INTO staff_todos(id,title,created_at,assignee_id,due_at) VALUES (?,?,?,?,?)
        ON CONFLICT(id) DO NOTHING RETURNING ${fields}`,taskId,title,Date.now(),assignee,deadline);
      if(task)return response(task,201);
      const existing=await one(db,`SELECT ${fields} FROM staff_todos WHERE deleted_by IS NULL AND id=?`,taskId);
      return existing?.title===title&&existing.assignee_id===assignee&&existing.due_at===deadline?response(existing):conflict(existing);
    }
    if(a&&['PUT','DELETE'].includes(method)){
      const data=await payload(request),taskId=id(a),expected=revision(data.revision);
      let task;
      if(method==='DELETE'){
        task=await one(db,'UPDATE staff_todos SET deleted_by=?,revision=revision+1 WHERE deleted_by IS NULL AND id=? AND revision=? RETURNING id,revision',user,taskId,expected);
      }else if(data.restore===true){
        task=await one(db,`UPDATE staff_todos SET deleted_by=NULL,revision=revision+1 WHERE deleted_by=? AND id=? AND revision=? RETURNING ${fields}`,user,taskId,expected);
      }else if('assignee_id' in data||'due_at' in data){
        const [assignee,deadline]=await assignment(data);
        task=await one(db,`UPDATE staff_todos SET assignee_id=?,due_at=?,revision=revision+1 WHERE deleted_by IS NULL AND id=? AND revision=? RETURNING ${fields}`,
          assignee,deadline,taskId,expected);
      }else{
        task=await one(db,`UPDATE staff_todos SET done=?,revision=revision+1 WHERE deleted_by IS NULL AND id=? AND revision=? AND due_at IS NOT NULL
          AND assignee_id=? RETURNING ${fields}`,bool(data.done),taskId,expected,user);
      }
      if(task)return response(task);
      const current=await one(db,`SELECT ${fields} FROM staff_todos WHERE deleted_by IS NULL AND id=?`,taskId);
      if(method==='PUT'&&!('assignee_id' in data||'due_at' in data)&&current&&current.assignee_id!==user)
        fail('Only the assigned person can complete or reopen this task.',403);
      return conflict(current);
    }
  }
  if(route==='coordination'&&!b){
    const categoryName=value=>{
      if(typeof value!=='string'||value.trim().length>80)fail('Enter a category of up to 80 characters.');
      return value.trim();
    };
    if(method==='GET'&&!a)return response(await all(db,`SELECT id,title,url,category${url.searchParams.has('history')?',revision':''} FROM staff_coordination_links WHERE deleted_by IS NULL ORDER BY rowid`));
    if(method==='POST'&&!a){
      const data=await payload(request),title=required(data.title,160);
      let url;
      try{url=new URL(data.url);}catch{fail('Enter a valid web link.');}
      if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.href.length>4096)fail('Enter an HTTP or HTTPS link without credentials.');
      const resource={id:uuid(),revision:0,title,url:url.href,category:categoryName(data.category??'')};
      await stmt(db,'INSERT INTO staff_coordination_links(id,title,url,category) VALUES(?,?,?,?)',resource.id,title,url.href,resource.category).run();
      return response(resource,201);
    }
    if(method==='PUT'&&a){
      const data=await payload(request),linkId=id(a);
      const expected=data.revision==null?null:revision(data.revision);
      const updated=data.restore===true?
        await one(db,'UPDATE staff_coordination_links SET deleted_by=NULL,revision=revision+1 WHERE id=? AND deleted_by=? AND revision=? RETURNING id,title,url,category,revision',linkId,user,expected):
        await one(db,`UPDATE staff_coordination_links SET category=?,revision=revision+1 WHERE id=? AND category=?
          AND deleted_by IS NULL AND (? IS NULL OR revision=?) RETURNING id,title,url,category,revision`,
          categoryName(data.category),linkId,categoryName(data.previous_category),expected,expected);
      if(updated)return response(updated);
      fail('The link changed. Reload Links and try again.',409);
    }
    if(method==='DELETE'&&a){
      const data=request.body?await payload(request):{};
      const expected=data.revision==null?null:revision(data.revision);
      const removed=await one(db,`UPDATE staff_coordination_links SET deleted_by=?,revision=revision+1
        WHERE id=? AND deleted_by IS NULL AND (? IS NULL OR revision=?) RETURNING revision`,user,id(a),expected,expected);
      if(!removed)fail('The link changed. Reload Links and try again.',409);
      return response({ok:true,...removed});
    }
  }
  if(route==='setup'&&!a&&method==='POST'){
    if(!identity.admin)fail('Administrator access required.',403);
    return standardSetup(db,user,await payload(request));
  }
  if(route==='handoffs'&&a&&b&&!c&&method==='POST')return changeHandoff(db,user,id(a),b,await payload(request),notify);
  if(route==='today'&&a==='pickup'&&b&&!c&&method==='POST')return pickupAppointment(db,user,id(b),await payload(request),notify);
  if(route==='today'&&!a&&method==='GET')return staffToday(db,identity,integer(Number(url.searchParams.get('days')??14),1,365));
  if(route==='events'&&a==='recent'&&!b&&method==='GET')return recentEvents(db,identity);
  if(route==='events'&&a&&b==='review'&&!c&&method==='PUT')return setEventReviewed(db,identity,id(a),await payload(request,4096));
  if(route==='calendar'&&a==='event'&&b&&c==='series'&&!d&&method==='GET')return eventSeriesPreview(db,user,id(b));
  if(route==='calendar'&&a==='event'&&b&&!c&&method==='POST')return addEvent(db,user,id(b),await payload(request));
  if(route==='signups'&&!b)return (await import('./signups.js')).staffSignupsRoute(request,db,identity,a);
  if(['students','options'].includes(route))return staffStudentsRoute(request,db,identity,route,a,b,c,d,notify);
  if(method==='GET'){
    if(route==='me'&&!a){
      const [term,terms,cats,list,prefs,staff]=await Promise.all([activeTerm(db),all(db,`SELECT * FROM (${participantTermsSql}) ORDER BY start_date DESC`,user,user),
        categories(db,user),templates(db,user),settings(db,user),staffUsers(db)]);
      return response({user,staff:staff.map(({id,name})=>({id,name})),admin:identity.admin,intern:identity.roles?.includes('intern')??false,coach:isStaffCoach(identity),manageEvents:canManage(identity,'events'),manageFinance:canManage(identity,'finance'),term,terms,categories:cats,templates:list,settings:prefs,
        standard:defaultTemplate(list,prefs,user)?.id??null});
    }
    if(route==='archive'&&a&&b&&!c){
      const term=await one(db,`SELECT * FROM (${participantTermsSql}) WHERE id=? AND participated AND active=0 AND start_date<=?`,
        user,user,id(a),staffDay().date);
      if(!term)fail('Past term unavailable.',404);
      return response(await readWeek(db,user,term.id,integer(Number(b),1,term.weeks)));
    }
    if(route==='weeks'&&a&&!c){
      const term=await termById(db,a);
      return b?response(await readWeek(db,user,term.id,integer(Number(b),1,term.weeks))):response(await weekRows(db,user,term.id));
    }
    if(route==='visibility'&&!a)return response(await readVisibility(db,user));
    if(route==='team'&&a&&b==='weeks'&&c&&d){
      const term=await termById(db,c);
      return visibleWeek(db,identity,id(a),term,integer(Number(d),1,term.weeks));
    }
    if(route==='team'&&a==='template-preview'&&!b){
      if(!isStaffCoach(identity))fail('Player-coach access required.',403);
      const term=await termById(db,url.searchParams.get('term'));
      const [people,weeks]=await db.batch([
        stmt(db,staffUsersSql+' ORDER BY name COLLATE NOCASE,id',...staffUsersArgs),
        stmt(db,`SELECT w.user_id,w.week,w.revision,w.submitted_at,count(e.id) AS entry_count
          FROM staff_weeks w LEFT JOIN staff_schedule_entries e USING(user_id,term_id,week)
          WHERE w.term_id=? GROUP BY w.user_id,w.week`,term.id)
      ]);
      return response({term,people:people.results.map(({id,name})=>{
        const existing=new Map(weeks.results.filter(row=>row.user_id===id).map(row=>[row.week,row]));
        return {id,name,weeks:Array.from({length:term.weeks},(_,i)=>existing.get(i+1)??
          {week:i+1,revision:0,submitted_at:null,entry_count:0})};
      })});
    }
    if(route==='team'&&!a){
      if(!isStaffCoach(identity))fail('Player-coach access required.',403);
      const term=url.searchParams.has('term')?await termById(db,url.searchParams.get('term')):await activeTerm(db);
      return term?teamReport(db,term,url.searchParams.get('export')==='csv',user):response({term:null,people:[]});
    }
    if(route==='calendar'&&a==='event-links'&&!b)return response(await all(db,
      'SELECT event_id,id,term_id,week FROM staff_schedule_entries WHERE user_id=? AND event_id IS NOT NULL',user));
    if(route==='calendar'&&!a){
      const from=iso(url.searchParams.get('from')),to=iso(url.searchParams.get('to')),scope=url.searchParams.get('scope');
      const delta=dayDistance(from,to);
      if(delta<0||delta>30||!['team','mine'].includes(scope))fail('Choose a calendar range of up to 31 days and a scope.');
      if(scope==='mine')return response({entries:(await all(db,`${scheduleSelect} WHERE e.user_id=? AND date BETWEEN ? AND ? ORDER BY date,start_minute`,user,user,from,to)).map(withStudents)});
      const people=await staffUsers(db);
      const entries=await all(db,`SELECT e.id,e.user_id,e.date,e.start_minute,e.end_minute,c.code,c.name,c.color,CASE WHEN c.is_appointment THEN ${appointmentProjection(false).replace(' AS linked_students','')} ELSE '[]' END AS linked_students FROM staff_schedule_entries e
        JOIN staff_categories c ON c.id=e.category_id AND c.group_name='serving' WHERE e.date BETWEEN ? AND ?
        AND EXISTS(SELECT 1 FROM application_roles r WHERE r.user_id=e.user_id AND r.role IN (?,?,?))
        ORDER BY e.date,e.start_minute,e.id`,user,from,to,...staffRoleKeys);
      return response({people:people.map(({id,name})=>({id,name})),entries:entries.map(withStudents)});
    }
  }
  if(route==='weeks'&&a&&b&&!d&&(method==='PUT'&&!c||method==='POST'&&['submit','unsubmit','day-status'].includes(c))){
    const term=await termById(db,a);
    return editWeek(db,user,term,integer(Number(b),1,term.weeks),await payload(request,30000),c,notify);
  }
  if(route==='entries'&&a&&b==='students'&&c&&!d&&method==='PUT')return markStudent(db,user,id(a),studentRecordId(c),await payload(request));
  if(route==='entries'&&a&&b==='status'&&!c&&method==='PUT')return setEntryStatus(db,user,id(a),await payload(request));
  if(route==='entries'&&a==='weeks'&&!b&&method==='POST'){
    const data=await payload(request,6000000),term=await termById(db,data.term_id);
    return editEntryWeeks(db,user,term,data.weeks,notify);
  }
  if(route==='entries'&&!b&&['POST','PUT','DELETE'].includes(method)&&(a==='batch'&&method==='POST'||!a&&method==='POST'||a&&a!=='batch'&&method!=='POST')){
    const body=await payload(request,1800000);
    const existing=a&&a!=='batch'?await one(db,'SELECT * FROM staff_entries WHERE id=? AND user_id=?',id(a),user):null;
    if(a&&a!=='batch'&&!existing)fail('Activity could not be found.',404);
    const term=await termById(db,existing?.term_id??body.term_id),week=integer(existing?.week??body.week,1,term.weeks);
    const changes=a==='batch'?body.changes:[{...body,id:existing?.id??uuid(),revision:body.entry_revision??0,remove:method==='DELETE'}];
    return editEntryWeeks(db,user,term,[{week,revision:body.revision,changes,notes:body.notes}],notify);
  }
  if(route==='terms'&&a&&b==='presets'&&!c&&method==='PUT'){
    if(!isStaffCoach(identity))fail('Player-coach access required.',403);
    return saveTermPresets(db,user,id(a),await payload(request));
  }
  if(route==='templates'&&a&&!c&&b==='apply'&&method==='POST')return applyTemplate(db,identity,id(a),await payload(request,24000));
  if(route==='templates'&&a&&!b&&method==='PUT')return saveTemplate(db,identity,id(a),await payload(request,1500000));
  if(route==='settings'&&!a&&method==='PUT')return saveSettings(db,user,await payload(request));
  if(route==='visibility'&&!b&&method==='PUT'){
    if(!isStaffCoach(identity))fail('Player-coach access required.',403);
    if(!a)return saveTeamVisibility(db,identity,await payload(request,200000));
    return saveVisibility(db,identity,id(a),await payload(request,55000));
  }
  if(route==='categories'&&a==='change'&&!b&&method==='POST')return categoryChange(db,identity,await payload(request,200000));
  if(route==='categories'&&a==='order'&&!b&&method==='PUT'){
    const body=await payload(request);
    if(body.scope==='team'&&!identity.admin)fail('Administrator access required.',403);
    return orderCategories(db,body.scope==='team'?null:user,body);
  }
  if(['terms','categories'].includes(route)&&!a&&method==='PUT'){
    const body=await payload(request);
    if(route==='categories'&&body.scope==='team'&&!identity.admin)fail('Administrator access required.',403);
    return route==='terms'?saveTerm(db,identity,body):saveCategory(db,identity,body);
  }
  fail('This staff endpoint could not be found.',404);
}
