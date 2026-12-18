// Upper Room headcount: a grouped, sheet-style roll call for a repeating event.
// People on the list are Students directory records with a headcount group; Team is every
// account with a staff role, unless that account's student record puts them in another group.
// Attendance uses the same hub_event_attendance rows as the ordinary roll call.
import {RequestError} from './common.js';
import {json,payload,short} from './http.js';
import {requireManagement} from './roles.js';
import {studentRecordId} from './staff-students.js';
import {headcountGroupKeys,schoolYear} from '../public/headcount-calc.js';

const listedGroups=['gt','college','community','team'];
const genders=['','brother','sister'];
const staffRoles="('staff','staff_coach')";

const scopeOf=event=>event.series_id||event.id;

export async function headcountEnabled(db,event){
  return Boolean(await db.prepare('SELECT 1 FROM event_headcounts WHERE scope_id=?').bind(scopeOf(event)).first());
}

// Everyone on the list, plus anyone (even archived or removed from the list) with an attendance
// row for this event, so past weeks keep their counts.
function rosterSql(eventFilter){
  return `
  WITH staffers AS (SELECT DISTINCT user_id FROM application_roles WHERE role IN ${staffRoles}),
  marked AS (SELECT attendee_id FROM hub_event_attendance WHERE ${eventFilter}),
  people AS (
    SELECT 's:'||s.id AS key,s.id AS studentId,s.account_id AS userId,COALESCE(s.account_id,s.id) AS attendeeId,
      s.name,s.headcount_group AS grp,s.gender,s.new_school_year AS newYear,s.archived_at IS NOT NULL AS archived
    FROM staff_students s
    WHERE s.headcount_group<>'' AND ((s.archived_at IS NULL AND s.headcount_removed_at IS NULL) OR COALESCE(s.account_id,s.id) IN (SELECT attendee_id FROM marked))
    UNION ALL
    SELECT 'u:'||st.user_id,NULL,st.user_id,st.user_id,COALESCE(NULLIF(p.name,''),a.email),'team',COALESCE(ss.headcount_gender,''),NULL,0
    FROM staffers st JOIN accounts a ON a.user_id=st.user_id
    LEFT JOIN profiles p ON p.user_id=st.user_id LEFT JOIN staff_settings ss ON ss.user_id=st.user_id
    WHERE NOT EXISTS(SELECT 1 FROM staff_students s WHERE s.account_id=st.user_id AND s.headcount_group<>'' AND s.archived_at IS NULL AND s.headcount_removed_at IS NULL)
  )`;
}

async function readEvent(db,eventId){
  const event=await db.prepare('SELECT id,series_id,starts,archived_at FROM hub_events WHERE id=? AND trashed_at IS NULL').bind(eventId).first();
  if(!event)throw new RequestError('Event not found.',404);
  return event;
}

async function headcountView(db,event){
  const [roster,others]=await Promise.all([
    db.prepare(rosterSql('event_id=?1')+`
      SELECT people.*,COALESCE(t.status,'unmarked') AS status,COALESCE(t.revision,0) AS revision,
        t.headcount_group AS snapGroup,t.headcount_gender AS snapGender,t.headcount_new AS snapNew
      FROM people LEFT JOIN hub_event_attendance t ON t.event_id=?1 AND t.attendee_id=people.attendeeId
      ORDER BY people.name COLLATE NOCASE,people.key`).bind(event.id).all(),
    db.prepare(rosterSql('event_id=?1')+`
      SELECT t.attendee_id AS attendeeId,COALESCE(t.walk_in_name,NULLIF(p.name,''),a.email,'Guest') AS name,t.status,t.revision
      FROM hub_event_attendance t LEFT JOIN accounts a ON a.user_id=t.attendee_id LEFT JOIN profiles p ON p.user_id=a.user_id
      WHERE t.event_id=?1 AND t.attendee_id NOT IN (SELECT attendeeId FROM people)
      ORDER BY name COLLATE NOCASE,t.attendee_id`).bind(event.id).all()
  ]);
  // A person listed twice (an account on two records) counts once.
  // A check-in counts as what it was that week; unchecked people show their current group.
  const year=schoolYear(event.starts),seen=new Set();
  const people=roster.results.filter(person=>!seen.has(person.attendeeId)&&seen.add(person.attendeeId))
    .map(({grp,archived,snapGroup,snapGender,snapNew,...person})=>snapGroup
      ?{...person,group:snapGroup,gender:snapGender??'',newYear:snapNew?year:null,list:{group:grp,gender:person.gender,newYear:person.newYear},listGroup:grp,archived:Boolean(archived)}
      :{...person,group:grp,archived:Boolean(archived)});
  return {enabled:true,eventId:event.id,archivedAt:event.archived_at,schoolYear:year,people,guests:others.results};
}

