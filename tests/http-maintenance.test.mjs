import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile,readdir} from 'node:fs/promises';
import worker from '../worker/index.js';
import {payload} from '../worker/http.js';

const request=(body,type='application/json')=>new Request('https://example.test/api/profile',{method:'POST',headers:{'Content-Type':type},body});
test('JSON requests require the exact media type and a bounded object body',async()=>{
  assert.deepEqual(await payload(request('{"name":"Student"}','Application/JSON; charset=utf-8')),{name:'Student'});
  await assert.rejects(payload(request('{}','application/json-invalid')),{status:415});
  for(const body of ['[]','null','not json'])await assert.rejects(payload(request(body)),{status:400});
  await assert.rejects(payload(request(JSON.stringify({name:'a'.repeat(7100)}))),{status:413});
});
test('scheduled maintenance purges expired sessions and password resets while keeping active ones',async()=>{
  const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
  try {
    for(const file of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort())db.exec(await readFile('drizzle/'+file,'utf8'));
    const now=Date.UTC(2026,11,5,15,30);
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run('user','test@example.test','salt','hash');
    for(const [token,expiry] of [['expired',now-1],['boundary',now],['active',now+10000]]) {
      db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(token,'user',expiry);
      db.prepare('INSERT INTO password_resets VALUES (?,?,?)').run(token,'user',expiry);
    }
    const compile=(sql,args=[])=>({bind:(...values)=>compile(sql,values),first:async()=>db.prepare(sql).get(...args)??null,all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>({meta:db.prepare(sql).run(...args)})});
    await worker.scheduled({scheduledTime:now},{DB:{prepare:compile}});
    assert.deepEqual(db.prepare('SELECT token_hash FROM account_sessions').all().map(r=>r.token_hash),['active']);
    assert.deepEqual(db.prepare('SELECT token_hash FROM password_resets').all().map(r=>r.token_hash),['active']);
  }finally{db.close();}
});
