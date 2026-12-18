import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import worker from '../worker/index.js';
import {agendaSections,attention,calendarAgenda,calendarTotals,matchMembers,nextMilestone,parseAgenda,planningGroups,shiftDate} from '../public/coord-calc.js';

function fixture(songbase){
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for(const file of readdirSync('drizzle').filter(file=>file.endsWith('.sql')).sort())db.exec(readFileSync('drizzle/'+file,'utf8'));
  const prepare=(sql,values=[])=>({
    bind:(...args)=>prepare(sql,args),
    first:async()=>db.prepare(sql).get(...values)??null,
    all:async()=>({results:db.prepare(sql).all(...values),meta:{size_after:4096}}),
    run(){
      const prepared=db.prepare(sql);
      return prepared.columns().length?{results:prepared.all(...values)}:{meta:prepared.run(...values)};
    }
  });
  const adapter={prepare,batch:async queries=>{
    db.exec('BEGIN');
    try{const results=queries.map(query=>query.run());db.exec('COMMIT');return results;}
    catch(error){db.exec('ROLLBACK');throw error;}
  }};
  const accounts=Object.fromEntries(['admin','coach','staff','otherStaff','member','thirdCoach'].map((name,i)=>{
    const id=randomUUID(),token=randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,name+'@example.test','salt','hash');
    db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('base64url'),id,Date.now()+3600000);
    if(i===0)db.prepare('INSERT INTO media_admins VALUES (?)').run(id);
    if(i>0&&i<4)db.prepare('INSERT INTO account_roles VALUES (?,?)').run(id,i===1?'staff_coach':'staff');
    return [name,{id,token}];
  }));
  const request=(person,path,method='GET',body)=>worker.fetch(new Request('https://example.test/api/staff/coord'+(!path?'':path.startsWith('?')?path:'/'+path),{
    method,headers:{cookie:'acs_account='+accounts[person].token,...(body?{'content-type':'application/json'}:{})},
    body:body?JSON.stringify(body):undefined
  }),{DB:adapter,ACS_SESSION_SECRET:'test-only'},{waitUntil(){}});
  const objects=new Map();
  const MEDIA_BUCKET={
    list:async()=>({objects:[...objects].map(([key,value])=>({key,size:value.byteLength})),truncated:false}),
    put:async(key,body)=>objects.set(key,body),
    get:async key=>objects.has(key)?{body:objects.get(key)}:null,
    delete:async key=>objects.delete(key)
  };
  const background=[];
  const library=(person,id='',method='GET',data,extra={})=>{
    const form=data instanceof FormData;
    return worker.fetch(new Request('https://example.test/api/staff/library'+(!id||id.startsWith('?')?id:'/'+id),{
      method,headers:{cookie:'acs_account='+accounts[person].token,...(data&&!form?{'content-type':'application/json'}:{})},
      body:form?data:JSON.stringify(data)
    }),{DB:adapter,MEDIA_BUCKET,SONGBASE_BUCKET:songbase,ACS_SESSION_SECRET:'test-only',...extra},{waitUntil:work=>background.push(work)});
  };
  return {db,accounts,request,library,objects,MEDIA_BUCKET,background};
}
async function expect(response,status=200){
  const result=await response,value=await result.json();
  assert.equal(result.status,status,JSON.stringify(value));
  assert.equal(result.headers.get('Cache-Control'),'private, no-store');
  return value;
}
const yearBody={name:'2026–2027',start_date:'2026-08-01',end_date:'2027-07-31'};

test('calendar list sorts events with days off and preserves calendar boundaries and overrides',()=>{
  const entries=[
    {title:'Conference',category:'Conf./Trainings',start_date:'2026-08-04',end_date:'2026-08-06'},
    {title:'Trip',category:'Trips',start_date:'2026-07-31',end_date:'2026-08-02'},
    {title:'Next year',category:'Other',start_date:'2027-09-01',end_date:'2027-09-01'}
  ];
  const statuses={'2026-08-03':'Off','2026-08-04':'Off','2026-08-05':'On','2026-08-06':'Off'};
  const summarize=filter=>calendarAgenda(2026,entries,statuses,filter).map(row=>[row.title||row.category,row.date,row.end_date]);
  assert.deepEqual(summarize(''),[
    ['Trip','2026-08-01','2026-08-02'],
    ['Off','2026-08-03','2026-08-04'],
    ['Conference','2026-08-04','2026-08-06'],
    ['Off','2026-08-06','2026-08-06']
  ]);
  assert.deepEqual(summarize('Trips'),[['Trip','2026-08-01','2026-08-02']]);
  assert.deepEqual(summarize('On').slice(0,2),[['On','2026-08-05','2026-08-05'],['On','2026-08-07','2026-08-07']]);
});

test('the same August list appears in both years, while day totals end July 31',()=>{
  const entries=[
    {id:'welcome',title:'Welcome week',category:'Other',start_date:'2027-07-30',end_date:'2027-08-04'},
    {id:'retreat',title:'Retreat',category:'Trips',start_date:'2027-08-30',end_date:'2027-09-03'}
  ];
  const statuses={'2027-07-30':'Off','2027-08-02':'Off','2027-08-03':'Off','2027-08-28':'On','2027-08-30':'Off'};
  const august=year=>calendarAgenda(year,entries,statuses,'').filter(row=>row.date.startsWith('2027-08'));
  assert.deepEqual(august(2026),august(2027));
  assert.ok(august(2026).some(row=>row.id==='welcome'&&row.date==='2027-08-01'));
  assert.ok(august(2027).some(row=>row.id==='retreat'&&row.end_date==='2027-08-31'));
  assert.deepEqual(calendarTotals(2026,statuses),calendarTotals(2026,{'2027-07-30':'Off'}));
  assert.equal(calendarTotals(2027,statuses).Off,3);
});

test('the calendar list omits Bible studies and Upper Room events',()=>{
  const entries=[
    {title:'Gospel of John',category:'Bible Study'},
    {title:'Bible Study with students',category:'Other'},
    {title:'Friday Upper Room',category:'Other'},
    {title:'Upper-Room fellowship',category:'Conf./Trainings'},
    {title:'Welcome week',category:'Other'}
  ].map(row=>({...row,start_date:'2027-08-02',end_date:'2027-08-02'}));
  assert.deepEqual(calendarAgenda(2026,entries,{},'').map(row=>row.title),['Welcome week']);
  assert.deepEqual(calendarAgenda(2026,entries,{},'Bible Study'),[]);
});

test('planning attention, milestones and groups follow the stage and dates',()=>{
  const today='2026-12-13';
  assert.deepEqual(attention({stage:'not_started',plan_date:'2026-12-10'},today),['Planning began Dec 10 · not started']);
  assert.deepEqual(attention({stage:'planning',plan_date:'2026-12-10'},today),[]);
  assert.deepEqual(attention({stage:'planning',promote_date:'2026-12-01',start_date:'2027-02-20'},today),['Promoting began Dec 1 · not Ready']);
  assert.deepEqual(attention({stage:'planning',start_date:'2027-01-01'},today),['Starts in 19 days · not Ready']);
  assert.deepEqual(attention({stage:'ready',start_date:'2026-12-12',end_date:'2026-12-20'},today),['Started Dec 12 · not marked Underway']);
  assert.deepEqual(attention({stage:'underway',end_date:'2026-12-12'},today),['Ended Dec 12 · mark it Done']);
  assert.deepEqual(attention({stage:'done',end_date:'2026-12-12'},today),[]);
  assert.deepEqual(attention({stage:'ready',tasks_overdue:2},today),['2 overdue to-dos']);
  assert.deepEqual(nextMilestone({stage:'planning',plan_date:'2026-10-01',promote_date:'2027-01-11',start_date:'2027-02-20'},today),
    {field:'promote_date',label:'Begin promoting',date:'2027-01-11'});
  assert.equal(nextMilestone({stage:'underway',start_date:'2026-12-01',end_date:'2027-04-24'},today).field,'end_date');
  const groups=planningGroups([
    {id:1,title:'B',stage:'underway',end_date:'2027-04-24'},{id:2,title:'A',stage:'planning',start_date:'2027-03-01'},
    {id:3,title:'C',stage:'not_started'},{id:4,title:'D',stage:'done'},{id:5,title:'E',stage:'not_started',plan_date:'2026-12-01'}],today);
  assert.deepEqual(Object.fromEntries(Object.entries(groups).map(([key,list])=>[key,list.map(item=>item.project.id)])),
    {attention:[5],underway:[1],upcoming:[2],undated:[3],done:[4]});
});

