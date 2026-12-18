import {coordDocuments} from './coord-documents.js';
import {RequestError} from './common.js';
import {groupId,payload,short} from './http.js';
import {isStaff,isStaffCoach,staffRoleKeys} from './roles.js';
import {calendarApprovalsRequired,calendarCategories,calendarPeriods,calendarWeekend,defaultDayStatus,stages,validDate,shiftDate} from '../public/coord-calc.js';
import {addDays,staffDay,staffZone} from '../public/staff-calc.js';

const response=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store'}});
const conflict=current=>response({error:'This record changed. Review the current values and try again.',current},409);
const fail=(message,status=400)=>{throw new RequestError(message,status);};
const stmt=(db,sql,...values)=>db.prepare(sql).bind(...values);
const one=(db,sql,...values)=>stmt(db,sql,...values).first();
const all=async(db,sql,...values)=>(await stmt(db,sql,...values).all()).results;
const uuid=()=>crypto.randomUUID();
const id=value=>typeof value==='string'&&groupId.test(value)?value:fail('Choose a valid record.');
const revision=value=>Number.isSafeInteger(value)&&value>=0?value:fail('Review the saved revision.');
const text=(value,max)=>typeof value==='string'?value.trim().slice(0,max):value==null?'':fail('Enter text.');
const date=(value,label='date')=>value==null||value===''?null:validDate(value)?value:fail(`Choose a valid ${label}.`);
const stageKeys=stages.map(([key])=>key);
const coachOnly=identity=>{if(!isStaffCoach(identity))fail('Player-coach access required.',403);};

function webUrl(value){
  if(value==null||value==='')return null;
  let url;
  try{url=new URL(String(value).trim());}catch{fail('Enter a valid web link.');}
  if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.href.length>4096)fail('Enter an HTTP or HTTPS link without credentials.');
  return url.href;
}
async function members(db,value){
  if(!Array.isArray(value)||value.length>20)fail('Choose up to 20 committee members.');
  const ids=[],list=[],names=new Set();
  for(const member of value){
    if(member?.id!=null){
      const key=id(member.id);
      if(!ids.includes(key)){ids.push(key);list.push({id:key});}
    }else{
      const name=short(member?.name,80);
      if(!name)fail('Enter a committee member name.');
      if(!names.has(name.toLowerCase())){names.add(name.toLowerCase());list.push({name});}
    }
  }
  if(ids.length){
    const found=await one(db,`SELECT count(DISTINCT user_id) AS n FROM application_roles WHERE role IN (?,?,?)
      AND user_id IN (SELECT value FROM json_each(?))`,...staffRoleKeys,JSON.stringify(ids));
    if(found.n!==ids.length)fail('Choose committee members from the current staff team.');
  }
  return JSON.stringify(list);
}
function links(value){
  if(!Array.isArray(value)||value.length>12)fail('Add up to 12 links.');
  return JSON.stringify(value.map(link=>({title:short(link?.title,120)||fail('Enter a link title.'),url:webUrl(link?.url)??fail('Enter a valid web link.')})));
}
async function projectFields(db,body,{partial=false}={}){
  const fields={};
  const has=key=>!partial||Object.hasOwn(body,key);
  if(has('title'))fields.title=short(body.title,160)||fail('Enter a project title.');
  if(has('stage')){if(!stageKeys.includes(body.stage))fail('Choose a stage.');fields.stage=body.stage;}
  for(const [key,label] of [['plan_date','planning date'],['promote_date','promoting date'],['start_date','start date'],['end_date','end date']])
    if(has(key))fields[key]=date(body[key],label);
  if(has('members'))fields.members_json=await members(db,body.members??[]);
  if(has('links'))fields.links_json=links(body.links??[]);
  if(has('folder_url'))fields.folder_url=webUrl(body.folder_url);
  if(has('notes'))fields.notes=text(body.notes,20000);
  if(has('learnings'))fields.learnings=text(body.learnings,20000);
  if(has('recurring'))fields.recurring=body.recurring===false||body.recurring===0?0:1;
  return fields;
}
const checkRange=project=>{
  if(project.start_date&&project.end_date&&project.end_date<project.start_date)fail('The end date must be on or after the start date.');
};

const projectSelect=`SELECT p.*,
  (SELECT count(*) FROM staff_coord_tasks t WHERE t.deleted_by IS NULL AND t.project_id=p.id) AS tasks_total,
  (SELECT count(*) FROM staff_coord_tasks t WHERE t.deleted_by IS NULL AND t.project_id=p.id AND t.done_at IS NOT NULL) AS tasks_done,
  (SELECT count(*) FROM staff_coord_tasks t WHERE t.deleted_by IS NULL AND t.project_id=p.id AND t.done_at IS NULL AND t.due_date<?) AS tasks_overdue
  FROM staff_coord_projects p`;
