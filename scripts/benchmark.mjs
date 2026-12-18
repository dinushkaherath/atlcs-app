// Synthetic, isolated API benchmark: never accesses preview or production data.
import {DatabaseSync} from 'node:sqlite';
import {readdir,readFile} from 'node:fs/promises';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import worker from '../worker/index.js';
const db=new DatabaseSync(':memory:');
try {
 db.exec('PRAGMA foreign_keys=ON');
 for(const f of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort())db.exec(await readFile('drizzle/'+f,'utf8'));
 const user=randomUUID(), other=randomUUID(), token=randomBytes(32).toString('base64url'),now=Date.now();
 db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(user,'benchmark@example.test','synthetic','synthetic');
 db.prepare('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)').run(user,now);
 db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('base64url'),user,now+3600000);
 const groups=[];db.exec('BEGIN');
 const media=db.prepare(`INSERT INTO media_items
   (id,title,description,collection,video,audio,artwork,duration,reel,created,updated)
   VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
 for(let i=0;i<1000;i++)media.run(randomUUID(),'Recording '+i,'Synthetic description','Series '+(i%20),'','https://example.test/recording.mp3','',1800,0,now-i,now-i);
 const group=db.prepare('INSERT INTO groups VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'),member=db.prepare('INSERT INTO members VALUES (?,?,?)'),message=db.prepare('INSERT INTO messages(group_id,user_id,body,created) VALUES (?,?,?,?)');
 for(let i=0;i<20;i++){const id=randomUUID();groups.push(id);group.run(id,'Group '+i,'Bible reading','English','John','','[1]','2026-12-01','18:00','America/New_York',30,'In person','','listed',12,user,now-i);member.run(id,user,now);member.run(id,other,now);for(let j=0;j<500;j++)message.run(id,j%2?user:other,'Synthetic message '+j,now-j);}
 db.exec('COMMIT');
 let statements=0;
 const compile=(sql,args=[])=>({bind:(...v)=>compile(sql,v),first:async()=>{statements++;return db.prepare(sql).get(...args)??null;},all:async()=>{statements++;return {results:db.prepare(sql).all(...args)};},run:async()=>{statements++;return db.prepare(sql).run(...args);}});
 const env={DB:{prepare:compile},ACS_SESSION_SECRET:'benchmark-only'};
 const request=path=>worker.fetch(new Request('https://benchmark.example.test/api/'+path,{headers:{cookie:'acs_account='+token}}),env,{waitUntil:()=>{}});
 const cases=[['Media catalog','media',body=>body.items.length===1000],['Group directory','groups',body=>body.groups.length===20],['Latest messages','groups/'+groups[0]+'/messages',body=>body.messages.length===80&&body.nextBefore!==null]];
 const rows=[];
 for(const [name,path,check] of cases){const times=[];let bytes=0,queries=0;for(let i=0;i<55;i++){statements=0;const start=performance.now();const response=await request(path);const text=await response.text();const ms=performance.now()-start;if(response.status!==200||!check(JSON.parse(text)))throw Error('Unexpected benchmark response: '+name);if(i>=5){times.push(ms);bytes=Buffer.byteLength(text);queries+=statements;}}times.sort((a,b)=>a-b);rows.push({endpoint:name,'median ms':Number(times[24].toFixed(2)),'p95 ms':Number(times[47].toFixed(2)),'response bytes':bytes,'SQL calls/request':queries/50});}
 console.log('Local in-memory SQLite; 1,000 recordings, 20 groups, 10,000 messages; 5 warmups + 50 sequential samples per endpoint. Includes request processing and response-body read, excludes network, browser rendering and production D1 latency.');console.table(rows);
}finally{db.close();}
