import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdir,readFile} from 'node:fs/promises';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import worker from '../worker/index.js';
test('weekly events and member-only song lists',async()=>{
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
 try {
 for(const f of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort())db.exec(await readFile('drizzle/'+f,'utf8'));
 const compile=(sql,args=[])=>({bind:(...v)=>compile(sql,v),first:async()=>db.prepare(sql).get(...args)??null,all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>({meta:db.prepare(sql).run(...args)})});
 const env={ACS_SESSION_SECRET:'test-only',DB:{prepare:compile,batch:async qs=>{db.exec('BEGIN');try{const r=await Promise.all(qs.map(q=>q.run()));db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}}};
 const users=Array.from({length:3},(_,i)=>{const id=randomUUID(),token=randomBytes(32).toString('base64url');db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,`test${i}@example.test`,'salt','hash');db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('base64url'),id,Date.now()+100000);return {id,token};});
 for (const {id} of users) db.prepare('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)').run(id,Date.now());
 db.prepare('INSERT INTO media_admins VALUES (?)').run(users[0].id);
 const req=(who,path,body,method=body===undefined?'GET':'POST')=>worker.fetch(new Request('https://example.test/api/'+path,{method,headers:{cookie:'acs_account='+users[who].token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})}),env,{waitUntil:()=>{}});
 const starts=Date.now()+86400000,dates=[starts,starts+7*86400000,starts+14*86400000];
 assert.equal((await req(1,'events',{title:'Weekly',starts,dates})).status,403);
 assert.equal((await req(0,'events',{title:'Weekly',starts,dates:[starts,starts+1]})).status,400);
 const published=await req(0,'events',{title:'Weekly',starts,dates});assert.equal(published.status,200);assert.equal((await published.json()).count,3);
 const {events}=await (await req(1,'events')).json();assert.equal(events.length,3);assert.equal(new Set(events.map(e=>e.series_id)).size,1);
 assert.equal((await req(1,'events/'+events[0].id,{response:'going'})).status,200);const updated=(await (await req(1,'events')).json()).events;assert.equal(updated[0].response,'going');assert.equal(updated[1].response,'');
 const gid=randomUUID();db.prepare('INSERT INTO groups VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(gid,'Group','Bible reading','English','John','','[1]','2026-12-01','18:00','America/New_York',30,'In person','','listed',6,users[0].id,Date.now());for(const u of users.slice(0,2))db.prepare('INSERT INTO members VALUES (?,?,?)').run(gid,u.id,Date.now());
 db.prepare('INSERT INTO messages(group_id,user_id,body,created) VALUES (?,?,?,?)').run(gid,users[0].id,'Hello',Date.now());
 assert.equal((await (await req(1,'groups')).json()).groups[0].unread,1);
 assert.equal((await (await req(0,'groups')).json()).groups[0].unread,0);
 assert.equal((await (await req(2,'groups')).json()).groups[0].unread,0);
 const insert=db.prepare('INSERT INTO messages(group_id,user_id,body,created) VALUES (?,?,?,?)');
 for(let i=0;i<165;i++)insert.run(gid,users[0].id,'Message '+i,Date.now());
 const chat='groups/'+gid+'/messages';
 const first=await (await req(1,chat)).json();assert.equal(first.messages.length,80);assert.equal(first.nextBefore,first.messages[0].id);
 const second=await (await req(1,chat+'?before='+first.nextBefore)).json();assert.equal(second.messages.length,80);assert.ok(second.messages.at(-1).id<first.messages[0].id);
 const third=await (await req(1,chat+'?before='+second.nextBefore)).json();assert.equal(third.messages.length,6);assert.equal(third.nextBefore,null);
 assert.equal(new Set([...first.messages,...second.messages,...third.messages].map(m=>m.id)).size,166);
 assert.equal((await req(2,chat+'?before='+first.nextBefore)).status,403);
 for(const invalid of ['0','-1','1.5','Infinity','9007199254740992','abc',''])assert.equal((await req(1,chat+'?before='+invalid)).status,400);
 const path='groups/'+gid+'/fellowship';assert.equal((await req(2,path)).status,403);assert.equal((await req(1,path,{kind:'song-list',title:'Songs',songs:['12','34']})).status,200);const list=(await (await req(0,path)).json()).lists[0];assert.deepEqual(list.songs,['12','34']);assert.equal((await req(2,path,{kind:'remove-song-list',id:list.id})).status,403);assert.equal((await req(0,path,{kind:'remove-song-list',id:list.id})).status,200);assert.equal((await (await req(1,path)).json()).lists.length,0);
 }finally{db.close();}
});