const shape=({members_json,links_json,...project})=>({...project,members:JSON.parse(members_json),links:JSON.parse(links_json),recurring:Boolean(project.recurring)});
const readProject=async(db,key)=>{
  const row=await one(db,projectSelect+' WHERE p.id=?',staffDay().date,key);
  return row?shape(row):null;
};
const tasks=(db,key)=>all(db,'SELECT * FROM staff_coord_tasks WHERE deleted_by IS NULL AND project_id=? ORDER BY position,created_at,id',key);
const years=db=>all(db,'SELECT * FROM staff_coord_years ORDER BY start_date DESC');
const yearById=async(db,key)=>await one(db,'SELECT * FROM staff_coord_years WHERE id=?',id(key))??fail('The planning year could not be found.',404);
const canArchive=(identity,project)=>isStaffCoach(identity)||project.created_by===identity.userId;

async function overview(db,params){
  const list=await years(db),today=staffDay().date;
  const requested=params.get('year');
  const year=requested?list.find(row=>row.id===requested)??fail('The planning year could not be found.',404):
    list.find(row=>row.start_date<=today&&today<=row.end_date)??list[0]??null;
  if(!year)return response({years:[],year:null,projects:[],dates:[]});
  const [projects,dates]=await Promise.all([
    all(db,projectSelect+' WHERE p.year_id=? AND p.archived_at IS NULL ORDER BY p.title COLLATE NOCASE',today,year.id),
    all(db,'SELECT * FROM staff_coord_dates WHERE year_id=? ORDER BY start_date,position,id',year.id)
  ]);
  return response({years:list,year,projects:projects.map(shape),dates});
}

async function archivedProjects(db,params){
  const year=await yearById(db,params.get('year'));
  const projects=await all(db,`SELECT id,title,archived_at FROM staff_coord_projects
    WHERE year_id=? AND archived_at IS NOT NULL ORDER BY archived_at DESC,id`,year.id);
  return response(projects);
}

async function projectDetail(db,project){
  const [list,previous]=await Promise.all([tasks(db,project.id),project.previous_id?one(db,
    `SELECT p.id,p.title,p.learnings,p.notes,y.name AS year_name FROM staff_coord_projects p JOIN staff_coord_years y ON y.id=p.year_id WHERE p.id=?`,project.previous_id):null]);
  return response({...project,tasks:list,previous});
}

async function createProject(db,user,body){
  const year=await yearById(db,body.year_id);
  const fields={title:'',stage:'not_started',plan_date:null,promote_date:null,start_date:null,end_date:null,members_json:'[]',links_json:'[]',
    folder_url:null,notes:'',learnings:'',recurring:1,...await projectFields(db,body,{partial:true})};
  if(!fields.title)fail('Enter a project title.');
  checkRange(fields);
  const key=uuid(),now=Date.now(),columns=Object.keys(fields);
  await stmt(db,`INSERT INTO staff_coord_projects(id,year_id,${columns.join(',')},created_by,created_at,updated_by,updated_at,revision)
    VALUES(?,?,${columns.map(()=>'?').join(',')},?,?,?,?,0)`,key,year.id,...Object.values(fields),user,now,user,now).run();
  return response(await readProject(db,key),201);
}

async function updateProject(db,user,project,body){
  if(project.archived_at)fail('Restore the project first.',423);
  const fields=await projectFields(db,body,{partial:true});
  checkRange({...project,...fields});
  const columns=Object.keys(fields);
  if(!columns.length)fail('Change at least one field.');
  const result=await stmt(db,`UPDATE staff_coord_projects SET ${columns.map(c=>c+'=?').join(',')},updated_by=?,updated_at=?,revision=revision+1
    WHERE id=? AND revision=?`,...Object.values(fields),user,Date.now(),project.id,revision(body.revision)).run();
  const current=await readProject(db,project.id);
  return result.meta.changes?response(current):conflict(current);
}

async function taskAssignment(db,committee,body){
  const person=body.assignee_id?{id:body.assignee_id}:body.assignee_name?{name:body.assignee_name}:committee[0];
  if(!person)fail('Choose an assignee or set the project’s committee point person.');
  if(person.id)await members(db,[person]);
  else if(!committee.some(member=>member.name===person.name))fail('Choose someone on the committee.');
  return [person.id??null,person.name??null];
}
const requiredDue=value=>date(value,'due date')??fail('Choose a due date.');

async function addTask(db,user,project,body){
  if(project.archived_at)fail('Restore the project first.',423);
  const task={id:uuid(),text:short(body.text,300)||fail('Enter a to-do.'),due_date:requiredDue(body.due_date)};
  const assignment=await taskAssignment(db,project.members,body);
  const count=await one(db,'SELECT count(*) AS n,COALESCE(MAX(position),-1)+1 AS next FROM staff_coord_tasks WHERE deleted_by IS NULL AND project_id=?',project.id);
  if(count.n>=200)fail('A project to-do list can hold up to 200 items.');
  await stmt(db,`INSERT INTO staff_coord_tasks(id,project_id,text,due_date,position,created_by,created_at,assignee_id,assignee_name) VALUES(?,?,?,?,?,?,?,?,?)`,
    task.id,project.id,task.text,task.due_date,count.next,user,Date.now(),...assignment).run();
  return response(await one(db,'SELECT * FROM staff_coord_tasks WHERE id=?',task.id),201);
}

