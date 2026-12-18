import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {queueOverdueEmails,runTimesheetReminders} from '../worker/staff-notifications.js';
import worker from '../worker/index.js';
import {appointmentCategoryId,sortActivityResults,staffDay,staffDayParts,staffDragOffset,currentWeek,due,goals,overlap,peopleStats,semester,std,totals,waking} from '../public/staff-calc.js';

const term={id:randomUUID(),start_date:'2026-03-01',weeks:5,due_weekday:1,due_minute:1439};
const categories=[
  {id:'a',group_name:'serving',counts_serving:1,min_hours:1},
  {id:'b',group_name:'personal',counts_serving:0,min_hours:0}
];
const entries=[
  {id:'0',category_id:'a',date:'2026-03-01',start_minute:540,end_minute:600,status:'planned',person:' Jae '},
  {id:'1',category_id:'a',date:'2026-03-01',start_minute:570,end_minute:615,status:'tardy',person:'jae',note:'Discussed'},
  {id:'2',category_id:'a',date:'2026-03-01',start_minute:585,end_minute:630,status:'absent',person:'Other'},
  {id:'3',category_id:'b',date:'2026-03-02',start_minute:720,end_minute:750,status:'done',person:'Future'}
];
test('activity search prioritizes live overnight and upcoming matches and supports alternate orders',()=>{
  const now={date:'2026-03-02',minute:245};
  const block=(id,date,start,end,status='planned')=>({id,date,start_minute:start,end_minute:end,status});
  const matches=[block('D','2026-03-02',300,330),block('C','2026-03-01',1670,1690,'tardy'),
    block('B','2026-03-02',240,245),block('E','2026-03-03',900,945),block('A','2026-03-02',240,255,'done')];
  const ids=order=>sortActivityResults(matches,order,e=>e.id,now).map(e=>e.id).join('');
  assert.equal(ids('schedule'),'CDEAB');
  assert.equal(ids('earliest'),'CABDE');
  assert.equal(ids('latest'),'EDABC');
  assert.equal(ids('name'),'ABCDE');
  assert.equal(ids('duration'),'EDCAB');
});
test('dragging across 4 AM preserves spacing and splits only the displayed interval',()=>{
  const block=(weekday,start_minute,end_minute)=>({weekday,start_minute,end_minute});
  const late=[block(1,1610,1630),block(1,1655,1675)];
  assert.equal(staffDragOffset(late,0,5),5);
  assert.equal(staffDragOffset(late,0,20),20);
  assert.equal(staffDragOffset([block(1,245,275)],0,-10),-10);
  assert.equal(staffDragOffset(late,1,0),1440);
  assert.deepEqual(staffDayParts([block(2,1675,1695)]).map(({weekday,start_minute,end_minute})=>[weekday,start_minute,end_minute]),
    [[2,1675,1680],[3,240,255]]);
  assert.equal(staffDragOffset([block(6,1655,1675)],0,20),20);
  assert.equal(staffDragOffset([block(0,245,275)],0,-10),null);
});
test('shared calendar calculations match prototype accounting and Atlanta dates',()=>{
  const total=totals(entries,categories);
  assert.deepEqual(total,{by:{a:[1.75,0,0,0,0,0,0],b:[0,.5,0,0,0,0,0]},tot:{a:1.75,b:.5},
    grp:{dlp:0,serving:1.75,church:0,personal:.5},serving:1.75,personal:.5,all:2.25,tard:1,abs:1});
  assert.deepEqual(goals(total,categories),{met:1,of:1});
  const template={blocks:entries.filter(e=>e.status!=='absent')};
  assert.equal(std(template,categories).serving,1.75);
  assert.equal(waking(7.5)-total.all,113.25);
  assert.equal(new Date(due(term,1)).toISOString(),'2026-03-10T03:59:59.999Z');
  assert.equal(currentWeek(term,Date.parse('2026-03-08T04:59Z')),1);
  assert.equal(currentWeek(term,Date.parse('2026-03-08T08:00Z')),2);
  assert.deepEqual(overlap(entries),{excess:30,clusters:[{day:0,start:540,end:615,ids:['0','1']}]});
  const now=Date.parse('2026-03-02T01:00Z');
  assert.deepEqual(peopleStats(entries,now),[{name:'Jae',hours:1.75,count:2,notes:1,last:'2026-03-01',days:0}]);
  const result=semester(term,[{week:1,entries,counted:1,submitted_at:due(term,1)},{week:2,entries:[entries[2]],counted:1},
    {week:3,entries,counted:0}],categories,template,Date.parse('2026-03-17T12:00Z'));
  assert.equal(result.average(t=>t.serving),.875);
  assert.equal(result.minimums,.5);
  assert.equal(result.onTime,1);
  assert.equal(result.tardies,2);
  assert.equal(result.absences,3);
});

function fixture({beforeDayMigration=false}={}){
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for(const file of readdirSync('drizzle').filter(file=>file.endsWith('.sql')&&(!beforeDayMigration||file<'0128_')).sort())db.exec(readFileSync('drizzle/'+file,'utf8'));
  const prepare=(sql,values=[])=>({
    bind:(...args)=>prepare(sql,args),
    first:async()=>db.prepare(sql).get(...values)??null,
    all:async()=>({results:db.prepare(sql).all(...values)}),
    run(){
      const prepared=db.prepare(sql);
      return prepared.columns().length?{results:prepared.all(...values)}:{meta:prepared.run(...values)};
    }
  });
  const adapter={prepare,batch:async queries=>{
    db.exec('BEGIN');
    try{
      const results=queries.map(query=>query.run());
      db.exec('COMMIT');
      return results;
    }catch(error){db.exec('ROLLBACK');throw error;}
  }};
  const accounts=Object.fromEntries(['admin','coach','staff','otherStaff','member'].map((name,i)=>{
    const id=randomUUID(),token=randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,name+'@example.test','salt','hash');
    db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('base64url'),id,Date.now()+3600000);
    if(i===0)db.prepare('INSERT INTO media_admins VALUES (?)').run(id);
    if(i>0&&i<4)db.prepare('INSERT INTO account_roles VALUES (?,?)').run(id,i===1?'staff_coach':'staff');
    return [name,{id,token}];
  }));
  const env={DB:adapter,ACS_SESSION_SECRET:'test-only'};
  const request=(person,path,method='GET',body,patch={})=>worker.fetch(new Request('https://example.test/api/staff/'+path,{
    method,headers:{...(person?{cookie:'acs_account='+accounts[person].token}:{}),...(body?{'content-type':'application/json'}:{})},
    body:body?JSON.stringify(body):undefined
  }),{...env,...patch},{waitUntil(){}});
  return {db,accounts,request,env};
}
test('timesheet reminders use the due minute, respect submission and delivery choices, and cover untouched final weeks',async()=>{
  const {db,accounts,env}=fixture();
  try{
    const schedule={...term,weeks:1,due_weekday:0,due_minute:300};
    db.prepare("INSERT INTO staff_terms(id,name,start_date,weeks,due_weekday,due_minute,active,revision,updated_at,updated_by) VALUES(?,'Spring',?,1,0,300,1,1,1,?)")
      .run(term.id,term.start_date,accounts.admin.id);
    const mark=db.prepare('INSERT INTO staff_weeks(user_id,term_id,week,counted,submitted_at,revision) VALUES(?,?,1,?,?,1)');
    mark.run(accounts.staff.id,term.id,1,1);
    mark.run(accounts.otherStaff.id,term.id,0,null);
    db.prepare("INSERT INTO notification_delivery VALUES(?,'team_timesheets',0,1)").run(accounts.admin.id);
    const deadline=due(schedule,1),start=Math.floor(deadline/60000)*60000-7200000;
    assert.equal(await runTimesheetReminders(env,start-1),0);
    assert.equal(await runTimesheetReminders(env,start),2);
    assert.equal(await runTimesheetReminders(env,start+60000),0);
    const notices=db.prepare('SELECT user_id,path FROM notification_inbox').all();
    assert.deepEqual(notices.map(row=>[row.user_id,row.path]),[[accounts.coach.id,'#team/sheet/week/1']]);
    db.exec('DELETE FROM notification_claims');
    assert.equal(await runTimesheetReminders(env,deadline+1),0);
    mark.run(accounts.coach.id,term.id,1,null);
    db.prepare(`INSERT INTO staff_entries(id,user_id,term_id,week,date,start_minute,end_minute,category_id,title,note,status,source,revision,updated_at)
      VALUES(?,?,?,1,?,300,360,'a','Activity','','done','manual',1,1)`).run(randomUUID(),accounts.coach.id,term.id,term.start_date);
    db.prepare("INSERT INTO email_preferences VALUES(?,'overdue',1)").run(accounts.coach.id);
    for(const time of [deadline,deadline+1,deadline+3600000])await queueOverdueEmails(env.DB,time);
    const queued=db.prepare("SELECT user_id,path FROM notification_emails WHERE category='overdue'").all();
    assert.deepEqual(queued.map(row=>[row.user_id,row.path]),[[accounts.coach.id,'#team/sheet/week/1']]);
  }finally{db.close();}
});
async function expect(response,status=200){
  const result=await response,value=await result.json();
  assert.equal(result.status,status,JSON.stringify(value));
  assert.equal(result.headers.get('Cache-Control'),'private, no-store');
  return value;
}

test('team event reviews are shared and limited to published events that have ended',async()=>{
  const {db,request}=fixture();
  try{
    const now=Date.now(),day=86400000;
    const insert=db.prepare(`INSERT INTO hub_events(id,title,starts,ends,location,details,published,archived_at)
      VALUES(?,?,?,?,'','',?,?)`);
    const event=(title,starts,ends,published=1,archived=null)=>{
      const id=randomUUID();
      insert.run(id,title,starts,ends,published,archived);
      return id;
    };
    const recent=event('Recent',now-day,null);
    const long=event('Long event',now-31*day,now-day);
    event('Old',now-31*day,null);
    const ongoing=event('In progress',now-day,now+day);
    const draft=event('Draft',now-day,null,0);
    const archived=event('Archived',now-day,null,0,now);
    const path=id=>`events/${id}/review`;
    const history=async person=>(await expect(request(person,'events/recent'))).events.map(({id,reviewed})=>[id,reviewed]);
    assert.deepEqual(await history('staff'),[[recent,false],[long,false]]);
    await expect(request('member','events/recent'),403);
    await expect(request('member',path(recent),'PUT',{reviewed:true}),403);
    await expect(request('staff',path(recent),'PUT',{reviewed:'yes'}),400);
    for(const id of [ongoing,draft,archived])await expect(request('staff',path(id),'PUT',{reviewed:true}),404);
    await expect(request('staff',path(recent),'PUT',{reviewed:true}));
    await expect(request('staff',path(recent),'PUT',{reviewed:true}));
    assert.deepEqual(await history('otherStaff'),[[recent,true],[long,false]]);
    assert.equal(db.prepare('SELECT revision FROM hub_events WHERE id=?').get(recent).revision,1);
    await expect(request('otherStaff',path(recent),'PUT',{reviewed:false}));
    assert.deepEqual(await history('staff'),[[recent,false],[long,false]]);
  }finally{db.close();}
});

test('coordination links are shared across staff and restricted to web URLs',async()=>{
  const {db,request}=fixture();
  try{
    const data={title:'Meeting notes',url:'https://example.org/notes'};
    await expect(request('member','coordination'),403);
    await expect(request('member','coordination','POST',data),403);
    await expect(request('staff','coordination','POST',{...data,url:'javascript:void(0)'}),400);
    const link=await expect(request('staff','coordination','POST',data),201);
    assert.deepEqual(await expect(request('otherStaff','coordination')),[{...data,id:link.id,category:''}]);
    const path='coordination/'+link.id,change={category:' Meetings ',previous_category:''};
    await expect(request('member',path,'PUT',change),403);
    assert.equal((await expect(request('staff',path,'PUT',change))).category,'Meetings');
    await expect(request('otherStaff',path,'PUT',change),409);
    assert.equal((await expect(request('otherStaff','coordination')))[0].category,'Meetings');
    await expect(request('staff',path,'PUT',{category:'',previous_category:'Meetings'}));
    await expect(request('staff','coordination','POST',{...data,category:'x'.repeat(81)}),400);
    const categorized=await expect(request('staff','coordination','POST',{...data,category:'Planning'}),201);
    assert.equal(categorized.category,'Planning');
    await expect(request('staff','coordination/'+categorized.id,'DELETE'));
    await expect(request('member','coordination/'+link.id,'DELETE'),403);
    await expect(request('otherStaff','coordination/'+link.id,'DELETE'));
    assert.deepEqual(await expect(request('staff','coordination')),[]);
  }finally{db.close();}
});