test('dates roll forward by weekday or calendar date and imports read agenda tabs',()=>{
  assert.equal(shiftDate('2026-11-07'),'2027-11-06');
  assert.equal(shiftDate('2026-11-07','date'),'2027-11-07');
  assert.equal(shiftDate('2028-02-29','date'),'2029-02-28');
  const staff=[{id:'z',name:'Noah Park'},{id:'m',name:'Mathew Cole'},{id:'me',name:'Melody Ray'},{id:'mi',name:'Michael Grant'}];
  assert.deepEqual(matchMembers('Noah, Mat, Melo & Tim (Rides), noah',staff),[{id:'z'},{id:'m'},{id:'me'},{name:'Tim'}]);
  const text=`## Sheet name: 2026-2027
Full-Timers' Drive,ACS Media Files
Event,Folder,Begun,Ready,Started,Ended,Begin Planning,Begin Promoting,Event Start,Event End,Length,Committee,Event Title
Fall Conference,Folder Link,TRUE,TRUE,TRUE,TRUE,8/28/2026,8/28/2026,11/7/2026,11/9/2026,3,"Noah, Michael",Fall Conference
Spring Trip,"Folder Link, Checklist",TRUE,FALSE,FALSE,FALSE,5/12/2026,11/9/2026,3/23/2027,3/20/2027,5,Mat,Spring Trip
Calendar,Folder Link,FALSE,FALSE,FALSE,FALSE,12/11/2026,12/11/2026,Folder Link,,,,Calendar
Fall Conference,Folder Link,TRUE,TRUE,TRUE,TRUE,,,,,,,
## Sheet name: Ongoing
Activity
Social Media
`;
  const sections=agendaSections(text);
  assert.deepEqual(sections.map(section=>section.name),['2026-2027']);
  const {projects}=parseAgenda(sections[0].text,staff);
  assert.deepEqual(projects.map(p=>[p.title,p.stage,p.start_date,p.end_date,p.skip]),[
    ['Fall Conference','done','2026-11-07','2026-11-09',false],['Spring Trip','planning','2027-03-23',null,false],
    ['Calendar','not_started',null,null,false],['Fall Conference','done',null,null,true]]);
  assert.deepEqual(projects[0].members,[{id:'z'},{id:'mi'}]);
  assert.match(projects[1].warnings[0],/before it starts/);
  assert.match(projects[2].warnings[0],/not a date/);
});

test('coordination planning is staff-only, revision-checked and limits year tools to player-coaches',async()=>{
  const {db,accounts,request}=fixture();
  try{
    assert.deepEqual(await expect(request('staff')),{years:[],year:null,projects:[],dates:[]});
    await expect(request('member'),403);
    await expect(request('staff','years','PUT',yearBody),403);
    const year=await expect(request('coach','years','PUT',yearBody),201);
    await expect(request('coach','years','PUT',{...yearBody,end_date:'2026-07-01'}),400);
    const project=await expect(request('staff','projects','POST',{year_id:year.id,title:'Fall Conference',start_date:'2026-11-07',end_date:'2026-11-09',
      members:[{id:accounts.staff.id},{id:accounts.coach.id},{name:'Kira'}],folder_url:'https://drive.google.com/drive/folders/x'}),201);
    assert.deepEqual(project.members,[{id:accounts.staff.id},{id:accounts.coach.id},{name:'Kira'}]);
    await expect(request('staff','projects','POST',{year_id:year.id,title:'Bad',members:[{id:accounts.member.id}]}),400);
    await expect(request('staff','projects','POST',{year_id:year.id,title:'Bad',start_date:'2026-11-07',end_date:'2026-11-01'}),400);
    await expect(request('staff','projects','POST',{year_id:year.id,title:'Bad',folder_url:'javascript:alert(1)'}),400);
    await expect(request('member','projects/'+project.id),403);
    const updated=await expect(request('otherStaff','projects/'+project.id,'PUT',{revision:0,stage:'planning',learnings:'Book rooms earlier.'}));
    assert.equal(updated.revision,1);
    assert.equal(updated.updated_by,accounts.otherStaff.id);
    const stale=await expect(request('staff','projects/'+project.id,'PUT',{revision:0,stage:'done'}),409);
    assert.equal(stale.current.stage,'planning');
    await expect(request('staff','projects/'+project.id,'PUT',{revision:1,end_date:'2026-11-01'}),400);

    const task=await expect(request('staff','projects/'+project.id+'/tasks','POST',{text:'Reserve rooms',due_date:'2026-09-01'}),201);
    assert.equal(task.assignee_id,accounts.staff.id);
    const [linked]=await expect(request('staff','../todos'));
    assert.deepEqual([linked.id,linked.project_id,linked.project_title,linked.due_date],
      [task.id,project.id,project.title,'2026-09-01']);
    await expect(request('staff','projects/'+project.id+'/tasks','POST',{text:'Missing date'}),400);
    const assigned=await expect(request('staff','tasks/'+task.id,'PUT',{assignee_id:accounts.coach.id}));
    assert.equal(assigned.assignee_id,accounts.coach.id);
    await expect(request('otherStaff','tasks/'+task.id,'PUT',{done:true,assignee_id:accounts.otherStaff.id}),403);
    await expect(request('staff','tasks/'+task.id,'PUT',{done:true}),403);
    const done=await expect(request('coach','tasks/'+task.id,'PUT',{done:true,revision:assigned.revision}));
    assert.equal(done.done_by,accounts.coach.id);
    await expect(request('otherStaff','tasks/'+task.id,'PUT',{done:false}),403);
    assert.equal((await expect(request('staff','../todos')))[0].done,1);
    const reopened=await expect(request('coach','tasks/'+task.id,'PUT',{done:false,revision:done.revision}));
    assert.equal(reopened.done_at,null);
    const redone=await expect(request('coach','tasks/'+task.id,'PUT',{done:true,revision:reopened.revision}));
    const rejectedUndo=await expect(request('coach','tasks/'+task.id,'PUT',{done:false,revision:done.revision}),409);
    assert.equal(rejectedUndo.current.revision,redone.revision);
    assert.equal(rejectedUndo.current.done_at,redone.done_at);
    assert.equal((await expect(request('staff','../todos')))[0].revision,redone.revision);
    const taskPath='tasks/'+task.id;
    await expect(request('coach',taskPath,'DELETE',{revision:assigned.revision}),409);
    const deleted=await expect(request('coach',taskPath,'DELETE',{revision:redone.revision}));
    assert.deepEqual(await expect(request('staff','../todos')),[]);
    const undoDelete={revision:deleted.revision,restore:true};
    await expect(request('otherStaff',taskPath,'PUT',undoDelete),409);
    const recovered=await expect(request('coach',taskPath,'PUT',undoDelete));
    assert.equal(recovered.done_at,redone.done_at);
    const listed=await expect(request('staff','?year='+year.id));
    assert.deepEqual([listed.projects[0].tasks_total,listed.projects[0].tasks_done],[1,1]);

    await expect(request('otherStaff','projects/'+project.id+'/archive','POST',{archived:true,revision:1}),403);
    const second=await expect(request('otherStaff','projects','POST',{year_id:year.id,title:'Retreat',recurring:false}),201);
    const archivePath='projects/'+second.id+'/archive';
    const archived=await expect(request('otherStaff',archivePath,'POST',{archived:true,revision:0}));
    assert.deepEqual((await expect(request('staff'))).projects.map(p=>p.title),['Fall Conference']);
    await expect(request('otherStaff','projects/'+second.id+'/tasks','POST',{text:'x'}),423);
    const archiveList='archived-projects?year='+year.id;
    assert.deepEqual((await expect(request('staff',archiveList))).map(p=>p.id),[second.id]);
    await expect(request('member',archiveList),403);
    await expect(request('staff',archivePath,'POST',{archived:false,revision:archived.revision}),403);
    const restored=await expect(request('otherStaff',archivePath,'POST',{archived:false,revision:archived.revision}));
    assert.equal(restored.archived_at,null);
    assert.deepEqual(await expect(request('staff',archiveList)),[]);
    await expect(request('otherStaff',archivePath,'POST',{archived:false,revision:archived.revision}),409);

    db.prepare('DELETE FROM accounts WHERE user_id=?').run(accounts.staff.id);
    assert.deepEqual((await expect(request('coach','projects/'+project.id))).members,[{id:accounts.coach.id},{name:'Kira'}]);
  }finally{db.close();}
});

