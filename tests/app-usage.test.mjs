import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {usagePage,usagePages} from '../public/usage-pages.js';
import {recordUsage,usageReport} from '../worker/app-usage.js';

test('all router pages have fixed usage labels and private parameters never become labels',()=>{
  const routes=readFileSync('public/features/routes.js','utf8');
  for(const [,page] of routes.matchAll(/case '([^']+)':/g))assert.ok(usagePages.has(usagePage(page,'private-id')),page);
  assert.equal(usagePage('unknown','secret'),null);
  assert.equal(usagePage('messages','private-id'),'group-chat');
  assert.equal(usagePage('staff','calendar/team/private-id'),'staff-team');
});

test('usage retries deduplicate, dates bound reach and return visits, and all formats require admin',async()=>{
  const sql=new DatabaseSync(':memory:');
  sql.exec(readFileSync('drizzle/0154_app_usage.sql','utf8'));
  sql.exec(readFileSync('drizzle/0200_app_launches.sql','utf8'));
  const prepare=(q,args=[])=>({bind:(...a)=>prepare(q,a),all:async()=>({results:sql.prepare(q).all(...args)}),run:()=>sql.prepare(q).run(...args)});
  const db={prepare,batch:async statements=>statements.map(s=>s.run())};
  const device=crypto.randomUUID(),now=Date.now();
  const event=(action,time=now)=>({id:crypto.randomUUID(),page:'rsvp',action,time});
  const send=events=>recordUsage(new Request('https://acs.test/api/app-usage',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({device,events})}),db);
  const events=[event('visit'),event('visit',now-86400000),event('completed'),event('shown'),event('opened'),event('visit',now-8*86400000)];
  await send(events);await send(events);
  await assert.rejects(send([{...event('visit'),page:'private-id'}]),/Invalid/);
  for(const format of ['json','csv']){
    const request=new Request('https://acs.test/api/admin/app-usage?days=7&format='+format);
    for(const role of ['staff','staff_coach','media_manager','events_manager','announcements_manager','member'])await assert.rejects(usageReport(request,db,{email:'member',roles:[role]}),/permission/);
    await assert.rejects(usageReport(request,db,{}),/Sign in/);
    const response=await usageReport(request,db,{email:'admin',admin:true});
    if(format==='csv')assert.match(await response.text(),/"Event RSVP form","2","1","1","1","1","1"/);
    else assert.deepEqual((await response.json()).rows.find(r=>r.label==='Event RSVP form'),{group:'More',label:'Event RSVP form',visits:2,browsers:1,returning:1,shown:1,opened:1,completed:1});
  }
  sql.close();
});

test('launch times are kept without a browser or account, once per launch, and summarized for admins',async()=>{
  const sql=new DatabaseSync(':memory:');
  sql.exec(readFileSync('drizzle/0154_app_usage.sql','utf8'));
  sql.exec(readFileSync('drizzle/0200_app_launches.sql','utf8'));
  const prepare=(q,args=[])=>({bind:(...a)=>prepare(q,a),all:async()=>({results:sql.prepare(q).all(...args)}),run:()=>sql.prepare(q).run(...args)});
  const db={prepare,batch:async statements=>statements.map(s=>s.run())};
  const device=crypto.randomUUID(),now=Date.now();
  const send=events=>recordUsage(new Request('https://acs.test/api/app-usage',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({device,events})}),db);
  const launch=(ms,kind='cached',time=now)=>({id:crypto.randomUUID(),time,launch:ms,kind});
  const batch=[400,500,600,700,2000].map(ms=>launch(ms)).concat([launch(3000,'first'),launch(900,'cached',now-200*86400000)]);
  await send(batch);await send(batch);
  assert.deepEqual(sql.prepare('SELECT * FROM app_launches LIMIT 1').all().map(Object.keys)[0],['id','day','kind','ms']);
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM app_launches').get().n,6,'retries count once and the 200-day-old launch is pruned');
  await assert.rejects(send([{...launch(500),kind:'other'}]),/Invalid/);
  await assert.rejects(send([launch(-1)]),/Invalid/);
  await assert.rejects(send([5]),/Invalid/);
  const {launches}=await (await usageReport(new Request('https://acs.test/api/admin/app-usage?days=7'),db,{email:'admin',admin:true})).json();
  assert.deepEqual(launches,{cached:{count:5,median:600,p75:700,p90:2000},first:{count:1,median:3000,p75:3000,p90:3000}});
  sql.close();
});
