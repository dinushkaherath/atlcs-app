import {staffNoticeWrite} from './staff-notifications.js';
import {addDays,staffDay} from '../public/staff-calc.js';
import {readImageData} from './upload-validation.js';
import {profilePhotoResponse,readFrame} from './profile.js';
import {RequestError} from './common.js';
import {groupId,payload,short} from './http.js';
import {isStaff,isStaffCoach,staffRoleKeys} from './roles.js';

const response=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store'}});
const conflict=current=>response({error:'This record changed. Review the current values and try again.',current},409);
const fail=(message,status=400)=>{throw new RequestError(message,status);};
const stmt=(db,sql,...values)=>db.prepare(sql).bind(...values);
const one=(db,sql,...values)=>stmt(db,sql,...values).first();
const all=async(db,sql,...values)=>(await stmt(db,sql,...values).all()).results;
const id=value=>typeof value==='string'&&groupId.test(value)?value:fail('Choose a valid record.');
const studentUuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[45][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const studentRecordId=value=>typeof value==='string'&&studentUuid.test(value)?value:fail('Choose a valid student record.');
const optionalId=value=>value==null||value===''?null:id(value);
const revision=value=>Number.isSafeInteger(value)&&value>=0?value:fail('Review the saved revision.');

const peopleSql=`SELECT a.user_id AS id,COALESCE(NULLIF(p.name,''),'Staff '||substr(a.user_id,1,8)) AS name
  FROM accounts a LEFT JOIN profiles p USING(user_id)
  WHERE EXISTS(SELECT 1 FROM application_roles r WHERE r.user_id=a.user_id AND r.role IN (?,?,?))
  ORDER BY name COLLATE NOCASE,id`;
export const visibleStudent='(s.archived_at IS NULL OR NOT EXISTS(SELECT 1 FROM staff_intern_grants WHERE user_id=?))';
export const appointmentProjection=(includeAttendance=true)=>`(SELECT json_group_array(json_object('id',s.id,'name',s.name
  ${includeAttendance?", 'attendance',es.attendance,'rescheduled_at',es.rescheduled_at":''}))
  FROM staff_entry_students es JOIN staff_students s ON s.id=es.student_id WHERE es.entry_id=e.id AND ${visibleStudent}) AS linked_students`;
export const withStudents=({linked_students,additional_staff,day_status,...entry})=>({...entry,...(day_status?{day_status}:{}),students:JSON.parse(linked_students??'[]'),
  ...(additional_staff?{staffIds:JSON.parse(additional_staff),shared:entry.organizer_id!==entry.user_id}:{})});
const additionalNames=`COALESCE((SELECT ', '||group_concat(COALESCE(NULLIF(sp.name,''),'Staff '||substr(a.user_id,1,8)),', ')
  FROM json_each(e.additional_staff) j JOIN accounts a ON a.user_id=j.value LEFT JOIN profiles sp ON sp.user_id=a.user_id),'')`;
export const studentNames=db=>all(db,"SELECT id,name FROM staff_students WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE,id");
const options=db=>all(db,'SELECT * FROM staff_options ORDER BY kind,position,label COLLATE NOCASE');
// Compare the original creation time on every note read, including mutation conflict responses.
const visibleNote="NOT EXISTS (SELECT 1 FROM staff_intern_grants g WHERE g.user_id=? AND g.granted_at>=n.created_at)";
const appointmentVisible=`(? OR e.user_id=? OR EXISTS(SELECT 1 FROM staff_timesheet_visibility v WHERE v.user_id=e.user_id AND
          (v.level='team' OR (v.level='selected' AND EXISTS(SELECT 1 FROM staff_timesheet_viewers
            WHERE owner_id=e.user_id AND viewer_id=?)))))`;
const studentFields=`s.id,s.name,s.account_id,s.campus,s.class_year,s.stage,s.assigned_staff_id,s.phone,s.email,
  s.team_json,s.seat_requests,s.created_by,s.created_at,s.archived_at,s.revision,s.photo_frame,s.photo_mime IS NOT NULL AS has_photo`;
const record=(db,key,viewer)=>one(db,`SELECT ${studentFields} FROM staff_students s WHERE s.id=? AND ${visibleStudent}`,key,viewer);
const own=(identity,student)=>student.assigned_staff_id===identity.userId||
  (!student.assigned_staff_id&&student.created_by===identity.userId);
const canEdit=(identity,student)=>isStaffCoach(identity)||own(identity,student);

// Bind the Atlanta staff date twice, followed by the current staff minute.
export const lastMeetingSql=`(SELECT MAX(e.date) FROM staff_entry_students es
  JOIN staff_entries e ON e.id=es.entry_id WHERE es.student_id=s.id
  AND (es.attendance='present' OR (es.attendance IS NULL AND e.status<>'absent'))
  AND (e.date<? OR (e.date=? AND (e.status='done' OR e.start_minute<=?))))`;

export const studentAssignedSql='(s.assigned_staff_id=? OR EXISTS(SELECT 1 FROM staff_student_team_members m WHERE m.student_id=s.id AND m.staff_id=?))';

function contactWrite(db,write,notify,actor,key,recipients,title,message){
  const targets=[...new Set(recipients.filter(person=>person&&person!==actor))];
  if(!targets.length)return write.run();
  return staffNoticeWrite(db,[write],notify,'team_student_contacts',title,actor,message,'#team/students/'+key,
    'SELECT value AS user_id FROM json_each(?)',[JSON.stringify(targets)]);
}

async function changeSeat(db,identity,student,body,notify){
  if(student.archived_at)fail('Restore the student first.',423);
  if(revision(body.revision)!==student.revision)return conflict(student);
  const user=identity.userId,primary=student.assigned_staff_id;
  let assigned=primary,requests=JSON.parse(student.seat_requests),members=JSON.parse(student.team_json);
  if(body.action==='request'){
    if(primary===user)fail('You already hold the primary seat.');
    if(primary)requests=[...new Set([...requests,user])];
    else assigned=user;
  }else if(body.action==='withdraw'){
    requests=requests.filter(person=>person!==user);
  }else if(body.action==='handoff'){
    if(user!==primary&&!isStaffCoach(identity))fail('Only the current primary or a player-coach can hand off this seat.',403);
    assigned=id(body.target);
    if(assigned===primary||!await one(db,'SELECT 1 FROM application_roles WHERE user_id=? AND role IN (?,?,?)',assigned,...staffRoleKeys))fail('Choose another active team member.');
    if(primary)members=[...new Set([...members,primary])];
  }else fail('Choose a primary seat action.');
  members=members.filter(person=>person!==assigned);
  if(primary!==assigned)requests=[];
  const write=stmt(db,'UPDATE staff_students SET assigned_staff_id=?,team_json=?,seat_requests=?,revision=revision+1 WHERE id=? AND revision=?',
    assigned,JSON.stringify(members),JSON.stringify(requests),student.id,student.revision);
  const changed=JSON.stringify(requests)!==student.seat_requests;
  const transferred=assigned!==primary;
  const result=await contactWrite(db,write,notify,user,student.id,transferred?[assigned,primary]:changed?[primary]:[],
    transferred?'Student primary contact changed':body.action==='withdraw'?'Primary contact request withdrawn':'Primary contact requested',
    transferred?' updated the primary contact for a student.':body.action==='withdraw'?' withdrew a primary contact request.':' requested to be the primary contact for a student.');
  const current=await record(db,student.id,identity.userId);
  return result.meta.changes?response(current):conflict(current);
}

const nextAppointment=(column,student='s.id')=>`(SELECT ${column} FROM staff_entry_students es JOIN staff_entries e ON e.id=es.entry_id
  WHERE es.student_id=${student} AND es.attendance IS NULL AND e.status IN ('planned','tardy')
  AND (e.date>? OR (e.date=? AND e.start_minute>?)) ORDER BY e.date,e.start_minute LIMIT 1)`;
function directoryCondition(identity,scope,q,op,args,quick=false,time=[]){
  const fields=(...columns)=>columns.map(column=>`coalesce(${column},'')`).join("||char(10)||");
  const matches=(...columns)=>{
    const text='lower('+fields(...columns)+')';
    if(op==='is'){
      if(columns.length===1)return text+'=?';
      const values=columns.map(column=>`lower(coalesce(${column},''))`);
      return '? IN ('+values.join(',')+')';
    }
    if(op==='before')return "nullif("+text+",'')<?";
    if(op==='after'||op==='present')return text+'>?';
    return `instr(${text},?)>0`;
  };
  const clauses=[];
  const add=(field,clause,...bindings)=>{
    if(scope==='all'||scope===field){clauses.push(clause);args.push(...bindings);}
  };
  if(quick)add('name',"instr(replace(lower(trim(s.name)),' ',''),?)>0",q.replaceAll(' ',''));
  else add('name',matches('s.name'),q);
  for(const [field,column] of Object.entries({email:'s.email',phone:'s.phone',class_year:'s.class_year',
    campus:'c.label',stage:'t.label',primary:op==='present'?'s.assigned_staff_id':quick?"coalesce(p.name,CASE WHEN s.assigned_staff_id IS NULL THEN 'Unassigned' END)":"coalesce(nullif(p.name,''),'Staff '||substr(s.assigned_staff_id,1,8),'Unassigned')",
    status:"CASE WHEN s.archived_at IS NULL THEN 'Active' ELSE 'Archived' END",account:quick?"CASE WHEN s.account_id IS NOT NULL THEN 'Linked' END":"CASE WHEN s.account_id IS NULL THEN 'Unlinked' ELSE 'Linked' END"})){
    add(field,matches(column),q);
  }
  if(!quick){
    add('photo',matches("CASE WHEN s.photo_mime IS NULL THEN 'No' ELSE 'Yes' END"),q);
    add('created',matches("date(s.created_at/1000,'unixepoch')"),q);
    add('code',matches('s.account_id'),q);
    add('last',matches(lastMeetingSql),...time,q);
    add('next',matches(nextAppointment("date(e.date,'+'||(e.start_minute/1440)||' days')")),...time,q);
  }
  for(const [field,column] of [['team','team_json'],['requests','seat_requests']]){
    add(field,`EXISTS(SELECT 1 FROM json_each(s.${column}) j JOIN profiles sp ON sp.user_id=j.value
      WHERE ${matches('sp.name')})`,q);
  }
  for(const [field,column] of [['notes','n.body'],['author',"coalesce(author.name,CASE WHEN n.author_id IS NULL THEN 'Former staff' END)"]]){
    add(field,`EXISTS(SELECT 1 FROM staff_student_notes n LEFT JOIN profiles author ON author.user_id=n.author_id
      WHERE n.student_id=s.id AND ${visibleNote} AND ${matches(column)})`,identity.userId,q);
  }
  add('appointments',`EXISTS(SELECT 1 FROM staff_entry_students es JOIN staff_entries e ON e.id=es.entry_id LEFT JOIN profiles ep ON ep.user_id=e.user_id
    WHERE es.student_id=s.id AND (${matches('e.date','ep.name',additionalNames)} OR
    ((${appointmentVisible} OR ? IN (SELECT value FROM json_each(e.additional_staff))) AND ${matches('e.title','es.attendance')})))`,
    q,Number(isStaffCoach(identity)),identity.userId,identity.userId,identity.userId,q);
  add('events',`EXISTS(SELECT 1 FROM hub_event_attendance a JOIN hub_events e ON e.id=a.event_id WHERE a.attendee_id=s.account_id
    AND a.walk_in_name IS NULL AND a.status IN ('present','absent') AND e.trashed_at IS NULL AND ${matches('e.title','a.status')})`,q);
  if(quick&&/^[+()\d. -]+$/.test(q)&&/\d/.test(q)){
    add('phone',"instr(replace(replace(replace(replace(replace(replace(s.phone,' ',''),'-',''),'(',''),')',''),'+',''),'.',''),?)>0",q.replace(/\D/g,''));
  }
  if(!clauses.length)fail('Choose a valid search field.');
  return '('+clauses.join(' OR ')+')';
}

function advancedConditions(raw,identity,args,time){
  let query;
  try{query=JSON.parse(raw);}catch{fail('Invalid advanced filters.');}
  const join=value=>value==='all'?' AND ':value==='any'?' OR ':fail('Choose all or any.');
  const rootJoin=join(query?.match);
  if(!Array.isArray(query.groups)||!query.groups.length||query.groups.length>8)fail('Choose one to eight filter groups.');
  let count=0;
  return '('+query.groups.map(group=>{
    const conditionJoin=join(group?.match);
    if(!Array.isArray(group.rules)||!group.rules.length)fail('Add a condition to each group.');
    return '('+group.rules.map(rule=>{
      if(++count>8)fail('Use up to eight conditions.');
      if(!rule||typeof rule.value!=='string'||(!rule.value.trim()&&!['empty','present'].includes(rule.op))||rule.value.length>100||rule.field==='all')fail('Enter a valid filter value.');
      if(!['contains','excludes','is','isNot','before','after','empty','present'].includes(rule.op))fail('Choose a valid filter operator.');
      if(['before','after'].includes(rule.op)&&!['last','next','created'].includes(rule.field))fail('Choose a date field.');
      const presence=['empty','present'].includes(rule.op);
      const op=presence?'present':rule.op==='isNot'?'is':rule.op;
      const clause=directoryCondition(identity,rule.field,presence?'':rule.value.trim().toLowerCase(),op,args,false,time);
      return ['excludes','isNot','empty'].includes(rule.op)?'NOT '+clause:clause;
    }).join(conditionJoin)+')';
  }).join(rootJoin)+')';
}

async function listStudents(db,identity,params){
  if(params.get('names')==='1')return response({students:await studentNames(db)});
  const q=short(params.get('q'),100).trim().replace(/\s+/gu,' ').toLowerCase(),where=[],args=[];
  const status=params.get('status')??'active';
  if(!['active','archived','all'].includes(status))fail('Choose a valid student status.');
  if(identity.roles?.includes('intern'))where.push('s.archived_at IS NULL');
  if(status==='active')where.push('s.archived_at IS NULL');
  else if(status==='archived')where.push('s.archived_at IS NOT NULL');
  const assigned=params.get('assigned')??(isStaffCoach(identity)?'all':'mine');
  const primaryOnly=params.get('primary')==='1';
  if(assigned==='unassigned')where.push(primaryOnly?'0':'s.assigned_staff_id IS NULL');
  else if(assigned==='all'){
    if(primaryOnly)where.push('s.assigned_staff_id IS NOT NULL');
  }else{
    const member=assigned==='mine'?identity.userId:id(assigned);
    where.push(primaryOnly?'s.assigned_staff_id=?':studentAssignedSql);
    args.push(member);
    if(!primaryOnly)args.push(member);
  }
  for(const field of ['campus','stage','class_year']){
    const value=short(params.get(field),60);
    if(value){where.push(`s.${field}=?`);args.push(field==='class_year'?value:id(value));}
  }
  let rank='0',rankArgs=[];
  if(q){
    const compact=q.replaceAll(' ','');
    const name="lower(trim(s.name))",compactName="replace("+name+",' ','')";
    rank=`CASE WHEN ${name}=? THEN 1 WHEN instr(${name},?)=1 THEN 2 WHEN instr(${name},?)>0 THEN 3
      WHEN ${compactName}=? THEN 4 WHEN instr(${compactName},?)>0 THEN 5 ELSE 6 END`;
    rankArgs=[q,q,q,compact,compact];
    where.push(directoryCondition(identity,params.get('searchField')||'all',q,'contains',args,true));
  }
  const page=Number(params.get('page')??1);
  if(!Number.isInteger(page)||page<1||page>1000)fail('Choose a valid page.');
  const {date,minute}=staffDay();
  if(params.get('rules'))where.push(advancedConditions(params.get('rules'),identity,args,[date,date,minute]));
  const sorts={name:'name',campus:'campus_name',stage:'stage_name',class_year:'class_year',primary:'assigned_name',
    email:'email',phone:'phone',status:'archived_at IS NOT NULL',account:'linked',photo:'has_photo',requests:'request_count',
    last:'last',next:"json_extract(next_slot,'$[0]')",created:'created_at'};
  const sort=params.get('sort'),direction=params.get('direction')||'asc';
  if((sort&&!Object.hasOwn(sorts,sort))||!['asc','desc'].includes(direction))fail('Choose a valid sort order.');
  const order=direction==='asc'?'ASC':'DESC';
  const days=Number(params.get('days')??14);
  if(![7,14,21,28].includes(days))fail('Choose a valid check-in interval.');
  const due=params.get('due')==='1';
  const grouping={campus:['campus','campus_name'],stage:['stage','stage_name'],assigned:['assigned_staff_id','assigned_name']};
  const group=Object.hasOwn(grouping,params.get('group'))?grouping[params.get('group')]:null;
  const ordering=[];
  if(group)ordering.push(group[1]+' COLLATE NOCASE',group[0]);
  if(sort){
    ordering.push(sorts[sort]+' COLLATE NOCASE '+order);
    if(sort==='next')ordering.push("json_extract(next_slot,'$[1]') "+order);
  }else{
    ordering.push('search_rank');
    if(due)ordering.push('last IS NOT NULL','last');
  }
  ordering.push('name COLLATE NOCASE','id');
  const [students,staff,list,years]=await Promise.all([
    all(db,`WITH roster AS (SELECT ${lastMeetingSql} AS last,${rank} AS search_rank,s.email,s.phone,s.account_id IS NOT NULL AS linked,s.created_at,s.created_by,s.id,s.name,s.class_year,s.campus,s.stage,s.assigned_staff_id,json_array_length(s.seat_requests) AS request_count,s.archived_at,s.photo_frame,s.photo_mime IS NOT NULL AS has_photo,s.revision,
      c.label AS campus_name,t.label AS stage_name,COALESCE(NULLIF(p.name,''),'Staff '||substr(s.assigned_staff_id,1,8)) AS assigned_name
      FROM staff_students s LEFT JOIN staff_options c ON c.id=s.campus LEFT JOIN staff_options t ON t.id=s.stage
      LEFT JOIN profiles p ON p.user_id=s.assigned_staff_id
      ${where.length?'WHERE '+where.join(' AND '):''})
      , matches AS (SELECT * FROM roster ${due?'WHERE archived_at IS NULL AND (last IS NULL OR last<=?)':''})
      SELECT id,name,class_year,campus,stage,email,phone,linked,created_at,created_by,assigned_staff_id,request_count,archived_at,photo_frame,has_photo,revision,campus_name,stage_name,assigned_name,last,search_rank,${nextAppointment('json_array(e.date,e.start_minute)','matches.id')} AS next_slot,COUNT(*) OVER () AS total_count,${group?'COUNT(*) OVER (PARTITION BY '+group[0]+')':'NULL'} AS group_count
      FROM matches
      ORDER BY ${ordering.join(',')} LIMIT 50 OFFSET MIN(?,(SELECT MAX(0,COUNT(*)-1)/50*50 FROM matches))`,
      date,date,minute,...rankArgs,...args,...(due?[addDays(date,-days)]:[]),date,date,minute,(page-1)*50),
    all(db,peopleSql,...staffRoleKeys),options(db),all(db,"SELECT DISTINCT class_year AS value FROM staff_students s WHERE class_year<>'' AND "+visibleStudent+" ORDER BY class_year",identity.userId)
  ]);
  const total=students[0]?.total_count??0,totalPages=Math.ceil(total/50),currentPage=Math.min(page,totalPages||1);
  const rows=students.map(({created_by,...student})=>({...student,canEdit:canEdit(identity,{...student,created_by})}));
  return response({date,days,students:rows,staff,options:list,years:years.map(row=>row.value),total,totalPages,page:currentPage,hasMore:currentPage<totalPages});
}

const canDeleteNote=(identity,note)=>note.author_id===identity.userId||(note.author_id===null&&identity.admin===true);

async function detail(db,identity,student){
  const [appointments,notes,events,list,staff,accountPhoto]=await Promise.all([
    all(db,`WITH appointments AS (
      SELECT e.id,e.date,e.start_minute,e.end_minute+e.overnight_minutes AS end_minute,es.attendance AS status,es.rescheduled_at,e.title,e.term_id,e.week,e.user_id,
        COALESCE(NULLIF(p.name,''),'Staff '||substr(e.user_id,1,8))||${additionalNames} AS staff_name,
        ? IN (SELECT value FROM json_each(e.additional_staff)) AS participant,
        ${appointmentVisible} AS visible
      FROM staff_entry_students es JOIN staff_entries e ON e.id=es.entry_id
      LEFT JOIN profiles p ON p.user_id=e.user_id WHERE es.student_id=?
    )
    SELECT id,date,start_minute,end_minute,CASE WHEN visible OR participant THEN status END AS status, CASE WHEN visible OR participant THEN rescheduled_at END AS rescheduled_at,
      CASE WHEN visible OR participant THEN title END AS title,term_id,week,user_id,staff_name,(visible OR participant) AS visible,participant
    FROM appointments ORDER BY date DESC,start_minute DESC,id LIMIT 200`,
    identity.userId,Number(isStaffCoach(identity)),identity.userId,identity.userId,student.id),
    all(db,`SELECT n.*,CASE WHEN n.author_id IS NULL THEN 'Former staff' ELSE
      COALESCE(NULLIF(p.name,''),'Staff '||substr(n.author_id,1,8)) END AS author
      FROM staff_student_notes n LEFT JOIN profiles p ON p.user_id=n.author_id
      WHERE n.student_id=? AND ${visibleNote} ORDER BY n.created_at DESC,n.id LIMIT 200`,student.id,identity.userId),
    student.account_id?all(db,`SELECT e.id,e.title,e.starts,a.status,a.checked_in_at FROM hub_event_attendance a
      JOIN hub_events e ON e.id=a.event_id WHERE a.attendee_id=? AND a.walk_in_name IS NULL
      AND a.status IN ('present','absent') AND e.trashed_at IS NULL ORDER BY e.starts DESC LIMIT 200`,student.account_id):[],
    options(db),all(db,peopleSql,...staffRoleKeys),
    student.account_id&&canEdit(identity,student)?one(db,"SELECT frame FROM profile_avatars WHERE user_id=? AND photo<>''",student.account_id):null
  ]);
  return response({student,accountPhoto,appointments,notes:notes.map(note=>({...note,canDelete:!student.archived_at&&canDeleteNote(identity,note)})),events,options:list,staff,canEdit:canEdit(identity,student),coach:isStaffCoach(identity),user:identity.userId});
}

async function matchingAccounts(db,identity,body){
  const name=short(body.name,100),email=short(body.email,254);
  if(!name)fail('Enter a student name.');
  const rows=await all(db,`SELECT a.user_id AS id,p.name,a.email,
    (trim(p.name)=? COLLATE NOCASE) AS name_match,(a.email=? COLLATE NOCASE) AS email_match
    FROM accounts a LEFT JOIN profiles p USING(user_id)
    WHERE (trim(p.name)=? COLLATE NOCASE OR a.email=? COLLATE NOCASE)
      AND NOT EXISTS(SELECT 1 FROM staff_students s WHERE s.account_id=a.user_id AND NOT ${visibleStudent})
    ORDER BY email_match DESC,p.name,a.email`,name,email,name,email,identity.userId);
  return response({accounts:rows.map(row=>({
    id:row.id,name:row.name||'ACS account',nameMatch:Boolean(row.name_match),emailMatch:Boolean(row.email_match),
    emailHint:row.email_match?row.email:row.email.replace(/^(.).*(@.*)$/u,'$1…$2')
  }))});
}

async function saveStudent(db,identity,previous,body,notify){
  const expected=revision(body.revision),coach=isStaffCoach(identity);
  if(previous&&!canEdit(identity,previous))fail('Only their assigned staff member or a player-coach can edit this student.',403);
  if((previous?.revision??0)!==expected)return conflict(previous);
  if(!coach&&('team_members' in body||'assigned_staff_id' in body||'archived' in body))fail('Player-coach access is required to assign or archive students.',403);
  const name=short(body.name,100),classYear=short(body.class_year,60);
  const phone=short(body.phone,45)||null,email=short(body.email,254)||null;
  if(!name)fail('Enter a student name.');
  if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))fail('Enter a valid email.');
  const account=optionalId(body.account_id),campus=optionalId(body.campus),stage=optionalId(body.stage);
  let assigned=coach&&Object.hasOwn(body,'assigned_staff_id')?optionalId(body.assigned_staff_id):previous?previous.assigned_staff_id:identity.userId;
  let members=JSON.parse(previous?.team_json??'[]');
  if(Object.hasOwn(body,'team_members')){
    if(!Array.isArray(body.team_members))fail('Choose team members.');
    members=[...new Set(body.team_members.map(id))];
    const staff=await all(db,peopleSql,...staffRoleKeys);
    if(members.some(member=>!staff.some(person=>person.id===member)))fail('Choose active team members.');
  }
  if(!assigned&&!previous?.assigned_staff_id&&members.length)assigned=members[0];
  members=members.filter(member=>member!==assigned);
  if(!assigned&&members.length)fail('Choose a primary team member.');
  const archived=coach&&Object.hasOwn(body,'archived')?(body.archived?previous?.archived_at??Date.now():null):previous?.archived_at??null;
  const key=previous?.id??crypto.randomUUID();
  const [accountExists,eligibleStaff,list]=await Promise.all([
    account?one(db,'SELECT 1 FROM accounts WHERE user_id=?',account):true,
    assigned?one(db,'SELECT 1 FROM application_roles WHERE user_id=? AND role IN (?,?,?)',assigned,...staffRoleKeys):true,options(db)
  ]);
  if(!accountExists)fail('No account matches that member code.');
  if(!eligibleStaff&&assigned!==previous?.assigned_staff_id)fail('Choose a staff member.');
  for(const [kind,value] of [['campus',campus],['stage',stage]]){
    if(value&&!list.some(option=>option.id===value&&option.kind===kind&&(!option.retired_at||previous?.[kind]===value)))fail('Choose an active '+kind+'.');
  }
  const photo=await readImageData(body.photo);
  const frame=photo===null?null:body.frame!=null?readFrame(body.frame):photo?null:previous?.photo_frame??null;
  if(frame&&!photo&&!previous?.has_photo)fail('Choose a photo before adjusting its crop.');
  const fields=[name,account,campus,classYear,stage,assigned,JSON.stringify(members),phone,email,archived];
  // Check in the insert itself so concurrent additions cannot bypass duplicate review.
  const match="(s.name=? COLLATE NOCASE OR s.email=? COLLATE NOCASE OR s.account_id=?)";
  const matchArgs=[name,email,account];
  const reviewed=Array.isArray(body.reviewed)?body.reviewed.map(item=>({id:studentRecordId(item?.id),revision:revision(item?.revision)})):[];
  const write=previous?stmt(db,`UPDATE staff_students SET name=?,account_id=?,campus=?,class_year=?,stage=?,assigned_staff_id=?,team_json=?,
    phone=?,email=?,archived_at=?,seat_requests=CASE WHEN assigned_staff_id IS ? THEN seat_requests ELSE '[]' END,photo_frame=?,photo_mime=CASE WHEN ? THEN ? ELSE photo_mime END,
    photo_base64=CASE WHEN ? THEN ? ELSE photo_base64 END,revision=revision+1 WHERE id=? AND revision=?
    AND (account_id IS ? OR NOT EXISTS(SELECT 1 FROM staff_students WHERE account_id=? AND id<>?))`,
    ...fields,assigned,frame,Number(photo!==undefined),photo?.mime??null,Number(photo!==undefined),photo?.encoded??null,key,expected,account,account,key):
    stmt(db,`INSERT INTO staff_students(name,account_id,campus,class_year,stage,assigned_staff_id,team_json,phone,email,archived_at,photo_frame,photo_mime,photo_base64,id,created_by,created_at,revision)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1 WHERE NOT EXISTS (
        SELECT 1 FROM staff_students s WHERE ${match} AND (s.account_id=? OR NOT EXISTS (
          SELECT 1 FROM json_each(?) r WHERE json_extract(r.value,'$.id')=s.id AND json_extract(r.value,'$.revision')=s.revision)))`,
      ...fields,frame,photo?.mime??null,photo?.encoded??null,key,identity.userId,Date.now(),...matchArgs,account,JSON.stringify(reviewed));
  const previousMembers=JSON.parse(previous?.team_json??'[]'),oldPrimary=previous?.assigned_staff_id;
  const recipients=[...members.filter(person=>!previousMembers.includes(person)),...previousMembers.filter(person=>!members.includes(person))];
  if(assigned!==oldPrimary)recipients.push(assigned,oldPrimary);
  const result=await contactWrite(db,write,notify,identity.userId,key,archived?[]:recipients,'Student contact assignment',
    ' updated your contact assignment for a student.');
  if(!previous&&!result.meta.changes){
    const matches=await all(db,`SELECT ${studentFields} FROM staff_students s WHERE ${match} AND ${visibleStudent} ORDER BY s.archived_at IS NOT NULL,s.name,s.id`,...matchArgs,identity.userId);
    if(!matches.length)fail('Ask a player-coach to review this student record.',409);
    return response({error:'Review possible student matches.',current:{matches:matches.map(s=>({...s,canEdit:canEdit(identity,s)}))}},409);
  }
  if(previous&&!result.meta.changes&&account&&account!==previous.account_id&&
    await one(db,'SELECT 1 FROM staff_students WHERE account_id=? AND id<>?',account,key)){
    fail('This ACS account is already linked to another student. Review the matching student again.',409);
  }
  const current=await record(db,key,identity.userId);
  return result.meta.changes?response(current,previous?200:201):conflict(current);
}