test('campus dates save atomically and the next year copies chosen projects, checklists and learnings links',async()=>{
  const {db,accounts,request}=fixture();
  try{
    const year=await expect(request('admin','years','PUT',yearBody),201);
    const saved=await expect(request('coach','years/'+year.id+'/dates','PUT',{revision:0,dates:[
      {campus:'GT',label:'First day of classes',start_date:'2026-08-18'},{campus:'GSU',label:'Finals',start_date:'2026-12-09',end_date:'2026-12-16'}]}));
    assert.equal(saved.dates.length,2);
    await expect(request('coach','years/'+year.id+'/dates','PUT',{revision:0,dates:[]}),409);
    await expect(request('staff','years/'+year.id+'/dates','PUT',{revision:1,dates:[]}),403);
    await expect(request('coach','years/'+year.id+'/dates','PUT',{revision:1,dates:[{campus:'GT',label:'Bad',start_date:'2026-08-18',end_date:'2026-08-01'}]}),400);
    assert.equal(db.prepare('SELECT count(*) AS n FROM staff_coord_dates').get().n,2);

    const conference=await expect(request('staff','projects','POST',{year_id:year.id,title:'Fall Conference',start_date:'2026-11-07',end_date:'2026-11-09',
      members:[{id:accounts.staff.id}],stage:'done'}),201);
    await expect(request('staff','projects/'+conference.id+'/tasks','POST',{text:'Book buses',due_date:'2026-09-01'}),201);
    await expect(request('staff','projects/'+conference.id,'PUT',{revision:0,learnings:'Book buses in August.'}));
    const oneOff=await expect(request('staff','projects','POST',{year_id:year.id,title:'One off'}),201);

    await expect(request('staff','years/'+year.id+'/rollover','POST',{...yearBody,project_ids:[conference.id]}),403);
    await expect(request('coach','years/'+year.id+'/rollover','POST',{name:'2027–2028',start_date:'2027-08-01',end_date:'2028-07-31',
      project_ids:[conference.id,randomUUID()]}),409);
    const next=await expect(request('coach','years/'+year.id+'/rollover','POST',{name:'2027–2028',start_date:'2027-08-01',end_date:'2028-07-31',
      project_ids:[conference.id],copy_dates:true}),201);
    const view=await expect(request('staff','?year='+next.id));
    assert.deepEqual(view.projects.map(p=>[p.title,p.stage,p.start_date,p.end_date,p.tasks_total,p.tasks_done]),
      [['Fall Conference','not_started','2027-11-06','2027-11-08',1,0]]);
    assert.deepEqual(view.dates.map(d=>[d.campus,d.start_date,d.end_date]),[['GT','2027-08-17',null],['GSU','2027-12-08','2027-12-15']]);
    const copy=await expect(request('staff','projects/'+view.projects[0].id));
    assert.deepEqual([copy.previous.learnings,copy.previous.year_name,copy.learnings],['Book buses in August.','2026–2027','']);
    assert.equal(copy.tasks[0].due_date,shiftDate('2026-09-01','weekday'));
    assert.equal(copy.tasks[0].assignee_id,accounts.staff.id);
    await expect(request('staff','projects/'+oneOff.id+'/tasks','POST',{text:'Unassigned',due_date:'2026-09-01'}),400);

    await expect(request('staff','years/'+next.id+'/import','POST',{projects:[{title:'A'}]}),403);
    const imported=await expect(request('coach','years/'+next.id+'/import','POST',{projects:[
      {title:'Fall Conference',stage:'done'},{title:'Spring Trip',stage:'planning',start_date:'2028-03-20',members:[{id:accounts.coach.id},{name:'Tim'}]}]}));
    assert.deepEqual(imported,{imported:1,skipped:['Fall Conference']});
    await expect(request('coach','years/'+next.id+'/import','POST',{projects:[{title:'Bad',members:[{id:accounts.member.id}]}]}),400);
    assert.equal((await expect(request('staff','?year='+next.id))).projects.length,2);
  }finally{db.close();}
});

test('year calendar enforces explicit coach access and revisions across academic years',async()=>{
  const {request}=fixture();
  const path='calendar?year=2026';
  const snapshot=await expect(request('staff',path));
  assert.equal(snapshot.canEdit,false);
  assert.ok(snapshot.entries.some(entry=>entry.title==='Labor Day'&&entry.start_date==='2026-09-07'));
  assert.equal((await request('member',path)).status,403);
  const body={category:'Trips',start_date:'2027-07-31',end_date:'2027-08-02'};
  for(const person of ['staff','admin'])assert.equal((await request(person,'calendar','POST',body)).status,403);
  const {id}=await expect(request('coach','calendar','POST',body),201);
  const record='calendar/'+id;
  assert.equal((await request('coach','calendar?year=2027')).status,404);
  for(const method of ['PUT','DELETE'])assert.equal((await request('staff',record,method,{...body,revision:0})).status,403);
  await expect(request('coach',record,'PUT',{...body,title:'Updated',revision:0}));
  assert.equal((await request('coach',record,'DELETE',{revision:0})).status,409);
  await expect(request('coach',record,'PUT',{...body,title:'',revision:1}));
  assert.equal((await expect(request('coach',path))).entries.find(entry=>entry.id===id).title,'');
  await expect(request('coach',record,'DELETE',{revision:2}));
  assert.ok(!(await expect(request('staff',path))).entries.some(entry=>entry.id===id));
});

test('day status respects weekday and weekend choices, concurrent edits and release visibility',async()=>{
  const {db,accounts,request}=fixture();
  try{
    db.prepare("INSERT INTO account_roles VALUES (?,'staff_coach')").run(accounts.otherStaff.id);
    const year=2026,path='calendar?year='+year;
    const read=who=>expect(request(who,path));
    const change=(who,date,status,revision)=>request(who,'calendar/day-status','PUT',{year,date,status,revision});
    const friday='2026-08-07',saturday='2026-08-08',sunday='2026-08-09';
    const initial=await read('coach'),rev=initial.calendar.revision;
    assert.ok(!initial.entries.some(row=>['On','Off'].includes(row.category)));
    assert.equal(initial.statuses[saturday],'On');
    assert.equal((await change('staff',friday,'Off',rev)).status,403);
    for(const [date,status] of [[friday,'None'],[saturday,'Off'],[sunday,'Off'],['2026-07-31','Off']])
      assert.equal((await change('coach',date,status,rev)).status,400);
    await expect(change('coach',friday,'Off',rev));
    await expect(change('coach',saturday,'None',rev),409);
    await expect(change('coach',saturday,'None',rev+1));
    const draft=await read('coach');
    assert.deepEqual([draft.statuses[friday],draft.statuses[saturday],draft.statuses[sunday]],['Off','None','On']);
    assert.equal((await read('staff')).statuses[friday],'On');
    await expect(request('coach','calendar/approve','POST',{year,revision:rev+2}));
    await expect(request('otherStaff','calendar/approve','POST',{year,revision:rev+2}));
    await expect(request('coach','calendar/release','POST',{year,revision:rev+2}));
    assert.deepEqual((await read('staff')).statuses,draft.statuses);
    await expect(change('coach',saturday,'On',rev+2));
    await expect(change('coach',friday,'On',rev+3));
    assert.equal((await read('coach')).statuses[friday],'On');
    assert.equal((await request('coach','calendar','POST',{year,category:'On',start_date:friday,end_date:friday})).status,400);
  }finally{db.close();}
});

test('calendar release requires two distinct current coaches to approve the same draft revision',async()=>{
  const {db,accounts,request}=fixture();
  try{
    const year=2027,path='calendar?year='+year;
    const grant=db.prepare("INSERT INTO account_roles VALUES (?,'staff_coach')");
    grant.run(accounts.otherStaff.id);
    grant.run(accounts.thirdCoach.id);
    const action=(who,name,revision=0)=>request(who,'calendar/'+name,'POST',{year,revision});
    assert.deepEqual((await expect(request('staff','calendar?preferred=2028'))).years,[2026]);
    for(const who of ['staff','admin'])assert.equal((await action(who,'draft')).status,403);
    await expect(action('coach','draft'));
    assert.equal((await request('staff',path)).status,404);
    const draft=await expect(request('coach',path));
    assert.equal(draft.coaches.length,3);
    assert.deepEqual(draft.changes,{entries:[],days:[]});
    await expect(action('coach','approve'));
    await expect(action('coach','approve'));
    await expect(action('coach','release'),409);
    await expect(action('otherStaff','approve'));
    await expect(request('coach','calendar','POST',{year,title:'Draft only',category:'Trips',start_date:'2027-08-01',end_date:'2027-08-02'}),201);
    assert.ok(!(await expect(request('staff','calendar?year=2026'))).entries.some(entry=>entry.title==='Draft only'));
    await expect(action('coach','release'),409);
    await expect(action('coach','approve',1));
    await expect(action('coach','release',1),409);
    await expect(action('otherStaff','approve',1));
    await expect(action('staff','withdraw',1),403);
    await expect(action('coach','withdraw',0),409);
    await expect(action('coach','withdraw',1));
    const approvals=(await expect(request('coach',path))).coaches;
    assert.equal(approvals.find(row=>row.user_id===accounts.coach.id).approved,0);
    assert.equal(approvals.find(row=>row.user_id===accounts.otherStaff.id).approved,1);
    await expect(action('otherStaff','release',1),409);
    await expect(action('coach','approve',1));
    assert.equal((await action('admin','release',1)).status,403);
    db.prepare("DELETE FROM account_roles WHERE user_id=? AND role='staff_coach'").run(accounts.otherStaff.id);
    await expect(action('thirdCoach','release',1),409);
    grant.run(accounts.otherStaff.id);
    await expect(action('thirdCoach','release',1));
    await expect(action('coach','withdraw',1),409);
    const published=await expect(request('staff',path));
    assert.deepEqual(published.years,[2026,2027]);
    assert.equal(published.changes,undefined);
    const entry=published.entries.find(entry=>entry.title==='Draft only');
    await expect(request('coach','calendar/'+entry.id,'PUT',{...entry,title:'Pending changes'}));
    assert.ok((await expect(request('staff',path))).entries.some(row=>row.title==='Draft only'));
    await expect(action('coach','release',2),409);
  }finally{db.close();}
});

