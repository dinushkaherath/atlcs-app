import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile,readdir} from 'node:fs/promises';
import worker from '../worker/index.js';
import {randomUUID,randomBytes,createHash} from 'node:crypto';

test('feedback is persisted with optional email and delivery status',async t=>{
  const db=new DatabaseSync(':memory:');
  try {
    for (const file of (await readdir('drizzle')).filter(file=>file.endsWith('.sql')).sort()) {
      db.exec(await readFile('drizzle/'+file,'utf8'));
    }
    const prepare=sql=>({bind:(...values)=>({first:async()=>db.prepare(sql).get(...values),run:async()=>db.prepare(sql).run(...values),all:async()=>({results:db.prepare(sql).all(...values)})})});
    const env={DB:{prepare},ACS_SESSION_SECRET:'test-only'};
    const mail=[];
    let accepted=true;
    t.mock.method(globalThis,'fetch',async (url,options)=>{
      const body=JSON.parse(options.body);
      mail.push({url,method:options.method,authorization:options.headers.Authorization,body});
      return Response.json({success:true,result:accepted?{queued:[body.to]}:{suppressed_recipients:[body.to]}});
    });
    t.mock.method(console,'warn',()=>{});

    const reporter=randomUUID(),session=randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(reporter,'reporter@example.test','salt','hash');
    db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(createHash('sha256').update(session).digest('base64url'),reporter,Date.now()+100000);
    let cookie='acs_account='+session;
    const send=async (body,origin='https://example.test')=>{
      const response=await worker.fetch(new Request('https://example.test/api/feedback',{
        method:'POST',headers:{'Content-Type':'application/json',cookie,origin},body:JSON.stringify(body)
      }),env,{waitUntil(){}});
      cookie=response.headers.get('Set-Cookie')?.split(';')[0]??cookie;
      return response.status;
    };
    const report={category:'bug',message:'The player stopped.'};
    assert.equal(await send(report),200);
    assert.equal(db.prepare("SELECT email_status FROM hub_feedback").get().email_status,"not_configured");
    db.exec("DELETE FROM auth_attempts");
    assert.equal(mail.length,0);
    Object.assign(env,{
      ACS_FEEDBACK_EMAIL_ACCOUNT_ID:'test-account',ACS_FEEDBACK_EMAIL_TOKEN:'test-token',ACS_FEEDBACK_FROM:'feedback@example.test'
    });
    assert.equal(await send({category:'invalid',message:'No'}),400);
    assert.equal(await send({category:'bug',message:' '.repeat(8)}),400);
    assert.equal(await send(report,'https://other.example.test'),403);
    assert.equal(mail.length,0);
    assert.equal(await send({...report,to:'someone@example.test'}),200);
    assert.deepEqual(mail[0],{
      url:'https://api.cloudflare.com/client/v4/accounts/test-account/email/sending/send',
      method:'POST',authorization:'Bearer test-token',
      body:{from:'feedback@example.test',to:'feedback@example.org',subject:'ACS bug report',text:'The player stopped.'}
    });
    assert.equal(await send({category:'suggestion',message:'  Add a playback speed setting.  '}),200);
    assert.equal(mail[1].body.subject,'ACS improvement suggestion');
    assert.equal(mail[1].body.text,'Add a playback speed setting.');
    accepted=false;
    assert.equal(await send(report),200);
    assert.deepEqual(db.prepare("SELECT email_status FROM hub_feedback ORDER BY rowid").all().map(r=>r.email_status),["not_configured","accepted","accepted","failed"]);
    assert.equal(await send(report),429);
    assert.equal(mail.length,3);
    const inbox=token=>worker.fetch(new Request('https://example.test/api/admin/feedback',{headers:{cookie:token?'acs_account='+token:''}}),env,{waitUntil(){}});
    assert.equal((await inbox()).status,401);
    const id=randomUUID(),token=randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,'admin@example.test','salt','hash');
    db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('base64url'),id,Date.now()+100000);
    assert.equal((await inbox(token)).status,403);
    db.prepare('INSERT INTO media_admins VALUES (?)').run(id);
    const response=await inbox(token);
    assert.equal(response.status,200);
    const page=await response.json();
    assert.equal(page.items.length,4);
    assert.equal(page.nextOffset,null);
    assert.ok(page.items.every(item=>!('user_id' in item)));
    const target=page.items[0].id;
    const change=(resolved,auth=token,id=target)=>worker.fetch(new Request('https://example.test/api/admin/feedback/'+id,{method:'PUT',headers:{cookie:'acs_account='+auth,'Content-Type':'application/json'},body:JSON.stringify({resolved})}),env,{waitUntil(){}});
    assert.equal((await change(true,'invalid')).status,401);
    assert.equal((await change('yes')).status,400);
    assert.equal((await change(true,token,randomUUID())).status,404);
    const done=await change(true);
    assert.equal(done.status,200);
    const completed=await done.json();
    assert.ok(completed.resolved_at>0);
    assert.equal((await (await change(true)).json()).resolved_at,completed.resolved_at);
    const filtered=async query=>(await worker.fetch(new Request('https://example.test/api/admin/feedback?'+query,{headers:{cookie:'acs_account='+token}}),env,{waitUntil(){}})).json();
    assert.equal((await filtered('status=resolved')).items.length,1);
    assert.equal((await filtered('status=open')).items.length,3);
    assert.equal((await filtered('sort=resolved_first')).items[0].id,target);
    assert.equal((await filtered('sort=open_first')).items.at(-1).id,target);
    assert.equal((await change(false)).status,200);
    assert.equal((await filtered('status=resolved')).items.length,0);

  } finally {
    db.close();
  }
});
