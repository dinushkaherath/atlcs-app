import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile,readdir} from 'node:fs/promises';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import worker from '../worker/index.js';
import {runScheduledReleases} from '../worker/releases.js';

test('recording dates and release schedules stay private until they are due',async t=>{
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  let now=Date.UTC(2026,11,1,16,0);
  t.mock.method(Date,'now',()=>now);
  try {
    for (const file of (await readdir('drizzle')).filter(name=>name.endsWith('.sql')).sort()) {
      db.exec(await readFile('drizzle/'+file,'utf8'));
    }
    const compile=(sql,args=[])=>{
      const execute=()=>({meta:db.prepare(sql).run(...args)});
      return {
        bind:(...values)=>compile(sql,values),
        execute,run:async()=>execute(),
        first:async()=>db.prepare(sql).get(...args)??null,
        all:async()=>({results:db.prepare(sql).all(...args)})
      };
    };
    const [admin,member]=['admin','member'].map(name=>{
      const id=randomUUID(),token=randomBytes(32).toString('base64url');
      db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,name+'@example.test','salt','hash');
      db.prepare('INSERT INTO account_sessions VALUES (?,?,?)')
        .run(createHash('sha256').update(token).digest('base64url'),id,now+86400000);
      db.prepare('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)').run(id,now);
      return {id,token};
    });
    db.prepare('INSERT INTO media_admins VALUES (?)').run(admin.id);
    const objects=new Map();
    const env={ACS_SESSION_SECRET:'test-only',DB:{prepare:compile,batch:async statements=>{
      db.exec('BEGIN');
      try {
        const result=statements.map(statement=>statement.execute());
        db.exec('COMMIT');
        return result;
      } catch(error) {db.exec('ROLLBACK');throw error;}
    }},MEDIA_BUCKET:{
      put:async(key,bytes)=>objects.set(key,bytes),
      head:async key=>objects.has(key)?{size:objects.get(key).byteLength}:null,
      delete:async key=>objects.delete(key)
    }};
    const tasks=[];
    const request=(path,{as=member,method='GET',body}={})=>{
      const headers=new Headers();
      if (as) headers.set('cookie','acs_account='+as.token);
      if (body&&!(body instanceof FormData)) {
        headers.set('Content-Type','application/json');
        body=JSON.stringify(body);
      }
      return worker.fetch(new Request('https://example.test/api/'+path,{method,headers,body}),env,{waitUntil:task=>tasks.push(task)});
    };
    const write=(path,body,method='POST')=>request(path,{as:admin,body,method});
    const format=new FormData();
    const releaseAt=now+3600000;
    for (const [key,value] of Object.entries({title:'Scheduled video',recordedOn:'2024-02-29',releaseAt:String(releaseAt),reel:'on'})) format.set(key,value);
    format.set('videoFile',new Blob([new Uint8Array([0,0,0,16,102,116,121,112,105,115,111,109,0,0,0,0])],{type:'video/mp4'}),'meeting.mp4');
    const response=await write('admin/media',format);
    assert.equal(response.status,201,await response.clone().text());
    const {id}=await response.json();
    const privateItem=(await (await request('admin/media',{as:admin})).json()).items[0];
    assert.equal(privateItem.recordedOn,'2024-02-29');
    assert.equal(privateItem.releaseAt,releaseAt);
    assert.equal((await write('admin/media',{title:'Date check',video:'https://example.test/video.mp4',recordedOn:'2025-02-29'})).status,400);
    const transcript=await write('transcripts/'+id,{body:'A private transcript.'},'PUT');
    assert.equal(transcript.status,200);
    assert.equal((await request('transcripts/'+id,{as:member})).status,404);
    assert.deepEqual((await (await request('transcripts?q=private',{as:member})).json()).items,[]);
    assert.deepEqual((await (await request('media')).json()).items,[]);
    assert.equal((await request(privateItem.video.slice(5),{method:'HEAD'})).status,404);
    assert.equal((await request('reels/'+id+'/seen',{as:member,method:'POST'})).status,404);

    const create=await write('admin/announcements',{title:'Scheduled notice',body:'A future announcement.',showPopup:true,releaseAt:releaseAt+60000});
    assert.equal(create.status,201);
    const announcement=(await create.json()).id;
    const canceled=(await (await write('admin/announcements',{title:'Canceled post',body:'Never available.',releaseAt})).json()).id;
    assert.equal((await request('admin/announcements/'+canceled,{as:admin,method:'DELETE'})).status,200);
    const linkedBody='Updated message. [Open the recording](#play/'+id+')';
    assert.equal((await write('admin/announcements/'+announcement,{title:'Edited notice',body:linkedBody,releaseAt},'PUT')).status,200);
    assert.deepEqual((await (await request('announcements')).json()).announcements,[]);
    assert.equal((await request('announcements/'+announcement)).status,404);
    assert.deepEqual((await (await request('announcements?view=popups')).json()).announcements,[]);
    await Promise.all(tasks);
    await runScheduledReleases(env,now);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM notification_inbox').get().count,0);

    now=releaseAt;
    const media=(await (await request('media')).json()).items;
    assert.equal(media.length,1);
    assert.equal(media[0].id,id);
    assert.equal(media[0].recordedOn,'2024-02-29');
    assert.equal((await request(privateItem.video.slice(5),{method:'HEAD'})).status,200);
    assert.equal((await request('transcripts/'+id,{as:member})).status,200);
    assert.equal((await request('announcements/'+canceled)).status,404);
    const released=(await (await request('announcements/'+announcement)).json()).announcement;
    assert.equal(released.title,'Edited notice');
    assert.equal(released.body,linkedBody);
    assert.equal(released.created,releaseAt);
    assert.equal(released.showPopup,1);
    assert.deepEqual((await (await request('announcements?view=popups')).json()).announcements.map(a=>a.id),[announcement]);
    assert.equal((await write('admin/announcements/'+announcement,{title:'Edited notice',body:linkedBody,showPopup:false},'PUT')).status,200);
    assert.deepEqual((await (await request('announcements?view=popups')).json()).announcements,[]);
    await Promise.all([runScheduledReleases(env,now),runScheduledReleases(env,now)]);
    assert.deepEqual(db.prepare('SELECT path FROM notification_inbox ORDER BY path').all().map(item=>item.path),[
      '#announcements/'+announcement,'#play/'+id
    ]);
    assert.equal(db.prepare('SELECT body FROM notification_inbox WHERE path=?').get('#announcements/'+announcement).body,
      'Updated message. Open the recording');
    assert.equal((await write('admin/media/'+id,{title:'Renamed',video:privateItem.video},'PUT')).status,200);
    assert.equal((await (await request('media')).json()).items[0].recordedOn,'2024-02-29');
    assert.equal((await write('admin/media/'+id,{title:'Renamed',video:privateItem.video,recordedOn:''},'PUT')).status,200);
    assert.equal((await (await request('media')).json()).items[0].recordedOn,null);
    await Promise.all(tasks);
  } finally {db.close();}
});