test('calendar approval summarizes net draft changes against the team calendar',async()=>{
  const {db,request}=fixture();
  try{
    const year=2026,path='calendar?year='+year;
    const read=who=>expect(request(who,path));
    const released=await read('staff');
    const trip=released.entries.find(row=>row.category==='Trips');
    const removed=released.entries.find(row=>row.category==='Holiday');
    await expect(request('coach','calendar/'+trip.id,'PUT',{...trip,title:'Updated trip',start_date:trip.end_date,category:'Other'}));
    await expect(request('coach','calendar/'+removed.id,'DELETE',{revision:removed.revision}));
    const added={year,category:'Other',title:'Retreat',start_date:'2026-09-18',end_date:'2026-09-19'};
    await expect(request('coach','calendar','POST',added),201);
    for(const [date,status] of [['2026-09-14','Off'],['2026-09-15','Off'],['2026-09-16','Off'],['2026-09-16','On']]){
      const {calendar}=await read('coach');
      await expect(request('coach','calendar/day-status','PUT',{year,date,status,revision:calendar.revision}));
    }
    const {changes}=await read('coach');
    const fields=({title,category,start_date,end_date})=>({title,category,start_date,end_date});
    assert.deepEqual(changes.entries,[
      {before:[fields(trip)],after:[fields({...trip,title:'Updated trip',start_date:trip.end_date,category:'Other'})]},
      {before:[],after:[fields(added)]},
      {before:[fields(removed)],after:[]}
    ]);
    assert.deepEqual(changes.days,[{before:'On',after:'Off',start_date:'2026-09-14',end_date:'2026-09-15'}]);
    assert.equal((await read('staff')).changes,undefined);
  }finally{db.close();}
});

test('year calendar reads published event categories and Atlanta occurrence dates',async()=>{
  const {db,request}=fixture();
  try{
    const add=db.prepare("INSERT INTO hub_events(id,title,category,starts,ends,location,details,published) VALUES(?,?,?,?,?,'','',1)");
    for(const category of ['Conference','Training','Bible study',' trip ','Social']){
      add.run(category,category,category,Date.parse('2027-09-01T01:00Z'),Date.parse('2027-09-01T04:00Z'));
    }
    const events=async()=>(await expect(request('staff','calendar?year=2026'))).entries.filter(entry=>entry.eventCategory);
    const rows=await events();
    assert.deepEqual(rows.map(row=>row.category).sort(),['Bible Study','Conf./Trainings','Conf./Trainings','Trips']);
    assert.ok(rows.every(row=>row.start_date==='2027-08-31'&&row.end_date==='2027-08-31'));
    db.exec("UPDATE hub_events SET published=0 WHERE category='Training'");
    db.exec("UPDATE hub_events SET archived_at=1,published=0 WHERE category='Conference'");
    db.exec("UPDATE hub_events SET category='Trip' WHERE category='Bible study'");
    assert.deepEqual((await events()).map(row=>row.category),['Trips','Trips']);
  }finally{db.close();}
});

test('overlapping August shares draft edits, revisions and released content in both directions',async()=>{
  const {db,accounts,request}=fixture();
  try{
    db.prepare("INSERT INTO account_roles VALUES (?,'staff_coach')").run(accounts.otherStaff.id);
    const earlier=2026,later=2027,day='2027-08-02';
    const read=(year,who='coach')=>expect(request(who,'calendar?year='+year));
    const action=(name,year,revision)=>request('coach','calendar/'+name,'POST',{year,revision});
    const release=async year=>{
      const {calendar}=await read(year);
      await expect(action('approve',year,calendar.revision));
      await expect(request('otherStaff','calendar/approve','POST',{year,revision:calendar.revision}));
      await expect(action('release',year,calendar.revision));
    };
    const editStatus=(year,status,revision)=>request('coach','calendar/day-status','PUT',{year,date:day,status,revision});
    const before=await read(earlier);
    await expect(editStatus(earlier,'Off',before.calendar.revision));
    await expect(action('draft',later));
    const next=await read(later);
    assert.equal(next.statuses[day],'Off');
    assert.equal((await read(earlier,'staff')).statuses[day],'On');
    assert.equal((await request('staff','calendar?year='+later)).status,404);

    const olderRevision=(await read(earlier)).calendar.revision;
    await expect(action('approve',earlier,olderRevision));
    await expect(editStatus(later,'On',next.calendar.revision));
    await expect(editStatus(earlier,'Off',olderRevision),409);
    await expect(action('release',earlier,olderRevision),409);
    assert.equal((await read(earlier)).statuses[day],'On');
    for(const year of [earlier,later]){
      const draft=await read(year);
      assert.equal(draft.coaches[0].approved,0);
      assert.ok(draft.entries.some(row=>row.category==='Trips'&&row.start_date==='2027-08-05'));
    }
    const {id}=await expect(request('coach','calendar','POST',{year:earlier,title:'Retreat',category:'Other',
      start_date:'2027-07-31',end_date:'2027-08-02'}),201);
    const fromLater=(await read(later)).entries.find(row=>row.id===id);
    assert.equal(fromLater.start_date,'2027-07-31');
    await expect(request('coach','calendar/'+id,'PUT',{...fromLater,year:later,title:'Updated retreat',
      start_date:'2027-08-30',end_date:'2027-09-02'}));
    assert.ok((await read(earlier)).entries.some(row=>row.id===id&&row.title==='Updated retreat'));
    assert.ok(!(await read(earlier,'staff')).entries.some(row=>row.id===id));
    await release(later);
    assert.equal((await read(earlier)).changes.entries.some(change=>change.after.some(row=>row.title==='Updated retreat')),false);
    for(const year of [earlier,later]){
      const row=(await read(year,'staff')).entries.find(entry=>entry.id===id);
      assert.equal(row.title,'Updated retreat');
      assert.equal(row.end_date,year===earlier?'2027-08-31':'2027-09-02');
    }

    const anotherRevision=(await read(later)).calendar.revision;
    await expect(action('draft',later));
    const older=await read(earlier);
    await expect(editStatus(earlier,'Off',older.calendar.revision));
    assert.equal((await read(later)).statuses[day],'Off');
    await expect(action('approve',later,anotherRevision),409);
    await expect(request('coach','calendar/'+id,'DELETE',{revision:1}));
    assert.ok(!(await read(later)).entries.some(row=>row.id===id));
    await release(earlier);
    for(const year of [earlier,later])assert.equal((await read(year,'staff')).statuses[day],'Off');
    assert.ok(!(await read(earlier,'staff')).entries.some(row=>row.id===id));
    const remaining=(await read(later,'staff')).entries.find(row=>row.id===id);
    assert.equal(remaining.start_date,'2027-09-01');
    await release(later);
    assert.ok(!(await read(later,'staff')).entries.some(row=>row.id===id));
  }finally{db.close();}
});

test('older released calendars share their saved August entries without exposing drafts',async()=>{
  const {db,request}=fixture();
  try{
    const other={id:randomUUID(),title:'August conference',category:'Conf./Trainings',start_date:'2027-08-30',end_date:'2027-08-31',revision:0};
    db.prepare(`INSERT INTO staff_calendar_years(year,released_at,released_revision,released_entries,released_day_overrides)
      VALUES(2027,1,0,?,?)`).run(JSON.stringify([other]),JSON.stringify({'2027-08-30':'Off'}));
    const shared=async year=>{
      const result=await expect(request('staff','calendar?year='+year));
      return [result.entries.filter(row=>row.start_date.startsWith('2027-08')),result.statuses['2027-08-30']];
    };
    const earlier=await shared(2026);
    assert.deepEqual(earlier,await shared(2027));
    assert.ok(earlier[0].some(row=>row.id===other.id));
    assert.ok(earlier[0].some(row=>row.title==='Trips'));
    assert.equal(earlier[1],'Off');
  }finally{db.close();}
});

test('project documents retain concurrent edits, retry acknowledgments, legacy history and staff-only cursors',async()=>{
  const {db,request,accounts}=fixture();
  try{
    const year=await expect(request('coach','years','PUT',yearBody),201);
    const project=await expect(request('staff','projects','POST',{year_id:year.id,title:'Trip',notes:'Room'}),201);
    const path='projects/'+project.id+'/documents';
    await expect(request('member',path+'?history=notes'),403);
    const initial=await expect(request('staff',path));
    assert.deepEqual(initial.notes,{version:0,content:'Room'});
    const edit={field:'notes',session:randomUUID(),version:0,edit:randomUUID(),operation:[4,' A']};
    const delta=path+'?notes=0&learnings=0';
    const first=await expect(request('staff',delta,'POST',edit));
    assert.equal(first.notes[0].edit_id,edit.edit);
    assert.deepEqual(await expect(request('staff',delta,'POST',edit)),first);
    const concurrent={...edit,session:randomUUID(),edit:randomUUID(),operation:['Big ']};
    assert.deepEqual(await expect(request('otherStaff',delta,'POST',concurrent)),first);
    const current=await expect(request('otherStaff',delta,'POST',{...concurrent,version:1}));
    assert.equal(current.notes.length,2);
    const presence=await expect(request('otherStaff',delta,'POST',{field:'notes',session:concurrent.session,position:4,version:2}));
    assert.equal(presence.cursors[0].author,accounts.otherStaff.id);
    const history=await expect(request('staff',path+'?history=notes'));
    assert.deepEqual(history.map(row=>row.content),['Big Room A','Room A','Room']);
    await expect(request('staff',path,'POST',{...edit,version:2,operation:[{d:500}]}),400);
    await expect(request('staff','projects/'+project.id,'PUT',{revision:2,learnings:'Bring keys'}));
    assert.deepEqual((await expect(request('staff',delta))).learnings.map(row=>row.content),['Bring keys']);
    await expect(request('staff','projects/'+project.id+'/archive','POST',{archived:true,revision:3}));
    await expect(request('staff',delta,'POST',concurrent),423);
  }finally{db.close();}
});