test('past timesheets follow personal participation and keep week notes private',async()=>{
  const {db,accounts,request}=fixture();
  try{
    const past=randomUUID(),current=randomUUID();
    const add=db.prepare('INSERT INTO staff_terms(id,name,start_date,weeks,active,revision,updated_at,updated_by) VALUES (?,?,?,3,?,1,1,?)');
    add.run(past,'Previous','2020-01-05',0,accounts.admin.id);
    add.run(current,'Current','2020-02-02',1,accounts.admin.id);
    db.prepare('INSERT INTO staff_weeks(user_id,term_id,week,notes,revision) VALUES (?,?,2,?,1)').run(accounts.staff.id,past,'Staff week notes');
    const profile=await expect(request('staff','me'));
    assert.equal(profile.terms.find(t=>t.id===past).participated,1);
    const listed=(await expect(request('otherStaff','me'))).terms;
    assert.deepEqual(listed.map(t=>t.id),[current,past]);
    const edit={...listed[1],name:'Updated previous term'};
    const updated=await expect(request('otherStaff','terms','PUT',edit));
    assert.equal(updated.name,edit.name);
    assert.equal(updated.active,0);
    await expect(request('otherStaff','terms','PUT',edit),409);
    await expect(request('staff','terms','PUT',{...updated,active:true,active_id:current}),403);
    await expect(request('staff','terms','PUT',{...updated,presets:[]}),403);
    const activeEdit=await expect(request('staff','terms','PUT',{...listed[0],due_weekday:3}));
    assert.equal(activeEdit.active,1);
    assert.equal(activeEdit.due_weekday,3);
    assert.equal((await expect(request('staff','archive/'+past+'/2'))).notes,'Staff week notes');
    assert.equal((await expect(request('staff','archive/'+past+'/1'))).revision,0);
    await expect(request('otherStaff','archive/'+past+'/2'),404);
    await expect(request('coach','archive/'+past+'/2'),404);
    await expect(request('member','archive/'+past+'/2'),403);
    await expect(request('staff','archive/'+current+'/1'),404);
  }finally{db.close();}
});

test('new staff grants populate the whole active term once, including grants made before setup',async()=>{
  for(const [role,beforeSetup] of [['intern',true],['staff',false],['staff_coach',false],['administrator',false]]){
    const {db,accounts,env,request}=fixture();
    const grant=async(role,assign=true,actor='admin')=>{
      const result=await worker.fetch(new Request('https://example.test/api/admin/roles',{
        method:'PUT',headers:{cookie:'acs_account='+accounts[actor].token,'content-type':'application/json'},
        body:JSON.stringify({email:'member@example.test',role,assign})
      }),env,{waitUntil(){}});
      assert.equal(result.status,200,await result.text());
    };
    try{
      const person=accounts.member.id;
      if(beforeSetup)await grant(role,true,'coach');
      const setup={name:'New staff term',start_date:'2026-12-06',weeks:3};
      await expect(request('admin','setup','POST',setup));
      const profile=await expect(request('admin','me')),termId=profile.term.id;
      if(!beforeSetup){
        db.prepare('INSERT INTO staff_weeks(user_id,term_id,week,submitted_at,revision) VALUES(?,?,2,1,4)').run(person,termId);
        db.prepare('INSERT INTO staff_weeks(user_id,term_id,week,revision) VALUES(?,?,3,2)').run(person,termId);
        db.prepare(`INSERT INTO staff_entries(id,user_id,term_id,week,date,start_minute,end_minute,category_id,title,note,person,status,source,revision,updated_at)
          VALUES(?,?,?,3,'2026-12-20',540,570,?,'Existing activity','','','done','manual',1,1)`)
          .run(randomUUID(),person,termId,profile.categories[0].id);
        await grant(role,true,role==='staff'?'coach':'admin');
      }
      const load=()=>expect(request('member','weeks/'+termId));
      const weeks=await load(),blocks=profile.templates.find(t=>t.team_default).blocks;
      assert.deepEqual(weeks.map(w=>w.week),[1,2,3]);
      for(const week of weeks){
        if(week.submitted_at){assert.equal(week.revision,4);assert.deepEqual(week.entries,[]);continue;}
        if(!beforeSetup&&week.week===3){
          assert.equal(week.revision,2);assert.deepEqual(week.entries.map(e=>e.title),['Existing activity']);continue;
        }
        assert.equal(week.entries.length,blocks.length);
        assert.ok(week.entries.every(entry=>entry.source==='template'&&entry.status==='planned'));
        assert.equal(week.revision,1);
      }
      db.prepare('DELETE FROM staff_entries WHERE user_id=? AND week=1').run(person);
      const edited=await load();
      await grant(role);await grant(role,false);await grant(role);
      assert.deepEqual(await load(),edited);
    }finally{db.close();}
  }
});

test('term weekly presets seed existing and newly granted staff and refresh only untouched copies',async()=>{
  const {db,accounts,request,env}=fixture();
  try{
    await expect(request('admin','setup','POST',{name:'First',start_date:'2026-03-01',weeks:1}));
    const me=await expect(request('coach','me')),shared=me.templates[0];
    const template=await expect(request('coach','templates/'+randomUUID(),'PUT',{scope:'team',revision:0,name:'Retreat',
      blocks:[{...shared.blocks[0],weekday:2,title:'Team retreat'}]}));
    const personal=await expect(request('coach','templates/'+randomUUID(),'PUT',{name:'Mine',revision:0,blocks:[]}));
    const term=await expect(request('admin','terms','PUT',{name:'Next term',start_date:'2026-04-05',weeks:3,
      revision:0,active:false,presets:[template.id,null,'empty']}));
    const week=(person,n)=>expect(request(person,'weeks/'+term.id+'/'+n));
    for(const person of ['admin','coach','staff','otherStaff']){
      const first=await week(person,1);
      assert.deepEqual(first.entries.map(e=>[e.title,e.date]),[['Team retreat','2026-04-07']]);
      assert.equal((await week(person,2)).entries.length,shared.blocks.length);
      assert.equal((await week(person,3)).entries.length,0);
    }
    const active=await expect(request('admin','terms','PUT',{...term,active:true,active_id:me.term.id}));
    const path='terms/'+term.id+'/presets',presets=['empty',template.id,template.id];
    await expect(request('staff',path,'PUT',{revision:active.revision,presets}),403);
    await expect(request('coach',path,'PUT',{revision:active.revision,presets:[personal.id]}),400);
    const original=await week('staff',1);
    await expect(request('staff','entries/'+original.entries[0].id+'/status','PUT',{revision:1,status:'done'}));
    db.prepare('UPDATE staff_weeks SET submitted_at=1 WHERE term_id=? AND user_id=? AND week=1').run(term.id,accounts.otherStaff.id);
    await expect(request('coach',path,'PUT',{revision:active.revision,presets}));
    await expect(request('coach',path,'PUT',{revision:active.revision,presets:[]}),409);
    assert.equal((await week('coach',1)).entries.length,0);
    assert.equal((await week('staff',1)).entries[0].status,'done');
    assert.deepEqual((await week('otherStaff',1)).entries.map(e=>e.title),['Team retreat']);
    assert.deepEqual((await week('staff',2)).entries.map(e=>e.title),['Team retreat']);
    const grant=()=>worker.fetch(new Request('https://example.test/api/admin/roles',{method:'PUT',
      headers:{cookie:'acs_account='+accounts.admin.token,'content-type':'application/json'},
      body:JSON.stringify({email:'member@example.test',role:'staff',assign:true})}),env,{waitUntil(){}});
    assert.equal((await grant()).status,200);
    const joined=await week('member',2);
    assert.deepEqual(joined.entries.map(e=>[e.title,e.date]),[['Team retreat','2026-04-14']]);
    assert.deepEqual((await week('member',3)).entries.map(e=>e.title),['Team retreat']);
    assert.equal((await grant()).status,200);
    assert.deepEqual(await week('member',2),joined);
    await expect(request('coach','templates/'+template.id,'PUT',{scope:'team',revision:template.revision,remove:true}),409);
    await expect(request('coach','templates/'+template.id,'PUT',{...template,scope:'team',
      blocks:[{...template.blocks[0],title:'Retreat check-in'}]}));
    assert.deepEqual((await week('member',2)).entries.map(e=>e.title),['Retreat check-in']);
    assert.equal((await week('staff',1)).entries[0].id,original.entries[0].id);
  }finally{db.close();}
});

test('standard staff setup is administrator-only, atomic and safe to repeat',async()=>{
  const {db,request}=fixture();
  const setup={name:'Fall 2026',start_date:'2026-08-02',weeks:20};
  try{
    for(const person of ['staff','coach','member'])await expect(request(person,'setup','POST',setup),403);
    await expect(request('admin','setup','POST',{...setup,start_date:'2026-08-03'}),400);
    db.exec("CREATE TRIGGER reject_seed_block BEFORE INSERT ON staff_template_blocks BEGIN SELECT RAISE(ABORT,'fixture rollback'); END");
    assert.equal((await request('admin','setup','POST',setup)).status,500);
    const blank=await expect(request('staff','me'));
    assert.equal(blank.term,null);
    assert.deepEqual(blank.categories,[]);
    assert.deepEqual(blank.templates,[]);
    db.exec('DROP TRIGGER reject_seed_block');
    const attempts=await Promise.all([request('admin','setup','POST',setup),request('admin','setup','POST',{...setup,name:'Duplicate'})].map(r=>expect(r)));
    assert.deepEqual(attempts.map(r=>r.created).sort(),[false,true]);
    const seeded=await expect(request('staff','me'));
    assert.equal(seeded.terms.length,1);
    assert.equal(seeded.term.start_date,setup.start_date);
    assert.equal(seeded.term.weeks,20);
    assert.deepEqual(seeded.categories.map(c=>c.code),['MR','PP','BR','MNR','TP','CM','GOS','SHP','APT','FA','CLA','PA','EX']);
    assert.deepEqual(seeded.categories.filter(c=>!c.counts_serving).map(c=>c.code),['PA','EX']);
    assert.deepEqual(seeded.categories.filter(c=>c.is_appointment).map(c=>c.code),['SHP','APT']);
    const [template]=seeded.templates;
    assert.equal(seeded.templates.length,1);
    assert.equal(template.team_default,1);
    const exercise=seeded.categories.find(c=>c.code==='EX');
    assert.equal(template.blocks.filter(b=>b.title==='Exercise'&&b.category_id===exercise.id).length,7);
    assert.equal(seeded.standard,template.id);
    assert.equal(new Set(template.blocks.map(b=>b.repeat_id)).size,23);
    assert.equal(template.blocks.filter(b=>b.title==='Morning revival').length,7);
    assert.equal(template.blocks.find(b=>b.title==='Morning revival').start_minute,420);
    assert.equal(std(template,seeded.categories).serving,58);
    assert.deepEqual(await expect(request('admin','setup','POST',setup)),{created:false});
  }finally{db.close();}
});

test('multiweek activity history rejects stale revisions without changing any week',async()=>{
  const {db,request}=fixture();
  try{
    await expect(request('admin','setup','POST',{name:'Spring',presets:Array(5).fill('empty'),start_date:'2026-03-01',weeks:5}));
    const {term,categories}=await expect(request('staff','me'));
    const entry={start_minute:540,end_minute:555,revision:0,category_id:categories[0].id,status:'planned'};
    const weeks=[
      {week:1,revision:0,changes:[{...entry,id:randomUUID(),date:'2026-03-01'}]},
      {week:2,revision:0,changes:[{...entry,id:randomUUID(),date:'2026-03-08'}]}
    ];
    const path='entries/weeks',body={term_id:term.id,weeks};
    await expect(request('member',path,'POST',body),403);
    const saved=await expect(request('staff',path,'POST',body));
    const undo=saved.map(row=>({week:row.week,revision:row.revision,
      changes:row.entries.map(({id,revision})=>({id,revision,remove:true}))}));
    await expect(request('staff',path,'POST',{...body,weeks:[undo[0],{...undo[1],revision:0}]}),409);
    assert.deepEqual(await expect(request('staff','weeks/'+term.id)),saved);
    const removed=await expect(request('staff',path,'POST',{...body,weeks:undo}));
    assert.deepEqual(removed.map(row=>[row.revision,row.entries.length]),[[2,0],[2,0]]);
  }finally{db.close();}
});