// For statistics: the headcount group of each attendee in a set of events.
export async function headcountGroupsFor(db,scopeSql,args){
  const {results}=await db.prepare(rosterSql(`event_id IN (SELECT id FROM hub_events${scopeSql})`)+
    ' SELECT attendeeId AS id,grp AS "group",gender,newYear FROM people').bind(...args).all();
  const map=new Map();
  for(const row of results)if(!map.has(row.id))map.set(row.id,{group:row.group,gender:row.gender,newYear:row.newYear});
  return map;
}

function personFields(input,{team=false}={}){
  const group=team?'team':input.group;
  if(!listedGroups.includes(group))throw new RequestError('Choose GT, Other college-age, Team or Community Saints.');
  if(!genders.includes(input.gender??''))throw new RequestError('Choose Brother or Sister.');
  if(input.newYear!==null&&input.newYear!==undefined&&(!Number.isSafeInteger(input.newYear)||input.newYear<2000||input.newYear>2100))throw new RequestError('Choose a valid school year.');
  return {group,gender:input.gender??'',newYear:input.newYear??null};
}

export async function eventHeadcountRoute(request,db,identity,eventId){
  requireManagement(identity,'events');
  const event=await readEvent(db,eventId);
  const method=request.method;
  if(method==='GET'){
    if(!await headcountEnabled(db,event))return json({enabled:false,eventId,seriesId:event.series_id});
    const search=new URL(request.url).searchParams.get('students');
    if(search!==null){
      const term=short(search,100).trim().toLowerCase();
      if(!term)return json({students:[]});
      const {results}=await db.prepare(`
        SELECT s.id,s.name,s.headcount_group AS "group",s.gender,s.new_school_year AS newYear,
          s.headcount_group<>'' AND s.headcount_removed_at IS NULL AS listed,
          campus.label AS campus,s.class_year AS classYear
        FROM staff_students s LEFT JOIN staff_options campus ON campus.id=s.campus
        WHERE s.archived_at IS NULL AND instr(lower(s.name),?)>0
        ORDER BY lower(trim(s.name))=? DESC,s.name COLLATE NOCASE,s.id LIMIT 8
      `).bind(term,term).all();
      return json({students:results});
    }
    return json(await headcountView(db,event));
  }
  const body=await payload(request,4096);
  const now=Date.now();

  // Turn the grouped headcount on or off for the whole series.
  if(method==='PATCH'){
    if(typeof body.enabled!=='boolean')throw new RequestError('Choose whether to use the headcount.');
    if(body.enabled)await db.prepare('INSERT INTO event_headcounts(scope_id,enabled_at,enabled_by) VALUES(?,?,?) ON CONFLICT(scope_id) DO NOTHING').bind(scopeOf(event),now,identity.userId).run();
    else await db.prepare('DELETE FROM event_headcounts WHERE scope_id=?').bind(scopeOf(event)).run();
    return json(body.enabled?await headcountView(db,event):{enabled:false,eventId,seriesId:event.series_id});
  }
  if(!await headcountEnabled(db,event))throw new RequestError('Turn on the headcount for this event first.',409);

  // Check someone in (or out).
  if(method==='PUT'){
    const {key,status,revision}=body;
    if(!['present','unmarked'].includes(status)||!Number.isSafeInteger(revision)||revision<0||typeof key!=='string')throw new RequestError('Choose a person on the list.');
    if(event.archived_at!==null)throw new RequestError('This event is archived. Restore it to change the headcount.',409);
    const [kind,id]=[key.slice(0,2),key.slice(2)];
    studentRecordId(id);
    const person=kind==='s:'
      ?await db.prepare("SELECT COALESCE(account_id,id) AS attendeeId,CASE WHEN account_id IS NULL THEN name END AS walkInName,headcount_group AS grp,gender,new_school_year AS newYear FROM staff_students WHERE id=? AND headcount_group<>''").bind(id).first()
      :kind==='u:'?await db.prepare(`SELECT r.user_id AS attendeeId,NULL AS walkInName,'team' AS grp,COALESCE(ss.headcount_gender,'') AS gender,NULL AS newYear
          FROM application_roles r LEFT JOIN staff_settings ss ON ss.user_id=r.user_id WHERE r.user_id=? AND r.role IN ${staffRoles} LIMIT 1`).bind(id).first():null;
    if(!person)throw new RequestError('This person is no longer on the list.',409);
    // Record what this check-in counts as for this week.
    const snapshot=[person.grp,person.gender??'',person.grp==='gt'&&Number(person.newYear)===schoolYear(event.starts)?1:0];
    const result=revision===0
      ?await db.prepare(`INSERT INTO hub_event_attendance(event_id,attendee_id,walk_in_name,status,revision,checked_in_at,updated_at,updated_by,headcount_group,headcount_gender,headcount_new)
          VALUES(?,?,?,?,1,?,?,?,?,?,?) ON CONFLICT(event_id,attendee_id) DO NOTHING`)
        .bind(event.id,person.attendeeId,person.walkInName,status,status==='present'?now:null,now,identity.userId,...snapshot).run()
      :await db.prepare(`UPDATE hub_event_attendance SET status=?,revision=revision+1,
          checked_in_at=CASE WHEN ?='present' THEN COALESCE(checked_in_at,?) END,updated_at=?,updated_by=?,
          headcount_group=?,headcount_gender=?,headcount_new=?
          WHERE event_id=? AND attendee_id=? AND revision=?`)
        .bind(status,status,now,now,identity.userId,...snapshot,event.id,person.attendeeId,revision).run();
    const current=await db.prepare('SELECT status,revision FROM hub_event_attendance WHERE event_id=? AND attendee_id=?').bind(event.id,person.attendeeId).first();
    if(!result.meta.changes)return json({error:'This person was just updated on another device.',current:{key,status:current?.status??'unmarked',revision:current?.revision??0}},409);
    return json({key,status:current.status,revision:current.revision});
  }

  // Add someone to the list, or change their group, brother/sister or New.
  if(method==='POST'){
    const key=typeof body.key==='string'?body.key:'';
    if(key.startsWith('u:')){
      const userId=key.slice(2);
      studentRecordId(userId);
      const {gender}=personFields(body,{team:true});
      const staff=await db.prepare(`SELECT 1 FROM application_roles WHERE user_id=? AND role IN ${staffRoles}`).bind(userId).first();
      if(!staff)throw new RequestError('This person no longer has a staff role.',409);
      await db.prepare(`INSERT INTO staff_settings(user_id,revision,headcount_gender) VALUES(?,1,?)
        ON CONFLICT(user_id) DO UPDATE SET headcount_gender=excluded.headcount_gender,revision=staff_settings.revision+1`).bind(userId,gender).run();
      return json(await headcountView(db,event));
    }
    const fields=personFields(body);
    if(body.remove===true){
      if(!key.startsWith('s:'))throw new RequestError('Choose a person on the list.');
      studentRecordId(key.slice(2));
      await db.prepare("UPDATE staff_students SET headcount_removed_at=?,revision=revision+1 WHERE id=? AND headcount_group<>''").bind(now,key.slice(2)).run();
      return json(await headcountView(db,event));
    }
    if(key.startsWith('s:')){
      const id=key.slice(2);
      studentRecordId(id);
      const name=body.name===undefined?null:short(body.name,100).trim();
      if(body.name!==undefined&&!name)throw new RequestError('Enter a name.');
      const result=await db.prepare(`UPDATE staff_students SET headcount_group=?,gender=?,new_school_year=?,headcount_removed_at=NULL,name=COALESCE(?,name),revision=revision+1 WHERE id=?`)
        .bind(fields.group,fields.gender,fields.newYear,name,id).run();
      if(!result.meta.changes)throw new RequestError('This person is no longer in the Students directory.',404);
      return json(await headcountView(db,event));
    }
    const name=short(body.name??'',100).trim();
    let studentId=body.studentId;
    if(studentId!==undefined)studentRecordId(studentId);
    else{
      if(!name)throw new RequestError('Enter a name.');
      // Keep manual entry for new people and require a selection for ambiguous names.
      const {results}=await db.prepare('SELECT id FROM staff_students WHERE archived_at IS NULL AND lower(trim(name))=lower(?) LIMIT 2').bind(name).all();
      if(results.length>1)throw new RequestError('More than one student has this name. Choose a Students directory result.',409);
      studentId=results[0]?.id;
    }
    if(studentId){
      const result=await db.prepare(`UPDATE staff_students SET headcount_group=?,gender=?,new_school_year=?,headcount_removed_at=NULL,revision=revision+1
        WHERE id=? AND archived_at IS NULL AND (headcount_group='' OR headcount_removed_at IS NOT NULL)`)
        .bind(fields.group,fields.gender,fields.newYear,studentId).run();
      if(!result.meta.changes)throw new RequestError('This student is already on the list or is no longer available.',409);
    }
    else{
      const campus=fields.group==='gt'?"(SELECT id FROM staff_options WHERE kind='campus' AND label='GT' AND retired_at IS NULL LIMIT 1)":fields.group==='community'?"(SELECT id FROM staff_options WHERE kind='campus' AND label='Not in school' AND retired_at IS NULL LIMIT 1)":'NULL';
      const result=await db.prepare(`INSERT INTO staff_students(id,name,campus,class_year,created_by,created_at,revision,headcount_group,gender,new_school_year)
        SELECT ?,?,${campus},'',?,?,1,?,?,?
        WHERE NOT EXISTS(SELECT 1 FROM staff_students WHERE archived_at IS NULL AND lower(trim(name))=lower(?))`)
        .bind(crypto.randomUUID(),name,identity.userId,now,fields.group,fields.gender,fields.newYear,name).run();
      if(!result.meta.changes)throw new RequestError('A student with this name was just added. Choose them from the Students directory results.',409);
    }
    return json(await headcountView(db,event));
  }
  throw new RequestError('Headcount endpoint not found.',404);
}

export {headcountGroupKeys};