test('team library protects staff downloads, preserves original files and restores nested trash',async()=>{
  const {library,objects}=fixture();
  assert.equal((await library('member')).status,403);
  const folder=await expect(library('staff','','POST',{name:'Retreat'}));
  const form=new FormData();
  form.set('parent',folder.id);
  form.set('file',new Blob(['original']),'Notes & slides.html');
  const file=await expect(library('staff','','POST',form));
  assert.equal((await library('staff','','POST',form)).status,409);
  assert.equal(objects.size,1);
  const {items}=await expect(library('otherStaff'));
  assert.equal(items.find(row=>row.id===file.id).bytes,8);
  assert.equal((await library('member',file.id)).status,403);
  const download=await library('otherStaff',file.id);
  assert.match(download.headers.get('Content-Disposition'),/^attachment/);
  assert.equal(await download.text(),'original');
  const edit=(person,row,action)=>library(person,row.id,'PUT',{action});
  assert.equal((await edit('member',file,'trash')).status,403);
  // A folder goes to trash with what is in it, and they come back together.
  await expect(edit('staff',folder,'trash'));
  assert.equal((await library('staff',file.id)).status,404);
  assert.equal((await edit('staff',file,'restore')).status,409);
  await expect(edit('staff',folder,'restore'));
  assert.equal(await (await library('staff',file.id)).text(),'original');
  // Something trashed on its own before its folder stays in trash when the folder returns.
  await expect(edit('otherStaff',file,'trash'));
  await expect(edit('staff',folder,'trash'));
  await expect(edit('staff',folder,'restore'));
  assert.equal((await library('staff',file.id)).status,404);
  await expect(edit('staff',file,'restore'));
  assert.equal(await (await library('staff',file.id)).text(),'original');
});

test('Library bulk changes by any staff member check folder cycles and name collisions before committing',async()=>{
  const {db,library}=fixture();
  const folder=(name,parent=null,person='staff')=>expect(library(person,'','POST',{name,parent})).then(row=>row.id);
  const a=await folder('A'),b=await folder('B'),child=await folder('Child',a),other=await folder('Other',null,'otherStaff');
  const change=(action,ids,parent=null,name='')=>library('staff','','PUT',{action,ids,parent,name});
  const get=id=>db.prepare('SELECT * FROM staff_library WHERE id=?').get(id);
  assert.equal((await change('move',[a,b],child)).status,409);
  assert.equal(get(b).parent,null);
  await expect(change('move',[b,other],a));
  assert.equal(get(other).parent,a);
  await expect(change('move',[b,other],null));
  await expect(change('trash',[a,b]));
  assert.ok(get(child).trashed_at&&get(child).trashed_at===get(a).trashed_at);
  await expect(change('restore',[a,b]));
  assert.equal(get(child).trashed_at,null);assert.equal(get(b).trashed_at,null);
  const c=await folder('C'),collision=await folder('C',a);
  assert.equal((await change('move',[b,c],a)).status,409);
  assert.equal(get(b).parent,null);
  await expect(change('rename',[collision],null,'Notes'));
  await expect(change('move',[b,c],a));
  assert.equal(get(b).parent,a);
  assert.equal(get(c).parent,a);
  assert.ok(Number.isSafeInteger(get(b).modified_at));
  await expect(change('move',[b,c],null));
  assert.equal(get(b).parent,null);
  assert.equal(get(c).parent,null);
  assert.ok(get(c).modified_at>=get(c).created_at);
  await expect(change('trash',[b,c]));
  await expect(change('restore',[b,c]));
  assert.equal(get(c).trashed_at,null);
});

test('storage counts R2 pages, song catalog, D1 and trash once, hiding private and unpublished files',async()=>{
  const {db,library,MEDIA_BUCKET,objects}=fixture({list:async()=>({objects:[{key:'catalog',size:3000}]})});
  const key=randomUUID()+'.mp3',future=randomUUID()+'.mp4',url='/api/media/content/'+key;
  const insert=db.prepare(`INSERT INTO media_items(id,title,description,collection,video,audio,artwork,duration,reel,created,updated,release_at)
    VALUES(?,?,'','','',?,'',0,0,1,1,?)`);
  insert.run(randomUUID(),'Message',url,1);
  insert.run(randomUUID(),'Same original',url,1);
  insert.run(randomUUID(),'Upcoming','/api/media/content/'+future,Date.now()+86400000);
  const form=new FormData();
  form.set('file',new Blob(['123456']),'Meeting.txt');
  const file=await expect(library('staff','','POST',form));
  await expect(library('staff',file.id,'PUT',{action:'trash',expected:{[file.id]:0}}));
  assert.equal((await library('staff',file.id,'PUT',{action:'restore',expected:{[file.id]:0}})).status,409);
  let pages=0;
  MEDIA_BUCKET.list=async({cursor})=>{
    pages++;
    return cursor?{objects:[{key:'private-chat',size:500},{key:future,size:400}],truncated:false}:
      {objects:[{key,size:60_000_000_000},{key:[...objects.keys()][0],size:6}],truncated:true,cursor:'next'};
  };
  db.exec('DELETE FROM team_storage_snapshot');
  const {storage}=await expect(library('staff'));
  assert.equal(pages,2);
  assert.equal(storage.hear,60_000_000_000);
  assert.equal(storage.used,60_000_000_000+900+6+4096+3000);
  assert.equal(storage.available,100_000_000_000-storage.used);
  assert.deepEqual(storage.files.map(row=>row.url),[url]);
  assert.equal(JSON.stringify(storage).includes('private-chat'),false);
  db.exec('UPDATE team_storage_snapshot SET media_bytes=100000000000');
  form.set('file',new Blob(['x']),'Overflow.txt');
  assert.equal((await library('staff','','POST',form)).status,409);
  assert.equal(objects.size,1);
  assert.equal(pages,2);
});

test('native Library files persist across edits, reject stale writes and keep form results private',async()=>{
  const {library,objects}=fixture();
  const create=async(kind,parent)=>expect(library('staff','','POST',{name:'New '+kind,kind,parent}));
  const folder=await expect(library('staff','','POST',{name:'Planning'}));
  for(const [kind,content] of Object.entries({
    document:{text:'# Title\nAgenda'},
    spreadsheet:{rows:[['5','7','=SUM(A1:B1)']]},
    presentation:{slides:[{title:'Meeting',body:'Agenda',theme:'forest'}]},
    schedule:{start:'2027-01-15',days:2,categories:[{id:'meal',name:'Meal',color:'#c9782b'}],entries:{a:{day:1,start:480,end:540,category:'meal',title:'Breakfast',who:'',where:'',note:''}}},
    form:{description:'Check in',questions:[{title:'Campus',type:'choice',required:true,options:'GT\nGSU'}]}
  })){
    const {id}=await create(kind,folder.id);
    const save=(who,revision,value=content)=>library(who,id,'PATCH',{revision,content:value});
    assert.equal((await library('member',id+'?edit=1')).status,403);
    assert.equal((await save('member',0)).status,403);
    assert.equal((await save('staff',0,{})).status,400);
    const saved=await expect(save('otherStaff',0));
    assert.equal(saved.revision,1);
    assert.equal((await save('staff',0)).status,409);
    const copy=await expect(library('otherStaff',id+'?edit=1'));
    assert.equal(copy.kind,kind);
    assert.equal((await expect(library('staff','?items=1'))).items.find(row=>row.id===id).kind,kind);
    assert.deepEqual([copy.editable,copy.owner],[true,false]);
    assert.deepEqual(copy.content,content);
    assert.equal((await createInFile(id)).status,404);
    if(kind==='form'){
      const submit=answers=>library('otherStaff',id,'POST',{answers,revision:1});
      assert.equal((await submit([''])).status,400);
      assert.equal((await submit(['Unknown'])).status,400);
      await expect(submit(['GT']),201);
      assert.equal((await library('otherStaff',id+'?responses=1')).status,403);
      await expect(save('staff',1,{...content,questions:[{...content.questions[0],title:'Location'}]}));
      const results=await expect(library('staff',id+'?responses=1'));
      assert.deepEqual(results.rows[0].answers,[['Campus','GT']]);
      assert.equal((await submit(['GT'])).status,409);
    }
    await expect(library('staff',id,'PUT',{action:'trash'}));
    assert.equal((await library('staff',id+'?edit=1')).status,404);
  }
  function createInFile(parent){return library('staff','','POST',{name:'Nested',parent});}
  const {storage}=await expect(library('staff'));
  assert.equal(objects.size,0);
  assert.equal(storage.uploads,0);
  assert.ok(storage.native>0);
  assert.equal(storage.used,storage.database);
});

test('Library spreadsheet evaluates formulas without executing code',async()=>{
  const {calculate}=await import('../public/library-sheet.js');
  const rows=calculate([['5','2','=A1*B1+1','=SUM(A1:B1)','=AVERAGE(A1:B1)'],
    ['=A2','=C2','=B2','=4/0','=alert(1)'],['=Z9','=(A1+B1)*3','=MIN(A1:B1)','=MAX(A1:B1)','=COUNT(A1:B1)']]);
  assert.deepEqual(rows,[['5','2','11','7','3.5'],['#CYCLE!','#CYCLE!','#CYCLE!','#DIV/0!','#ERROR!'],['#REF!','21','2','5','2']]);
});