test('series logging reviews published dates in the term and saves the selected weeks together',async()=>{
  const {db,request}=fixture();
  try{
    await expect(request('admin','setup','POST',{name:'Spring',presets:Array(5).fill('empty'),start_date:'2026-03-01',weeks:5}));
    const {term,categories}=await expect(request('staff','me'));
    const series=randomUUID(),category=categories.find(item=>item.code==='SHP');
    const insert=db.prepare('INSERT INTO hub_events(id,title,starts,location,details,published,series_id) VALUES(?,?,?,?,?,?,?)');
    const occurrence=(date,published=1)=>{
      const id=randomUUID();
      insert.run(id,'Series meeting',Date.parse(date+'T15:00:00Z'),'Campus','',published,series);
      return id;
    };
    const first=occurrence('2026-03-03'),second=occurrence('2026-03-10'),locked=occurrence('2026-03-17');
    occurrence('2026-03-24',0);occurrence('2026-04-14');
    await expect(request('staff',`weeks/${term.id}/3/submit`,'POST',{revision:0}));
    const path='calendar/event/'+first+'/series';
    await expect(request('member',path),403);
    const preview=await expect(request('staff',path));
    assert.deepEqual(preview.occurrences.map(item=>[item.id,item.unavailable]),[[first,''],[second,''],[locked,'Week submitted']]);
    const body={term_id:term.id,weeks:preview.occurrences.filter(item=>!item.unavailable).map(item=>({
      week:item.week,revision:item.weekRevision,changes:[{id:randomUUID(),revision:0,status:'planned',event_id:item.id,
        event_revision:item.revision,date:item.date,start_minute:item.start_minute,end_minute:item.end_minute,category_id:category.id}]
    }))};
    db.prepare('UPDATE hub_events SET revision=revision+1 WHERE id=?').run(second);
    await expect(request('staff','entries/weeks','POST',body),409);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM staff_entries').get().n,0);
    body.weeks[1].changes[0].event_revision++;
    await expect(request('staff','entries/weeks','POST',body));
    const updated=await expect(request('staff',path));
    assert.deepEqual(updated.occurrences.map(item=>item.entryId),[...body.weeks.map(row=>row.changes[0].id),null]);
    assert.deepEqual(updated.occurrences.map(item=>item.locked),['','','Week submitted']);
    const third=occurrence('2026-03-24');
    const reviewed=(await expect(request('staff',path))).occurrences;
    const add=reviewed.find(item=>item.id===third);
    const weeks=reviewed.filter(item=>item.entryId).map(item=>({week:item.week,revision:item.weekRevision,
      changes:[{id:item.entryId,revision:item.entryRevision,remove:true}]}));
    weeks.push({week:add.week,revision:add.weekRevision,changes:[{...body.weeks[0].changes[0],id:randomUUID(),
      event_id:add.id,event_revision:add.revision,date:add.date}]});
    await expect(request('staff','entries/weeks','POST',{term_id:term.id,weeks}));
    assert.deepEqual(db.prepare('SELECT event_id FROM staff_entries').all().map(row=>row.event_id),[third]);
  }finally{db.close();}
});

test('bulk timesheet visibility replaces individual grants and checks the entire reviewed team',async()=>{
  const {db,accounts,request}=fixture();
  const revisions=state=>Object.fromEntries(state.people.map(p=>[p.id,p.revision]));
  const apply=(role,level,state)=>request(role,'visibility','PUT',{level,revisions:revisions(state)});
  try{
    const initial=await expect(request('coach','visibility'));
    const custom=await expect(request('coach','visibility/'+accounts.staff.id,'PUT',
      {revision:0,level:'selected',selected:[accounts.otherStaff.id]}));
    await expect(apply('staff','team',custom),403);
    await expect(apply('coach','team',initial),409);
    await expect(apply('coach','team',{people:custom.people.slice(1)}),409);
    assert.deepEqual((await expect(request('coach','visibility'))).people,custom.people);
    const shared=await expect(apply('coach','team',custom));
    assert.ok(shared.people.every(p=>p.level==='team'&&!p.selected.length));
    assert.equal((await expect(request('staff','visibility'))).visible.length,shared.people.length-1);
    const restricted=await expect(apply('admin','coaches',shared));
    assert.ok(restricted.people.every(p=>p.level==='coaches'));
    assert.deepEqual((await expect(request('staff','visibility'))).visible,[]);
    assert.equal((await expect(request('coach','visibility'))).visible.length,shared.people.length-1);
    assert.equal(db.prepare("SELECT count(*) AS n FROM management_audit WHERE action='staff_timesheet_visibility'").get().n,
      1+2*shared.people.length);
  }finally{db.close();}
});

test('staff APIs enforce role, ownership, MFA and visibility, with atomic revisions and template modes',async()=>{
  const f=fixture();
  const {db,accounts,request}=f,entryId=randomUUID(),templateId=randomUUID();
  try{
    const weekPath=`weeks/${term.id}/1`,detail=`team/${accounts.staff.id}/${weekPath}`,
      dateRange='calendar?scope=team&from=2026-03-01&to=2026-03-07';
    const restricted=[
      ['me'],['weeks/'+term.id], [weekPath],[weekPath,'PUT'],[weekPath+'/submit','POST'],[weekPath+'/unsubmit','POST'],
      ['entries','POST'],['entries/'+entryId,'PUT'],['entries/'+entryId,'DELETE'],['entries/batch','POST'],
      ['templates/'+templateId,'PUT'],['templates/'+templateId+'/apply','POST'],['visibility'],['visibility/'+accounts.staff.id,'PUT'],
      ['settings','PUT'],['terms','PUT'],['categories','PUT'],['categories/order','PUT'],['team'],[detail],[dateRange]
    ];
    for(const [path,method] of restricted)await expect(request('member',path,method),403);
    await expect(request('staff','me','GET',undefined,{ACS_MANAGER_MFA_REQUIRED:'1'}),403);
    assert.equal((await expect(request('coach','me'))).coach,true);
    await expect(request('staff','team'),403);
    await expect(request('coach','terms','PUT',{...term,revision:0}),403);
    await expect(request('coach','categories','PUT',{scope:'team'}),403);
    const created=await expect(request('admin','terms','PUT',{...term,name:'Spring',revision:0,presets:Array(5).fill('empty')}));
    assert.equal(created.active,1);
    const category=await expect(request('admin','categories','PUT',{scope:'team',code:'SHP',name:'Shepherding',
      group_name:'serving',revision:0,position:0,color:'#5678a6',min_hours:2}));
    const entry={id:entryId,date:'2026-03-01',start_minute:540,end_minute:600,category_id:category.id,status:'planned',title:'Private title',note:'Private note',person:'Example'};
    const batch=(changes,revision)=>({changes,revision,term_id:term.id,week:1});
    const saved=await expect(request('staff','entries/batch','POST',batch([{...entry,revision:0}],0)));
    assert.equal(saved.revision,1);
    assert.equal(saved.entries[0].source,'manual');
    await expect(request('coach','entries/'+entryId,'PUT',{...entry,revision:1,entry_revision:1}),404);
    await expect(request('otherStaff','entries/batch','POST',batch([{...entry,revision:0}],0)),409);
    await expect(request('staff','entries/batch','POST',batch([{...entry,revision:1,status:'done'}],0)),409);
    await expect(request('staff','entries/batch','POST',batch([{...entry,revision:0,status:'done'}],1)),409);
    await expect(request('staff','entries/batch','POST',batch([{...entry,revision:1,start_minute:546}],1)),400);
    await expect(request('otherStaff',detail),403);
    assert.equal((await expect(request('coach',detail))).entries[0].note,'Private note');
    const visible=await expect(request('coach','visibility/'+accounts.staff.id,'PUT',{revision:0,level:'selected',selected:[accounts.otherStaff.id]}));
    assert.deepEqual(visible.people.find(person=>person.id===accounts.staff.id).selected,[accounts.otherStaff.id]);
    const other=await expect(request('otherStaff',detail));
    assert.equal(other.entries[0].title,'Private title');
    for(const group of ['dlp','church','personal']){
      db.prepare('UPDATE staff_categories SET group_name=?,counts_serving=? WHERE id=?').run(group,Number(group!=='personal'),category.id);
      assert.deepEqual((await expect(request('otherStaff',dateRange))).entries,[]);
      const sharedWeek=await expect(request('otherStaff',detail));
      assert.deepEqual(sharedWeek.entries,[]);
      assert.ok(!sharedWeek.categories.some(row=>row.id===category.id));
      assert.equal((await expect(request('staff',weekPath))).entries[0].id,entryId);
    }
    db.prepare("UPDATE staff_categories SET group_name='serving',counts_serving=1 WHERE id=?").run(category.id);
    assert.equal((await expect(request('staff','visibility'))).viewers.some(person=>person.id===accounts.otherStaff.id),true);
    await expect(request('coach','visibility/'+accounts.staff.id,'PUT',{revision:0,level:'coaches',selected:[]}),409);
    await expect(request('coach','visibility/'+accounts.staff.id,'PUT',{revision:1,level:'coaches',selected:[]}));
    await expect(request('otherStaff',detail),403);
    assert.equal(db.prepare("SELECT count(*) AS n FROM management_audit WHERE action='staff_timesheet_visibility'").get().n,2);
    const calendar=await expect(request('otherStaff',dateRange));
    assert.equal(calendar.entries.length,1);
    for(const field of ['title','note','person','status','revision'])assert.equal(Object.hasOwn(calendar.entries[0],field),false);

    db.prepare("UPDATE staff_categories SET group_name='personal',counts_serving=0 WHERE id=?").run(category.id);
    const personal=await expect(request('otherStaff',dateRange));
    assert.ok(personal.people.some(person=>person.id===accounts.staff.id));
    assert.deepEqual(personal.entries,[]);
    assert.equal((await expect(request('staff',dateRange.replace('scope=team','scope=mine')))).entries[0].id,entryId);
    db.prepare("UPDATE staff_categories SET group_name='serving',counts_serving=1 WHERE id=?").run(category.id);

    const block={...entry,start_minute:1650,end_minute:1710,weekday:0,repeat_id:randomUUID(),title:'Team block',note:''};
    const body={scope:'team',name:'Regular week',revision:0,blocks:[block]};
    await expect(request('staff','templates/'+templateId,'PUT',body),403);
    const template=await expect(request('coach','templates/'+templateId,'PUT',body));
    assert.equal(template.blocks.length,1);
    await expect(request('coach','templates/'+templateId,'PUT',body),409);
    // A retained manual activity also needs consent if the proposed block overlaps it.
    const overlapId=randomUUID();
    const overlap=await expect(request('coach','templates/'+overlapId,'PUT',{...body,blocks:[{...block,start_minute:595,end_minute:615}]}));
    const targetWeek={term_id:term.id,user_id:accounts.staff.id,revision:overlap.revision,from:1,through:1,
      mode:'replace-template',weeks:[{week:1,revision:saved.revision}]};
    const clash=await expect(request('coach','templates/'+overlapId+'/apply','POST',targetWeek));
    assert.ok(clash.requested);
    assert.equal((await expect(request('staff',weekPath))).entries.length,1);
    // A shared Saturday overnight activity carries into the next staff week.
    await expect(request('coach','entries/batch','POST',{term_id:term.id,week:4,revision:0,changes:[{
      ...entry,id:randomUUID(),revision:0,date:'2026-03-28',start_minute:1675,end_minute:1690,staffIds:[accounts.otherStaff.id]
    }]}));
    const earlyId=randomUUID(),earlyBlock={...block,start_minute:240,end_minute:270};
    await expect(request('coach','templates/'+earlyId,'PUT',{...body,blocks:[earlyBlock]}));
    const earlyBody={...targetWeek,user_id:accounts.otherStaff.id,from:5,through:5,weeks:[{week:5,revision:0}]};
    const overnight=await expect(request('coach','templates/'+earlyId+'/apply','POST',earlyBody));
    assert.ok(overnight.requested);
    await expect(request('coach','templates/'+earlyId,'PUT',{...body,revision:1,blocks:[{...earlyBlock,start_minute:250}]}));
    const adjacent=await expect(request('coach','templates/'+earlyId+'/apply','POST',{...earlyBody,revision:2}));
    assert.equal(adjacent.applied[0].entries[0].start_minute,250);
    await expect(request('otherStaff','template-requests/'+overnight.requested+'/decline','POST',{}));
    const locked=await expect(request('staff',weekPath+'/submit','POST',{revision:saved.revision}));
    assert.ok(locked.submitted_at);
    await expect(request('staff','template-requests/'+clash.requested+'/accept','POST',{}),409);
    await expect(request('staff','template-requests/'+clash.requested+'/decline','POST',{}));
    await expect(request('staff',weekPath,'PUT',{revision:locked.revision,sickness:1,fatigue:0,notes:'',counted:1}),423);
    const apply=(mode,weeks,actor='staff',user_id)=>request(actor,'templates/'+templateId+'/apply','POST',{user_id,term_id:term.id,revision:template.revision,
      from:1,through:2,mode,weeks:weeks.map((revision,i)=>({revision,week:i+1}))});
    await expect(apply('empty-only',[2,0],'otherStaff',accounts.staff.id),403);
    const previewPath='team/template-preview?term='+term.id;
    await expect(request('staff',previewPath),403);
    const preview=await expect(request('coach',previewPath));
    const reviewed=preview.people.find(person=>person.id===accounts.staff.id).weeks;
    assert.equal(reviewed.length,term.weeks);
    assert.equal(reviewed[0].revision,locked.revision);
    assert.equal(reviewed[0].submitted_at,locked.submitted_at);
    assert.ok(reviewed[0].entry_count>0);
    assert.equal(reviewed[1].entry_count,0);
    await expect(request('coach','templates/'+templateId+'/apply','POST',{user_id:accounts.staff.id,
      term_id:term.id,term_revision:preview.term.revision+1,revision:template.revision,
      from:1,through:2,mode:'empty-only',weeks:reviewed.slice(0,2)}),409);
    const first=await expect(apply('empty-only',[2,0],'coach',accounts.staff.id));
    assert.equal(first.applied[0].user_id,accounts.staff.id);
    assert.deepEqual(first.skipped,[1]);
    assert.equal(first.applied[0].entries[0].source,'template');
    assert.equal(first.applied[0].entries[0].end_minute,1710);
    assert.equal(first.applied[0].entries[0].date,'2026-03-08');
    assert.match(first.applied[0].entries[0].id,/^[a-f0-9-]{36}$/);
    await expect(apply('replace-all',[2,0]),409);
    const unlocked=await expect(request('staff',weekPath+'/unsubmit','POST',{revision:locked.revision}));
    const second=await expect(apply('replace-template',[unlocked.revision,first.applied[0].revision]));
    assert.deepEqual(second.applied.map(week=>week.entries.map(entry=>entry.source).sort()),[['manual','template'],['template']]);
    const replace=()=>apply('replace-all',second.applied.map(week=>week.revision),'coach',accounts.staff.id);
    const proposal=await expect(replace());
    assert.deepEqual(proposal.applied,[]);
    assert.equal((await expect(replace())).requested,proposal.requested);
    const pending='template-requests?term='+term.id;
    assert.equal((await expect(request('staff',pending)))[0].id,proposal.requested);
    assert.deepEqual(await expect(request('otherStaff',pending)),[]);
    const decide=(actor,key,action)=>request(actor,'template-requests/'+key+'/'+action,'POST',{});
    await expect(decide('coach',proposal.requested,'accept'),404);
    await expect(decide('staff',proposal.requested,'decline'));
    await expect(decide('staff',proposal.requested,'accept'),404);
    assert.equal((await expect(request('staff',weekPath))).revision,second.applied[0].revision);
    const again=await expect(replace());
    const last=await expect(decide('staff',again.requested,'accept'));
    await expect(decide('staff',again.requested,'accept'),404);
    assert.equal(last.applied.every(week=>week.entries.length===1&&week.entries[0].source==='template'),true);
    const edited={...second.applied[0].entries.find(e=>e.source==='manual'),note:'Staff update in progress'};
    const restore=(revision,entryRevision)=>request('staff','entries/batch','POST',{term_id:term.id,week:1,revision,
      changes:[{...edited,revision:entryRevision}]});
    const collision=await expect(restore(second.applied[0].revision,edited.revision),409);
    const recovered=await expect(restore(collision.current.revision,0));
    assert.equal(recovered.entries.find(e=>e.id===edited.id).note,edited.note);
    assert.ok(recovered.entries.some(e=>e.id===last.applied[0].entries[0].id));
    const report=await expect(request('coach','team?term='+term.id));
    assert.equal(report.people.length,4);
    const csv=await request('coach','team?term='+term.id+'&export=csv');
    assert.equal(csv.headers.get('Content-Type'),'text/csv; charset=utf-8');
    assert.match(await csv.text(),/Minimums met/);
    db.prepare('DELETE FROM accounts WHERE user_id=?').run(accounts.staff.id);
    assert.equal(db.prepare('SELECT count(*) AS n FROM staff_entries WHERE user_id=?').get(accounts.staff.id).n,0);
  }finally{db.close();}
});

