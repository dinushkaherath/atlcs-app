import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile,readdir} from 'node:fs/promises';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import worker from '../worker/index.js';
import {defaultClassYear,classYearChoices} from '../public/features/signup.js';
import {directoryClassYear,signupSummary} from '../public/features/staff-signups.js';

const hash=token=>createHash('sha256').update(token).digest('base64url');

async function fixture(t){
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  t.after(()=>db.close());
  let now=Date.UTC(2026,11,15,12);
  t.mock.method(Date,'now',()=>now);
  for(const file of (await readdir('drizzle')).filter(name=>name.endsWith('.sql')).sort())db.exec(await readFile('drizzle/'+file,'utf8'));
  const prepare=(sql,bindings=[])=>{
    const execute=()=>{
      const statement=db.prepare(sql);
      if(statement.columns().length){const results=statement.all(...bindings);return {results,meta:{changes:results.length}};}
      return {meta:statement.run(...bindings),results:[]};
    };
    return {bind:(...values)=>prepare(sql,values),execute,run:async()=>execute(),
      first:async()=>db.prepare(sql).get(...bindings)??null,all:async()=>({results:db.prepare(sql).all(...bindings)})};
  };
  const emails=[];
  const env={ACS_SESSION_SECRET:'test-only',ACS_REQUIRE_EMAIL_VERIFICATION:'1',
    RESET_EMAIL:{send:async message=>{emails.push(message);}},
    DB:{prepare,batch:async statements=>{
      db.exec('BEGIN');
      try{const results=statements.map(statement=>statement.execute());db.exec('COMMIT');return results;}
      catch(error){db.exec('ROLLBACK');throw error;}
    }}};
  let guest='';
  function request(path,{cookie,body,method}={}){
    const headers=new Headers();
    const jar=[cookie,guest].filter(Boolean).join('; ');
    if(jar)headers.set('Cookie',jar);
    if(body!==undefined)headers.set('Content-Type','application/json');
    return worker.fetch(new Request('https://example.test/api/'+path,{headers,method:method??(body===undefined?'GET':'POST'),
      ...(body===undefined?{}:{body:JSON.stringify(body)})}),env,{waitUntil:()=>{}}).then(response=>{
      const session=response.headers.get('set-cookie')?.match(/acs_session=[^;]+/)?.[0];
      if(session&&!guest)guest=session;
      return response;
    });
  }
  function account(name,roles=[]){
    const id=randomUUID(),token=randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,name.toLowerCase()+'@example.test','salt','hash');
    db.prepare('INSERT INTO profiles VALUES (?,?)').run(id,name);
    db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(hash(token),id,now+86400000);
    for(const role of roles)db.prepare('INSERT INTO account_roles(user_id,role) VALUES (?,?)').run(id,role);
    return {id,cookie:'acs_account='+token};
  }
  return {db,env,emails,request,account,advance:ms=>{now+=ms;}};
}

const student={name:'Grace Kim',email:'Grace@Example.test',phone:'404-555-0100',isStudent:true,campus:'gt',level:'undergrad',classYear:2030,
  interests:['one_on_one','club_meeting'],createAccount:true};
const codeFrom=message=>message.text.match(/\b([0-9]{6})\b/)[1];

test('public sign-up aliases redirect without serving an intermediate page',async()=>{
  for(const path of ['/signup','/signup/','/signup.html','/signup?source=flyer']){
    for(const method of ['GET','HEAD']){
      const response=await worker.fetch(new Request('https://example.test'+path,{method}),{},{});
      assert.equal(response.status,302);
      assert.equal(response.headers.get('Location'),'/#signup');
      assert.equal(response.body,null);
    }
  }
});

test('class year defaults to the current freshmen, rolling over on August 1',()=>{
  assert.equal(defaultClassYear(Date.UTC(2026,11,15,12)),2030);
  assert.equal(defaultClassYear(Date.UTC(2027,2,1,12)),2030);
  assert.equal(defaultClassYear(Date.UTC(2027,6,31,12)),2030);
  assert.equal(defaultClassYear(Date.UTC(2027,7,1,12)),2031);
  assert.deepEqual(classYearChoices(Date.UTC(2026,11,15,12)),[2026,2027,2028,2029,2030,2031,2032,2033]);
  assert.equal(directoryClassYear({is_student:1,class_year:2031,level:'phd'}),'2031 (PhD)');
  assert.equal(directoryClassYear({is_student:1,class_year:2030,level:'undergrad'}),'2030');
  assert.equal(signupSummary({is_student:0,profession:'Nurse'}),'Not a student · Nurse');
});

test('interest-only sign-up saves answers without an account or email',async t=>{
  const {db,emails,request}=await fixture(t);
  const response=await request('auth/interest',{body:{...student,createAccount:false}});
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{saved:true});
  assert.equal(emails.length,0);
  const row=db.prepare('SELECT * FROM signup_interests').get();
  assert.equal(row.email,'grace@example.test');
  assert.equal(row.account_id,null);
  assert.equal(row.wants_account,0);
  assert.equal(JSON.parse(row.interests).length,2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n,0);
  // A repeat submission updates the same record.
  await request('auth/interest',{body:{...student,name:'Grace K.',createAccount:false}});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM signup_interests').get().n,1);
  assert.equal(db.prepare('SELECT name FROM signup_interests').get().name,'Grace K.');
});