test('Library live notices require staff and carry no file content',async()=>{
  const {library}=fixture();
  assert.equal((await library('member','live')).status,403);
  const stream=await library('staff','live');
  assert.equal(stream.headers.get('content-type'),'text/event-stream');
  const reader=stream.body.getReader(),next=async()=>new TextDecoder().decode((await reader.read()).value);
  try{
    assert.equal(await next(),'data: sync\n\n');
    const {id}=await expect(library('staff','','POST',{name:'Private plan',kind:'document'}));
    assert.equal(await next(),'data: list\n\n');
    await expect(library('staff',id,'PATCH',{revision:0,op:['Agenda']}));
    assert.equal(await next(),'data: edit\n\n');
    await expect(library('staff',id,'PATCH',{revision:1,op:[6,' today']}));
    const update=await expect(library('staff',id+'?edit=1&delta=1&since=1'));
    assert.deepEqual(update.ops,[[6,' today']]);
    assert.equal(update.content,undefined);
    assert.deepEqual(await expect(library('staff',id+'?edit=1&since=2')),{revision:2});
    const colleague=await expect(library('otherStaff',id+'?edit=1&delta=1&since=0'));
    assert.deepEqual(colleague.ops,[['Agenda'],[6,' today']]);
    assert.equal((await library('member',id,'PATCH',{revision:2,op:['Oops']})).status,403);
    assert.equal((await library('staff',id,'PATCH',{revision:2,op:[500,'oops']})).status,400);
  }finally{await reader.cancel();}
});

test('Library copies files with their own history and shares uploaded bytes',async()=>{
  const {db,library,objects}=fixture();
  const copy=(person,id,name,parent=null)=>library(person,'','POST',{copy:id,name,parent});
  const folder=await expect(library('staff','','POST',{name:'Plans'}));
  const form=await expect(library('staff','','POST',{name:'Survey',kind:'form'}));
  const content={description:'Check in',questions:[{title:'Campus',type:'text',required:true,options:''}]};
  await expect(library('staff',form.id,'PATCH',{revision:0,content}));
  await expect(library('staff',form.id,'POST',{answers:['GT'],revision:1}),201);
  assert.equal((await copy('member',form.id,'Copy of Survey')).status,403);
  assert.equal((await copy('otherStaff',form.id,'Survey')).status,409);
  assert.equal((await copy('otherStaff',folder.id,'Copy of Plans')).status,404);
  assert.equal((await copy('otherStaff',form.id,'Copy of Survey',form.id)).status,404);
  const survey=await expect(copy('otherStaff',form.id,'Copy of Survey',folder.id));
  const opened=await expect(library('otherStaff',survey.id+'?edit=1'));
  assert.deepEqual([opened.content,opened.revision,opened.owner],[content,0,true]);
  assert.deepEqual((await expect(library('otherStaff',survey.id+'?responses=1'))).rows,[]);
  assert.deepEqual((await expect(library('staff','?activity=1&item='+survey.id))).rows.map(row=>row.action),['create']);
  // A large file gets its own object, so editing one never touches the other.
  const long=await expect(library('staff','','POST',{name:'Long',kind:'document'})),text='Long text '.repeat(5000);
  await expect(library('staff',long.id,'PATCH',{revision:0,op:[text]}));
  const twin=await expect(copy('staff',long.id,'Copy of Long'));
  assert.equal(objects.size,2);
  await expect(library('staff',long.id,'PATCH',{revision:1,content:{text:'Short'}}));
  assert.equal((await expect(library('staff',twin.id+'?edit=1'))).content.text,text);
  const upload=new FormData();
  upload.set('file',new Blob(['123456']),'Flyer.txt');
  const flyer=await expect(library('staff','','POST',upload)),before=objects.size;
  db.prepare('UPDATE staff_library SET object_key=NULL,digest=NULL WHERE id=?').run(flyer.id);
  const second=await expect(copy('staff',flyer.id,'Copy of Flyer.txt'));
  assert.equal(objects.size,before);
  assert.equal(await (await library('staff',second.id)).text(),'123456');
  assert.equal((await expect(library('staff'))).storage.uploads,6);
});

test('Library list shows who has a file open and clears them when they leave',async()=>{
  const {db,accounts,library}=fixture();
  db.prepare('INSERT INTO profiles(user_id,name) VALUES (?,?)').run(accounts.otherStaff.id,'Grace');
  const {id}=await expect(library('staff','','POST',{name:'Agenda',kind:'document'}));
  const session=randomUUID(),selection={session,revision:0,field:'',index:0,start:0,end:0};
  const editing=async()=>(await expect(library('staff','?editing=1'))).editing;
  assert.equal((await library('member','?editing=1')).status,403);
  assert.deepEqual(await editing(),[]);
  const joined=await expect(library('otherStaff',id+'?presence=1','POST',selection));
  assert.deepEqual(joined,{ok:true});
  await new Promise(resolve=>setTimeout(resolve));
  assert.deepEqual(await editing(),[{file:id,actor:accounts.otherStaff.id,name:'Grace'}]);
  await expect(library('otherStaff',id+'?presence=1','POST',{session,leave:true}));
  await new Promise(resolve=>setTimeout(resolve));
  assert.deepEqual(await editing(),[]);
});

test('Library list answers from an old storage inventory while a new one is taken',{timeout:5000},async()=>{
  const {db,library,MEDIA_BUCKET,background}=fixture();
  await expect(library('staff'));
  db.exec('UPDATE team_storage_snapshot SET scanned_at=1,media_bytes=7');
  const scan=Promise.withResolvers();
  MEDIA_BUCKET.list=()=>scan.promise;
  const {storage}=await expect(library('staff'));
  assert.deepEqual([storage.scannedAt,storage.media],[1,7]);
  scan.resolve({objects:[{key:'photo',size:30}],truncated:false});
  await Promise.all(background);
  assert.equal((await expect(library('staff'))).storage.media,30);
});

test('Creating and saving a Library file never waits for a storage recount, and creation returns the file',{timeout:5000},async()=>{
  const {db,library,MEDIA_BUCKET,background}=fixture();
  await expect(library('staff'));
  db.exec('UPDATE team_storage_snapshot SET scanned_at=1');
  const scan=Promise.withResolvers();
  MEDIA_BUCKET.list=()=>scan.promise;
  const created=await expect(library('staff','','POST',{name:'Agenda',kind:'document'}));
  const {owner,...opened}=await expect(library('staff',created.id+'?edit=1'));
  assert.deepEqual(created.file,{...opened,owner:true});
  assert.equal(owner,true);
  await expect(library('staff',created.id,'PATCH',{revision:0,op:['Hello']}));
  // Folders and the copy flow keep their replies.
  assert.deepEqual(Object.keys(await expect(library('staff','','POST',{name:'Plans'}))),['id']);
  scan.resolve({objects:[],truncated:false});
  await Promise.all(background);
});

test('A Library folder may hold a folder and files of different types with one name, but not two of one type',async()=>{
  const {library}=fixture();
  const conflict=async response=>{assert.equal(response.status,409);assert.match((await response.json()).error,/same type/);};
  const upload=name=>{const body=new FormData();body.set('file',new Blob(['123456']),name);return library('staff','','POST',body);};
  const folder=await expect(library('staff','','POST',{name:'Retreat'}));
  for(const kind of ['document','spreadsheet','presentation','form','text','schedule'])
    await expect(library('staff','','POST',{name:'Retreat',kind}));
  await expect(library('staff','','POST',{name:'Retreat',kind:'link',url:'https://example.org'}));
  await expect(upload('Retreat'));
  // Names still ignore case within one type.
  await conflict(await library('staff','','POST',{name:'retreat'}));
  await conflict(await library('staff','','POST',{name:'RETREAT',kind:'document'}));
  await conflict(await upload('Retreat'));
  // Renaming, moving and restoring check the same rule.
  const other=await expect(library('staff','','POST',{name:'Notes',kind:'document'}));
  await conflict(await library('staff',other.id,'PUT',{action:'rename',name:'Retreat',revision:0}));
  const inside=await expect(library('staff','','POST',{name:'Retreat',kind:'document',parent:folder.id}));
  const sheet=await expect(library('staff','','POST',{name:'Retreat',kind:'spreadsheet',parent:folder.id}));
  await conflict(await library('staff',inside.id,'PUT',{action:'move',parent:null,revision:0}));
  await expect(library('staff',sheet.id,'PUT',{action:'trash',revision:0}));
  await expect(library('staff','','POST',{name:'Retreat',kind:'spreadsheet',parent:folder.id}));
  await conflict(await library('staff',sheet.id,'PUT',{action:'restore',revision:1}));
});

test('Library live streams pass through a Durable Object response, whose headers cannot change',async()=>{
  const {library}=fixture();
  const {id}=await expect(library('staff','','POST',{name:'Agenda',kind:'document'}));
  // In production a Durable Object stub returns a Response with immutable headers.
  const locked=()=>{
    const response=new Response('data: []\n\n',{headers:{'Content-Type':'text/event-stream'}});
    for(const method of ['set','append','delete'])response.headers[method]=()=>{throw new TypeError("Can't modify immutable headers.");};
    return response;
  };
  const LIBRARY_LIVE={idFromName:name=>name,get:()=>({fetch:async()=>locked()})};
  for(const path of ['live',id+'?presence=1&session='+randomUUID()]){
    const response=await library('staff',path,'GET',undefined,{LIBRARY_LIVE});
    assert.equal(response.status,200,path);
    assert.equal(response.headers.get('Content-Type'),'text/event-stream');
    assert.equal(response.headers.get('Cache-Control'),'private, no-store');
    assert.equal(await response.text(),'data: []\n\n');
  }
});