test('staff review exact app account matches before linking a student',async()=>{
  const {db,accounts,request}=fixture();
  try{
    db.prepare('INSERT INTO profiles(user_id,name) VALUES (?,?),(?,?)').run(accounts.member.id,'Sam Lee',accounts.coach.id,'Sam Lee');
    const lookup=(person,name,email)=>request(person,'students/account-matches','POST',{name,email});
    await expect(lookup('member','Sam Lee',''),403);
    const {accounts:matches}=await expect(lookup('staff',' SAM LEE ','MEMBER@example.test'));
    assert.deepEqual(matches.map(a=>[a.id,a.nameMatch,a.emailMatch]),[[accounts.member.id,true,true],[accounts.coach.id,true,false]]);
    assert.equal(matches[1].emailHint,'c…@example.test');
    assert.equal((await expect(lookup('staff','Sam',''))).accounts.length,0);
    assert.equal((await expect(lookup('staff','Different','member@example.test'))).accounts[0].nameMatch,false);
    const draft={name:'Student',revision:0,account_id:accounts.member.id};
    const saved=await expect(request('staff','students','POST',draft),201);
    await expect(request('staff','students','POST',{...draft,name:'Alternate',reviewed:[{id:saved.id,revision:saved.revision}]}),409);
    const separate=await expect(request('staff','students','POST',{name:'Different',revision:0}),201);
    await expect(request('staff','students/'+separate.id,'PUT',{...draft,revision:separate.revision}),409);
  }finally{db.close();}
});

test('independent activity statuses advance the week revision and respect activity revisions and locks',async()=>{
  const {db,request}=fixture();
  try{
    await expect(request('admin','setup','POST',{name:'Spring',presets:Array(5).fill('empty'),start_date:term.start_date,weeks:5}));
    const me=await expect(request('staff','me'));
    const ids=[randomUUID(),randomUUID()];
    const changes=ids.map(id=>({id,revision:0,date:term.start_date,start_minute:540,end_minute:570,category_id:me.categories[0].id,status:'planned'}));
    await expect(request('staff','entries/batch','POST',{term_id:me.term.id,week:1,revision:0,changes}));
    const mark=(user,id,status,revision)=>request(user,'entries/'+id+'/status','PUT',{status,revision});
    await Promise.all(ids.map((id,i)=>expect(mark('staff',id,i?'absent':'done',1))));
    await expect(mark('otherStaff',ids[0],'absent',2),404);
    await expect(mark('member',ids[0],'absent',2),403);
    await expect(mark('staff',ids[0],'tardy',1),409);
    await expect(mark('staff',ids[0],'tardy',2));
    await expect(mark('staff',ids[0],'planned',3));
    const week=await expect(request('staff','weeks/'+me.term.id+'/1'));
    assert.equal(week.revision,5);
    assert.deepEqual(ids.map(id=>week.entries.find(entry=>entry.id===id).status),['planned','absent']);
    db.prepare('UPDATE staff_weeks SET submitted_at=1').run();
    await expect(mark('staff',ids[1],'tardy',2),423);
  }finally{db.close();}
});

test('student creation requires review of every matching record at its current revision',async()=>{
  const {db,request}=fixture();
  try{
    const add=body=>request('staff','students','POST',{revision:0,...body});
    const first=await expect(add({name:'Jordan Lee',email:'first@example.test'}),201);
    const second=await expect(add({name:'Another student',email:'other@example.test'}),201);
    const draft={name:' jordan lee ',email:'OTHER@example.test'};
    const matches=(await expect(add(draft),409)).current.matches;
    assert.deepEqual(matches.map(row=>row.id).sort(),[first.id,second.id].sort());
    const reviewed=matches.map(({id,revision})=>({id,revision}));
    await expect(add({...draft,reviewed:reviewed.slice(1)}),409);
    await expect(request('staff','students/'+first.id,'PUT',{revision:first.revision,name:first.name,email:first.email,phone:'555-0100'}));
    const updated=await expect(add({...draft,reviewed}),409);
    assert.equal(db.prepare('SELECT count(*) AS n FROM staff_students').get().n,2);
    await expect(add({...draft,reviewed:updated.current.matches.map(({id,revision})=>({id,revision}))}),201);
    const restricted=await expect(request('otherStaff','students','POST',{...draft,revision:0}),409);
    assert.ok(restricted.current.matches.every(row=>!row.canEdit));
  }finally{db.close();}
});

test('directory group counts include matching students on later pages',async()=>{
  const {db,request}=fixture();
  try{
    const insert=db.prepare('INSERT INTO staff_students(id,name,created_at,revision) VALUES(?,?,0,1)');
    for(let i=0;i<52;i++)insert.run(randomUUID(),'Student '+i);
    insert.run(randomUUID(),'Different name');
    for(const group of ['assigned','campus','stage']){
      const path='students?assigned=all&q=Student&due=1&group='+group;
      const first=await expect(request('staff',path));
      const second=await expect(request('staff',path+'&page=2'));
      assert.equal(first.students.length,50);
      assert.equal(second.students.length,2);
      assert.equal(second.total,52);
      assert.equal(first.totalPages,2);
      assert.equal(second.page,2);
      assert.equal((await expect(request('staff',path+'&page=3'))).page,2);
      assert.equal(second.hasMore,false);
      assert.equal(new Set([...first.students,...second.students].map(row=>row.id)).size,52);
      assert.ok([...first.students,...second.students].every(row=>row.group_count===52));
    }
  }finally{db.close();}
});

test('student access, case search, appointment links, notes and account deletion preserve staff privacy',async()=>{
  const {db,accounts,request}=fixture();
  try{
    for(const [path,method] of [['students','GET'],['students','POST'],['students?names=1','GET'],['options','GET'],['options','PUT'],
      ['students/'+accounts.staff.id,'GET'],['students/'+accounts.staff.id,'PUT'],['students/'+accounts.staff.id+'/notes','POST'],
      ['students/'+accounts.staff.id+'/notes/'+accounts.coach.id,'PUT']])await expect(request('member',path,method),403);
    const list=await expect(request('staff','options'));
    assert.deepEqual(list.options.map(option=>option.label),['GT','GSU','Emory','Not in school','Other school']);
    assert.equal(list.options.some(option=>option.kind==='stage'),false);
    await expect(request('staff','options','PUT',{kind:'stage',label:'Fixture stage',position:0,revision:0}),403);
    const stage=await expect(request('coach','options','PUT',{kind:'stage',label:'Fixture stage',position:0,revision:0}));
    const saved=await expect(request('staff','students','POST',{
      name:'Casey Example',revision:0,campus:list.options[0].id,stage:stage.id,class_year:'2028',account_id:accounts.member.id,email:'casey@example.test'
    }),201);
    // Airtable imports have deterministic version 5 UUIDs.
    const importedId='63ffd211-776c-58ee-8348-31af1ec49e76';
    db.prepare('UPDATE staff_students SET id=? WHERE id=?').run(importedId,saved.id);
    saved.id=importedId;
    assert.equal(saved.assigned_staff_id,accounts.staff.id);
    assert.equal((await expect(request('otherStaff','students'))).students.length,0);
    assert.equal((await expect(request('otherStaff','students?assigned=all&q=CASEY'))).students[0].id,saved.id);
    assert.deepEqual(Object.keys((await expect(request('otherStaff','students?names=1'))).students[0]),['id','name']);
    await expect(request('otherStaff','students/'+saved.id,'PUT',{...saved,name:'Unauthorized'}),403);
    const {assigned_staff_id,...editable}=saved;
    await expect(request('staff','students/'+saved.id,'PUT',{...editable,revision:0}),409);
    await expect(request('staff','students/'+saved.id,'PUT',{...editable,archived:true}),403);
    const note=await expect(request('staff',`students/${saved.id}/notes`,'POST',{body:'Confidential fixture note',revision:0}),201);
    await expect(request('coach',`students/${saved.id}/notes/${note.id}`,'PUT',{body:'No',revision:1}),403);
    const edited=await expect(request('staff',`students/${saved.id}/notes/${note.id}`,'PUT',{body:'Updated note',revision:1}));
    const notePath=`students/${saved.id}/notes/${note.id}`;
    await expect(request('staff',notePath,'DELETE',{revision:1}),409);
    await expect(request('coach',notePath,'DELETE',{revision:2}),403);
    const extra=await expect(request('staff',`students/${saved.id}/notes`,'POST',{body:'Disposable note',revision:0}),201);
    const extraPath=`students/${saved.id}/notes/${extra.id}`;
    await expect(request('staff',extraPath,'DELETE',{revision:1}));
    await expect(request('staff',extraPath,'DELETE',{revision:1}),404);
    const imported=randomUUID();
    db.prepare('INSERT INTO staff_student_notes(id,student_id,body,created_at,revision) VALUES(?,?,?,0,1)').run(imported,saved.id,'Imported fixture');
    await expect(request('staff',`students/${saved.id}/notes/${imported}`,'DELETE',{revision:1}),403);
    await expect(request('admin',`students/${saved.id}/notes/${imported}`,'DELETE',{revision:1}));
    assert.equal(edited.revision,2);
    assert.equal((await expect(request('otherStaff','students/'+saved.id))).notes[0].body,'Updated note');

    const event=randomUUID();
    db.prepare("INSERT INTO hub_events(id,title,starts,location,details,published) VALUES(?,?,?,'','',1)").run(event,'Linked event',Date.now());
    db.prepare("INSERT INTO hub_event_attendance(event_id,attendee_id,status,revision,updated_at,updated_by) VALUES(?,?,'present',1,?,?)")
      .run(event,accounts.member.id,Date.now(),accounts.admin.id);
    assert.equal((await expect(request('staff','students/'+saved.id))).events[0].id,event);

    await expect(request('admin','terms','PUT',{...term,name:'Spring',revision:0}));
    const category=await expect(request('admin','categories','PUT',{scope:'team',code:'SHP',name:'Shepherding',is_appointment:true,
      group_name:'serving',revision:0,position:0,color:'#5678a6',min_hours:2}));
    const entry={id:randomUUID(),date:'2026-03-01',start_minute:540,end_minute:600,category_id:category.id,status:'done',
      title:'Private appointment',note:'Private appointment note',studentIds:[saved.id],revision:0};
    const batch=(entry,revision)=>({changes:[entry],revision,term_id:term.id,week:1});
    await expect(request('staff','entries/batch','POST',batch({...entry,studentIds:[randomUUID()]},0)),409);
    const week=await expect(request('staff','entries/batch','POST',batch(entry,0)));
    assert.deepEqual(week.entries[0].students,[{id:saved.id,name:saved.name,attendance:null,rescheduled_at:null}]);
    const detail=await expect(request('otherStaff','students/'+saved.id));
    assert.equal(detail.appointments[0].title,null);
    assert.equal(detail.appointments[0].status,null);
    assert.equal((await expect(request('staff','students/'+saved.id))).appointments[0].title,'Private appointment');
    assert.equal(Object.hasOwn(detail.appointments[0],'note'),false);
    const busy=await expect(request('otherStaff','calendar?scope=team&from=2026-03-01&to=2026-03-01'));
    assert.deepEqual(busy.entries[0].students,[{id:saved.id,name:saved.name}]);
    db.prepare('INSERT INTO staff_intern_grants VALUES (?,?)').run(accounts.member.id,Date.now());
    db.prepare('UPDATE staff_students SET archived_at=1 WHERE id=?').run(saved.id);
    const calendar='calendar?scope=team&from=2026-03-01&to=2026-03-01';
    assert.deepEqual((await expect(request('member',calendar))).entries[0].students,[]);
    assert.deepEqual((await expect(request('otherStaff',calendar))).entries[0].students,[{id:saved.id,name:saved.name}]);
    db.prepare('UPDATE staff_students SET archived_at=NULL WHERE id=?').run(saved.id);
    assert.equal(Object.hasOwn(busy.entries[0],'title'),false);
    assert.equal(Object.hasOwn(busy.entries[0],'status'),false);
    const team=await expect(request('coach','team?term='+term.id));
    assert.equal(team.people.find(person=>person.id===accounts.staff.id).people,1);
    await expect(request('staff','entries/batch','POST',batch({...entry,revision:1,studentIds:[]},0)),409);
    assert.equal((await expect(request('staff','students/'+saved.id))).appointments.length,1);
    const detached=await expect(request('staff','entries/batch','POST',batch({...entry,revision:1,studentIds:[]},1)));
    assert.deepEqual(detached.entries[0].students,[]);
    assert.equal((await expect(request('staff','students/'+saved.id))).appointments.length,0);
    const archivePath='students/'+saved.id+'/archive';
    await expect(request('otherStaff',archivePath,'POST',{revision:saved.revision,archived:true}),403);
    await expect(request('staff',archivePath,'POST',{revision:0,archived:true}),409);
    const archived=await expect(request('staff',archivePath,'POST',{revision:saved.revision,archived:true}));
    await expect(request('staff',archivePath,'POST',{revision:archived.revision,archived:false}),403);
    assert.ok(archived.archived_at);
    await expect(request('staff','entries/batch','POST',batch({...entry,revision:2},2)),409);
    db.prepare('DELETE FROM accounts WHERE user_id=?').run(accounts.staff.id);
    const retained=await expect(request('coach','students/'+saved.id));
    assert.equal(retained.student.assigned_staff_id,null);
    assert.equal(retained.notes[0].author,'Former staff');
  }finally{db.close();}
});