async function saveNote(db,identity,student,key,body){
  if(student.archived_at)fail('Restore this student before adding or editing notes.',423);
  const bodyText=short(body.body,6000),expected=revision(body.revision);
  if(!bodyText)fail('Enter a note.');
  const previous=key?await one(db,`SELECT * FROM staff_student_notes n WHERE id=? AND student_id=? AND ${visibleNote}`,studentRecordId(key),student.id,identity.userId):null;
  if(key&&!previous)fail('Student note not found.',404);
  if(previous&&previous.author_id!==identity.userId)fail('Only the note author may edit it.',403);
  if((previous?.revision??0)!==expected)return conflict(previous);
  const noteId=previous?.id??crypto.randomUUID(),now=Date.now();
  const result=previous?await stmt(db,`UPDATE staff_student_notes SET body=?,edited_at=?,revision=revision+1
    WHERE id=? AND revision=? AND author_id=? AND EXISTS(SELECT 1 FROM staff_students WHERE id=? AND archived_at IS NULL)`,
    bodyText,now,noteId,expected,identity.userId,student.id).run():
    await stmt(db,`INSERT INTO staff_student_notes(id,student_id,author_id,body,created_at,revision)
    SELECT ?,id,?,?,?,1 FROM staff_students WHERE id=? AND archived_at IS NULL`,noteId,identity.userId,bodyText,now,student.id).run();
  const current=await one(db,`SELECT * FROM staff_student_notes n WHERE id=? AND ${visibleNote}`,noteId,identity.userId);
  return result.meta.changes?response(current,previous?200:201):conflict(current);
}