test('Library reuses identical upload bytes while preserving separate access and names',async()=>{
  const {library,objects}=fixture();
  async function upload(person,name){
    const body=new FormData();
    body.set('file',new Blob(['123456']),name);
    return expect(library(person,'','POST',body));
  }
  const a=await upload('staff','First.txt'),b=await upload('otherStaff','Second.txt');
  assert.equal(objects.size,1);
  assert.equal((await expect(library('staff'))).storage.uploads,6);
  await expect(library('staff',a.id,'PUT',{action:'trash'}));
  assert.equal(await (await library('staff',b.id)).text(),'123456');
  await expect(library('staff',b.id,'PUT',{action:'trash'}));
  assert.equal(objects.size,1);
});

test('large native files use compressed private objects and keep or prune superseded versions safely',async()=>{
  const {db,library,objects}=fixture();
  const {id}=await expect(library('staff','','POST',{name:'Long document',kind:'document'}));
  const text='Long text '.repeat(5000);
  await expect(library('staff',id,'PATCH',{revision:0,op:[text]}));
  const file=()=>db.prepare('SELECT * FROM staff_library WHERE id=?').get(id);
  const original=file();
  assert.equal(original.content,null);
  assert.equal(original.packed_bytes,objects.get(original.object_key).byteLength);
  assert.ok(original.packed_bytes<original.bytes);
  db.exec('DELETE FROM team_storage_snapshot');
  const {storage}=await expect(library('staff'));
  assert.equal(storage.used,storage.database+original.packed_bytes);
  assert.equal(storage.external,original.packed_bytes);
  assert.equal((await library('member',id+'?edit=1')).status,403);
  await expect(library('staff',id,'PATCH',{revision:1,op:[text.length,'!']}));
  assert.equal((await library('staff',id,'PATCH',{revision:1,op:['stale']})).status,409);
  // The first save of older content becomes a version that keeps its object.
  assert.equal(objects.size,2);
  assert.equal(objects.has(original.object_key),true);
  const second=file().object_key;
  await expect(library('staff',id,'PATCH',{revision:2,op:[text.length+1,'!']}));
  assert.equal(objects.has(second),false);
  assert.equal(objects.size,2);
  db.exec('DELETE FROM team_storage_snapshot');
  const retained=(await expect(library('staff'))).storage;
  assert.equal(retained.versions,original.packed_bytes);
  assert.equal(retained.used,retained.database+retained.external+retained.versions);
  assert.equal((await expect(library('otherStaff',id+'?edit=1'))).content.text,text+'!!');
  // Removing most of a file keeps what was there.
  await expect(library('staff',id,'PATCH',{revision:3,content:{text:'Small'}}));
  assert.equal(objects.size,2);
  assert.equal(file().object_key,null);
  assert.ok(file().modified_at);
});

test('Library history names who changed each item and restores earlier content',async()=>{
  const {db,accounts,library,objects}=fixture();
  for(const who of ['staff','otherStaff'])db.prepare('INSERT INTO profiles(user_id,name) VALUES (?,?)').run(accounts[who].id,who+' name');
  const folder=await expect(library('staff','','POST',{name:'Plans'}));
  const {id}=await expect(library('staff','','POST',{name:'Agenda',kind:'document'}));
  const save=(who,revision,body)=>library(who,id,'PATCH',{revision,...body});
  const history=async(item='',who='staff')=>expect(library(who,'?activity=1'+(item&&'&item='+item)));
  await expect(save('staff',0,{op:['First draft']}));
  await expect(save('staff',1,{op:[11,' by staff']}));
  await expect(save('otherStaff',2,{content:{text:'Replaced'}}));
  await expect(save('otherStaff',3,{content:{text:'Replaced again'}}));
  // A rejected save leaves no trace.
  await expect(save('staff',3,{content:{text:'Stale'}}),409);
  await expect(library('otherStaff',id,'PUT',{action:'rename',name:'Minutes'}));
  await expect(library('otherStaff',id,'PUT',{action:'move',parent:folder.id}));
  const {rows,versions}=await history(id);
  assert.deepEqual(rows.map(row=>[row.actor,row.action,row.item_name,row.detail]),[
    ['otherStaff name','move','Minutes',{from:null,to:'Plans'}],
    ['otherStaff name','rename','Minutes',{from:'Agenda'}],
    ['otherStaff name','edit','Agenda',null],
    ['staff name','edit','Agenda',null],
    ['staff name','create','Agenda',null]]);
  assert.equal((await history()).rows.length,6);
  assert.equal((await library('member','?activity=1')).status,403);
  // The first draft was kept a moment earlier, so the second person waits a minute.
  assert.deepEqual(versions.map(row=>row.actor),['staff name']);
  db.prepare('UPDATE library_versions SET created_at=created_at-61000').run();
  const revision=()=>db.prepare('SELECT revision FROM staff_library WHERE id=?').get(id).revision;
  await expect(save('staff',revision(),{content:{text:'Back to staff'}}));
  const kept=(await history(id)).versions;
  assert.deepEqual(kept.map(row=>row.actor),['otherStaff name','staff name']);
  const old=await expect(library('otherStaff',id+'?version='+kept[0].id));
  assert.deepEqual([old.content,old.editable],[{text:'Replaced again'},false]);
  const other=await expect(library('staff','','POST',{name:'Other',kind:'document'}));
  assert.equal((await library('staff',other.id+'?version='+kept[0].id)).status,404);
  assert.equal((await library('staff',other.id,'PATCH',{revision:0,version:kept[0].id})).status,404);
  assert.equal((await library('member',id+'?version='+kept[0].id)).status,403);
  await expect(save('staff',0,{version:kept[0].id}),409);
  await expect(save('otherStaff',revision(),{version:kept[0].id}));
  assert.equal((await expect(library('staff',id+'?edit=1'))).content.text,'Replaced again');
  const after=await history(id);
  assert.deepEqual([after.rows[0].actor,after.rows[0].action],['otherStaff name','revert']);
  assert.equal(after.versions.length,3);
  assert.equal((await expect(library('staff',id+'?version='+after.versions[0].id))).content.text,'Back to staff');
  // Old versions and their stored objects are pruned together.
  const add=db.prepare("INSERT INTO library_versions(file_id,revision,object_key,bytes,packed_bytes,edited_at,created_at) VALUES (?,1,?,9,9,1,1)");
  for(let i=0;i<110;i++){add.run(id,'staff-native-old-'+i);objects.set('staff-native-old-'+i,new ArrayBuffer(9));}
  await expect(save('staff',revision(),{content:{text:'Newest'}}));
  assert.equal(db.prepare('SELECT count(*) AS n FROM library_versions').get().n,100);
  assert.equal(objects.size,99);
  // Deleting an account keeps the history without the name.
  db.prepare('DELETE FROM accounts WHERE user_id=?').run(accounts.otherStaff.id);
  assert.equal((await history(id)).rows.find(row=>row.action==='rename').actor_id,null);
});

test('Library presence isolates files and sessions, verifies editors and omits private input',async()=>{
  const {library,db,accounts}=fixture();
  const create=async name=>(await expect(library('staff','','POST',{name,kind:'form'}))).id;
  const id=await create('First'),other=await create('Second');
  const path=id+'?presence=1',session=randomUUID();
  const position={session,field:'title',index:0,start:1,end:4,revision:0,typing:true,
    actor:'spoofed',name:'Spoofed',text:'Private input'};
  const send=(who,body)=>library(who,path,'POST',body);
  assert.equal((await library('member',path)).status,403);
  assert.equal((await send('member',position)).status,403);
  assert.equal((await send('staff',{...position,field:'answer'})).status,400);
  assert.equal((await send('staff',{...position,start:-1})).status,400);
  const open=async key=>{
    const reader=(await library('admin',key+'?presence=1')).body.getReader();
    return {next:async()=>JSON.parse(new TextDecoder().decode((await reader.read()).value).slice(6)),close:()=>reader.cancel()};
  };
  const room=await open(id);
  try{
    assert.deepEqual(await room.next(),[]);
    await expect(send('staff',position));
    const [peer]=await room.next();
    assert.equal(peer.actor,accounts.staff.id);
    assert.notEqual(peer.name,position.name);
    assert.equal(peer.text,undefined);
    assert.equal(peer.end,4);
    assert.equal(peer.typing,true);
    const isolated=await open(other);
    try{assert.deepEqual(await isolated.next(),[]);}finally{await isolated.close();}
    const second=randomUUID();
    await expect(send('staff',{...position,session:second,typing:false,idle:true}));
    assert.equal((await room.next()).length,2);
    await expect(send('staff',{session,leave:true}));
    const remaining=await room.next();
    assert.equal(remaining.length,1);
    assert.equal(remaining[0].idle,true);
    await expect(send('staff',{session:second,leave:true}));
    assert.deepEqual(await room.next(),[]);
    await expect(send('otherStaff',{...position,session:second}));
    assert.equal((await room.next())[0].actor,accounts.otherStaff.id);
    await expect(send('otherStaff',{session:second,leave:true}));
    assert.deepEqual(await room.next(),[]);
    assert.equal(db.prepare('SELECT revision FROM staff_library WHERE id=?').get(id).revision,0);
  }finally{await room.close();}
});