test('validation covers the student and non-student branches',async t=>{
  const {request}=await fixture(t);
  const status=async body=>(await request('auth/interest',{body:{...student,createAccount:false,...body}})).status;
  assert.equal(await status({campus:'other'}),400);
  assert.equal(await status({campus:'other',campusOther:'Kennesaw State'}),200);
  assert.equal(await status({email:'b@example.test',classYear:2040}),400);
  assert.equal(await status({email:'c@example.test',level:undefined}),400);
  assert.equal(await status({email:'d@example.test',isStudent:false}),400);
  assert.equal(await status({email:'d@example.test',isStudent:false,profession:'Engineer'}),200);
  assert.equal(await status({email:'e@example.test',interests:['unknown']}),400);
  assert.equal(await status({email:'f@example.test',name:''}),400);
  assert.equal(await status({email:'g@example.test',name:undefined,firstName:'Grace',lastName:''}),400);
  assert.equal(await status({email:'g@example.test',name:undefined,firstName:'',lastName:'Kim'}),400);
});

test('first and last names are joined into the saved name',async t=>{
  const {db,request}=await fixture(t);
  const {name,...rest}=student;
  assert.equal((await request('auth/interest',{body:{...rest,firstName:' Grace ',lastName:'Kim',createAccount:false}})).status,200);
  assert.equal(db.prepare('SELECT name FROM signup_interests').get().name,'Grace Kim');
});

test('an account is created only after the email code is verified and a password is chosen',async t=>{
  const {db,emails,request,advance}=await fixture(t);
  const first=await (await request('auth/interest',{body:student})).json();
  assert.equal(first.verification.sent,true);
  assert.equal(emails.length,1);
  assert.equal(emails[0].to,'grace@example.test');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n,0);
  assert.equal(db.prepare('SELECT wants_account FROM signup_interests').get().wants_account,1);
  const code=codeFrom(emails[0]),email=student.email;
  // The password step is refused before verification.
  assert.equal((await request('auth/complete-signup',{body:{email,code,password:'a long enough password'}})).status,409);
  // Resending within a minute does not send another email.
  const early=await (await request('auth/resend-signup-code',{body:{email}})).json();
  assert.equal(early.verification.sent,false);
  assert.equal(emails.length,1);
  const wrong=code==='000000'?'111111':'000000';
  assert.equal((await request('auth/verify-signup',{body:{email,code:wrong}})).status,400);
  assert.equal((await request('auth/verify-signup',{body:{email,code}})).status,200);
  assert.equal((await request('auth/complete-signup',{body:{email,code,password:'short'}})).status,400);
  const created=await request('auth/complete-signup',{body:{email,code,password:'a long enough password'}});
  assert.equal(created.status,201);
  const cookie=created.headers.get('set-cookie').match(/acs_account=[\w-]{43}/)[0];
  const profile=await (await request('profile',{cookie})).json();
  assert.equal(profile.email,'grace@example.test');
  assert.equal(profile.name,'Grace Kim');
  const row=db.prepare('SELECT account_id FROM signup_interests').get();
  assert.ok(row.account_id);
  // The code cannot be reused, and the verified record can no longer be overwritten from the public form.
  assert.equal((await request('auth/complete-signup',{body:{email,code,password:'a long enough password'}})).status,410);
  advance(1000);
  const again=await (await request('auth/interest',{body:{...student,name:'Someone else',createAccount:false}})).json();
  assert.equal(again.accountExists,true);
  assert.equal(db.prepare('SELECT name FROM signup_interests').get().name,'Grace Kim');
});

test('codes expire, lock after repeated mistakes, and old registration is closed',async t=>{
  const {emails,request,advance}=await fixture(t);
  await request('auth/interest',{body:student});
  const code=codeFrom(emails[0]),email=student.email,wrong=code==='000000'?'111111':'000000';
  for(let i=0;i<5;i++)assert.equal((await request('auth/verify-signup',{body:{email,code:wrong}})).status,400);
  assert.equal((await request('auth/verify-signup',{body:{email,code}})).status,429);
  advance(61000);
  const resent=await (await request('auth/resend-signup-code',{body:{email}})).json();
  assert.equal(resent.verification.sent,true);
  const fresh=codeFrom(emails[1]);
  advance(16*60*1000);
  assert.equal((await request('auth/verify-signup',{body:{email,code:fresh}})).status,410);
  const legacy=await request('auth/register',{body:{name:'X',email:'x@example.test',password:'a long enough password'}});
  assert.equal(legacy.status,410);
});

test('email that already has an account is pointed to sign in',async t=>{
  const {emails,request,account}=await fixture(t);
  account('Grace');
  const result=await (await request('auth/interest',{body:{...student,email:'grace@example.test'}})).json();
  assert.deepEqual(result,{saved:true,accountExists:true});
  assert.equal(emails.length,0);
});

test('staff see sign-ups and can mark follow-up; interns and others cannot',async t=>{
  const {request,account}=await fixture(t);
  await request('auth/interest',{body:{...student,createAccount:false}});
  const staff=account('Coach',['staff']),member=account('Member');
  assert.equal((await request('staff/signups',{cookie:member.cookie})).status,403);
  const {signups}=await (await request('staff/signups',{cookie:staff.cookie})).json();
  assert.equal(signups.length,1);
  assert.deepEqual(signups[0].interests,['one_on_one','club_meeting']);
  const marked=await request('staff/signups/'+signups[0].id,{cookie:staff.cookie,method:'PUT',body:{revision:signups[0].revision,followedUp:true}});
  assert.equal(marked.status,200);
  const stale=await request('staff/signups/'+signups[0].id,{cookie:staff.cookie,method:'PUT',body:{revision:signups[0].revision,followedUp:false}});
  assert.equal(stale.status,409);
  const [after]=(await (await request('staff/signups',{cookie:staff.cookie})).json()).signups;
  assert.ok(after.followed_up_at);
  assert.equal(after.followed_up_by,'Coach');
});