async function updateTask(db,user,task,body){
  const sets=[],values=[];
  if(Object.hasOwn(body,'text')){sets.push('text=?');values.push(short(body.text,300)||fail('Enter a to-do.'));}
  if('due_date' in body||'text' in body||'assignee_id' in body||'assignee_name' in body){
    sets.push('due_date=?');
    values.push(requiredDue('due_date' in body?body.due_date:task.due_date));
    if('assignee_id' in body||'assignee_name' in body||(!task.assignee_id&&!task.assignee_name)){
      const project=await readProject(db,task.project_id);
      sets.push('assignee_id=?','assignee_name=?');
      values.push(...await taskAssignment(db,project.members,body));
    }
  }
  const changesCompletion=Object.hasOwn(body,'done');
  if(changesCompletion){
    if(typeof body.done!=='boolean')fail('Choose done or not done.');
    // Keep the original completion when it is already checked.
    sets.push('done_at=CASE WHEN ? THEN COALESCE(done_at,?) ELSE NULL END','done_by=CASE WHEN ? THEN COALESCE(done_by,?) ELSE NULL END');
    values.push(Number(body.done),Date.now(),Number(body.done),user);
  }
  if(!sets.length)fail('Change the to-do.');
  const expected=Object.hasOwn(body,'revision')?revision(body.revision):task.revision;
  values.push(task.id,expected);
  if(changesCompletion)values.push(user);
  const updated=await one(db,`UPDATE staff_coord_tasks SET ${sets.join(',')},revision=revision+1 WHERE deleted_by IS NULL AND id=? AND revision=?
    AND EXISTS(SELECT 1 FROM staff_coord_projects p WHERE p.id=staff_coord_tasks.project_id AND p.archived_at IS NULL)
    ${changesCompletion?'AND assignee_id=?':''} RETURNING *`,...values);
  if(updated)return response(updated);
  const current=await one(db,`SELECT t.* FROM staff_coord_tasks t JOIN staff_coord_projects p ON p.id=t.project_id
    WHERE t.deleted_by IS NULL AND t.id=? AND p.archived_at IS NULL`,task.id);
  if(changesCompletion&&current&&current.assignee_id!==user)fail('Only the assigned person can complete or reopen this task.',403);
  return conflict(current);
}

function yearFields(body){
  const name=short(body.name,60)||fail('Enter a year name.');
  const start_date=date(body.start_date,'start date')??fail('Choose a start date.');
  const end_date=date(body.end_date,'end date')??fail('Choose an end date.');
  if(end_date<=start_date)fail('The year must end after it starts.');
  return {name,start_date,end_date};
}
async function saveYear(db,user,body){
  const fields=yearFields(body);
  if(!body.id){
    const key=uuid();
    await stmt(db,'INSERT INTO staff_coord_years(id,name,start_date,end_date,revision,created_at,created_by) VALUES(?,?,?,?,0,?,?)',
      key,fields.name,fields.start_date,fields.end_date,Date.now(),user).run();
    return response(await one(db,'SELECT * FROM staff_coord_years WHERE id=?',key),201);
  }
  const year=await yearById(db,body.id);
  const result=await stmt(db,'UPDATE staff_coord_years SET name=?,start_date=?,end_date=?,revision=revision+1 WHERE id=? AND revision=?',
    fields.name,fields.start_date,fields.end_date,year.id,revision(body.revision)).run();
  const current=await one(db,'SELECT * FROM staff_coord_years WHERE id=?',year.id);
  return result.meta.changes?response(current):conflict(current);
}

async function saveDates(db,year,body){
  if(!Array.isArray(body.dates)||body.dates.length>80)fail('Add up to 80 campus dates.');
  const rows=body.dates.map((row,position)=>{
    const start_date=date(row?.start_date,'campus date')??fail('Choose a date for each campus date.');
    const end_date=date(row?.end_date,'campus end date');
    if(end_date&&end_date<start_date)fail('A campus date range must end on or after it starts.');
    return [uuid(),year.id,short(row?.campus,40)||fail('Enter a campus.'),short(row?.label,80)||fail('Enter what each date is.'),start_date,end_date,position];
  });
  const guard=stmt(db,'UPDATE staff_coord_years SET revision=revision+1 WHERE id=? AND revision=?',year.id,revision(body.revision));
  const writes=[guard,stmt(db,'DELETE FROM staff_coord_dates WHERE year_id=? AND changes()=1',year.id)];
  if(rows.length)writes.push(stmt(db,`INSERT INTO staff_coord_dates(id,year_id,campus,label,start_date,end_date,position)
    SELECT value->>0,value->>1,value->>2,value->>3,value->>4,value->>5,value->>6 FROM json_each(?)
    WHERE (SELECT revision FROM staff_coord_years WHERE id=?)=?`,JSON.stringify(rows),year.id,year.revision+1));
  const [result]=await db.batch(writes);
  const current=await one(db,'SELECT * FROM staff_coord_years WHERE id=?',year.id);
  if(!result.meta.changes)return conflict(current);
  return response({year:current,dates:await all(db,'SELECT * FROM staff_coord_dates WHERE year_id=? ORDER BY start_date,position,id',year.id)});
}