test('student profile pictures follow staff access and the student record revision',async()=>{
  const {db,request,accounts}=fixture();
  try{
    const image=readFileSync('public/assets/acs-icon.png');
    const photo='data:image/png;base64,'+image.toString('base64');
    const student=await expect(request('staff','students','POST',{name:'Student with picture',revision:0,photo}),201);
    const path='students/'+student.id;
    assert.equal(student.has_photo,1);
    assert.equal(Object.hasOwn(student,'photo_base64'),false);
    const picture=await request('otherStaff',path+'/photo');
    assert.equal(picture.headers.get('Content-Type'),'image/png');
    assert.deepEqual(Buffer.from(await picture.arrayBuffer()),image);
    await expect(request('member',path+'/photo'),403);
    await expect(request('otherStaff',path,'PUT',{...student,photo:null}),403);
    await expect(request('staff',path+'/account-photo'),404);
    const member=accounts.member.id;
    db.prepare('INSERT INTO profiles(user_id,name) VALUES (?,?)').run(member,'Account owner');
    const frame={x:25,y:50,zoom:125};
    db.prepare('INSERT INTO profile_avatars(user_id,photo,mime,frame) VALUES (?,?,?,?)')
      .run(member,image.toString('base64'),'image/png',JSON.stringify(frame));
    const edit={name:'Edited student',revision:student.revision,account_id:member,frame};
    await expect(request('staff',path,'PUT',{...edit,frame:{...frame,zoom:350}}),400);
    await expect(request('staff',path,'PUT',{...edit,photo:'data:image/png;base64,aGVsbG8='}),400);
    const updated=await expect(request('staff',path,'PUT',edit));
    assert.equal(updated.has_photo,1);
    assert.deepEqual(JSON.parse(updated.photo_frame),frame);
    const detail=await expect(request('staff',path));
    assert.deepEqual(JSON.parse(detail.accountPhoto.frame),frame);
    assert.deepEqual(Buffer.from(await (await request('staff',path+'/account-photo')).arrayBuffer()),image);
    await expect(request('otherStaff',path+'/account-photo'),403);
    await expect(request('member',path+'/account-photo'),403);
    await expect(request('staff',path,'PUT',{...edit,photo:null}),409);
    const removed=await expect(request('staff',path,'PUT',{...edit,revision:updated.revision,photo:null}));
    assert.equal(removed.has_photo,0);
    assert.equal(removed.photo_frame,null);
    await expect(request('staff',path+'/photo'),404);
  }finally{db.close();}
});

test('group appointment outcomes and reschedule times belong to individual students',async()=>{
  const {db,request}=fixture();
  try{
    await expect(request('admin','terms','PUT',{...term,name:'Spring',revision:0}));
    const category=await expect(request('admin','categories','PUT',{scope:'team',code:'APT',name:'Appointments',is_appointment:true,
      group_name:'serving',revision:0,position:0,color:'#5678a6',min_hours:0}));
    const studentIds=[];
    for(const name of ['Ana','Bea','Cam']){
      studentIds.push((await expect(request('staff','students','POST',{name,revision:0}),201)).id);
    }
    const [ana,bea,cam]=studentIds;
    const entry={id:randomUUID(),date:term.start_date,start_minute:540,end_minute:600,category_id:category.id,status:'planned',studentIds};
    const save=(revision,fields)=>request('staff','entries/batch','POST',{term_id:term.id,week:1,revision,changes:[{...entry,revision,...fields}]});
    const outcomes={[ana]:{attendance:'present'},[bea]:{attendance:'canceled'},[cam]:{attendance:'rescheduled'}};
    for(const time of [null,'2026-03-10','2026-02-30T10:00','2026-03-10T25:00']){
      await expect(save(0,{studentOutcomes:{...outcomes,[cam]:{attendance:'rescheduled',rescheduled_at:time}}}),400);
    }
    outcomes[cam].rescheduled_at='2026-03-10T10:30';
    await expect(save(0,{studentOutcomes:outcomes}));
    const week=await expect(save(1,{title:'Edited using the previous client'}));
    assert.equal(week.entries.length,1);
    const [saved]=week.entries;
    assert.deepEqual([saved.status,saved.date,saved.start_minute,saved.end_minute],['planned',term.start_date,540,600]);
    assert.deepEqual(peopleStats([saved],Date.parse('2026-03-11')).map(s=>s.id),[ana]);
    for(const id of studentIds){
      const [appointment]=(await expect(request('staff','students/'+id))).appointments;
      assert.equal(appointment.status,outcomes[id].attendance);
      assert.equal(appointment.rescheduled_at,outcomes[id].rescheduled_at??null);
    }
    const [privateEntry]=(await expect(request('otherStaff','students/'+cam))).appointments;
    assert.equal(privateEntry.rescheduled_at,null);
    await expect(save(2,{studentOutcomes:{[cam]:{attendance:'present'}}}));
    const [updated]=(await expect(request('staff','students/'+cam))).appointments;
    assert.equal(updated.rescheduled_at,null);
    assert.equal(updated.status,'present');
  }finally{db.close();}
});

test('appointment invitations survive edits, accept only once and expose only recipient details',async()=>{
  const {db,accounts,request}=fixture();
  try{
    await expect(request('admin','terms','PUT',{...term,name:'Spring',revision:0}));
    const cat=await expect(request('admin','categories','PUT',{scope:'team',code:'APT',name:'Appointments',is_appointment:true,
      group_name:'serving',revision:0,position:0,color:'#5678a6',min_hours:0}));
    const student=await expect(request('staff','students','POST',{name:'Invited',revision:0,email:'member@example.test'}),201);
    const other=await expect(request('staff','students','POST',{name:'Other student',account_id:accounts.coach.id,revision:0}),201);
    const entry={id:randomUUID(),date:term.start_date,start_minute:540,end_minute:600,category_id:cat.id,status:'planned',note:'Private note',title:'Private title',studentIds:[student.id,other.id]};
    const save=(revision,patch)=>expect(request('staff','entries/batch','POST',{term_id:term.id,week:1,revision,changes:[{...entry,revision,...patch}]}));
    await save(0,{});
    const share=(who,id)=>request(who,'students/'+id+'/appointment-invite/'+entry.id,'POST',{});
    const list=who=>request(who,'../appointments');
    const accept=(who,token)=>request(who,'../appointments/accept','POST',{token});
    await expect(share('otherStaff',student.id),404);
    await expect(list(null),401);
    const first=(await expect(share('staff',student.id))).path.split('/')[1];
    const token=(await expect(share('staff',student.id))).path.split('/')[1];
    await expect(accept('member',first),403);
    await expect(accept('otherStaff',token),403);
    db.prepare('UPDATE staff_appointment_invites SET expires=0').run();
    await expect(accept('member',token),403);
    const fresh=(await expect(share('staff',student.id))).path.split('/')[1];
    await expect(accept(null,fresh),401);
    await expect(accept('member',fresh));
    await expect(accept('member',fresh));
    await expect(accept('coach',fresh),403);
    assert.equal((await expect(share('staff',other.id))).path,'#appointments');
    await save(1,{studentOutcomes:{[student.id]:{attendance:'rescheduled',rescheduled_at:'2026-03-09T13:30'}}});
    assert.deepEqual((await expect(list('member'))).appointments,[{date:term.start_date,start_minute:540,end_minute:600,
      attendance:'rescheduled',rescheduled_at:'2026-03-09T13:30',staff_name:'ACS staff'}]);
    assert.equal((await expect(list('coach'))).appointments[0].attendance,null);
    assert.equal((await expect(list('otherStaff'))).appointments.length,0);
    await save(2,{studentIds:[other.id]});
    assert.equal((await expect(list('member'))).appointments.length,0);
    await save(3,{});
    await expect(accept('member',fresh),403);
  }finally{db.close();}
});