async function deleteNote(db,identity,student,key,body){
  if(student.archived_at)fail('Restore this student before deleting notes.',423);
  const expected=revision(body.revision);
  const note=await one(db,`SELECT author_id FROM staff_student_notes n WHERE id=? AND student_id=? AND ${visibleNote}`,studentRecordId(key),student.id,identity.userId);
  if(!note)fail('Student note not found.',404);
  if(!canDeleteNote(identity,note))fail('You cannot delete this note.',403);
  const result=await stmt(db,`DELETE FROM staff_student_notes WHERE id=? AND student_id=? AND author_id IS ? AND revision=?
    AND EXISTS(SELECT 1 FROM staff_students WHERE id=? AND archived_at IS NULL)`,key,student.id,note.author_id,expected,student.id).run();
  if(!result.meta.changes)fail('The note or student changed. Review the current record before deleting.',409);
  return response({deleted:true});
}

async function saveOption(db,body){
  const {kind}=body,label=short(body.label,80),expected=revision(body.revision);
  const pos=body.position;
  if(!['campus','stage'].includes(kind)||!label||!Number.isInteger(pos)||pos<0||pos>1000000)fail('Choose a type, name and order.');
  const key=body.id?id(body.id):crypto.randomUUID();
  const previous=await one(db,'SELECT * FROM staff_options WHERE id=?',key);
  if((previous?.revision??0)!==expected)return conflict(previous);
  if(previous&&previous.kind!==kind)fail('The option type cannot be changed.');
  const values=[label,pos,body.retired?previous?.retired_at??Date.now():null];
  let result;
  try{
    result=previous?await stmt(db,`UPDATE staff_options SET label=?,position=?,retired_at=?,revision=revision+1 WHERE id=? AND revision=?`,
      ...values,key,expected).run():await stmt(db,`INSERT INTO staff_options(label,position,retired_at,id,kind,revision)
      VALUES(?,?,?,?,?,1)`,...values,key,kind).run();
  }catch(error){if(/unique/i.test(error.message))fail('That name is already used in this list.',409);throw error;}
  const current=await one(db,'SELECT * FROM staff_options WHERE id=?',key);
  return result.meta.changes?response(current):conflict(current);
}