async function rollover(db,user,source,body){
  const fields=yearFields(body),mode=body.mode==='date'?'date':'weekday';
  if(!Array.isArray(body.project_ids)||body.project_ids.length>300)fail('Choose up to 300 projects to copy.');
  const ids=[...new Set(body.project_ids.map(id))];
  const projects=ids.length?await all(db,`SELECT * FROM staff_coord_projects WHERE year_id=? AND archived_at IS NULL
    AND id IN (SELECT value FROM json_each(?))`,source.id,JSON.stringify(ids)):[];
  if(projects.length!==ids.length)fail('Some projects changed. Reload and choose again.',409);
  const year=uuid(),now=Date.now(),copies=new Map(projects.map(project=>[project.id,uuid()]));
  const writes=[stmt(db,'INSERT INTO staff_coord_years(id,name,start_date,end_date,revision,created_at,created_by) VALUES(?,?,?,?,0,?,?)',
    year,fields.name,fields.start_date,fields.end_date,now,user)];
  for(const project of projects){
    writes.push(stmt(db,`INSERT INTO staff_coord_projects(id,year_id,title,stage,plan_date,promote_date,start_date,end_date,members_json,links_json,
      folder_url,notes,learnings,recurring,previous_id,created_by,created_at,updated_by,updated_at,revision)
      VALUES(?,?,?,'not_started',?,?,?,?,?,?,?,'','',?,?,?,?,?,?,0)`,copies.get(project.id),year,project.title,
      ...['plan_date','promote_date','start_date','end_date'].map(field=>shiftDate(project[field],mode)),
      project.members_json,project.links_json,project.folder_url,project.recurring,project.id,user,now,user,now));
  }
  const copiedTasks=ids.length?await all(db,`SELECT project_id,text,position,due_date,assignee_id,assignee_name FROM staff_coord_tasks
    WHERE deleted_by IS NULL AND project_id IN (SELECT value FROM json_each(?)) ORDER BY project_id,position`,JSON.stringify(ids)):[];
  if(copiedTasks.length)writes.push(stmt(db,`INSERT INTO staff_coord_tasks(id,project_id,text,due_date,position,assignee_id,assignee_name,created_by,created_at)
    SELECT value->>0,value->>1,value->>2,value->>4,value->>3,value->>5,value->>6,?,? FROM json_each(?)`,user,now,
    JSON.stringify(copiedTasks.map(task=>[uuid(),copies.get(task.project_id),task.text,task.position,shiftDate(task.due_date,mode),task.assignee_id,task.assignee_name]))));
  if(body.copy_dates){
    const dates=await all(db,'SELECT * FROM staff_coord_dates WHERE year_id=? ORDER BY position',source.id);
    if(dates.length)writes.push(stmt(db,`INSERT INTO staff_coord_dates(id,year_id,campus,label,start_date,end_date,position)
      SELECT value->>0,?,value->>1,value->>2,value->>3,value->>4,value->>5 FROM json_each(?)`,year,
      JSON.stringify(dates.map(row=>[uuid(),row.campus,row.label,shiftDate(row.start_date,mode),shiftDate(row.end_date,mode),row.position]))));
  }
  await db.batch(writes);
  return response(await one(db,'SELECT * FROM staff_coord_years WHERE id=?',year),201);
}

async function importProjects(db,user,year,body){
  if(!Array.isArray(body.projects)||!body.projects.length||body.projects.length>300)fail('Import between 1 and 300 projects.');
  const existing=new Set((await all(db,'SELECT lower(title) AS title FROM staff_coord_projects WHERE year_id=? AND archived_at IS NULL',year.id)).map(row=>row.title));
  const now=Date.now(),writes=[],skipped=[];
  for(const draft of body.projects){
    const fields={title:'',stage:'not_started',plan_date:null,promote_date:null,start_date:null,end_date:null,members_json:'[]',links_json:'[]',
      folder_url:null,notes:'',learnings:'',recurring:1,...await projectFields(db,draft,{partial:true})};
    if(!fields.title)fail('Every imported project needs a title.');
    checkRange(fields);
    if(existing.has(fields.title.toLowerCase())){skipped.push(fields.title);continue;}
    existing.add(fields.title.toLowerCase());
    const columns=Object.keys(fields);
    writes.push(stmt(db,`INSERT INTO staff_coord_projects(id,year_id,${columns.join(',')},created_by,created_at,updated_by,updated_at,revision)
      VALUES(?,?,${columns.map(()=>'?').join(',')},?,?,?,?,0)`,uuid(),year.id,...Object.values(fields),user,now,user,now));
  }
  if(writes.length)await db.batch(writes);
  return response({imported:writes.length,skipped});
}

