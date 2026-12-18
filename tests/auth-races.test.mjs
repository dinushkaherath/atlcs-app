import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile,readdir} from 'node:fs/promises';
import {createHmac} from 'node:crypto';
import worker from '../worker/index.js';

async function fixture(fn){
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
 try{
  for(const f of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort())db.exec(await readFile('drizzle/'+f,'utf8'));
  let beforeRun=null;
  const compile=(sql,args=[])=>({bind:(...v)=>compile(sql,v),first:async()=>db.prepare(sql).get(...args)??null,all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>{beforeRun?.(sql,args);return {meta:db.prepare(sql).run(...args)};}});
  const env={ACS_SESSION_SECRET:'test-only',DB:{prepare:compile,batch:async qs=>{db.exec('BEGIN');try{const r=[];for(const q of qs)r.push(await q.run());db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}}};
  const pending=[];
  const req=(path,body,cookie='',base='https://example.test',extra={})=>worker.fetch(new Request(base+'/api/'+path,{method:body===undefined?'GET':'POST',headers:{cookie,'Content-Type':'application/json',...extra},...(body===undefined?{}:{body:JSON.stringify(body)})}),env,{waitUntil:work=>pending.push(work)});
  const email='race@example.test',password='original-password';
  const registered=await req('auth/register',{email,password,name:'Test'});assert.equal(registered.status,201);
  const cookie=registered.headers.get('set-cookie').match(/acs_account=[\w-]+/)[0];
  await fn({db,req,email,password,cookie,env,flushMail:()=>Promise.all(pending.splice(0)),hook:fn=>{beforeRun=fn;}});
 }finally{db.close();}
}
test('registration requires 12 characters; existing account sessions require secure transport outside loopback',()=>fixture(async({req,cookie})=>{
 assert.equal((await req('auth/register',{email:'short@example.test',password:'short-pass',name:'Test'})).status,400);
 assert.equal((await req('profile',undefined,cookie,'http://example.test')).status,403);
 assert.equal((await req('profile',undefined,cookie,'http://127.0.0.1:4178')).status,200);
 const rejected=await req('profile',{name:'No'},cookie,'https://example.test',{origin:'https://other.test'});
 assert.equal(rejected.status,403);assert.equal(rejected.headers.get('x-content-type-options'),'nosniff');
}));
test('stale sign-in cannot create a session after credential rotation',()=>fixture(async({db,req,email,password,hook})=>{
 let hit=false;
 hook(sql=>{if(sql.startsWith('INSERT INTO account_sessions(token_hash')){hit=true;db.prepare("UPDATE accounts SET salt='rotated',password_hash='rotated'").run();db.prepare('DELETE FROM account_sessions').run();}});
 const stale=await req('auth/sign-in',{email,password});assert.ok(hit);assert.equal(stale.status,401);assert.equal(db.prepare('SELECT count(*) n FROM account_sessions').get().n,0);
}));
test('stale password change cannot overwrite rotated credentials or revoke newly issued sessions',()=>fixture(async({db,req,cookie,password,hook})=>{
 let hit=false;
 hook(sql=>{if(sql.startsWith('UPDATE accounts SET salt=?,password_hash=? WHERE user_id=? AND salt=')){hit=true;db.prepare("UPDATE accounts SET salt='rotated',password_hash='rotated'").run();const user=db.prepare('SELECT user_id FROM accounts').get().user_id;db.prepare('DELETE FROM account_sessions').run();db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run('new-token',user,Date.now()+100000);}});
 const stale=await req('auth/change-password',{password,newPassword:'replacement-password'},cookie);assert.ok(hit);assert.equal(stale.status,409);assert.equal(db.prepare('SELECT salt FROM accounts').get().salt,'rotated');assert.equal(db.prepare('SELECT token_hash FROM account_sessions').get().token_hash,'new-token');
}));
const resetCode='01234567';
const codeHash=(email,code)=>createHmac('sha256','test-only').update('password-reset-code:'+email+':'+code).digest('base64url');
function seedReset(db,email,code,expires=Date.now()+60000){
 db.prepare('INSERT INTO password_resets SELECT ?,user_id,? FROM accounts WHERE email=?').run(codeHash(email,code),expires,email);
}
test('reset requests email only the account address and respond uniformly',t=>fixture(async({db,req,email,password,env,flushMail})=>{
 assert.equal((await req('auth/request-password-reset',{email})).status,503);
 Object.assign(env,{
  ACS_FEEDBACK_EMAIL_ACCOUNT_ID:'test-account',
  ACS_FEEDBACK_EMAIL_TOKEN:'test-token',ACS_FEEDBACK_FROM:'hub@example.test'
 });
 const messages=[];
 t.mock.method(globalThis,'fetch',async (url,options)=>{
  const body=JSON.parse(options.body);
  messages.push(body);
  return Response.json({success:true,result:{queued:[body.to]}});
 });
 const known=await req('auth/request-password-reset',{email:' '+email.toUpperCase()+' ',to:'other@example.test'},'','https://other-host.test');
 const unknown=await req('auth/request-password-reset',{email:'unknown@example.test'});
 assert.equal(known.status,202);assert.equal(unknown.status,202);
 assert.deepEqual(await known.json(),await unknown.json());
 await flushMail();
 assert.equal(messages.length,1);assert.equal(messages[0].to,email);
 const code=messages[0].text.split('\n').find(line=>/^[0-9]{8}$/.test(line));
 assert.match(code,/^[0-9]{8}$/);
 assert.doesNotMatch(messages[0].text,/https?:\/\//);
 assert.equal(db.prepare('SELECT token_hash FROM password_resets').get().token_hash,codeHash(email,code));
 const otherCode=code===resetCode?'01234568':resetCode;
 seedReset(db,email,otherCode);
 const newPassword='replacement-password';
 assert.equal((await req('auth/reset-password',{email:'unknown@example.test',code,newPassword})).status,400);
 assert.equal((await req('auth/reset-password',{email:email.toUpperCase(),code,newPassword})).status,200);
 assert.equal(db.prepare('SELECT count(*) n FROM account_sessions').get().n,0);
 for(const used of [code,otherCode])assert.equal((await req('auth/reset-password',{email,code:used,newPassword})).status,400);
 assert.equal((await req('auth/sign-in',{email,password})).status,401);
 assert.equal((await req('auth/sign-in',{email,password:newPassword})).status,200);
}));
test('Worker email binding sends reset codes without REST credentials',()=>fixture(async({req,env,email,flushMail})=>{
 const messages=[];
 env.RESET_EMAIL={send:async message=>{messages.push(message);return {messageId:'fixture'};}};
 assert.equal((await (await req('profile')).json()).emailAvailable,true);
 assert.equal((await req('auth/request-password-reset',{email})).status,202);
 await flushMail();
 assert.equal(messages.length,1);
 const [message]=messages;
 assert.equal(message.from,'noreply@atlcs.app');
 assert.equal(message.to,email);
 assert.equal(message.subject,'Reset your ACS password');
 const code=message.text.split('\n').find(line=>/^[0-9]{8}$/.test(line));
 assert.ok(code);
 assert.equal((await req('auth/reset-password',{email,code,newPassword:'replacement-password'})).status,200);
}));
test('reset code expiry is checked at completion without revoking sessions',()=>fixture(async({db,req,email,hook})=>{
 seedReset(db,email,resetCode);
 let hit=false;
 hook(sql=>{if(sql.startsWith('UPDATE accounts SET salt=?,password_hash=?')){hit=true;db.prepare('UPDATE password_resets SET expires=0').run();}});
 const stale=await req('auth/reset-password',{email,code:resetCode,newPassword:'replacement-password'});
 assert.ok(hit);assert.equal(stale.status,400);
 assert.equal(db.prepare('SELECT count(*) n FROM account_sessions').get().n,1);
}));
test('approval does not invalidate a valid password reset code',()=>fixture(async({db,req,email,cookie,hook})=>{
 seedReset(db,email,resetCode);
 const {user_id:user}=db.prepare('SELECT user_id FROM accounts WHERE email=?').get(email);
 hook(sql=>{
  if(sql.startsWith('UPDATE accounts SET salt=?,password_hash=?')) {
   db.prepare('INSERT OR IGNORE INTO community_memberships(user_id,approved_at) VALUES (?,?)').run(user,Date.now());
  }
 });
 const attempt={email,code:resetCode,newPassword:'replacement-password'};
 assert.equal((await req('auth/reset-password',attempt)).status,200);
}));
test('reset guesses are limited by email across fresh browser sessions',t=>fixture(async({db,req,email})=>{
 const now=Date.now();
 t.mock.method(Date,'now',()=>now);
 seedReset(db,email,resetCode);
 const body={email,code:'00000000',newPassword:'replacement-password'};
 for(let i=0;i<10;i++)assert.equal((await req('auth/reset-password',body)).status,400);
 assert.equal((await req('auth/reset-password',{...body,email:email.toUpperCase(),code:resetCode})).status,429);
 assert.equal(db.prepare('SELECT count(*) n FROM account_sessions').get().n,1);
 assert.equal(db.prepare('SELECT count(*) n FROM password_resets').get().n,1);
}));
test('successful password change invalidates reset codes and every prior session',()=>fixture(async({db,req,email,password,cookie})=>{
 seedReset(db,email,resetCode);
 const second=await req('auth/sign-in',{email,password});assert.equal(second.status,200);
 assert.equal(db.prepare('SELECT count(*) n FROM account_sessions').get().n,2);
 const changed=await req('auth/change-password',{password,newPassword:'replacement-password'},cookie);assert.equal(changed.status,200);
 assert.equal(db.prepare('SELECT count(*) n FROM account_sessions').get().n,0);
 assert.equal(db.prepare('SELECT count(*) n FROM password_resets').get().n,0);
 assert.equal((await req('auth/sign-in',{email,password})).status,401);
 assert.equal((await req('auth/sign-in',{email,password:'replacement-password'})).status,200);
}));