test('Library visual editors retain layouts and workbook styles and enforce conditional fields on submission',async()=>{
  const {library}=fixture();
  const create=async(kind,content)=>{
    const {id}=await expect(library('staff','','POST',{name:kind,kind}));
    await expect(library('staff',id,'PATCH',{revision:0,content}));
    assert.deepEqual((await expect(library('otherStaff',id+'?edit=1'))).content,content);
    return id;
  };
  const spreadsheet={rows:[['2','=SUM(A1:A1)']],grid:{format:{0:{0:'a'}},styles:{a:{bl:1}},filters:[],columns:{},heights:{},merges:[]}};
  const sheet=await create('spreadsheet',spreadsheet);
  const invalid={...spreadsheet,grid:{filters:[{name:'arbitrary',data:'{}'}]}};
  assert.equal((await library('staff',sheet,'PATCH',{revision:1,content:invalid})).status,400);
  const slide={theme:'blue',title:'Planning',body:'Today',layout:{shape:{x:30,y:40,w:120,h:80}},accent:'#07aabb'};
  const deck=await create('presentation',{slides:[slide]});
  slide.layout.shape.x=-100;
  assert.equal((await library('staff',deck,'PATCH',{revision:1,content:{slides:[slide]}})).status,400);
  const questions=[{title:'Register?',type:'choice',options:'Yes\nNo',required:true},
    {title:'Email',type:'email',options:'',required:true,when:{index:0,choice:0}}];
  const form=await create('form',{description:'Sign up',questions});
  const submit=answers=>library('otherStaff',form,'POST',{revision:1,answers});
  await expect(submit(['No','']),201);
  await expect(submit(['Yes','staff@example.test']),201);
  for(const answers of [['No','private@example.test'],['Yes',''],['Yes','invalid']])assert.equal((await submit(answers)).status,400);
  questions[1].when.index=1;
  assert.equal((await library('staff',form,'PATCH',{revision:1,content:{description:'',questions}})).status,400);
});

test('Library text files are created, edited, copied and downloaded as plain text',async()=>{
  const {db,library}=fixture();
  const {id}=await expect(library('staff','','POST',{name:'setup.sh',kind:'text'}));
  const text='#!/bin/bash\necho "hi"\n';
  await expect(library('staff',id,'PATCH',{revision:0,op:[text]}));
  const opened=await expect(library('otherStaff',id+'?edit=1'));
  assert.equal(opened.kind,'text');
  assert.equal(opened.content.text,text);
  assert.equal((await expect(library('staff'))).items.find(row=>row.id===id).kind,'text');
  const download=await library('otherStaff',id);
  assert.equal(await download.text(),text);
  assert.match(download.headers.get('Content-Disposition'),/filename\*=UTF-8''setup\.sh$/);
  assert.match(download.headers.get('Content-Security-Policy'),/sandbox/);
  assert.equal((await library('member',id)).status,403);
  await expect(library('otherStaff',id,'PATCH',{revision:1,op:[text.length,'exit\n']}));
  assert.deepEqual((await expect(library('staff',id+'?edit=1&delta=1&since=1'))).ops,[[text.length,'exit\n']]);
  const copy=await expect(library('staff','','POST',{copy:id,name:'copy.sh',parent:null}));
  assert.equal((await expect(library('staff',copy.id+'?edit=1'))).kind,'text');
  assert.equal(await (await library('staff',copy.id)).text(),text+'exit\n');
  assert.equal(db.prepare('SELECT kind FROM staff_library WHERE id=?').get(copy.id).kind,'document');
  // An ordinary document is still a document.
  const doc=await expect(library('staff','','POST',{name:'Agenda',kind:'document'}));
  assert.equal((await expect(library('staff',doc.id+'?edit=1'))).kind,'document');
});

test('Library links hold one safe web address and keep earlier ones',async()=>{
  const {library}=fixture();
  const make=(url,name='Zoom')=>library('staff','','POST',{name,kind:'link',url});
  for(const url of [undefined,'','javascript:alert(1)','data:text/html,x','https://user:pass@example.com','https://'+'a'.repeat(4100)])
    assert.equal((await make(url)).status,400,String(url).slice(0,40));
  const {id}=await expect(make(' zoom.us/j/1?pwd=a '));
  const row=async()=>(await expect(library('otherStaff','?items=1'))).items.find(item=>item.id===id);
  assert.deepEqual([(await row()).kind,(await row()).link],['link','https://zoom.us/j/1?pwd=a']);
  const save=(who,revision,url)=>library(who,id,'PATCH',{revision,content:{url}});
  assert.equal((await save('staff',0,'javascript:alert(1)')).status,400);
  assert.equal((await save('member',0,'https://example.com')).status,403);
  await expect(save('otherStaff',0,'https://example.com/new'));
  assert.equal((await save('staff',0,'https://example.com/late')).status,409);
  assert.equal((await row()).link,'https://example.com/new');
  // The first address is kept even though it was just created.
  const {versions}=await expect(library('staff','?activity=1&item='+id));
  assert.deepEqual(versions.map(version=>version.link),['https://zoom.us/j/1?pwd=a']);
  await expect(library('staff',id,'PATCH',{revision:1,version:versions[0].id}));
  assert.equal((await row()).link,'https://zoom.us/j/1?pwd=a');
  const download=await library('staff',id);
  assert.match(download.headers.get('Content-Disposition'),/Zoom\.url$/);
  assert.equal(await download.text(),'[InternetShortcut]\r\nURL=https://zoom.us/j/1?pwd=a\r\n');
  const copy=await expect(library('staff','','POST',{copy:id,name:'Zoom 2',parent:null}));
  assert.equal((await expect(library('staff'))).items.find(item=>item.id===copy.id).link,'https://zoom.us/j/1?pwd=a');
});

test('Uploaded text opens for editing and keeps its original as the first version',async()=>{
  const {db,library,objects}=fixture();
  const upload=async(name,body)=>{
    const form=new FormData();form.set('file',new Blob([body]),name);
    return (await expect(library('staff','','POST',form))).id;
  };
  const original='\ufeffline one\r\nline “two”\r\n',id=await upload('notes.md',original),twin=await upload('twin.md',original);
  assert.equal(objects.size,1);
  const opened=await expect(library('otherStaff',id+'?edit=1'));
  assert.deepEqual([opened.kind,opened.content.text,opened.revision],['text',original,0]);
  // Opening a file changes nothing.
  assert.equal(db.prepare('SELECT kind FROM staff_library WHERE id=?').get(id).kind,null);
  assert.equal((await library('member',id+'?edit=1')).status,403);
  assert.equal((await library('member',id,'PATCH',{revision:0,op:['no']})).status,403);
  const presence=await library('otherStaff',id+'?presence=1','POST',{session:randomUUID(),revision:0,index:0,field:'text',start:0,end:4});
  assert.equal(presence.status,200);
  await expect(library('otherStaff',id,'PATCH',{revision:0,op:[original.length,'three']}));
  assert.equal((await library('staff',id,'PATCH',{revision:0,op:['stale']})).status,409);
  const bytes=async response=>Buffer.from(await (await response).arrayBuffer());
  assert.deepEqual(await bytes(library('staff',id)),Buffer.from(original+'three'));
  const history=await expect(library('staff','?activity=1&item='+id));
  assert.equal(history.versions.length,1);
  assert.equal((await expect(library('staff',id+'?version='+history.versions[0].id))).content.text,original);
  // The other copy still has its bytes, and the original can come back.
  assert.deepEqual(await bytes(library('staff',twin)),Buffer.from(original));
  await expect(library('staff',id,'PATCH',{revision:1,version:history.versions[0].id}));
  assert.equal((await expect(library('staff',id+'?edit=1'))).content.text,original);
  // Dropping old versions never removes an uploaded original.
  const add=db.prepare("INSERT INTO library_versions(file_id,revision,object_key,bytes,packed_bytes,edited_at,created_at) VALUES (?,1,'staff-native-old',9,9,1,1)");
  for(let i=0;i<101;i++)add.run(id);
  db.prepare('UPDATE library_versions SET created_at=1').run();
  await expect(library('staff',id,'PATCH',{revision:2,op:['x']}));
  assert.equal(db.prepare('SELECT count(*) AS n FROM library_versions WHERE file_id=?').get(id).n,100);
  assert.equal((await library('staff',twin)).status,200);
  assert.ok(objects.size>=1);
});

test('Files that are not readable text stay ordinary uploads',async()=>{
  const {db,library}=fixture();
  for(const [name,body] of [['image.txt',Uint8Array.of(255,216,255,0)],['nul.txt','a\0b'],['long.log','x'.repeat(600001)],['huge.csv','x'.repeat(700000)]]){
    const form=new FormData();form.set('file',new Blob([body]),name);
    const {id}=await expect(library('staff','','POST',form));
    assert.equal((await library('staff',id+'?edit=1')).status,415,name);
    assert.equal((await library('staff',id,'PATCH',{revision:0,op:['x']})).status,415,name);
    assert.equal((await library('staff',id)).status,200);
    assert.equal(db.prepare('SELECT kind,revision FROM staff_library WHERE id=?').get(id).revision,0);
  }
});
