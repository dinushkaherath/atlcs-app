import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readdir,readFile} from 'node:fs/promises';
import worker from '../worker/index.js';

test('backup reports use a dedicated credential and only administrators can read results',async()=>{
  const db=new DatabaseSync(':memory:');
  try{
    for(const file of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort())db.exec(await readFile('drizzle/'+file,'utf8'));
    const compile=(sql,args=[])=>({bind:(...v)=>compile(sql,v),
      first:async()=>db.prepare(sql).get(...args)??null,all:async()=>({results:db.prepare(sql).all(...args)}),
      run:async()=>({meta:db.prepare(sql).run(...args)})});
    const addUser=role=>{
      const user=randomUUID(),token=randomBytes(32).toString('base64url');
      db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(user,role+'@example.test','salt','hash');
      db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('base64url'),user,Date.now()+60000);
      if(role==='admin')db.prepare('INSERT INTO media_admins VALUES (?)').run(user);
      return 'acs_account='+token;
    };
    const admin=addUser('admin'),member=addUser('member');
    const token=randomBytes(32).toString('base64url');
    const env={DB:{prepare:compile,batch:async statements=>Promise.all(statements.map(q=>q.run()))},
      ACS_SESSION_SECRET:'synthetic',ACS_BACKUP_REPORT_TOKEN:token};
    const call=(path,init)=>worker.fetch(new Request('https://backup.example.test/api/'+path,init),env,{waitUntil(){}});
    const write=(data,auth)=>call('backup-report',{method:'POST',headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},body:JSON.stringify(data)});
    const now=Date.now(),success={id:randomUUID(),finishedAt:now-2000,outcome:'success',bytes:2048,objects:2,checksum:'a'.repeat(64)};
    assert.equal((await write(success,'wrong')).status,403);
    assert.equal((await write({...success,bytes:0},token)).status,400);
    assert.equal((await write(success,token)).status,200);
    assert.equal((await write({...success,outcome:'failure'},token)).status,200);
    assert.equal((await write({id:randomUUID(),finishedAt:now,outcome:'failure'},token)).status,200);
    assert.equal((await call('admin/backup-status',{headers:{Cookie:member}})).status,403);
    const result=await call('admin/backup-status',{headers:{Cookie:admin}});
    assert.equal(result.headers.get('cache-control'),'no-store');
    const {latest,recent}=await result.json();
    assert.equal(latest.checksum,success.checksum);
    assert.deepEqual(recent.map(x=>x.outcome),['failure','success']);
  }finally{db.close();}
});