// Earlier calendars stored day markings as entry ranges, including in released snapshots.
function calendarDays(rows,overrides,first,last){
  const entries=[],statuses={};
  for(const row of rows){
    if(row.category!=='On'&&row.category!=='Off'){entries.push(row);continue;}
    for(let day=row.start_date<first?first:row.start_date;day<=row.end_date&&day<=last;day=addDays(day,1)){
      if(row.category==='Off')statuses[day]=calendarWeekend(day)?'None':'Off';
      else statuses[day]??='On';
    }
  }
  for(const [day,status] of Object.entries(overrides)){
    if(day>=first&&day<=last)statuses[day]=status;
  }
  return {entries,statuses};
}

const calendarStart=year=>year+'-08-01';
const calendarEnd=year=>(year+1)+'-08-31';
const calendarRows=`FROM staff_year_calendar
  WHERE deleted_by IS NULL AND calendar_year BETWEEN ? AND ? AND start_date<=? AND end_date>=? ORDER BY start_date,title,id`;

function releasedCalendar(year,records){
  const released=records.filter(record=>record.released_at!==null);
  const snapshots=released.map(record=>({
    ...record,rows:JSON.parse(record.released_entries),overrides:JSON.parse(record.released_day_overrides)
  }));
  const own=snapshots.find(record=>record.year===year);
  const shared=otherYear=>{
    const neighbors=snapshots.filter(record=>record.year===year||record.year===otherYear);
    // A shared release includes both years' August entries. Older releases were saved separately.
    const latest=neighbors.filter(record=>record.released_shared_august)
      .sort((a,b)=>b.released_at-a.released_at)[0];
    return latest?[latest]:neighbors;
  };
  const sourcesByPeriod=[shared(year-1),own?[own]:[],shared(year+1)];
  const entries=[],statuses={},lastByEntry=new Map();
  for(const [index,[first,last]] of calendarPeriods(year).entries()){
    const sources=sourcesByPeriod[index];
    const rows=Array.from(new Map(sources.flatMap(source=>source.rows).map(row=>[row.id,row])).values())
      .filter(row=>row.start_date<=last&&row.end_date>=first);
    const overrides=Object.assign({},...sources.map(source=>source.overrides));
    const slice=calendarDays(rows,overrides,first,last);
    Object.assign(statuses,slice.statuses);
    for(const entry of slice.entries){
      const start=entry.start_date<first?first:entry.start_date;
      const end=entry.end_date>last?last:entry.end_date;
      const key=entry.id+':'+entry.revision;
      const previous=lastByEntry.get(key);
      if(previous&&addDays(previous.end_date,1)===start)previous.end_date=end;
      else{
        const current={...entry,start_date:start,end_date:end};
        entries.push(current);
        lastByEntry.set(key,current);
      }
    }
  }
  entries.sort((a,b)=>a.start_date.localeCompare(b.start_date)||a.title.localeCompare(b.title)||a.id.localeCompare(b.id));
  return {entries,statuses};
}

function calendarChanges(draft,released,first,last){
  const byEntry=entries=>{
    const groups=new Map();
    for(const {id,title,category,start_date,end_date} of entries){
      if(!groups.has(id))groups.set(id,[]);
      const rows=groups.get(id),previous=rows.at(-1);
      const start=start_date<first?first:start_date,end=end_date>last?last:end_date;
      if(previous?.title===title&&previous.category===category&&addDays(previous.end_date,1)===start)previous.end_date=end;
      else rows.push({title,category,start_date:start,end_date:end});
    }
    return groups;
  };
  const previous=byEntry(released.entries),current=byEntry(draft.entries);
  const entries=[];
  for(const id of new Set([...current.keys(),...previous.keys()])){
    const before=previous.get(id)??[],after=current.get(id)??[];
    if(JSON.stringify(before)!==JSON.stringify(after))entries.push({before,after});
  }
  const days=[];
  const dates=new Set([...Object.keys(released.statuses),...Object.keys(draft.statuses)]);
  for(const date of [...dates].sort()){
    const before=released.statuses[date]??defaultDayStatus(date);
    const after=draft.statuses[date]??defaultDayStatus(date);
    if(before===after)continue;
    const range=days.at(-1);
    if(range?.before===before&&range.after===after&&addDays(range.end_date,1)===date)range.end_date=date;
    else days.push({before,after,start_date:date,end_date:date});
  }
  return {entries,days};
}

