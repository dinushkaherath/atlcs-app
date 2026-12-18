import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdir,readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {runEventReminders} from '../worker/index.js';

test('RSVP choice migration preserves legacy rides and saved answers',async()=>{
 const db=new DatabaseSync(':memory:');
 try {
  db.exec('PRAGMA foreign_keys=ON');
  const files=(await readdir('drizzle')).filter(file=>file.endsWith('.sql')).sort();
  const migration='0057_event_rsvp_choices.sql';
  assert.ok(files.includes(migration));
  for(const file of files.slice(0,files.indexOf(migration)))db.exec(await readFile('drizzle/'+file,'utf8'));
  const event=randomUUID(),user=randomUUID(),answers=JSON.stringify([{label:'Note',answer:'Keep this answer'}]);
  db.prepare('INSERT INTO hub_events(id,title,starts,location,details) VALUES (?,?,?,?,?)').run(event,'Test',Date.now(),'','');
  db.prepare('INSERT INTO hub_event_rsvps(event_id,user_id,response,answers,updated_at) VALUES (?,?,?,?,?)').run(event,user,'ride',answers,42);
  db.exec(await readFile('drizzle/'+migration,'utf8'));
  assert.deepEqual({...db.prepare('SELECT response,answers,updated_at FROM hub_event_rsvps').get()},{response:'ride',answers,updated_at:42});
  db.prepare("UPDATE hub_event_rsvps SET response='not_going' WHERE user_id=?").run(user);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  db.prepare('DELETE FROM hub_events WHERE id=?').run(event);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM hub_event_rsvps').get().count,0);
 }finally{db.close();}
});

test('event reminders are scoped to RSVP accounts, bounded by time, and idempotent',async()=>{
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
 try{
  for(const f of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort())db.exec(await readFile('drizzle/'+f,'utf8'));
  const compile=(sql,args=[])=>({bind:(...v)=>compile(sql,v),first:async()=>db.prepare(sql).get(...args)??null,all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>({meta:db.prepare(sql).run(...args)})});
  const env={DB:{prepare:compile,batch:async statements=>Promise.all(statements.map(statement=>statement.all()))}};
  const users=Array.from({length:4},()=>randomUUID());
  users.slice(0,3).forEach((id,i)=>db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,`test${i}@example.test`,'salt','hash'));
  const now=Date.now(),events=[now+3500000,now+3700000,now-1000].map((starts,i)=>{const id=randomUUID();db.prepare('INSERT INTO hub_events (id,title,starts,location,details) VALUES (?,?,?,?,?)').run(id,`Event ${i}`,starts,'','');return id;});
  for(const [e,u,choice] of [[0,0,'going'],[0,1,'ride'],[0,2,'not_going'],[0,3,'going'],[1,0,'going'],[2,0,'going']])db.prepare('INSERT INTO hub_event_rsvps (event_id,user_id,response) VALUES (?,?,?)').run(events[e],users[u],choice);
  const runs=await Promise.all([runEventReminders(env,now),runEventReminders(env,now)]);
  assert.equal(runs.reduce((a,b)=>a+b,0),2);
  assert.deepEqual(db.prepare('SELECT user_id FROM notification_inbox ORDER BY user_id').all().map(x=>x.user_id),users.slice(0,2).sort());
  assert.equal(await runEventReminders(env,now),0);
  assert.equal(await runEventReminders(env,now+300000),1);
  assert.equal(db.prepare('SELECT count(*) n FROM notification_inbox').get().n,3);
  assert.equal(db.prepare('SELECT count(*) n FROM notification_inbox WHERE path NOT GLOB ?').get('#events/*').n,0);
 }finally{db.close();}
});