test('Today and event logging reuse published occurrences and revision-checked staff entries',async()=>{
  const {db,accounts,request}=fixture();
  const now=Date.now();
  const {staffDay,weekday,addDays,eventSlot,weekOfDate}=await import('../public/staff-calc.js');
  const date=staffDay(now).date;
  const active={...term,start_date:addDays(date,-weekday(date)-14),weeks:10};
  try{
    await expect(request('member','today'),403);
    await expect(request('member','calendar/event/'+randomUUID(),'POST'),403);
    await expect(request('staff','today?days=0'),400);
    const created=await expect(request('admin','terms','PUT',{...active,name:'Current fixture',revision:0}));
    assert.equal(created.active,1);
    const category=await expect(request('admin','categories','PUT',{scope:'team',code:'EVT',name:'Events',group_name:'serving',
      revision:0,position:0,color:'#5678a6',min_hours:0,is_appointment:true}));
    const create=db.prepare('INSERT INTO hub_events(id,title,starts,ends,location,details,published,archived_at) VALUES(?,?,?,?,?,\'\',?,?)');
    const events=Array.from({length:8},(_,i)=>({id:randomUUID(),starts:now+(i+1)*15*60000,ends:now+(i+5)*15*60000}));
    for(const [i,event] of events.entries())create.run(event.id,'Fixture event '+i,event.starts,event.ends,'Campus',i>1?1:0,i===1?now:null);
    const slot=eventSlot(events[2]),n=weekOfDate(active,slot.date);
    assert.equal(slot.start_minute%5,0);
    assert.equal(slot.end_minute%5,0);
    const body={term_id:active.id,week:n,revision:0,category_id:category.id};
    await expect(request('staff','calendar/event/'+events[0].id,'POST',body),404);
    await expect(request('staff','calendar/event/'+events[1].id,'POST',body),404);
    const record=await expect(request('staff','calendar/event/'+events[2].id,'POST',body),201);
    const sheet=await expect(request('staff',`weeks/${active.id}/${n}`));
    assert.deepEqual(record.row,sheet);
    assert.equal(sheet.entries[0].id,record.id);
    assert.equal(sheet.entries[0].event_id,events[2].id);
    assert.equal(sheet.entries[0].title,'Fixture event 2');
    await expect(request('staff','calendar/event/'+events[2].id,'POST',{...body,revision:sheet.revision}),409);
    await expect(request('staff','calendar/event/'+events[3].id,'POST',{...body,term_id:randomUUID()}),409);
    const updated=await expect(request('staff','entries/batch','POST',{term_id:active.id,week:n,revision:sheet.revision,
      changes:[{...sheet.entries[0],status:'done'}]}));
    assert.equal(updated.entries[0].event_id,events[2].id);
    assert.deepEqual(await expect(request('staff','calendar/event-links')),[{event_id:events[2].id,id:record.id,term_id:active.id,week:n}]);
    assert.deepEqual(await expect(request('otherStaff','calendar/event-links')),[]);
    const removed=await expect(request('staff','entries/'+record.id,'DELETE',{revision:updated.revision,entry_revision:updated.entries[0].revision}));
    assert.deepEqual(await expect(request('staff','calendar/event-links')),[]);
    const readded=await expect(request('staff','calendar/event/'+events[2].id,'POST',{...body,revision:removed.revision}),201);
    assert.equal(db.prepare('SELECT count(*) AS n FROM hub_event_attendance').get().n,0);

    const student=await expect(request('staff','students','POST',{name:'Assigned student',revision:0}),201);
    const week=weekOfDate(active,date);
    const prior=await expect(request('staff',`weeks/${active.id}/${week}`));
    const todayEntry={id:randomUUID(),revision:0,date,start_minute:240,end_minute:245,category_id:category.id,title:'Today’s meeting',
      status:'planned',studentIds:[student.id]};
    await expect(request('staff','entries/batch','POST',{term_id:active.id,week,revision:prior.revision,changes:[todayEntry]}));
    const overdue={...todayEntry,id:randomUUID(),date:addDays(active.start_date,0),studentIds:[]};
    await expect(request('staff','entries/batch','POST',{term_id:active.id,week:1,revision:0,changes:[overdue]}));
    const today=await expect(request('staff','today?days=14'));
    assert.equal(today.entries.some(item=>item.id===todayEntry.id),true);
    assert.deepEqual(today.overdue,[1]);
    assert.equal(today.events.length,5);
    assert.equal(today.events.some(event=>event.id===events[0].id||event.id===events[1].id),false);
    assert.equal(today.students.some(person=>person.id===student.id),false);
    assert.equal((await expect(request('otherStaff','today'))).entries.length,0);
    const reviseMeeting=async fields=>{
      const row=await expect(request('staff',`weeks/${active.id}/${week}`));
      const entry=row.entries.find(item=>item.id===todayEntry.id);
      await expect(request('staff','entries/batch','POST',{term_id:active.id,week,revision:row.revision,changes:[{...entry,...fields}]}));
      const due=(await expect(request('staff','today?days=14'))).students;
      const directory=await expect(request('staff','students?assigned=mine&due=1&days=14'));
      assert.deepEqual(directory.students.map(row=>row.id),due.map(row=>row.id));
      return due.some(person=>person.id===student.id);
    };
    assert.equal(await reviseMeeting({status:'absent'}),true);
    assert.equal(await reviseMeeting({status:'done',start_minute:1675,end_minute:1680}),false);
    assert.equal(await reviseMeeting({remove:true}),true);
    const old=Date.now()-40*86400000;
    db.prepare('UPDATE hub_events SET published=0,archived_at=?,trashed_at=? WHERE id=?').run(old,old,events[2].id);
    db.prepare('DELETE FROM hub_events WHERE id=?').run(events[2].id);
    assert.equal(db.prepare('SELECT event_id FROM staff_entries WHERE id=?').get(readded.id).event_id,null);
  }finally{db.close();}
});

test('Atlanta staff day rolls over at 4 AM through both DST transitions',()=>{
  for(const [before,after,date,previous] of [
    ['2026-03-08T07:59Z','2026-03-08T08:00Z','2026-03-08','2026-03-07'],
    ['2026-11-01T08:59Z','2026-11-01T09:00Z','2026-11-01','2026-10-31']
  ]){
    assert.deepEqual(staffDay(Date.parse(before)),{date:previous,minute:1679});
    assert.deepEqual(staffDay(Date.parse(after)),{date,minute:240});
  }
});

test('offline notes and five-minute activities replay together under a week revision',async()=>{
  const {db,request}=fixture();
  try{
    await expect(request('admin','setup','POST',{name:'Spring',presets:Array(5).fill('empty'),start_date:'2026-03-01',weeks:5}));
    const {term,categories}=await expect(request('staff','me'));
    const body={term_id:term.id,week:1,revision:0,notes:'After midnight',changes:[
      {id:randomUUID(),revision:0,category_id:categories[0].id,date:'2026-03-02',start_minute:1450,end_minute:1455,status:'planned'}
    ]};
    const saved=await expect(request('staff','entries/batch','POST',body));
    assert.equal(saved.notes,body.notes);
    assert.equal(saved.entries[0].start_minute,1450);
    await expect(request('staff','entries/batch','POST',{...body,changes:[],notes:'stale'}),409);
    const cleared=await expect(request('staff','entries/batch','POST',{...body,revision:saved.revision,changes:[],notes:''}));
    assert.equal(cleared.notes,'');
    assert.equal(cleared.entries.length,1);
  }finally{db.close();}
});

test('reviewed category splits and merges protect scope, locks and the audited transaction',async()=>{
  const {db,request,accounts}=fixture();
  try{
    await expect(request('admin','setup','POST',{name:'Spring',presets:Array(5).fill('empty'),start_date:'2026-03-01',weeks:5}));
    const {term}=await expect(request('staff','me'));
    const source=await expect(request('admin','categories','PUT',{scope:'team',code:'FIX',name:'Fixture',
      group_name:'serving',revision:0,position:0,color:'#5678a6',min_hours:2}));
    const draft={...source,id:undefined,revision:0,scope:'mine'};
    for(const group_name of ['church','serving','dlp']){
      await expect(request('staff','categories','PUT',{...draft,group_name}),403);
      await expect(request('coach','categories','PUT',{...draft,group_name}),403);
    }
    const personal=await expect(request('staff','categories','PUT',{...draft,group_name:'personal'}));
    await expect(request('staff','categories','PUT',{...personal,scope:'mine',group_name:'serving'}),403);
    // Simulate an owned category created before the restriction.
    db.prepare("UPDATE staff_categories SET group_name='church' WHERE id=?").run(personal.id);
    await expect(request('staff','categories','PUT',{...personal,scope:'mine',group_name:'church',name:'Updated'}));
    await expect(request('staff','categories/change','POST',{source:personal.id,mode:'split',titlesOnly:true}),403);
    const input={source:source.id,mode:'split',name:'Visits',code:'VST',min:2,keepCode:'REM',keepName:'Remainder',keepMin:0,titles:['Visit']};
    const path='categories/change';
    await expect(request('staff',path,'POST',input),403);
    await expect(request('otherStaff',path,'POST',{...input,source:personal.id}),403);
    const preview=await expect(request('admin',path,'POST',input));
    const body={term_id:term.id,week:1,revision:0,changes:[
      {id:randomUUID(),revision:0,category_id:source.id,title:'Visit',date:'2026-03-02',start_minute:500,end_minute:515,status:'planned'}
    ]};
    const saved=await expect(request('staff','entries/batch','POST',body));
    const locked=await expect(request('staff','weeks/'+term.id+'/1/submit','POST',{revision:saved.revision}));
    await expect(request('admin',path,'POST',{...input,token:preview.token}),409);
    const block={...body.changes[0],weekday:1,repeat_id:randomUUID()};
    await expect(request('otherStaff','templates/'+randomUUID(),'PUT',{name:'Visits',scope:'mine',revision:0,blocks:[block]}));
    const review=await expect(request('admin',path,'POST',input));
    assert.deepEqual(review.counts,{weeks:1,submitted:1,entries:1,templates:1});
    await expect(request('admin',path,'POST',{...input,token:review.token}));
    const visit=db.prepare("SELECT id FROM staff_categories WHERE code='VST'").get().id;
    const merge={source:visit,target:source.id,mode:'merge',name:'Combined',min:2};
    const final=await expect(request('admin',path,'POST',merge));
    assert.deepEqual(final.counts,review.counts);
    await expect(request('admin',path,'POST',{...merge,token:final.token}));
    assert.equal(db.prepare('SELECT category_id FROM staff_entries').get().category_id,source.id);
    assert.equal(db.prepare('SELECT submitted_at FROM staff_weeks').get().submitted_at,locked.submitted_at);
    assert.ok(db.prepare('SELECT archived_at FROM staff_categories WHERE id=?').get(visit).archived_at);
    assert.deepEqual(db.prepare("SELECT actor_id, detail FROM management_audit WHERE action='staff_category_merge'").all()
      .map(row=>[row.actor_id,JSON.parse(row.detail)]),[[accounts.admin.id,{destination:source.id,...final.counts}]]);
  }finally{db.close();}
});

