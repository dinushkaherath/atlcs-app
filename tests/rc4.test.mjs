import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdir,readFile} from 'node:fs/promises';
import worker from '../worker/index.js';
test('account deletion revokes sessions and deletes outstanding password reset codes',async()=>{
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
 try{
 for(const f of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort())db.exec(await readFile('drizzle/'+f,'utf8'));
 const compile=(sql,args=[])=>({bind:(...v)=>compile(sql,v),first:async()=>db.prepare(sql).get(...args)??null,all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>({meta:db.prepare(sql).run(...args)})});
 const env={ACS_SESSION_SECRET:'test-only',DB:{prepare:compile,batch:async qs=>{db.exec('BEGIN');try{const r=await Promise.all(qs.map(q=>q.run()));db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}}};
 const req=(path,body,cookie='')=>worker.fetch(new Request('https://example.test/api/auth/'+path,{method:'POST',headers:{cookie,'Content-Type':'application/json'},body:JSON.stringify(body)}),env,{waitUntil:()=>{}});
 const email='privacy@example.test',password='original-password';
 const reg=await req('register',{email,password,name:'Test'});assert.equal(reg.status,201);const cookie=reg.headers.get('set-cookie').match(/acs_account=[\w-]+/)[0];
 env.ACS_SITES_OWNER_EMAIL=email;
 const spoof=await worker.fetch(new Request('https://example.test/api/admin/setup',{method:'POST',headers:{cookie,'Content-Type':'application/json','oai-authenticated-user-email':email,'oai-authenticated-user-id':'spoofed'},body:'{}'}),env,{waitUntil:()=>{}});
 assert.equal(spoof.status,403);
 assert.equal((await req('recovery-code',{password},cookie)).status,404);
 assert.equal((await req('recover',{email,code:'A'.repeat(43),newPassword:'new-long-password'})).status,401);
 db.prepare('INSERT INTO password_resets SELECT ?,user_id,? FROM accounts').run('pending-code',Date.now()+60000);
 assert.equal((await req('delete-account',{password,confirmation:'NO'},cookie)).status,400);
 assert.equal((await req('delete-account',{password,confirmation:'DELETE'},cookie)).status,200);
 assert.equal((await req('export',{password},cookie)).status,401);
 assert.equal(db.prepare('SELECT count(*) n FROM password_resets').get().n,0);
 assert.equal(db.prepare('SELECT count(*) n FROM accounts').get().n,0);assert.equal(db.prepare('SELECT count(*) n FROM account_sessions').get().n,0);assert.equal(db.prepare('SELECT count(*) n FROM retired_identities').get().n,1);
 }finally{db.close();}
});