async function inviteHash(token){
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}

async function appointmentInvite(db,owner,student,entry){
  const token=crypto.randomUUID(),hash=await inviteHash(token);
  const result=await stmt(db,`INSERT INTO staff_appointment_invites(entry_id,student_id,token_hash,expires,account_id)
    SELECT es.entry_id,s.id,CASE WHEN s.account_id IS NULL THEN ? END,?,s.account_id
    FROM staff_entry_students es JOIN staff_entries e ON e.id=es.entry_id JOIN staff_students s ON s.id=es.student_id
    WHERE e.user_id=? AND es.entry_id=? AND es.student_id=? AND s.archived_at IS NULL
    ON CONFLICT(entry_id,student_id) DO UPDATE SET
      account_id=COALESCE(excluded.account_id,staff_appointment_invites.account_id),
      token_hash=CASE WHEN COALESCE(excluded.account_id,staff_appointment_invites.account_id) IS NULL THEN excluded.token_hash END,
      expires=excluded.expires RETURNING token_hash`,hash,Date.now()+7*86400000,owner,entry,student).first();
  if(!result)fail('This appointment is unavailable for sharing.',404);
  return response({path:result.token_hash?'#appointments/'+token:'#appointments'});
}

export async function studentAppointments(request,db,identity,action){
  if(!identity.email)fail('Sign in or create an account to view your appointments.',401);
  if(!action&&request.method==='GET'){
    const appointments=await all(db,`SELECT e.date,e.start_minute,e.end_minute+e.overnight_minutes AS end_minute,es.attendance,es.rescheduled_at,
      COALESCE(NULLIF(p.name,''),'ACS staff')||${additionalNames} AS staff_name
      FROM staff_appointment_invites i JOIN staff_entry_students es USING(entry_id,student_id)
      JOIN staff_entries e ON e.id=es.entry_id JOIN staff_students s ON s.id=es.student_id
      LEFT JOIN profiles p ON p.user_id=e.user_id WHERE i.account_id=? AND s.archived_at IS NULL
      AND (s.account_id IS NULL OR s.account_id=i.account_id) ORDER BY e.date DESC,e.start_minute`,identity.userId);
    return response({appointments});
  }
  if(action==='accept'&&request.method==='POST'){
    const {token}=await payload(request);
    const hash=await inviteHash(id(token));
    const result=await stmt(db,`UPDATE staff_appointment_invites SET account_id=? WHERE token_hash=?
      AND (account_id=? OR (account_id IS NULL AND expires>?))
      AND EXISTS(SELECT 1 FROM staff_students s WHERE s.id=student_id AND s.archived_at IS NULL
        AND (s.account_id IS NULL OR s.account_id=?)
        AND (staff_appointment_invites.account_id IS NOT NULL OR NULLIF(s.email,'') IS NULL OR lower(s.email)=lower(?)))`,
      identity.userId,hash,identity.userId,Date.now(),identity.userId,identity.email).run();
    if(!result.meta.changes)fail('This invitation is unavailable for this account. Check the invited email address or ask staff for a new link.',403);
    return response({accepted:true});
  }
  fail('Appointment endpoint not found.',404);
}