test('staff day migration preserves linked entries, indexes and locked or boundary exceptions',()=>{
  const {db,accounts}=fixture({beforeDayMigration:true});
  try{
    db.exec("INSERT INTO staff_terms VALUES('t','Spring','2026-03-01',5,1,1439,1,1,1,'owner')");
    const week=db.prepare("INSERT INTO staff_weeks(user_id,term_id,week,revision,submitted_at) VALUES(?,'t',?,1,?)");
    week.run(accounts.staff.id,1,null);
    week.run(accounts.staff.id,2,1000);
    const entry=db.prepare(`INSERT INTO staff_entries(id,user_id,term_id,week,date,start_minute,end_minute,category_id,
      title,note,status,source,revision,updated_at) VALUES(?,?,'t',?,?,45,135,'cat','Visit','','planned','manual',3,100)`);
    for(const [id,w,date] of [['shift',1,'2026-03-02'],['boundary',1,'2026-03-01'],['locked',2,'2026-03-09']])
      entry.run(id,accounts.staff.id,w,date);
    db.exec("INSERT INTO staff_students(id,name,created_at,revision) VALUES('student','Fixture',1,1)");
    db.exec("INSERT INTO staff_entry_students VALUES('shift','student')");
    db.exec(readFileSync('drizzle/0128_staff_day.sql','utf8'));
    const rows=db.prepare('SELECT id,date,start_minute,end_minute,revision FROM staff_entries ORDER BY id').all();
    assert.deepEqual(rows.map(Object.values),[
      ['boundary','2026-03-01',45,135,3],['locked','2026-03-09',45,135,3],['shift','2026-03-01',1485,1575,3]]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM staff_entry_students').get().n,1);
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name IN ('staff_entries_by_week','staff_entries_by_date','staff_one_entry_per_event','staff_entries_by_student')").get().n,4);
    assert.throws(()=>entry.run('new',accounts.staff.id,1,'2026-03-02'));
  }finally{db.close();}
});

test('shared appointments appear on both schedules and staff can mark each student independently',async()=>{
  const {db,accounts,request}=fixture();
  try{
    await expect(request('admin','terms','PUT',{...term,name:'Spring',revision:0}));
    const category=await expect(request('admin','categories','PUT',{scope:'team',code:'APT',name:'Appointments',is_appointment:true,
      group_name:'serving',revision:0,position:0,color:'#5678a6',min_hours:0}));
    const students=[];
    for(const name of ['Avery','Blair'])students.push((await expect(request('staff','students','POST',{name,revision:0}),201)).id);
    const entry={id:randomUUID(),date:term.start_date,start_minute:540,end_minute:600,category_id:category.id,
      status:'planned',title:'Joint visit',note:'Organizer note',studentIds:students,staffIds:[accounts.otherStaff.id],revision:0};
    const sheet='weeks/'+term.id+'/1';
    const save=(who,revision,change)=>request(who,'entries/batch','POST',{term_id:term.id,week:1,revision,changes:[change]});
    await expect(save('staff',0,{...entry,staffIds:[accounts.member.id]}),409);
    await expect(save('staff',0,entry));
    assert.deepEqual(db.prepare("SELECT user_id FROM notification_inbox WHERE title='Shared schedule updated'").all().map(r=>r.user_id),[accounts.otherStaff.id]);
    const shared=await expect(request('otherStaff',sheet));
    assert.equal(shared.entries.length,1);
    assert.equal(shared.entries[0].shared,true);
    assert.equal(shared.entries[0].note,'');
    assert.equal(shared.entries[0].id,entry.id);
    assert.equal((await expect(request('otherStaff','students/'+students[0]))).appointments[0].visible,1);
    const mark=(who,id,revision,attendance,fields={})=>request(who,'entries/'+entry.id+'/students/'+id,'PUT',{revision,attendance,...fields});
    await expect(mark('coach',students[0],1,'present'),409);
    await expect(mark('otherStaff',students[0],1,'present'));
    await expect(mark('staff',students[1],1,'canceled'),409);
    await expect(mark('staff',students[1],2,'canceled'));
    await expect(mark('otherStaff',students[1],3,'rescheduled'),400);
    await expect(mark('otherStaff',students[1],3,'rescheduled',{rescheduled_at:'2026-03-03T14:30'}));
    for(const who of ['staff','otherStaff']){
      const [activity]=(await expect(request(who,sheet))).entries;
      assert.equal(activity.date,term.start_date);
      assert.deepEqual(activity.students.map(s=>s.attendance).sort(),['present','rescheduled']);
      assert.equal(peopleStats([activity],Date.parse('2026-03-11')).length,1);
    }
    // Each person on a shared activity marks their own status.
    const own=(who,status,revision)=>request(who,'entries/'+entry.id+'/status','PUT',{status,revision});
    const first=async who=>(await expect(request(who,sheet))).entries[0];
    await expect(own('otherStaff','absent',3),409);
    assert.equal((await expect(own('otherStaff','absent',4))).revision,5);
    assert.deepEqual([(await first('otherStaff')).status,(await first('otherStaff')).revision],['absent',5]);
    assert.deepEqual([(await first('staff')).status,(await first('staff')).revision],['planned',4]);
    await expect(own('staff','done',4));
    assert.deepEqual([(await first('otherStaff')).status,(await first('otherStaff')).revision],['absent',6]);
    await expect(mark('otherStaff',students[0],5,'present'),409);
    await expect(mark('otherStaff',students[0],6,'present'));
    assert.deepEqual([(await first('staff')).status,(await first('staff')).revision],['done',6]);
    await expect(own('member','done',0),403);
    const week=await expect(request('otherStaff',sheet));
    await expect(request('otherStaff',sheet+'/submit','POST',{revision:week.revision}));
    await expect(own('otherStaff','planned',7),423);
    await expect(mark('staff',students[0],6,'canceled'),423);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM staff_entries').get().n,1);
    db.prepare('DELETE FROM accounts WHERE user_id=?').run(accounts.otherStaff.id);
    assert.equal(db.prepare('SELECT additional_staff FROM staff_entries').get().additional_staff,'[]');
  }finally{db.close();}
});

test('staff request and hand off student primary seats with shared directory membership',async()=>{
  const {db,request,accounts}=fixture();
  try{
    db.prepare("INSERT INTO notification_delivery(user_id,category,inbox,push) VALUES(?,'team_student_contacts',0,1)").run(accounts.otherStaff.id);
    const saved=await expect(request('coach','students','POST',{name:'Shared fixture',revision:0,
      assigned_staff_id:accounts.staff.id,team_members:[accounts.otherStaff.id]}),201);
    const path='students/'+saved.id,seat=(who,action,revision,target)=>request(who,path+'/seat','POST',{action,revision,target});
    assert.deepEqual((await expect(request('otherStaff','students'))).students.map(row=>row.id),[saved.id]);
    assert.equal((await expect(request('otherStaff','students?assigned=mine&primary=1'))).total,0);
    assert.equal((await expect(request('staff','students?assigned=mine&primary=1'))).total,1);
    assert.equal((await expect(request('coach','students?primary=1&assigned='+accounts.otherStaff.id))).total,0);
    await expect(seat('member','request',1),403);
    await expect(seat('otherStaff','handoff',1,accounts.otherStaff.id),403);
    const pending=await expect(seat('otherStaff','request',1));
    assert.deepEqual(JSON.parse(pending.seat_requests),[accounts.otherStaff.id]);
    await expect(seat('staff','handoff',1,accounts.otherStaff.id),409);
    const handed=await expect(seat('staff','handoff',pending.revision,accounts.otherStaff.id));
    const notices=db.prepare("SELECT title,user_id FROM notification_inbox WHERE path=?").all('#team/students/'+saved.id);
    assert.ok(notices.some(n=>n.user_id===accounts.staff.id&&n.title==='Primary contact requested'));
    assert.ok(!notices.some(n=>n.user_id===accounts.otherStaff.id));
    assert.equal(handed.assigned_staff_id,accounts.otherStaff.id);
    assert.deepEqual(JSON.parse(handed.team_json),[accounts.staff.id]);
    assert.deepEqual(JSON.parse(handed.seat_requests),[]);
    assert.equal((await expect(request('staff',path))).canEdit,false);
    assert.deepEqual((await expect(request('staff','students'))).students.map(row=>row.id),[saved.id]);
    const edited=await expect(request('otherStaff',path,'PUT',{revision:handed.revision,name:'Renamed'}));
    assert.deepEqual(JSON.parse(edited.team_json),[accounts.staff.id]);
  }finally{db.close();}
});

test('interns only access notes created strictly after their current grant',async()=>{
  const {db,accounts,request}=fixture();
  try{
    const user=accounts.member.id;
    const student=await expect(request('staff','students','POST',{name:'Intern fixture',revision:0}),201);
    const path='students/'+student.id;
    const grant=db.prepare('INSERT INTO staff_intern_grants(user_id,granted_at) VALUES (?,?)');
    grant.run(user,100);
    const insert=db.prepare('INSERT INTO staff_student_notes(id,student_id,author_id,body,created_at,revision) VALUES (?,?,?,?,?,1)');
    const notes=[99,100,101].map(time=>{
      const key=randomUUID();
      insert.run(key,student.id,user,'Fixture '+time,time);
      return key;
    });
    const visible=async person=>(await expect(request(person,path))).notes.map(n=>n.id);
    const search=async(person,q)=>(await expect(request(person,'students?assigned=all&q='+encodeURIComponent(q)))).students.map(row=>row.id);
    assert.deepEqual(await search('member','Fixture 99'),[]);
    assert.deepEqual(await search('member','Fixture 101'),[student.id]);
    const named=await expect(request('staff','students','POST',{name:'Fixture 101',revision:0}),201);
    assert.deepEqual(await search('member','  Fixture   101  '),[named.id,student.id]);
    assert.deepEqual(await search('member','fixture101'),[named.id]);
    const scoped=async(field,q)=>(await expect(request('member','students?assigned=all&searchField='+field+'&q='+encodeURIComponent(q)))).students.map(row=>row.id);
    assert.deepEqual(await scoped('notes','Fixture 101'),[student.id]);
    assert.deepEqual(await scoped('notes','Fixture 99'),[]);
    assert.deepEqual(await scoped('name','Fixture 101'),[named.id]);
    assert.deepEqual(await scoped('email','Fixture 101'),[]);
    assert.deepEqual(await visible('member'),[notes[2]]);
    assert.equal((await visible('staff')).length,3);
    await expect(request('member',path+'/notes/'+notes[0],'PUT',{body:'Edit',revision:0}),404);
    await expect(request('member',path+'/notes/'+notes[0],'DELETE',{revision:1}),404);
    await expect(request('member',path+'/notes/'+notes[2],'PUT',{body:'Edited',revision:1}));
    db.prepare('DELETE FROM staff_intern_grants WHERE user_id=?').run(user);
    await expect(request('member',path),403);
    grant.run(user,102);
    assert.deepEqual(await visible('member'),[]);
    await expect(request('staff',path+'/archive','POST',{revision:student.revision,archived:true}));
    for(const status of ['archived','all']){
      const result=await expect(request('member','students?assigned=all&status='+status));
      assert.ok(!result.students.some(row=>row.id===student.id));
    }
    await expect(request('member',path),404);
    await expect(request('member',path+'/photo'),404);
    await expect(request('member',path+'/notes','POST',{revision:0,body:'Hidden'}),404);
    const duplicate=await expect(request('member','students','POST',{name:student.name,revision:0}),409);
    assert.ok(!JSON.stringify(duplicate).includes(student.id));
    assert.ok((await expect(request('staff',path))).student.archived_at);
  }finally{db.close();}
});

test('Off and Sick mark only the selected staff day and serving activities, including shared activities',async()=>{
  const {db,accounts,request}=fixture();
  try{
    await expect(request('admin','terms','PUT',{...term,name:'Spring',revision:0}));
    const category=async(code,group_name)=>expect(request('admin','categories','PUT',{scope:'team',code,name:code,group_name,
      revision:0,position:0,color:'#5678a6',min_hours:0}));
    const serving=await category('SERV','serving'),personal=await category('PERS','personal');
    const day=term.start_date,sheet='weeks/'+term.id+'/1';
    const activity=(cat,start,date=day)=>({id:randomUUID(),date,start_minute:start,end_minute:start+30,
      category_id:cat.id,status:'done',revision:0});
    const shared={...activity(serving,540),staffIds:[accounts.otherStaff.id]};
    const entries=[shared,activity(personal,600),activity(serving,660,'2026-03-02')];
    let row=await expect(request('staff','entries/batch','POST',{term_id:term.id,week:1,revision:0,changes:entries}));
    const mark=(status,revision)=>request('staff',sheet+'/day-status','POST',{date:day,status,revision});
    row=await expect(mark('off',row.revision));
    assert.equal(JSON.parse(row.day_statuses)[day],'off');
    assert.deepEqual(row.entries.map(e=>e.status),['done','done','done']);
    const counted=totals(row.entries,[serving,personal]);
    assert.equal(counted.abs,0);
    assert.equal(counted.serving,0.5);
    assert.equal(counted.personal,0.5);
    // Participants keep their own status (Planned until they mark it), not the organizer's.
    assert.equal((await expect(request('otherStaff',sheet))).entries[0].status,'planned');
    await expect(mark('sick',row.revision-1),409);
    row=await expect(mark('sick',row.revision));
    assert.equal(row.entries[0].day_status,'sick');
    assert.deepEqual(totals(row.entries,[serving,personal]),counted);
    row=await expect(mark('',row.revision));
    assert.equal(totals(row.entries,[serving,personal]).serving,1);
    assert.deepEqual(row.entries.map(e=>e.status),['done','done','done']);
    row=await expect(request('staff',sheet+'/submit','POST',{revision:row.revision}));
    await expect(mark('off',row.revision),423);
  }finally{db.close();}
});

test('appointment pickup cards work without saved preferences and permit only one eligible claim',async()=>{
  const {db,request,accounts}=fixture();
  try{
    const {weekday,addDays,weekOfDate}=await import('../public/staff-calc.js');
    const today=staffDay().date,date=addDays(today,1),active={...term,start_date:addDays(today,-weekday(today))};
    await expect(request('admin','terms','PUT',{...active,name:'Pickup fixture',revision:0}));
    const week=weekOfDate(active,date),sheet='weeks/'+term.id+'/'+week;
    const category=await expect(request('admin','categories','PUT',{id:appointmentCategoryId,scope:'team',code:'APT',name:'Appointments',is_appointment:true,
      group_name:'serving',revision:0,position:0,color:'#5678a6',min_hours:0}));
    const entry={id:randomUUID(),date,start_minute:540,end_minute:600,category_id:category.id,status:'planned',revision:0};
    const saveEntry=changes=>request('staff','entries/batch','POST',{term_id:term.id,week,revision:0,changes});
    await expect(saveEntry([entry]),400);
    const student=randomUUID();
    db.prepare('INSERT INTO staff_students(id,name,created_at,revision) VALUES(?,?,0,1)').run(student,'Fixture Student');
    entry.studentIds=[student];
    const shepherding=await expect(request('admin','categories','PUT',{scope:'team',code:'SHP',name:'Shepherding',is_appointment:true,
      group_name:'serving',revision:0,position:1,color:'#5678a6',min_hours:0}));
    const ordinary={...entry,id:randomUUID(),category_id:shepherding.id};
    const row=await expect(request('staff','entries/batch','POST',{term_id:term.id,week,revision:0,changes:[entry,ordinary]}));
    const offers=async who=>(await expect(request(who,'today'))).pickups;
    assert.deepEqual(await offers('otherStaff'),[]);
    const mark=(who,status,revision)=>expect(request(who,sheet+'/day-status','POST',{date,status,revision}));
    await mark('staff','sick',row.revision);
    const recipients=title=>db.prepare("SELECT user_id FROM notification_inbox WHERE path='#team/today' AND title=?").all(title).map(row=>row.user_id).sort();
    assert.deepEqual(recipients('Appointment coverage needed'),[accounts.otherStaff.id,accounts.admin.id,accounts.coach.id].sort());
    assert.deepEqual((await offers('admin')).map(e=>e.id),[entry.id]);
    await expect(request('admin','today/pickup/'+ordinary.id,'POST',{revision:1}),409);
    await expect(request('staff','handoffs/'+ordinary.id+'/request','POST',{revision:1,recipient:accounts.admin.id}),409);
    assert.equal((await offers('admin'))[0].id,entry.id);
    assert.equal((await offers('coach'))[0].id,entry.id);
    assert.deepEqual(await offers('staff'),[]);
    const [offer]=await offers('otherStaff');
    assert.equal(offer.id,entry.id);
    const claim=(who)=>request(who,'today/pickup/'+entry.id,'POST',{revision:offer.revision});
    await mark('otherStaff','off',0);
    assert.deepEqual(await offers('otherStaff'),[]);
    await expect(claim('otherStaff'),409);
    await mark('otherStaff','',1);
    assert.equal((await offers('coach')).length,1);
    await expect(claim('otherStaff'));
    await expect(claim('otherStaff'));
    await expect(claim('coach'),409);
    assert.deepEqual(await offers('coach'),[]);
    assert.deepEqual(recipients('Appointment picked up'),[accounts.staff.id]);
    const picked=await expect(request('otherStaff',sheet));
    assert.equal(picked.entries[0].id,entry.id);
    assert.deepEqual(picked.entries[0].staffIds,[]);
    assert.equal(picked.entries[0].organizer_id,accounts.otherStaff.id);
    assert.deepEqual((await expect(request('staff',sheet))).entries.map(e=>e.id),[ordinary.id]);
    const shared={...entry,id:randomUUID(),staffIds:[accounts.staff.id]};
    const ownSheet=await expect(request('coach',sheet));
    await expect(request('coach','entries/batch','POST',{term_id:term.id,week,revision:ownSheet.revision,changes:[shared]}));
    const [coverage]=await offers('admin');
    assert.equal(coverage.sender,accounts.staff.id);
    await expect(request('admin','today/pickup/'+shared.id,'POST',{revision:coverage.revision,sender:coverage.sender}));
    assert.deepEqual((await expect(request('staff',sheet))).entries.map(e=>e.id),[ordinary.id]);
    const retained=(await expect(request('coach',sheet))).entries[0];
    assert.equal(retained.organizer_id,accounts.coach.id);
    assert.deepEqual(retained.staffIds,[accounts.admin.id]);
  }finally{db.close();}
});

test('appointment handoff waits for recipient acceptance and permanently moves the original entry',async()=>{
  const {db,request,accounts}=fixture();
  try{
    const {weekday,addDays,weekOfDate}=await import('../public/staff-calc.js');
    const today=staffDay().date,date=addDays(today,1),active={...term,start_date:addDays(today,-weekday(today))};
    await expect(request('admin','terms','PUT',{...active,name:'Handoff fixture',revision:0}));
    const week=weekOfDate(active,date),sheet='weeks/'+term.id+'/'+week;
    const category=await expect(request('admin','categories','PUT',{id:appointmentCategoryId,scope:'team',code:'APT',name:'Appointments',is_appointment:true,
      group_name:'serving',revision:0,position:0,color:'#5678a6',min_hours:0}));
    const entry={id:randomUUID(),title:'Scheduled visit',date,start_minute:540,end_minute:600,category_id:category.id,status:'planned',revision:0};
    const createStudent=name=>{
      const key=randomUUID();
      db.prepare('INSERT INTO staff_students(id,name,created_at,revision) VALUES(?,?,0,1)').run(key,name);
      return key;
    };
    const archived=createStudent('Zoe Example');
    entry.studentIds=[archived,createStudent('Alex Example')];
    await expect(request('staff','entries/batch','POST',{term_id:term.id,week,revision:0,changes:[entry]}));
    const names='Alex Example, Zoe Example';
    assert.equal((await expect(request('staff','today'))).handoffOptions[0].student_names,names);
    const ownerSheet=await expect(request('staff',sheet));
    await expect(request('staff',sheet+'/day-status','POST',{date,status:'off',revision:ownerSheet.revision}));
    assert.equal((await expect(request('otherStaff','today'))).pickups[0].student_names,names);
    const send=()=>request('staff','handoffs/'+entry.id+'/request','POST',{recipient:accounts.otherStaff.id,revision:1});
    const pending=async who=>(await expect(request(who,'today'))).handoffs;
    const respond=(who,key,action)=>request(who,'handoffs/'+key+'/'+action,'POST',{});
    const recipients=title=>db.prepare("SELECT user_id FROM notification_inbox WHERE path='#team/today' AND title=?").all(title).map(row=>row.user_id);
    await expect(send());
    const [withdrawn]=await pending('staff');
    await expect(respond('staff',withdrawn.id,'cancel'));
    assert.deepEqual(recipients('Appointment handoff canceled'),[accounts.otherStaff.id]);
    await expect(send());
    const [first]=await pending('otherStaff');
    assert.equal(first.student_names,names);
    db.prepare('UPDATE staff_students SET archived_at=1 WHERE id=?').run(archived);
    db.prepare('INSERT INTO staff_intern_grants(user_id,granted_at) VALUES(?,1)').run(accounts.otherStaff.id);
    assert.equal((await pending('otherStaff'))[0].student_names,'Alex Example');
    assert.deepEqual(await pending('coach'),[]);
    await expect(respond('coach',first.id,'accept'),409);
    await expect(respond('otherStaff',first.id,'decline'));
    assert.equal((await expect(request('staff',sheet))).entries[0].id,entry.id);
    assert.deepEqual((await expect(request('otherStaff',sheet))).entries,[]);
    await expect(send());
    const [second]=await pending('staff');
    await expect(respond('otherStaff',first.id,'accept'),409);
    await expect(respond('otherStaff',second.id,'accept'));
    await expect(respond('otherStaff',second.id,'accept'));
    await expect(respond('staff',second.id,'cancel'),409);
    assert.deepEqual(recipients('Appointment handoff accepted'),[accounts.staff.id]);
    assert.deepEqual(recipients('Appointment handoff declined'),[accounts.staff.id]);
    assert.deepEqual(recipients('Appointment handoff requested'),Array(3).fill(accounts.otherStaff.id));
    assert.deepEqual(await pending('staff'),[]);
    assert.deepEqual((await expect(request('staff',sheet))).entries,[]);
    assert.equal((await expect(request('otherStaff',sheet))).entries[0].organizer_id,accounts.otherStaff.id);
  }finally{db.close();}
});

test('staff share one to-do list and stale changes cannot replace another staff edit',async()=>{
  const {db,request,accounts}=fixture();
  try{
    const data={id:randomUUID(),title:'Prepare welcome cards',assignee_id:accounts.staff.id,due_at:Date.now()+3600000};
    for(const invalid of [{assignee_id:null},{assignee_id:accounts.member.id},{due_at:null},{due_at:'tomorrow'}]){
      assert.equal((await request('staff','todos','POST',{...data,...invalid})).status,400);
    }
    const badges=async who=>(await request(who,'todos/badges')).json();
    assert.equal((await request('member','todos')).status,403);
    assert.equal((await request('member','todos','POST',data)).status,403);
    const created=await request('staff','todos','POST',data);
    assert.equal(created.status,201);
    const task=await created.json(),path='todos/'+task.id;
    assert.equal((await request('staff','todos','POST',data)).status,200);
    assert.deepEqual(await (await request('otherStaff','todos')).json(),[task]);
    assert.deepEqual(await badges('staff'),{mine:1,others:0});
    assert.deepEqual(await badges('otherStaff'),{mine:0,others:1});
    const update=async (revision,assignee_id,due_at)=>(await request('staff',path,'PUT',{revision,assignee_id,due_at})).json();
    const later=await update(task.revision,accounts.otherStaff.id,Date.now()+90000000);
    assert.deepEqual(await badges('staff'),{mine:0,others:0});
    const overdue=await update(later.revision,accounts.otherStaff.id,Date.now()-60000);
    assert.deepEqual(await badges('otherStaff'),{mine:1,others:0});
    assert.equal((await request('staff',path,'PUT',{revision:overdue.revision,done:true})).status,403);
    const completed=await (await request('otherStaff',path,'PUT',{revision:overdue.revision,done:true})).json();
    assert.equal(completed.done,1);
    assert.deepEqual(await badges('otherStaff'),{mine:0,others:0});
    assert.equal((await request('staff',path,'DELETE',{revision:task.revision})).status,409);
    assert.equal((await request('staff',path,'PUT',{revision:completed.revision,done:false})).status,403);
    const reopened=await (await request('otherStaff',path,'PUT',{revision:completed.revision,done:false})).json();
    assert.equal(reopened.done,0);
    const removed=await expect(request('staff',path,'DELETE',{revision:reopened.revision}));
    assert.deepEqual(await (await request('otherStaff','todos')).json(),[]);
    const restore={restore:true,revision:removed.revision};
    await expect(request('otherStaff',path,'PUT',restore),409);
    const restored=await expect(request('staff',path,'PUT',restore));
    assert.deepEqual(restored,{...reopened,revision:reopened.revision+2});
    await expect(request('staff',path,'DELETE',{revision:reopened.revision}),409);
  }finally{db.close();}
});

test('personal timesheet subscription follows saved entries, overnight times, staff access and revocation',async()=>{
  const {db,accounts,request}=fixture();
  try{
    await expect(request('member','calendar-link','POST'),403);
    assert.equal((await expect(request('staff','calendar-link'))).path,null);
    const {path}=await expect(request('staff','calendar-link','POST'));
    assert.equal((await expect(request('staff','calendar-link','POST'))).path,path);
    const feed=()=>request(null,path.slice('/api/staff/'.length));
    db.prepare("INSERT INTO staff_terms(id,name,start_date,weeks,due_weekday,due_minute,active,revision,updated_at,updated_by) VALUES(?,'Spring',?,5,1,300,1,1,1,?)").run(term.id,term.start_date,accounts.admin.id);
    for(const user of ['staff','otherStaff']){
      db.prepare('INSERT INTO staff_weeks(user_id,term_id,week,revision) VALUES(?,?,1,1)').run(accounts[user].id,term.id);
      db.prepare(`INSERT INTO staff_entries(id,user_id,term_id,week,date,start_minute,end_minute,category_id,title,note,status,source,revision,updated_at)
        VALUES(?,?,?,1,?,1410,1500,'a',?,'private note','planned','manual',1,1)`).run(randomUUID(),accounts[user].id,term.id,term.start_date,user);
    }
    const first=await feed();
    assert.equal(first.status,200);
    const body=await first.text();
    assert.match(body,/DTSTART;TZID=America\/New_York:20260301T233000/);
    assert.match(body,/DTEND;TZID=America\/New_York:20260302T010000/);
    assert.match(body,/SUMMARY:staff\r\n/);
    assert.doesNotMatch(body,/otherStaff|private note/);
    db.prepare("UPDATE staff_entries SET title='Renamed' WHERE user_id=?").run(accounts.staff.id);
    assert.match(await (await feed()).text(),/SUMMARY:Renamed/);
    db.prepare("DELETE FROM account_roles WHERE user_id=?").run(accounts.staff.id);
    assert.equal((await feed()).status,404);
    db.prepare("INSERT INTO account_roles VALUES(?,'staff')").run(accounts.staff.id);
    await expect(request('staff','calendar-link','DELETE'));
    assert.equal((await feed()).status,404);
  }finally{db.close();}
});

test('advanced student conditions combine across groups before totals, sorting and pagination',async()=>{
  const {db,request,accounts}=fixture();
  try{
    const insert=db.prepare('INSERT INTO staff_students(id,name,class_year,email,created_at,revision) VALUES(?,?,?,?,0,1)');
    for(let i=0;i<55;i++)insert.run(randomUUID(),'Student '+String(i).padStart(2,'0'),'2028','');
    insert.run(randomUUID(),'Other','2027','other@example.test');
    insert.run(randomUUID(),'Excluded','2027','');
    const rule=(field,op,value='')=>({field,op,value});
    const rules={match:'any',groups:[
      {match:'all',rules:[rule('class_year','is','2028'),rule('name','excludes','00')]},
      {match:'any',rules:[rule('email','present'),rule('next','after','2026-01-01')]}
    ]};
    const path='students?assigned=all&sort=name&direction=desc&rules='+encodeURIComponent(JSON.stringify(rules));
    const first=await expect(request('staff',path)),second=await expect(request('staff',path+'&page=2'));
    assert.equal(first.total,55);
    assert.equal(first.students[0].name,'Student 54');
    assert.deepEqual(second.students.map(student=>student.name),['Student 04','Student 03','Student 02','Student 01','Other']);
    for(const sort of ['next','last','status','account','created','requests','email','phone','campus','stage','class_year','primary','photo']){
      await expect(request('staff','students?assigned=all&sort='+sort));
    }
    await expect(request('staff','students?sort=unknown'),400);
    await expect(request('staff','students?rules=%7B'),400);
    const hidden=first.students[0].id;
    db.prepare('INSERT INTO staff_student_notes(id,student_id,body,created_at,revision) VALUES(?,?,?,1,1)').run(randomUUID(),hidden,'private fixture');
    db.prepare('INSERT INTO staff_intern_grants(user_id,granted_at) VALUES(?,2)').run(accounts.member.id);
    const notePath='students?assigned=all&rules='+encodeURIComponent(JSON.stringify({match:'all',groups:[{match:'all',rules:[rule('notes','is','private fixture')]}]}));
    assert.equal((await expect(request('staff',notePath))).total,1);
    assert.equal((await expect(request('member',notePath))).total,0);
  }finally{db.close();}
});
