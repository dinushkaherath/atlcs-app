import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {profileRoute} from '../worker/profile.js';

test('profile framing preserves existing photo data and resets when the photo is replaced or removed',async()=>{
  const db=new DatabaseSync(':memory:');
  try {
    for (const migration of ['0000_hub','0001_accounts','0002_media','0010_account_community','0013_account_privacy','0018_media_uploads_profile_avatars','0059_morning_revival','0070_morning_revival_content']) {
      db.exec(await readFile('drizzle/'+migration+'.sql','utf8'));
    }
    const userId='member';
    const photo=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/XK0AAAAASUVORK5CYII=','base64');
    db.prepare('INSERT INTO profiles (user_id,name) VALUES (?,?)').run(userId,'Member');
    db.prepare('INSERT INTO profile_avatars (user_id,photo,mime) VALUES (?,?,?)').run(userId,photo.toString('base64'),'image/png');
    db.exec(await readFile('drizzle/0019_profile_photo_frame.sql','utf8'));
    db.exec(await readFile('drizzle/0081_profile_photo_originals.sql','utf8'));
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(userId,'member@example.test','salt','hash');
    db.exec(await readFile('drizzle/0133_power_user_prompt.sql','utf8'));
    db.exec('CREATE TABLE account_phones (user_id TEXT PRIMARY KEY, phone TEXT NOT NULL)');

    const prepare=(sql,args=[])=>({
      bind:(...values)=>prepare(sql,values),
      first:async()=>db.prepare(sql).get(...args),
      run:async()=>db.prepare(sql).run(...args)
    });
    const storage={prepare,batch:async statements=>{
      db.exec('BEGIN');
      try {
        for(const statement of statements)await statement.run();
        db.exec('COMMIT');
      } catch(error) {db.exec('ROLLBACK');throw error;}
    }};
    const objects=new Map();
    const env={DB:storage,MEDIA_BUCKET:{
      put:async(key,bytes)=>objects.set(key,Buffer.from(bytes)),
      get:async key=>objects.has(key)?{body:objects.get(key)}:null
    }};
    const member={userId,email:'member@example.test',communityApproved:true};
    const request=(init,id,identity=member,query='')=>profileRoute(new Request('https://example.test/api/profile'+(id?'/'+id:'')+query,init),env,identity,id);
    const send=body=>request({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Member',...body})});
    const read=async()=>(await request()).json();
    const storedPhoto=async()=>Buffer.from(await (await request(undefined,'photo')).arrayBuffer());

    const originalResponse=(init)=>request(init,'photo',member,'?original=1');
    const originalBytes=async()=>Buffer.from(await (await originalResponse()).arrayBuffer());
    assert.deepEqual(await originalBytes(),photo);
    assert.equal((await read()).frame,null);
    const frame={x:15,y:70,zoom:215};
    assert.deepEqual((await (await send({frame})).json()).frame,frame);
    assert.deepEqual(await storedPhoto(),photo);
    await assert.rejects(send({frame:{...frame,zoom:301}}),/Invalid profile photo framing/);
    await send({name:'Renamed',emoji:'🙂'});
    assert.deepEqual((await read()).frame,frame);

    const form=new FormData();
    form.set('name','Member');
    form.set('photo',new Blob([photo],{type:'image/png'}),'replacement.png');
    await assert.rejects(request({method:'POST',body:form},undefined,{userId:'guest'}),{status:401});
    await assert.rejects(request({method:'POST',body:form},undefined,{userId:'pending',email:'pending@example.test'}),{status:403});
    assert.equal((await (await request({method:'POST',body:form})).json()).frame,null);
    form.set('frame',JSON.stringify(frame));
    assert.deepEqual((await (await request({method:'POST',body:form})).json()).frame,frame);

    const original=Buffer.concat([Buffer.from([255,216,255,224,0,2]),Buffer.alloc(700000,17)]);
    form.set('original',new Blob([original],{type:'image/jpeg'}),'full.jpg');
    const upload=()=>request({method:'POST',body:form});
    await upload();
    const key=db.prepare('SELECT object_key FROM profile_photo_originals').get().object_key;
    assert.equal((await originalResponse()).headers.get('Content-Type'),'image/jpeg');
    const head=await originalResponse({method:'HEAD'});
    assert.equal(head.body,null);
    assert.equal(Number(head.headers.get('Content-Length')),original.length);
    assert.deepEqual(await originalBytes(),original);
    assert.deepEqual(await storedPhoto(),photo);
    await send({frame:{...frame,zoom:150}});
    assert.deepEqual(await originalBytes(),original);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pending_media_deletions').get().n,0);

    form.set('original',new Blob([photo],{type:'image/jpeg'}),'invalid.jpg');
    await assert.rejects(upload(),/file header/);
    form.set('original',new Blob([Buffer.alloc(10*1024*1024+1)],{type:'image/png'}),'large.png');
    await assert.rejects(upload(),{status:413});
    assert.deepEqual(await originalBytes(),original);
    form.set('original',new Blob([original],{type:'image/jpeg'}),'full.jpg');
    db.exec("CREATE TRIGGER fail_original BEFORE INSERT ON profile_photo_originals BEGIN SELECT RAISE(ABORT,'failed save'); END");
    await assert.rejects(upload(),/failed save/);
    db.exec('DROP TRIGGER fail_original');
    assert.equal(db.prepare('SELECT object_key FROM profile_photo_originals').get().object_key,key);
    const failedKey=[...objects.keys()].at(-1);
    assert.notEqual(failedKey,key);
    assert.ok(db.prepare('SELECT id FROM pending_media_deletions WHERE id=?').get(failedKey));
    form.delete('original');
    await upload();
    assert.deepEqual(await originalBytes(),photo);
    assert.ok(db.prepare('SELECT id FROM pending_media_deletions WHERE id=?').get(key));

    form.set('original',new Blob([original],{type:'image/jpeg'}),'full.jpg');
    for(let i=0;i<5;i++)await upload();
    const latest=db.prepare('SELECT object_key FROM profile_photo_originals').get().object_key;
    await assert.rejects(request({method:'POST',body:form}),{status:429});

    const removed=await (await send({removePhoto:true})).json();
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM profile_photo_originals').get().n,0);
    assert.ok(db.prepare('SELECT id FROM pending_media_deletions WHERE id=?').get(latest));
    assert.equal(removed.photo,'');
    assert.equal(removed.frame,null);
    await assert.rejects(request(undefined,'photo'),/Profile photo unavailable/);
  } finally {
    db.close();
  }
});