export async function staffStudentsRoute(request,db,identity,route,a,b,c,d,notify){
  if(!isStaff(identity))fail('Staff access required.',403);
  const method=request.method;
  if(route==='options'&&!a){
    if(method==='GET')return response({options:await options(db)});
    if(method==='PUT'){
      if(!isStaffCoach(identity))fail('Player-coach access required.',403);
      return saveOption(db,await payload(request));
    }
  }
  if(route==='students'&&!a){
    if(method==='GET')return listStudents(db,identity,new URL(request.url).searchParams);
    if(method==='POST')return saveStudent(db,identity,null,await payload(request,360000),notify);
  }
  if(route==='students'&&a==='account-matches'&&!b&&method==='POST')return matchingAccounts(db,identity,await payload(request));
  if(route==='students'&&a&&!d){
    if(b==='photo'&&!c&&['GET','HEAD'].includes(method)){
      const row=await one(db,`SELECT photo_base64 AS photo,photo_mime AS mime FROM staff_students s WHERE id=? AND photo_mime IS NOT NULL AND ${visibleStudent}`,studentRecordId(a),identity.userId);
      return profilePhotoResponse(row,method);
    }
    const student=await record(db,studentRecordId(a),identity.userId);
    if(!student)fail('Student not found.',404);
    if(b==='account-photo'&&!c&&['GET','HEAD'].includes(method)){
      if(!canEdit(identity,student))fail('Student editing access required.',403);
      const row=await one(db,`SELECT a.photo,a.mime FROM profile_avatars a JOIN staff_students s ON s.account_id=a.user_id
        WHERE s.id=? AND s.revision=? AND a.photo<>''`,student.id,student.revision);
      return profilePhotoResponse(row,method);
    }
    if(b==='archive'&&!c&&method==='POST'){
      const body=await payload(request);
      if(typeof body.archived!=='boolean')fail('Choose archive or restore.');
      if(!isStaffCoach(identity)&&!(body.archived&&student.assigned_staff_id===identity.userId))fail('Student archive access required.',403);
      const result=await stmt(db,`UPDATE staff_students SET archived_at=CASE WHEN ? THEN COALESCE(archived_at,?) ELSE NULL END,
        revision=revision+1 WHERE id=? AND revision=?`,Number(body.archived),Date.now(),student.id,revision(body.revision)).run();
      const current=await record(db,student.id,identity.userId);
      return result.meta.changes?response(current??{archived:true}):conflict(current);
    }
    if(b==='seat'&&!c&&method==='POST')return changeSeat(db,identity,student,await payload(request),notify);
    if(!b&&method==='GET')return detail(db,identity,student);
    if(!b&&method==='PUT')return saveStudent(db,identity,student,await payload(request,360000),notify);
    if(b==='appointment-invite'&&c&&method==='POST')return appointmentInvite(db,identity.userId,student.id,id(c));
    if(b==='notes'&&c&&method==='DELETE')return deleteNote(db,identity,student,c,await payload(request));
    if(b==='notes'&&(method==='POST'&&!c||method==='PUT'&&c))return saveNote(db,identity,student,c,await payload(request,15000));
  }
  fail('This staff endpoint could not be found.',404);
}