export async function staffCoordRoute(request,db,identity,a,b,c){
  if(!isStaff(identity))fail('Staff access required.',403);
  const method=request.method,user=identity.userId,url=new URL(request.url);
  if(a==='calendar'&&!c){
    const canEdit=Boolean(identity.roles?.includes('staff_coach'));
    if(method==='GET'&&!b){
      const years=(await all(db,'SELECT year FROM staff_calendar_years WHERE released_at IS NOT NULL OR ? ORDER BY year',Number(canEdit))).map(row=>row.year);
      const preferred=Number(url.searchParams.get('preferred'))||2026;
      const year=url.searchParams.has('year')?Number(url.searchParams.get('year')):
        years.includes(preferred)?preferred:years.filter(y=>y<=preferred).at(-1)??years[0];
      if(!year&&!years.length)return response({years,canEdit,entries:[]});
      if(!Number.isInteger(year)||year<1900||year>9998)fail('Choose a valid academic year.');
      const first=calendarStart(year),last=calendarEnd(year);
      const recordQuery=stmt(db,'SELECT * FROM staff_calendar_years WHERE year BETWEEN ? AND ? AND (released_at IS NOT NULL OR ?) ORDER BY year',
        year-1,year+1,Number(canEdit));
      const [recordResult,draftResult]=canEdit?await db.batch([recordQuery,
        stmt(db,'SELECT * '+calendarRows,year-1,year+1,last,first)]):[await recordQuery.all()];
      const records=recordResult.results;
      const record=records.find(row=>row.year===year);
      if(!record)fail('This calendar is unavailable.',404);
      const {released_entries,day_overrides,released_day_overrides,released_shared_august,...calendar}=record;
      const pending=canEdit&&calendar.released_revision!==calendar.revision;
      const coaches=pending?await all(db,`SELECT r.user_id,COALESCE(NULLIF(p.name,''),a.email) AS name,
        EXISTS(SELECT 1 FROM staff_calendar_approvals v WHERE v.year=? AND v.revision=? AND v.user_id=r.user_id) AS approved
        FROM account_roles r JOIN accounts a USING(user_id) LEFT JOIN profiles p USING(user_id)
        WHERE r.role='staff_coach' ORDER BY name,r.user_id`,year,calendar.revision):[];
      const released=()=>releasedCalendar(year,records);
      const {entries,statuses}=canEdit?calendarDays(draftResult.results,
        Object.assign({},...records.map(row=>JSON.parse(row.day_overrides))),first,last):released();
      const changes=pending?calendarChanges({entries,statuses},released(),first,last):undefined;
      const categories=new Map([['conference','Conf./Trainings'],['training','Conf./Trainings'],['bible study','Bible Study'],['trip','Trips']]);
      // Include the UTC day after August 31 to cover evening events in Atlanta.
      const events=await all(db,`SELECT id,title,starts,ends,category FROM hub_events
        WHERE published=1 AND archived_at IS NULL AND starts<? AND COALESCE(ends,starts)>=?
        AND lower(trim(category)) IN (?,?,?,?) ORDER BY starts,title,id`,
        Date.UTC(year+1,8,2),Date.UTC(year,7,1),...categories.keys());
      const localDate=new Intl.DateTimeFormat('en-CA',{timeZone:staffZone,year:'numeric',month:'2-digit',day:'2-digit'});
      for(const event of events){
        const start_date=localDate.format(event.starts);
        const end_date=localDate.format(Math.max(event.starts,(event.ends??event.starts)-1));
        if(start_date<=last&&end_date>=first)entries.push({id:event.id,title:event.title,start_date,end_date,
          category:categories.get(event.category.trim().toLowerCase()),eventCategory:event.category.trim()});
      }
      return response({entries,statuses,canEdit,calendar,years,coaches,changes});
    }
    if(!canEdit)fail('Player-coach access required.',403);
    const body=await payload(request);
    if(b==='day-status'&&method==='PUT'){
      const {year,status}=body,day=date(body.date);
      if(!Number.isInteger(year)||year<1900||year>9998||!day||day<calendarStart(year)||day>calendarEnd(year))fail('Choose a date within this calendar year.');
      if(status!=='On'&&status!==(calendarWeekend(day)?'None':'Off'))fail('Choose a valid status for this day.');
      const august=day.slice(5,7)==='08'?Number(day.slice(0,4)):null;
      const result=await stmt(db,`WITH reviewed AS MATERIALIZED (SELECT 1 FROM staff_calendar_years WHERE year=? AND revision=?)
        UPDATE staff_calendar_years SET day_overrides=json_set(day_overrides,?,?),revision=revision+1
        WHERE year BETWEEN ? AND ? AND EXISTS(SELECT 1 FROM reviewed)`,year,revision(body.revision),'$."'+day+'"',status,
        august===null?year:august-1,august??year).run();
      if(!result.meta.changes)fail('The calendar changed. Review the day and try again.',409);
      return response({ok:true,revision:body.revision+1});
    }
    if(['draft','approve','withdraw','release'].includes(b)&&method==='POST'){
      const year=body.year;
      if(!Number.isInteger(year)||year<1900||year>9998)fail('Choose a valid academic year.');
      if(b==='draft'){
        await stmt(db,'INSERT OR IGNORE INTO staff_calendar_years(year) VALUES(?)',year).run();
        return response({year});
      }
      const rev=revision(body.revision);
      const isCoach="EXISTS(SELECT 1 FROM account_roles WHERE user_id=? AND role='staff_coach')";
      if(b==='withdraw'){
        const result=await stmt(db,`DELETE FROM staff_calendar_approvals WHERE year=? AND user_id=? AND revision=?
          AND EXISTS(SELECT 1 FROM staff_calendar_years c WHERE c.year=? AND c.revision=? AND c.released_revision IS NOT c.revision)
          AND ${isCoach}`,year,user,rev,year,rev,user).run();
        if(!result.meta.changes)fail('Your approval is no longer pending for this revision. Review the calendar.',409);
        return response({ok:true});
      }
      const result=b==='approve'?await stmt(db,`INSERT INTO staff_calendar_approvals(year,user_id,revision)
        SELECT year,?,revision FROM staff_calendar_years WHERE year=? AND revision=? AND released_revision IS NOT revision AND ${isCoach}
        ON CONFLICT(year,user_id) DO UPDATE SET revision=excluded.revision`,user,year,rev,user).run():
        await stmt(db,`UPDATE staff_calendar_years SET
          released_at=MAX(?,(SELECT COALESCE(MAX(released_at)+1,0) FROM staff_calendar_years)),
          released_revision=revision,released_shared_august=1,released_day_overrides=(
            SELECT json_group_object(day,status) FROM (
              SELECT j.key AS day,j.value AS status,row_number() OVER (PARTITION BY j.key ORDER BY y.year DESC) AS priority
              FROM staff_calendar_years y,json_each(y.day_overrides) j
              WHERE y.year BETWEEN ? AND ? AND j.key BETWEEN ? AND ?
            ) WHERE priority=1
          ),released_entries=(
            SELECT json_group_array(json_object('id',id,'title',title,'category',category,'start_date',start_date,'end_date',end_date,'revision',revision))
            FROM (SELECT * ${calendarRows})
          ) WHERE year=? AND revision=? AND released_revision IS NOT revision AND ${isCoach}
          AND (SELECT COUNT(*) FROM staff_calendar_approvals v JOIN account_roles r ON r.user_id=v.user_id
            WHERE v.year=? AND v.revision=? AND r.role='staff_coach')>=?`,
          Date.now(),year-1,year+1,calendarStart(year),calendarEnd(year),year-1,year+1,calendarEnd(year),calendarStart(year),
          year,rev,user,year,rev,calendarApprovalsRequired).run();
      if(!result.meta.changes)fail(b==='approve'?'The draft is no longer available for this approval. Refresh the calendar and review the latest version.':
        `Refresh the calendar. Release requires ${calendarApprovalsRequired} current coaches to approve the same revision.`,409);
      return response({ok:true});
    }
    if(b)id(b);
    if(b&&(method==='DELETE'||method==='PUT'&&body.restore===true)){
      const restore=method==='PUT';
      const result=await one(db,`UPDATE staff_year_calendar SET deleted_by=?,revision=revision+1
        WHERE id=? AND revision=? AND deleted_by IS ? RETURNING revision`,restore?null:user,b,revision(body.revision),restore?user:null);
      if(!result)fail('The calendar entry changed. Refresh the calendar.',409);
      return response({ok:true,...result});
    }
    if((method==='POST'&&!b)||(method==='PUT'&&b)){
      const title=text(body.title,160),start=date(body.start_date),end=date(body.end_date);
      if(!start||!end||end<start||!calendarCategories.includes(body.category))fail('Choose a category and valid date range.');
      const stored=b?await one(db,'SELECT calendar_year,start_date,end_date FROM staff_year_calendar WHERE id=?',b):null;
      const requested=body.year??stored?.calendar_year??(start>='2026-08-01'&&start<='2027-08-31'?2026:Number(start.slice(0,4))-(start.slice(5,7)<'08'));
      const fits=year=>start>=calendarStart(year)&&end<=calendarEnd(year);
      const canMove=stored&&Number.isInteger(requested)&&Math.abs(requested-stored.calendar_year)===1&&
        stored.start_date<=calendarEnd(requested)&&stored.end_date>=calendarStart(requested);
      const year=stored&&(!canMove||fits(stored.calendar_year))?stored.calendar_year:requested;
      if(!Number.isInteger(year)||year<1900||year>9998||!await one(db,'SELECT year FROM staff_calendar_years WHERE year=?',year))fail('Prepare this calendar year first.');
      if(!fits(year))fail('Choose dates within this calendar year.');
      const key=b||uuid();
      if(b){
        const result=await stmt(db,'UPDATE staff_year_calendar SET title=?,category=?,start_date=?,end_date=?,calendar_year=?,revision=revision+1 WHERE deleted_by IS NULL AND id=? AND revision=?',
          title,body.category,start,end,year,b,revision(body.revision)).run();
        if(!result.meta.changes)return conflict(await one(db,'SELECT * FROM staff_year_calendar WHERE deleted_by IS NULL AND id=?',key));
      }else await stmt(db,'INSERT INTO staff_year_calendar (id,title,category,start_date,end_date,calendar_year) VALUES (?,?,?,?,?,?)',key,title,body.category,start,end,year).run();
      return response({id:key,revision:b?body.revision+1:0},b?200:201);
    }
  }
  if(!a&&method==='GET')return overview(db,url.searchParams);
  if(a==='archived-projects'&&!b&&method==='GET')return archivedProjects(db,url.searchParams);
  if(a==='projects'&&!b&&method==='POST')return createProject(db,user,await payload(request,80000));
  if(a==='projects'&&b){
    if(c==='documents')return coordDocuments(request,db,id(b),user);
    const project=await readProject(db,id(b));
    if(!project)fail('Project not found.',404);
    if(!c&&method==='GET')return projectDetail(db,project);
    if(!c&&method==='PUT')return updateProject(db,user,project,await payload(request,80000));
    if(c==='tasks'&&method==='POST')return addTask(db,user,project,await payload(request));
    if(c==='archive'&&method==='POST'){
      const body=await payload(request);
      if(typeof body.archived!=='boolean')fail('Choose archive or restore.');
      if(!canArchive(identity,project))fail('Only the project creator or a player-coach can archive or restore this project.',403);
      const now=Date.now();
      const [result,details]=await db.batch([
        stmt(db,`UPDATE staff_coord_projects SET archived_at=CASE WHEN ? THEN COALESCE(archived_at,?) ELSE NULL END,
          updated_by=?,updated_at=?,revision=revision+1 WHERE id=? AND revision=?`,Number(body.archived),now,user,now,project.id,revision(body.revision)),
        stmt(db,projectSelect+' WHERE p.id=?',staffDay().date,project.id)
      ]);
      const current=details.results[0]?shape(details.results[0]):null;
      return result.meta.changes?response(current):conflict(current);
    }
  }
  if(a==='tasks'&&b&&!c){
    const body=method==='PUT'||method==='DELETE'&&request.body?await payload(request):{};
    if(method==='PUT'&&body.restore===true){
      const restored=await one(db,`UPDATE staff_coord_tasks SET deleted_by=NULL,revision=revision+1
        WHERE id=? AND deleted_by=? AND revision=?
        AND EXISTS(SELECT 1 FROM staff_coord_projects p WHERE p.id=staff_coord_tasks.project_id AND p.archived_at IS NULL)
        AND (SELECT count(*) FROM staff_coord_tasks t WHERE t.project_id=staff_coord_tasks.project_id AND t.deleted_by IS NULL)<200 RETURNING *`,
        id(b),user,revision(body.revision));
      if(!restored)fail('This task cannot be restored. Check the project and refresh.',409);
      return response(restored);
    }
    const task=await one(db,'SELECT t.* FROM staff_coord_tasks t JOIN staff_coord_projects p ON p.id=t.project_id WHERE t.deleted_by IS NULL AND t.id=? AND p.archived_at IS NULL',id(b));
    if(!task)fail('To-do not found.',404);
    if(method==='PUT')return updateTask(db,user,task,body);
    if(method==='DELETE'){
      const removed=await one(db,`UPDATE staff_coord_tasks SET deleted_by=?,revision=revision+1 WHERE id=? AND revision=? AND deleted_by IS NULL
        AND EXISTS(SELECT 1 FROM staff_coord_projects p WHERE p.id=staff_coord_tasks.project_id AND p.archived_at IS NULL) RETURNING id,revision`,
        user,task.id,revision(body.revision??task.revision));
      if(!removed)fail('This task changed. Refresh and try again.',409);
      return response({...removed,ok:true});
    }
  }
  if(a==='years'){
    coachOnly(identity);
    if(!b&&method==='PUT')return saveYear(db,user,await payload(request));
    if(b&&c==='dates'&&method==='PUT')return saveDates(db,await yearById(db,b),await payload(request,40000));
    if(b&&c==='rollover'&&method==='POST')return rollover(db,user,await yearById(db,b),await payload(request,40000));
    if(b&&c==='import'&&method==='POST')return importProjects(db,user,await yearById(db,b),await payload(request,600000));
  }
  fail('This coordination endpoint could not be found.',404);
}
