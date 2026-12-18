import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile,readdir} from 'node:fs/promises';
import {createHash,randomBytes,randomUUID,hkdfSync,createDecipheriv} from 'node:crypto';
import worker from '../worker/index.js';
import {runPushRetries,sendPush} from '../worker/notifications.js';
import {runScheduledReleases} from '../worker/releases.js';
import {PushProviderError,drainPushRetries,enqueuePushRetry} from '../worker/push-retries.js';
import {requestPushPermission,syncPushSubscription} from '../public/features/notifications.js';
import {createCatalog} from '../public/features/catalog.js';
import {isCommunityPage,renderCommunityGate} from '../public/features/routes.js';

const secret='test-only';
const password='testing-only-password';
const hash=token=>createHash('sha256').update(token).digest('base64url');
const advanceWindow=600000;
const verificationMigration='0027_acs_email_verification_direct_messages.sql';
const membershipMigration='0029_community_membership.sql';

async function fixture(t,{beforeMigration,beforeMembership}={}) {
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  t.after(()=>db.close());
  let now=Date.UTC(2026,11,1,12);
  t.mock.method(Date,'now',()=>now);
  for (const file of (await readdir('drizzle')).filter(name=>name.endsWith('.sql')).sort()) {
    if (file===verificationMigration) beforeMigration?.(db,now);
    if (file===membershipMigration) beforeMembership?.(db,now);
    db.exec(await readFile('drizzle/'+file,'utf8'));
  }
  const prepare=(sql,bindings=[])=>{
    const execute=()=>{
      const statement=db.prepare(sql);
      if(statement.columns().length){
        const results=statement.all(...bindings);
        return {results,meta:{changes:results.length}};
      }
      return {meta:statement.run(...bindings),results:[]};
    };
    return {
      bind:(...values)=>prepare(sql,values),execute,
      run:async()=>execute(),
      first:async()=>db.prepare(sql).get(...bindings)??null,
      all:async()=>({results:db.prepare(sql).all(...bindings)})
    };
  };
  const env={ACS_SESSION_SECRET:secret,DB:{prepare,batch:async statements=>{
    db.exec('BEGIN');
    try {
      const results=statements.map(statement=>statement.execute());
      db.exec('COMMIT');
      return results;
    } catch(error) {db.exec('ROLLBACK');throw error;}
  }}};
  const emails=[];
  let failure=false;
  t.mock.method(globalThis,'fetch',async (url,{headers,body})=>{
    assert.match(url,/^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/test-account\/email\/sending\/send$/);
    assert.equal(headers.Authorization,'Bearer test-email-token');
    const data=JSON.parse(body);
    emails.push(data);
    if (failure) return Response.json({success:false},{status:503});
    return Response.json({success:true,result:{delivered:[],queued:[data.to]}});
  });
  const tasks=[];
  function request(path,{cookie,method,body,headers}={}) {
    const fields=new Headers(headers);
    if (cookie) fields.set('Cookie',cookie);
    if (body!==undefined&&!(body instanceof FormData)) fields.set('Content-Type','application/json');
    return worker.fetch(new Request('https://example.test/api/'+path,{
      headers:fields,method:method??(body===undefined?'GET':'POST'),
      ...(body===undefined?{}:{body:body instanceof FormData?body:JSON.stringify(body)})
    }),env,{waitUntil:task=>tasks.push(task)});
  }
  function account(name,{verified=true,approved=verified}={}) {
    const id=randomUUID(),token=randomBytes(32).toString('base64url'),email=name.toLowerCase()+'@example.test';
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,email,'salt','hash');
    db.prepare('INSERT INTO profiles VALUES (?,?)').run(id,name);
    db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(hash(token),id,now+86400000);
    if (verified) db.prepare('INSERT INTO account_email_verification(user_id,verified_at) VALUES (?,?)').run(id,now);
    if (approved) db.prepare('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)').run(id,now);
    return {id,email,cookie:'acs_account='+token};
  }
  const configureEmail=()=>Object.assign(env,{
    ACS_FEEDBACK_EMAIL_ACCOUNT_ID:'test-account',ACS_FEEDBACK_EMAIL_TOKEN:'test-email-token',ACS_FEEDBACK_FROM:'acs@example.test'
  });
  return {db,env,emails,configureEmail,request,account,advance:ms=>{now+=ms;},failEmail:()=>{failure=true;},
    finishTasks:()=>Promise.all(tasks.splice(0))};
}

test('only accounts present at rollout receive the standalone keyboard question, once per account',async t=>{
  const id=randomUUID(),token=randomBytes(32).toString('base64url');
  const {request,account}=await fixture(t,{beforeMigration(db,now){
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,'existing@example.test','salt','hash');
    db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(hash(token),id,now+86400000);
  }});
  const cookie='acs_account='+token;
  const pending=async cookie=>(await (await request('profile',{cookie})).json()).keyboardPromptPending;
  assert.equal(await pending(cookie),true);
  const fresh=account('New');
  assert.equal(await pending(fresh.cookie),false);
  assert.equal(await pending(),false);
  const answer=(cookie,id)=>request('profile/keyboard-prompt',{cookie,method:'POST',headers:{'X-ACS-Account':id}});
  assert.equal((await answer(undefined,id)).status,401);
  assert.equal((await answer(fresh.cookie,id)).status,409);
  assert.equal(await pending(cookie),true);
  assert.equal((await answer(cookie,id)).status,200);
  assert.equal((await answer(cookie,id)).status,200);
  assert.equal(await pending(cookie),false);
});

function accountCookie(response) {
  return response.headers.get('set-cookie').match(/acs_account=[\w-]{43}/)[0];
}

test('Morning Revival settings support custom schedules and a zero lock while activity email is muted',async t=>{
  const {db,request,account,configureEmail,emails,advance,finishTasks}=await fixture(t);
  configureEmail();
  const alice=account('Alice'),bob=account('Bob');
  const as=(who,path,body)=>request(path,{cookie:who.cookie,body});
  const defaults=await (await as(bob,'quiet-hours')).json();
  assert.equal(defaults.revival_mode,'last_hour');
  assert.equal(defaults.revival_lock_min,1);
  assert.equal(defaults.revival_content,'scripture');
  const quiet={start_min:1320,end_min:420,zone:'UTC'};
  const custom={...quiet,revival_mode:'custom',revival_start_min:720,revival_end_min:730,revival_lock_min:0};
  assert.equal((await as(bob,'quiet-hours',{...custom,revival_lock_min:-1})).status,400);
  assert.equal((await as(bob,'quiet-hours',{...custom,revival_end_min:720})).status,400);
  assert.deepEqual(await (await as(bob,'quiet-hours',custom)).json(),{ok:true,...custom,revival_content:'scripture'});
  assert.equal((await as(bob,'quiet-hours',{...custom,revival_content:'invalid'})).status,400);
  const guided={...custom,revival_content:'seven_minutes'};
  assert.deepEqual(await (await as(bob,'quiet-hours',guided)).json(),{ok:true,...guided});
  assert.deepEqual((await (await as(bob,'profile')).json()).quietHours,guided);
  assert.equal((await (await as(bob,'revival-timer')).json()).key,null);
  db.prepare(`INSERT INTO morning_revival VALUES (?,?,?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET revival_lock_min=excluded.revival_lock_min`)
    .run(bob.id,'custom',720,730,2);
  assert.deepEqual(await (await as(bob,'quiet-hours')).json(),{...guided,revival_lock_min:2});
  assert.equal((await as(bob,'quiet-hours',custom)).status,200);
  assert.equal((await as(bob,'quiet-hours',quiet)).status,200);
  assert.deepEqual(await (await as(bob,'quiet-hours')).json(),guided);
  const conversation=await (await as(alice,'direct-messages',{email:bob.email,body:'During Morning Revival'})).json();
  await finishTasks();
  assert.equal(emails.length,0);
  assert.equal((await (await as(bob,'direct-messages/'+conversation.id)).json()).messages[0].body,'During Morning Revival');
  advance(11*60000);
  assert.equal((await as(alice,'direct-messages/'+conversation.id,{body:'After Morning Revival'})).status,201);
  await finishTasks();
  assert.equal(emails.length,1);
});

test('migration preserves an existing session, account, subscription and explicit announcement choice',async t=>{
  const id=randomUUID(), token=randomBytes(32).toString('base64url'), cookie='acs_account='+token;
  const endpoint='https://fcm.googleapis.com/fcm/send/legacy';
  const {db,request,emails,configureEmail}=await fixture(t,{beforeMigration:(db,now)=>{
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,'legacy@example.test','salt','hash');
    db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(hash(token),id,now+86400000);
    db.prepare('INSERT INTO push_preferences(user_id,announcements,media) VALUES (?,0,1)').run(id);
    db.prepare('INSERT INTO push_subscriptions(endpoint,user_id,created) VALUES (?,?,?)').run(endpoint,id,now);
  }});
  configureEmail();
  assert.equal((await (await request('profile',{cookie})).json()).email,'legacy@example.test');
  assert.equal((await request('groups',{cookie})).status,403);
  const existing=await (await request('push/preferences',{cookie})).json();
  assert.deepEqual(existing,{messages:true,announcements:false,media:true,reels:false,events:false});
  assert.equal(db.prepare('SELECT endpoint FROM push_subscriptions WHERE user_id=?').get(id).endpoint,endpoint);

  const fresh=await request('auth/register',{body:{email:'fresh@example.test',password,name:'New'}});
  const freshCookie=accountCookie(fresh);
  assert.deepEqual(await (await request('push/preferences',{cookie:freshCookie})).json(),
    {messages:true,announcements:true,media:false,reels:false,events:false});
  const updated=await request('push/preferences',{cookie:freshCookie,body:{...existing,media:false}});
  assert.equal((await updated.json()).announcements,false);
  assert.equal((await (await request('push/preferences',{cookie:freshCookie})).json()).announcements,false);
  assert.equal((await request('push/preferences')).status,401);
});

test('protected API paths reject guests and pending accounts while registered accounts can read shared material',async t=>{
  const {request,account,db,env}=await fixture(t);
  const {cookie}=account('Pending',{verified:false});
  const verified=account('Verified');
  const reel=randomUUID(),group=randomUUID();
  env.MEDIA_BUCKET={get:async()=>({body:new Uint8Array([1,2])})};
  db.prepare('INSERT INTO community_reels(id,user_id,caption,mime,size,soundtrack_url,created) VALUES (?,?,?,?,?,?,?)')
    .run(reel,verified.id,'Private caption','image/png',2,'',Date.now());
  for (const [path,method,body] of [
    ['groups','GET'],['groups','POST',{}],['groups/'+group,'GET'],['groups/'+group+'/join','POST',{}],
    ['groups/'+group+'/messages','GET'],['reels','GET'],['reels','POST',{}],['reels/archive','GET'],
    ['reels/reports','GET'],['reels/'+reel+'/seen','POST',{}],['reels/'+reel,'DELETE'],
    ['reels/content/'+reel,'GET'],['reels/content/'+reel,'HEAD'],['direct-messages','GET'],
    ['glimmers','GET'],['glimmers','POST',{}],['glimmers/content/'+reel,'GET'],['glimmers/'+reel+'/seen','POST',{}],
    ['direct-messages','POST',{}],['direct-messages/'+group,'GET'],['direct-message-email','GET']
  ]) {
    assert.equal((await request(path,{method,body})).status,401,path);
    assert.equal((await request(path,{cookie,method,body})).status,403,path);
  }
  assert.equal((await request('glimmers/content/'+reel,{cookie:verified.cookie})).status,200);
  const content=await request('reels/content/'+reel,{cookie:verified.cookie});
  assert.equal(content.status,200);
  assert.equal(content.headers.get('cache-control'),'private, no-store');
  assert.equal((await request('reels/content/'+reel,{cookie:verified.cookie,method:'HEAD'})).status,200);
  for (const path of ['media','announcements','events','transcripts?q=reading']) {
    assert.equal((await request(path)).status,401,path);
    assert.equal((await request(path,{cookie})).status,200,path);
  }
});

test('shared app content requires an account on direct API and asset requests',async t=>{
  const {request,account,env}=await fixture(t);
  const reader=account('New reader',{verified:false});
  for(const path of ['songs/303','songbase-library','media/content/example','home-photos','home-scripture','more-resources','push/preferences']){
    assert.equal((await request(path)).status,401,path);
  }
  env.ASSETS={fetch:async()=>new Response('fixture')};
  for(const path of ['/assets/rcv/0.json','/assets/bible/asv/0.json','/assets/ebooks/himself.pdf','/assets/song-index.json']){
    const url='https://example.test'+path;
    assert.equal((await worker.fetch(new Request(url),env,{})).status,401,path);
    const asset=await worker.fetch(new Request(url,{headers:{cookie:reader.cookie}}),env,{});
    assert.equal(asset.status,200,path);
    assert.match(asset.headers.get('Cache-Control'),/no-store/);
  }
});

test('administrators approve and revoke community access without email, and existing verified accounts keep access',async t=>{
  const legacyId=randomUUID(),legacyToken=randomBytes(32).toString('base64url');
  const {db,request,account,emails}=await fixture(t,{beforeMembership:(db,now)=>{
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(legacyId,'legacy@example.test','salt','hash');
    db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(hash(legacyToken),legacyId,now+600000);
    db.prepare('INSERT INTO account_email_verification(user_id,verified_at) VALUES (?,?)').run(legacyId,now);
  }});
  const legacyCookie='acs_account='+legacyToken;
  assert.equal((await request('groups',{cookie:legacyCookie})).status,200);
  const admin=account('Admin',{verified:false}),manager=account('Manager',{verified:false});
  db.prepare('INSERT INTO media_admins VALUES (?)').run(admin.id);
  db.prepare('INSERT INTO account_roles VALUES (?,?)').run(manager.id,'media_manager');
  const email='new-member@example.test';
  const registration=await request('auth/register',{body:{email,password,name:'New member'}});
  assert.equal(registration.status,201);
  const cookie=accountCookie(registration);
  const {storageId:code,emailAvailable}=await (await request('profile',{cookie})).json();
  assert.equal(emailAvailable,false);
  const path='admin/community-membership';
  const update=(actor,target,approved,headers)=>request(path,{cookie:actor,method:'PUT',body:{code:target,approved},headers});
  assert.equal((await update(undefined,code,true)).status,401);
  assert.equal((await update(cookie,code,true)).status,403);
  assert.equal((await update(manager.cookie,code,true)).status,403);
  assert.equal((await update(admin.cookie,code,true,{Origin:'https://other.test'})).status,403);
  const lookup=await request(path+'?code='+code,{cookie:admin.cookie});
  assert.deepEqual(await lookup.json(),{code,email,name:'New member',approved:false});
  const emailPath=path+'?email='+encodeURIComponent(' NEW-MEMBER@EXAMPLE.TEST ');
  assert.equal((await request(emailPath,{cookie:manager.cookie})).status,403);
  assert.equal((await request(emailPath,{cookie})).status,403);
  assert.deepEqual(await (await request(emailPath,{cookie:admin.cookie})).json(),{code,email,name:'New member',approved:false});
  assert.equal((await request(path+'?email=missing%40example.test',{cookie:admin.cookie})).status,404);
  assert.equal((await request('groups',{cookie})).status,403);
  for (const approve of [true,true]) assert.equal((await update(admin.cookie,code,approve)).status,200);
  assert.equal(db.prepare('SELECT approved_by FROM community_memberships WHERE user_id=?').get(code).approved_by,admin.id);
  for (const feature of ['groups','reels','direct-messages']) assert.equal((await request(feature,{cookie})).status,200,feature);
  assert.equal((await request('direct-message-email',{cookie})).status,200);
  assert.equal((await request('direct-messages',{cookie:legacyCookie,body:{email,body:'Hello'}})).status,201);
  const direct=await request('direct-messages',{cookie:legacyCookie,body:{memberCode:code,body:'Hello'}});
  assert.equal(direct.status,201);
  const conversation='direct-messages/'+(await direct.json()).id;
  assert.equal((await request(conversation,{cookie})).status,200);
  assert.ok(emails.length<=1);
  assert.equal((await update(admin.cookie,code,false)).status,200);
  assert.equal((await request(conversation,{cookie})).status,403);
  assert.equal((await request(conversation,{cookie:legacyCookie,body:{body:'Follow-up'}})).status,404);
  assert.equal((await update(admin.cookie,legacyId,false)).status,200);
  assert.equal((await request('groups',{cookie:legacyCookie})).status,403);
});

test('direct messages persist by participant, support unread cursors, hide addresses, and enforce blocks',async t=>{
  const {db,request,account,emails,configureEmail,finishTasks,advance}=await fixture(t);
  configureEmail();
  const alice=account('Alice'),bob=account('Bob'),carol=account('Carol');
  db.prepare('INSERT INTO notification_delivery VALUES (?,?,?,?)').run(bob.id,'direct',1,1);
  const pending=account('Pending',{verified:false});
  const as=(who,path,body)=>request('direct-messages'+path,{cookie:who.cookie,body});
  const sent=await as(alice,'',{email:' BOB@EXAMPLE.TEST ',body:'Private message'});
  assert.equal(sent.status,201,await sent.clone().text());
  const {id}=await sent.json();
  const path='/'+id;
  await finishTasks();
  assert.equal(emails.length,1);
  assert.equal(emails[0].to,bob.email);
  assert.doesNotMatch(JSON.stringify(emails[0]),/Private message|alice@example/i);
  assert.equal((await as(alice,'',{email:bob.email,body:'Next message'})).status,201);
  await finishTasks();
  assert.equal(emails.length,1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM direct_conversations').get().n,1);

  const inbox=async who=>(await (await as(who,'')).json()).conversations;
  const shareChats=async who=>(await (await as(who,'?share=1')).json()).conversations.map(chat=>chat.id);
  assert.deepEqual(await shareChats(bob),[id]);
  assert.deepEqual(await shareChats(carol),[]);
  assert.equal((await as(pending,'?share=1')).status,403);
  assert.deepEqual((await inbox(bob)).map(({name,unread})=>({name,unread})),[{name:'Alice',unread:2}]);
  assert.equal((await inbox(alice))[0].unread,0);
  const badge=async who=>(await (await request('message-unread',{cookie:who.cookie})).json());
  assert.deepEqual(await badge(bob),{direct:2,groups:0,total:2});
  assert.deepEqual(await badge(carol),{direct:0,groups:0,total:0});
  assert.equal((await request('message-unread',{cookie:pending.cookie})).status,403);
  assert.equal((await inbox(bob))[0].preview,'Next message');
  assert.deepEqual(await inbox(carol),[]);
  const thread=await (await as(bob,path)).json();
  assert.equal(thread.peer.name,'Alice');
  assert.equal(thread.peer.newestUnread,thread.messages[1].id);
  assert.equal((await (await as(alice,path)).json()).peer.newestUnread,null);
  assert.deepEqual(thread.messages.map(message=>[message.body,message.mine,message.read_at,message.created]),
    [['Private message',0,null,Date.now()],['Next message',0,null,Date.now()]]);
  assert.doesNotMatch(JSON.stringify(thread)+JSON.stringify(await inbox(bob)),/@example\.test/);
  assert.equal((await inbox(bob))[0].unread,2);
  for (const [suffix,body] of [['',undefined],['',{body:'Intrusion'}],['/read',{through:thread.messages[0].id}],['/block',{blocked:true}]]) {
    assert.equal((await as(carol,path+suffix,body)).status,404);
  }
  assert.equal((await as(bob,path+'/read',{through:9999})).status,400);
  assert.equal((await as(bob,path+'/read',{through:thread.messages[0].id})).status,200);
  assert.equal((await inbox(bob))[0].unread,1);
  const directNotices=db.prepare("SELECT path,read_at FROM notification_inbox WHERE user_id=? AND path GLOB ? ORDER BY path").all(bob.id,'#direct-message/'+id+'/*');
  assert.deepEqual(directNotices.map(n=>[n.path,Boolean(n.read_at)]),thread.messages.map((m,i)=>['#direct-message/'+id+'/'+m.id,i===0]));

  assert.deepEqual(await badge(bob),{direct:1,groups:0,total:1});
  assert.equal((await (await as(bob,path)).json()).messages[0].read_at,Date.now());
  assert.equal((await (await as(alice,path)).json()).messages[0].read_at,null);

  assert.equal((await as(bob,path+'/block',{blocked:true})).status,200);
  assert.deepEqual(await shareChats(alice),[]);
  assert.deepEqual(await shareChats(bob),[]);
  assert.equal((await (await as(bob,path)).json()).peer.blocked,true);
  const blocked=await as(alice,'',{email:bob.email,body:'Blocked'});
  assert.equal(blocked.status,404);
  for (const email of [pending.email,alice.email,'nobody@example.test']) {
    const unavailable=await as(alice,'',{email,body:'Unavailable'});
    assert.equal(unavailable.status,404);
    assert.deepEqual(await unavailable.json(),await blocked.clone().json());
  }
  assert.equal((await as(alice,path,{body:'Blocked reply'})).status,404);
  assert.equal((await as(bob,path,{body:'Blocked in both directions'})).status,404);
  assert.equal((await as(bob,path+'/block',{blocked:false})).status,200);
  assert.deepEqual(await shareChats(alice),[id]);

  assert.equal((await request('direct-message-email',{cookie:bob.cookie,body:{enabled:false}})).status,200);
  advance(advanceWindow);
  assert.equal((await as(alice,path,{body:'Sent without email'})).status,201);
  await finishTasks();
  assert.equal(emails.length,1);
  assert.equal((await request('direct-message-email',{cookie:bob.cookie,body:{enabled:true}})).status,200);
  assert.equal((await as(alice,path,{body:'Sent with email'})).status,201);
  await finishTasks();
  assert.equal(emails.length,2);
  assert.equal((await as(bob,path,{body:'Reply'})).status,201);
  await finishTasks();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM direct_conversations').get().n,1);

  db.prepare('DELETE FROM accounts WHERE user_id=?').run(bob.id);
  assert.deepEqual(await inbox(alice),[]);
  for (const table of ['direct_conversations','direct_messages','direct_message_blocks']) {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n,0);
  }
});

test('direct inbox and thread show the same saved profile crop and emoji',async t=>{
  const {db,env,request,account,finishTasks}=await fixture(t);
  const alice=account('Alice'),bob=account('Bob'),carol=account('Carol');
  const as=(who,path,body)=>request(path,{cookie:who.cookie,body});
  const image='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';
  const frame={x:30,y:70,zoom:160};
  const save=db.prepare('INSERT INTO profile_avatars(user_id,emoji,photo,mime,frame) VALUES (?,?,?,?,?)');
  save.run(bob.id,'🌟',image,'image/png',JSON.stringify(frame));
  save.run(carol.id,'🌿','','','');
  db.prepare('INSERT INTO profile_photo_originals VALUES (?,?,?,?)').run(bob.id,'profile-photo-fixture','image/jpeg',8);
  env.MEDIA_BUCKET={get:async key=>key==='profile-photo-fixture'?{body:'original'}:null};
  for(const [person,expected] of [[bob,{emoji:'🌟',frame}],[carol,{emoji:'🌿',frame:null}]]){
    const sent=await as(alice,'direct-messages',{email:person.email,body:'Hello'});
    assert.equal(sent.status,201);
    const {id}=await sent.json();
    const {conversations}=await (await as(alice,'direct-messages')).json();
    const {peer}=await (await as(alice,'direct-messages/'+id)).json();
    const item=conversations.find(chat=>chat.id===id);
    const photo=expected.frame?'/api/direct-messages/'+id+'/avatar':'';
    const appearance=({emoji,photo,frame})=>({emoji,photo,frame});
    assert.deepEqual(appearance(item),{...expected,photo});
    assert.deepEqual(appearance(peer),appearance(item));
    if(photo){
      assert.equal((await as(alice,'direct-messages/'+id+'/avatar')).status,200);
      assert.equal((await as(carol,'direct-messages/'+id+'/avatar')).status,404);
      const original='direct-messages/'+id+'/avatar?original=1';
      assert.equal(await (await as(alice,original)).text(),'original');
      assert.equal((await as(carol,original)).status,404);
    }
  }
  await finishTasks();
});

test('direct message pagination and account, address and network throttling bound abuse',async t=>{
  const {db,request,account,emails,advance}=await fixture(t);
  const alice=account('Alice'),bob=account('Bob');
  const send=(as,path,body,ip='192.0.2.5')=>request('direct-messages'+path,{cookie:as.cookie,body,headers:{'CF-Connecting-IP':ip}});
  const sent=await send(alice,'',{email:bob.email,body:'Initial message'});
  assert.equal(sent.status,201);
  const {id}=await sent.json();
  const path='/'+id;
  assert.equal((await send(alice,path,{body:' '})).status,400);
  assert.equal((await send(alice,path,{body:'x'.repeat(1001)})).status,400);
  for (let i=0;i<17;i++) assert.equal((await send(alice,path,{body:'Message '+i})).status,201);
  assert.equal((await send(alice,path,{body:'Throttled'})).status,429);
  assert.equal(emails.length,0);

  advance(advanceWindow);
  for (let i=0;i<8;i++) assert.equal((await send(alice,'',{email:'nobody@example.test',body:'Probe'})).status,404);
  assert.equal((await send(alice,'',{email:bob.email,body:'Throttled'})).status,429);
  db.prepare('UPDATE auth_attempts SET count=120 WHERE scope=? AND window=?')
    .run(hash('community:direct-message-send:network:192.0.2.5'),Math.floor(Date.now()/advanceWindow));
  assert.equal((await send(bob,path,{body:'Network rate limited'})).status,429);
  assert.equal((await send(bob,path,{body:'Different network'},'192.0.2.6')).status,201);

  const insert=db.prepare('INSERT INTO direct_messages(conversation_id,sender_id,body,created) VALUES (?,?,?,?)');
  for (let i=0;i<65;i++) insert.run(id,alice.id,'Message '+i,Date.now());
  const first=await (await send(bob,path)).json();
  const second=await (await send(bob,path+'?before='+first.nextBefore)).json();
  const third=await (await send(bob,path+'?before='+second.nextBefore)).json();
  assert.equal(first.messages.length,40);
  assert.equal(second.messages.length,40);
  assert.equal(third.messages.length,4);
  assert.equal(third.nextBefore,null);
  assert.equal(new Set([...first.messages,...second.messages,...third.messages].map(item=>item.id)).size,84);
  for (const bad of ['','0','-1','1.5','x','9007199254740992']) assert.equal((await send(bob,path+'?before='+bad)).status,400);
});

test('private notification previews require approval and public announcements remain available',async t=>{
  const {db,env,request,account}=await fixture(t);
  const pending=account('Pending',{approved:false}),author=account('Author'),reader=account('Reader',{verified:false,approved:true});
  const group=randomUUID(),reel=randomUUID(),announcement=randomUUID(),expired=randomUUID();
  db.prepare('INSERT INTO groups VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(group,'Group','Bible reading','English','John','','[1]','2026-12-01','18:00','UTC',30,'In person','','listed',6,author.id,Date.now());
  for (const id of [reader.id,pending.id]) db.prepare('INSERT INTO members VALUES (?,?,?)').run(group,id,Date.now());
  const sender=author.id;
  const glimmer=db.prepare("INSERT INTO community_reels(id,user_id,caption,mime,size,soundtrack_url,created) VALUES (?,?,'Private caption','image/png',10,'',?)");
  glimmer.run(reel,sender,Date.now());
  glimmer.run(expired,sender,Date.now()-86400000);
  db.prepare("INSERT INTO announcements(id,title,body,created) VALUES (?,'Update','Public announcement',?)").run(announcement,Date.now());
  await sendPush(env,'messages',{sender,groupId:group},{title:'Group',body:'Private group content',path:'#messages/'+group});
  await sendPush(env,'reels',{sender},{title:'Glimmer',body:'Private caption',path:'#glimmers/'+reel});
  await sendPush(env,'reels',{sender},{title:'Expired Glimmer',body:'Expired caption',path:'#reels/'+expired});
  await sendPush(env,'announcements',{sender},{title:'Update',body:'Public announcement',path:'#announcements/'+announcement});
  db.prepare('INSERT INTO notification_inbox VALUES (?,?,?,?,?,?,NULL)').run('old',pending.id,'Old Glimmer','Private caption','#reels/'+reel,Date.now());
  db.prepare('INSERT INTO notification_inbox VALUES (?,?,?,?,?,?,NULL)').run('new',pending.id,'New Glimmer','Private caption','#glimmers/'+reel,Date.now());
  const inbox=async who=>(await (await request('inbox',{cookie:who.cookie})).json()).items;
  const readerInbox=await inbox(reader);
  assert.equal(readerInbox.length,3);
  assert.equal(readerInbox.find(item=>item.path==='#glimmers/'+reel).body,'A photo or video was shared.');
  assert.deepEqual((await inbox(pending)).map(item=>item.body),['Public announcement']);
  await request('inbox/read',{cookie:pending.cookie,body:{}});
  assert.equal(db.prepare("SELECT read_at FROM notification_inbox WHERE id='old'").get().read_at,null);
});

test('administrator preferences independently control feedback and Glimmer report alerts',async t=>{
  const {db,request,account,finishTasks,configureEmail,emails}=await fixture(t);
  const recipient=account('Feedback recipient'),moderator=account('Moderator'),member=account('Member');
  db.prepare('UPDATE accounts SET email=? WHERE user_id=?').run('feedback@example.org',recipient.id);
  for (const admin of [recipient,moderator]) db.prepare('INSERT INTO media_admins VALUES (?)').run(admin.id);
  configureEmail();
  const settings='push/administrator';
  const allEnabled={community_requests:true,feedback:true,glimmer_reports:true};
  const inbox=async who=>(await (await request('inbox',{cookie:who.cookie})).json()).items;
  assert.deepEqual(await (await request(settings,{cookie:recipient.cookie})).json(),allEnabled);
  assert.equal((await request(settings,{cookie:member.cookie})).status,403);
  assert.equal((await request(settings,{cookie:member.cookie,body:allEnabled})).status,403);
  assert.equal((await request(settings,{cookie:recipient.cookie,body:{...allEnabled,feedback:0}})).status,400);
  const recipientOptions={...allEnabled,community_requests:false,feedback:false};
  assert.equal((await request(settings,{cookie:recipient.cookie,body:recipientOptions})).status,200);
  assert.deepEqual(await (await request(settings,{cookie:recipient.cookie})).json(),recipientOptions);
  assert.equal((await (await request('push/community-requests',{cookie:recipient.cookie})).json()).enabled,false);
  assert.equal((await request(settings,{cookie:moderator.cookie,body:{...allEnabled,glimmer_reports:false}})).status,200);

  const reel=randomUUID();
  db.prepare("INSERT INTO community_reels(id,user_id,caption,mime,size,soundtrack_url,created) VALUES (?,?,'Caption','image/png',10,'',?)")
    .run(reel,member.id,Date.now());
  const feedback={category:'bug',message:'Private feedback details'};
  const reason='Private report reason';
  assert.equal((await request('feedback',{cookie:member.cookie,body:feedback})).status,200);
  assert.equal((await request('reels/'+reel+'/report',{cookie:member.cookie,body:{reason}})).status,200);
  await finishTasks();
  assert.equal(emails.length,0);
  const submission=db.prepare('SELECT id,message FROM hub_feedback').get();
  assert.equal(submission.message,feedback.message);
  const focusedFeedback='admin/feedback?focus='+submission.id;
  assert.equal((await request(focusedFeedback,{cookie:member.cookie})).status,403);
  assert.deepEqual((await (await request(focusedFeedback,{cookie:moderator.cookie})).json()).items.map(item=>item.id),[submission.id]);
  assert.equal((await (await request('reels/reports',{cookie:moderator.cookie})).json()).reports[0].reason,reason);
  assert.deepEqual((await inbox(recipient)).map(item=>item.path),['#glimmer-reports/'+reel]);
  assert.deepEqual((await inbox(moderator)).map(item=>item.path),['#admin/feedback/'+submission.id]);
  assert.deepEqual(await inbox(member),[]);
  assert.ok(!(await inbox(recipient))[0].body.includes(reason));
  assert.ok(!(await inbox(moderator))[0].body.includes(feedback.message));

  assert.equal((await request(settings,{cookie:recipient.cookie,body:{...recipientOptions,feedback:true}})).status,200);
  assert.equal((await request('feedback',{cookie:member.cookie,body:feedback})).status,200);
  await finishTasks();
  assert.equal(emails.length,1);
  assert.equal(emails[0].to,'feedback@example.org');
  assert.ok((await inbox(recipient)).some(item=>item.path.startsWith('#admin/feedback/')));
  db.prepare('DELETE FROM media_admins WHERE user_id=?').run(moderator.id);
  assert.deepEqual(await inbox(moderator),[]);
  assert.equal((await (await request('notification-unread',{cookie:moderator.cookie})).json()).notifications,0);
});

test('resolving feedback notifies only the opted-in submitter and opens a private receipt',async t=>{
  const {db,env,request,account,finishTasks}=await fixture(t);
  const admin=account('Feedback administrator'),submitter=account('Submitter'),other=account('Other member');
  db.prepare('INSERT INTO media_admins VALUES (?)').run(admin.id);
  const {privateKey}=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  env.ACS_PUSH_PRIVATE=JSON.stringify(await crypto.subtle.exportKey('jwk',privateKey));
  env.ACS_PUSH_PUBLIC='test-public-key';
  const endpoint='https://fcm.googleapis.com/fcm/send/submitter';
  const pushes=[];
  fetch.mock.mockImplementation(async url=>{pushes.push(url);return new Response(null,{status:201});});
  const subscribe=db.prepare('INSERT INTO push_subscriptions(endpoint,user_id,created) VALUES (?,?,?)');
  subscribe.run(endpoint,submitter.id,Date.now());
  subscribe.run('https://fcm.googleapis.com/fcm/send/other',other.id,Date.now());
  const submit=async (who,message,extra={})=>{
    const response=await request('feedback',{cookie:who?.cookie,body:{category:'bug',message,...extra}});
    assert.equal(response.status,200);
    return db.prepare('SELECT id FROM hub_feedback WHERE message=?').get(message).id;
  };
  const accepted=await submit(submitter,'Opted-in submission');
  const declined=await submit(submitter,'Opted-out submission',{notifyOnResolution:false});
  assert.equal((await request('feedback',{body:{category:'bug',message:'Anonymous submission'}})).status,401);
  const guest=await submit(other,'No notification requested',{notifyOnResolution:false});
  assert.equal(db.prepare('SELECT resolution_recipient FROM hub_feedback WHERE id=?').get(declined).resolution_recipient,null);
  const change=(who,id,resolved=true)=>request('admin/feedback/'+id,{cookie:who.cookie,method:'PUT',body:{resolved,reply:resolved?'Thanks for reporting this.':''}});
  assert.equal((await change(other,accepted)).status,403);
  assert.equal((await request('feedback/'+accepted)).status,401);
  assert.equal((await request('feedback/'+accepted,{cookie:other.cookie})).status,404);
  assert.equal((await request('feedback/'+declined,{cookie:submitter.cookie})).status,404);
  const attempts=await Promise.all([change(admin,accepted),change(admin,accepted),change(admin,declined),change(admin,guest)]);
  assert.ok(attempts.every(response=>response.status===200));
  await finishTasks();
  assert.deepEqual(pushes,[endpoint]);
  const emails=[];
  env.RESET_EMAIL={send:async mail=>emails.push(mail)};
  const {deliverNotificationEmails}=await import('../worker/notification-email.js');
  await deliverNotificationEmails(env);
  assert.equal(emails.length,1);
  assert.ok(emails[0].text.includes('#feedback/'+accepted));
  assert.ok(!emails[0].text.includes('Opted-in submission'));
  const path='#feedback/'+accepted;
  const inbox=async who=>(await (await request('inbox',{cookie:who.cookie})).json()).items;
  const notices=(await inbox(submitter)).filter(item=>item.title==='Feedback resolved');
  assert.deepEqual(notices.map(item=>item.path),[path]);
  assert.ok(!notices[0].body.includes('Opted-in submission'));
  assert.ok(!(await inbox(admin)).some(item=>item.path===path));
  assert.deepEqual(await inbox(other),[]);
  const receipt=await (await request('feedback/'+accepted,{cookie:submitter.cookie})).json();
  assert.equal(receipt.message,'Opted-in submission');
  assert.equal(receipt.resolution_reply,'Thanks for reporting this.');
  assert.ok(!emails[0].text.includes(receipt.resolution_reply));
  assert.equal(receipt.resolved_at,notices[0].created);
  await request('inbox/feedback/'+accepted,{cookie:submitter.cookie,body:{}});
  assert.ok((await inbox(submitter)).find(item=>item.path===path).read_at);
  db.prepare("INSERT INTO quiet_hours VALUES (?,0,1439,'UTC')").run(submitter.id);
  assert.equal((await change(admin,accepted,false)).status,200);
  assert.equal((await change(admin,accepted)).status,200);
  assert.equal((await inbox(submitter)).filter(item=>item.path===path).length,2);
  await finishTasks();
  assert.deepEqual(pushes,[endpoint]);
});

test('account export preserves general records and requires approval for community records',async t=>{
  const {db,request}=await fixture(t);
  const registered=await request('auth/register',{body:{email:'export@example.test',password,name:'Export member'}});
  const cookie=accountCookie(registered);
  const {user_id:user}=db.prepare('SELECT user_id FROM accounts WHERE email=?').get('export@example.test');
  const inbox=db.prepare('INSERT INTO notification_inbox VALUES (?,?,?,?,?,?,NULL)');
  inbox.run('community',user,'Private Glimmer','Private caption','#reels/'+randomUUID(),Date.now());
  inbox.run('public',user,'Announcement','Public update','#announcements',Date.now());
  const exportRecords=async()=>{
    const result=await request('auth/export',{cookie,body:{password}});
    assert.equal(result.status,200);
    return result.json();
  };
  const pending=await exportRecords();
  assert.equal(pending.communityExportRequiresApproval,true);
  assert.deepEqual(pending.notification_inbox.map(item=>item.id),['public']);
  assert.equal(pending.direct_messages,undefined);
  assert.equal(pending.groups,undefined);
  assert.equal(pending.profiles[0].name,'Export member');
  db.prepare('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)').run(user,Date.now());
  const approved=await exportRecords();
  assert.equal(approved.communityExportRequiresApproval,undefined);
  assert.deepEqual(new Set(approved.notification_inbox.map(item=>item.id)),new Set(['public','community']));
  assert.deepEqual(approved.direct_messages,[]);
  assert.deepEqual(approved.groups,[]);
});

test('frontend gates community routes and keeps public recordings available when Glimmers are blocked',async t=>{
  for (const page of ['groups','group','invite','messages','direct-message','glimmers','new-glimmer','glimmer-archive','glimmer-reports']) {
    assert.equal(isCommunityPage(page),true,page);
  }
  for (const page of ['home','media','bible','events','announcements','reset-password','profile']) {
    assert.equal(isCommunityPage(page),false,page);
  }
  const makeView=()=>{
    const controls=Object.fromEntries(['state','request','refresh'].map(name=>['[data-access-'+name+']',{hidden:true}]));
    return {innerHTML:'',querySelector:selector=>controls[selector],controls};
  };
  let state='not_requested',writes=0,finishSubmission;
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    assert.equal(url,'/api/community-request');
    if(init.method==='POST'){
      writes++;
      await new Promise(resolve=>{finishSubmission=resolve;});
      state='pending';
    }
    return Response.json({status:state});
  });
  const view=makeView();
  renderCommunityGate(view,{signedIn:false});
  assert.match(view.innerHTML,/Sign in or create an account/);
  await renderCommunityGate(view,{signedIn:true,communityApproved:false});
  assert.match(view.innerHTML,/Request access/);
  assert.doesNotMatch(view.innerHTML,/href="#profile"/);
  const request=view.controls['[data-access-request]'];
  assert.equal(request.hidden,false);
  const submitting=request.onclick();
  assert.equal(request.disabled,true);
  const other=makeView();
  const opening=renderCommunityGate(other,{signedIn:true,communityApproved:false});
  finishSubmission();
  await Promise.all([submitting,opening]);
  assert.equal(writes,1);
  for(const panel of [view,other]){
    assert.equal(panel.controls['[data-access-request]'].hidden,true);
    assert.match(panel.controls['[data-access-state]'].textContent,/Request submitted/);
    assert.equal(panel.controls['[data-access-refresh]'].hidden,false);
  }
  const later=makeView();
  await renderCommunityGate(later,{signedIn:true,communityApproved:false});
  assert.equal(later.controls['[data-access-request]'].hidden,true);
  assert.match(later.controls['[data-access-state]'].textContent,/Request submitted/);
  const recording={id:'recording',title:'Public recording',collection:'Library',reel:true,video:'/recording.mp4'};
  const store=createCatalog({hash:()=>'',request:async path=>{
    if (path==='media') return {items:[recording]};
    throw Object.assign(new Error('Sign in first'),{status:401});
  }});
  assert.equal(await store.load(),true);
  assert.equal(store.status,'');
  assert.equal(store.mediaFor('play','recording').title,'Public recording');
  assert.deepEqual(store.reels,[]);
});

test('push prompting is explicit and checks browser permission before requesting or syncing',async t=>{
  let prompts=0;
  const notifications={permission:'default',requestPermission:async()=>{prompts++;return 'denied';}};
  assert.equal(await requestPushPermission(notifications),'denied');
  notifications.permission='denied';
  assert.equal(await requestPushPermission(notifications),'denied');
  assert.equal(prompts,1);
  notifications.permission='granted';
  assert.equal(await requestPushPermission(notifications),'granted');
  assert.equal(prompts,1);

  const old=Object.getOwnPropertyDescriptor(globalThis,'Notification');
  Object.defineProperty(globalThis,'Notification',{value:notifications,configurable:true});
  t.after(()=>old?Object.defineProperty(globalThis,'Notification',old):delete globalThis.Notification);
  const fetch=t.mock.method(globalThis,'fetch',async()=>Response.json({ok:true}));
  const pushManager={getSubscription:async()=>({endpoint:'https://fcm.googleapis.com/fcm/send/test',toJSON:()=>({keys:{}})})};
  notifications.permission='denied';
  await syncPushSubscription({pushManager});
  assert.equal(fetch.mock.callCount(),0);
  notifications.permission='granted';
  await syncPushSubscription({pushManager});
  assert.equal(fetch.mock.callCount(),1);
});

test('administrators automatically have community access without membership records',async t=>{
  const {db,request,account,emails,configureEmail,finishTasks}=await fixture(t);
  configureEmail();
  const admin=account('AutoAdmin',{verified:false,approved:false});
  const second=account('SecondAdmin',{verified:false,approved:false});
  const member=account('Member',{verified:false,approved:true});
  const pending=account('NoApproval',{verified:true,approved:false});
  const manager=account('OnlyManager',{verified:true,approved:false});
  for(const who of [admin,second]) db.prepare('INSERT INTO media_admins VALUES (?)').run(who.id);
  db.prepare('INSERT INTO account_roles VALUES (?,?)').run(manager.id,'media_manager');
  const as=(who,path,body)=>request(path,{cookie:who.cookie,body});
  assert.deepEqual(await (await as(admin,'auth/status')).json(),{signedIn:true,communityApproved:true});
  for(const path of ['groups','reels','direct-messages']) {
    assert.equal((await as(admin,path)).status,200,path);
    assert.equal((await as(manager,path)).status,403,path);
    assert.equal((await as(pending,path)).status,403,path);
  }
  assert.equal((await as(admin,'groups',{title:'Admin group'})).status,201);
  assert.equal((await as(admin,'direct-message-email')).status,200);
  assert.equal((await as(second,'direct-message-email')).status,200);
  const sent=await as(admin,'direct-messages',{email:member.email,body:'Hello member'});
  assert.equal(sent.status,201,await sent.clone().text());
  const {id}=await sent.json();
  assert.equal((await as(member,'direct-messages/'+id,{body:'Reply'})).status,201);
  assert.equal((await as(member,'direct-messages',{email:second.email,body:'Hello admin'})).status,201);
  assert.equal((await as(admin,'direct-messages',{memberCode:pending.id,body:'Not approved'})).status,404);
  await finishTasks();
  assert.ok(emails.some(e=>e.to===second.email));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM community_memberships WHERE user_id IN (?,?)').get(admin.id,second.id).n,0);
  db.prepare('DELETE FROM media_admins WHERE user_id=?').run(admin.id);
  assert.equal((await as(admin,'direct-messages')).status,403);
  assert.equal((await as(member,'direct-messages/'+id,{body:'After demotion'})).status,404);
});

test('signup needs no verification or email delivery, even when mail is configured',async t=>{
  const {db,request,emails,configureEmail}=await fixture(t);
  for (const name of ['offline','configured']) {
    if(name==='configured') configureEmail();
    const result=await request('auth/register',{body:{email:name+'@example.test',password,name}});
    assert.equal(result.status,201);
    assert.deepEqual(await result.json(),{ok:true});
    const cookie=accountCookie(result);
    assert.deepEqual(await (await request('auth/status',{cookie})).json(),{signedIn:true,communityApproved:false});
    assert.equal((await request('groups',{cookie})).status,403);
    for(const endpoint of ['resend-verification','verify-email']) assert.equal((await request('auth/'+endpoint,{cookie,body:{}})).status,404);
  }
  assert.equal(emails.length,0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM account_email_verification').get().n,0);
});


test('community requests are private, idempotent, and cleared by administrator approval',async t=>{
  const {db,env,request,account,finishTasks}=await fixture(t);
  const member=account('Applicant',{verified:false}),admin=account('Reviewer',{verified:false}),manager=account('Manager',{verified:false});
  db.prepare('INSERT INTO media_admins VALUES (?)').run(admin.id);
  db.prepare('INSERT INTO account_roles VALUES (?,?)').run(manager.id,'media_manager');
  const queue='admin/community-membership?pending=1';
  assert.deepEqual(await (await request('push/community-requests',{cookie:admin.cookie})).json(),{enabled:true});
  assert.equal((await request('push/community-requests',{cookie:member.cookie})).status,403);
  assert.deepEqual(await (await request('push/community-requests',{cookie:admin.cookie,body:{enabled:false}})).json(),{enabled:false});
  assert.deepEqual(await (await request('push/community-requests',{cookie:admin.cookie})).json(),{enabled:false});
  assert.equal((await request('community-request')).status,401);
  assert.equal((await request(queue,{cookie:member.cookie})).status,403);
  assert.equal((await request(queue,{cookie:manager.cookie})).status,403);
  assert.deepEqual(await (await request('community-request',{cookie:member.cookie})).json(),{status:'not_requested'});
  for(let i=0;i<2;i++) assert.deepEqual(await (await request('community-request',{cookie:member.cookie,body:{userId:admin.id}})).json(),{status:'pending'});
  assert.equal((await request('groups',{cookie:member.cookie})).status,403);
  await finishTasks();
  const {items}=await (await request('inbox',{cookie:admin.cookie})).json();
  assert.deepEqual(items.map(item=>item.path),['#admin/membership/'+member.id]);
  const {requests}=await (await request(queue+'&focus='+member.id,{cookie:admin.cookie})).json();
  assert.equal(requests.length,1);assert.equal(requests[0].code,member.id);
  const {privateKey}=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  env.ACS_PUSH_PRIVATE=JSON.stringify(await crypto.subtle.exportKey('jwk',privateKey));
  env.ACS_PUSH_PUBLIC='test-public-key';
  const deliveries=[];
  fetch.mock.mockImplementation(async url=>{deliveries.push(url);return new Response(null,{status:201});});
  const subscribe=db.prepare('INSERT INTO push_subscriptions(endpoint,user_id,created) VALUES(?,?,?)');
  const endpoint='https://fcm.googleapis.com/fcm/send/applicant';
  subscribe.run(endpoint,member.id,Date.now());
  subscribe.run('https://fcm.googleapis.com/fcm/send/manager',manager.id,Date.now());
  for(let i=0;i<2;i++){
    assert.equal((await request('admin/community-membership',{cookie:admin.cookie,method:'PUT',body:{code:member.id,approved:true}})).status,200);
  }
  await finishTasks();
  assert.deepEqual(deliveries,[endpoint]);
  assert.deepEqual(db.prepare("SELECT user_id FROM notification_emails WHERE category='approval'").all().map(row=>row.user_id),[member.id]);
  const notices=await (await request('inbox',{cookie:member.cookie})).json();
  assert.deepEqual(notices.items.map(({title,path})=>[title,path]),[['Community access approved','#home']]);
  assert.equal((await (await request('inbox',{cookie:manager.cookie})).json()).items.length,0);
  assert.deepEqual(await (await request(queue,{cookie:admin.cookie})).json(),{requests:[]});
  assert.deepEqual(await (await request('community-request',{cookie:member.cookie})).json(),{status:'approved'});
  assert.equal((await request('groups',{cookie:member.cookie})).status,200);
  assert.deepEqual(await (await request('community-request',{cookie:admin.cookie,body:{}})).json(),{status:'approved'});
  assert.equal(db.prepare('SELECT count(*) AS n FROM community_access_requests').get().n,0);
});


test('header unread counts include joined groups and exclude own and non-member messages',async t=>{
  const {db,request,account}=await fixture(t);
  const alice=account('BadgeAlice'),bob=account('BadgeBob'),carol=account('BadgeCarol');
  const created=await request('groups',{cookie:alice.cookie,body:{title:'Badge group'}});
  assert.equal(created.status,201);
  const {id}=await created.json();
  db.prepare('INSERT INTO members VALUES (?,?,?)').run(id,bob.id,Date.now());
  db.prepare('INSERT INTO messages(group_id,user_id,body,created) VALUES (?,?,?,?)').run(id,alice.id,'First',Date.now());
  const message=db.prepare('INSERT INTO messages(group_id,user_id,body,created) VALUES (?,?,?,?)').run(id,bob.id,'Reply',Date.now());
  const badge=async who=>(await (await request('message-unread',{cookie:who.cookie})).json());
  assert.deepEqual(await badge(alice),{direct:0,groups:1,total:1});
  assert.deepEqual(await badge(bob),{direct:0,groups:1,total:1});
  assert.deepEqual(await badge(carol),{direct:0,groups:0,total:0});
  assert.equal((await request('groups/'+id+'/read',{cookie:alice.cookie,body:{id:Number(message.lastInsertRowid)}})).status,200);
  assert.deepEqual(await badge(alice),{direct:0,groups:0,total:0});
});

test('reading seven group messages clears their bell notices and preserves four unrelated notices',async t=>{
  const {db,request,account,finishTasks}=await fixture(t);
  const sender=account('Group sender'),reader=account('Group reader');
  const group=await request('groups',{cookie:sender.cookie,body:{title:'Staff'}});
  const {id}=await group.json();
  db.prepare('INSERT INTO members VALUES (?,?,?)').run(id,reader.id,Date.now());
  for(let i=0;i<4;i++){
    db.prepare('INSERT INTO notification_inbox VALUES (?,?,?,?,?,?,NULL)').run(randomUUID(),reader.id,'Notice','Text','#events',Date.now());
  }
  const path='groups/'+id;
  for(let i=0;i<7;i++){
    const result=await request(path+'/messages',{cookie:sender.cookie,body:{body:'Message '+i}});
    assert.equal(result.status,201,await result.text());
  }
  await finishTasks();
  const counts=async()=>(await (await request('notification-unread',{cookie:reader.cookie})).json());
  assert.deepEqual(await counts(),{total:7,notifications:11,announcements:0,deviceTotal:11});
  const thread=await (await request(path+'/messages',{cookie:reader.cookie})).json();
  assert.equal((await request(path+'/read',{cookie:reader.cookie,body:{through:thread.peer.newestUnread}})).status,200);
  assert.deepEqual(await counts(),{total:0,notifications:4,announcements:0,deviceTotal:4});
});

test('group conversations support shared leader pins, live interactions, and private attachment retries and cleanup',async t=>{
  const {db,env,request,account,advance,finishTasks}=await fixture(t);
  const leader=account('ChatLeader'),member=account('ChatMember'),outsider=account('ChatOutsider');
  const as=(who,path,body,method)=>request(path,{cookie:who.cookie,body,method});
  const ok=async(response,status=200)=>{
    assert.equal(response.status,status,await response.clone().text());
    return response.json();
  };
  const {id}=await ok(await as(leader,'groups',{title:'Group parity'}),201);
  const base='groups/'+id;
  await ok(await as(member,base+'/join',{}));
  const senderFrame={x:40,y:60,zoom:125};
  db.prepare('INSERT INTO profile_avatars VALUES (?,?,?,?,?)')
    .run(leader.id,'','aGVsbG8=','image/png',JSON.stringify(senderFrame));
  db.prepare('INSERT INTO profile_avatars VALUES (?,?,?,?,?)').run(member.id,'🌿','','','');
  const first=(await ok(await as(leader,base+'/messages',{body:'Original text'}),201)).id;
  const reply=(await ok(await as(member,base+'/messages',{body:'Reply',replyTo:first}),201)).id;
  const notes=async(who,query='')=>ok(await as(who,base+'/messages'+query));
  const initial=(await notes(member)).messages;
  assert.equal(initial[1].reply.body,'Original text');
  assert.equal(initial[0].name,'ChatLeader');
  assert.deepEqual(initial[0].senderAvatar.frame,senderFrame);
  assert.deepEqual(initial[1].senderAvatar,{emoji:'🌿',photo:'',frame:null});
  const avatar=initial[0].senderAvatar.photo.slice('/api/'.length);
  assert.match(avatar,/\/member-avatar\?member=\d+$/);
  assert.equal(await (await as(member,avatar)).text(),'hello');
  assert.equal((await as(outsider,avatar)).status,404);
  assert.equal((await notes(member)).peer.newestUnread,first);
  assert.equal((await notes(leader)).peer.newestUnread,reply);
  await finishTasks();
  const noticePath='#messages/'+id+'/'+first;
  assert.equal(db.prepare('SELECT read_at FROM notification_inbox WHERE user_id=? AND path=?').get(member.id,noticePath).read_at,null);
  await ok(await as(member,base+'/read',{through:first}));
  assert.equal(db.prepare('SELECT read_at FROM notification_inbox WHERE user_id=? AND path=?').get(member.id,noticePath).read_at,Date.now());
  assert.equal(db.prepare('SELECT read_at FROM notification_inbox WHERE user_id=? AND path=?').get(leader.id,'#messages/'+id+'/'+reply).read_at,null);

  assert.equal((await notes(member)).peer.newestUnread,null);
  assert.equal((await as(outsider,base+'/messages')).status,403);
  assert.equal((await as(member,base+'/message?message='+first,{body:'Other editor'},'PATCH')).status,404);
  const pinned=(who,id,pinned)=>as(who,base+'/pins',{id,pinned},'PUT');
  assert.equal((await pinned(member,first,true)).status,403);
  await ok(await pinned(leader,first,true));
  advance(1);
  await ok(await pinned(leader,reply,true));
  await ok(await pinned(leader,first,true));
  const pins=async()=> (await ok(await as(member,base+'/pins'))).pins.map(pin=>pin.id);
  assert.deepEqual(await pins(),[reply,first]);
  const edit=await ok(await as(leader,base+'/message?message='+first,{body:'Edited text',expectedBody:initial[0].body},'PATCH'));
  assert.ok(edit.message.edited_at);
  assert.equal((await as(leader,base+'/message?message='+first,{body:'Stale draft',expectedBody:initial[0].body},'PATCH')).status,409);
  const reaction=await ok(await as(member,base+'/message?message='+first,{reaction:'heart'},'PUT'));
  assert.equal(reaction.message.reactions[0].mine,1);
  assert.equal((await notes(member)).messages[1].reply.body,'Edited text');
  const live=await notes(member,'?after='+reply+'&since=0');
  assert.deepEqual(live.messages,[]);
  assert.equal(live.updates[0].reactions[0].reaction,'heart');
  assert.equal(live.updates[0].body,'Edited text');
  assert.equal(live.updates[0].senderAvatar.photo,initial[0].senderAvatar.photo);
  await ok(await as(member,base+'/message?message='+first,{reaction:null},'PUT'));
  assert.equal((await notes(leader,'?since='+live.revision)).updates[0].reactions.length,0);
  assert.equal((await as(outsider,base+'/pins')).status,403);

  const objects=new Map();
  env.MEDIA_BUCKET={put:async(key,bytes)=>objects.set(key,bytes),get:async key=>({body:objects.get(key)})};
  const upload=new FormData();
  const original=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=','base64');
  upload.set('attachment',new File([original],'pixel.png',{type:'image/png'}));
  upload.set('clientToken',randomUUID());
  const photo=(await ok(await as(member,base+'/messages',upload),201)).id;
  assert.equal((await ok(await as(member,base+'/messages',upload),201)).id,photo);
  assert.equal(objects.size,1);
  const downloaded=await as(leader,base+'/attachment?message='+photo);
  assert.equal(downloaded.headers.get('content-type'),'image/png');
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),original);
  assert.equal((await as(outsider,base+'/attachment?message='+photo)).status,403);
  await ok(await pinned(leader,photo,true));
  assert.equal((await as(member,base+'/message?message='+photo,undefined,'DELETE')).status,200);
  assert.equal((await as(leader,base+'/attachment?message='+photo)).status,404);
  assert.deepEqual(await pins(),[reply,first]);
  assert.equal(db.prepare('SELECT id FROM pending_media_deletions').get().id,[...objects.keys()][0]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM group_message_uploads').get().n,0);
  assert.equal((await notes(leader)).messages.at(-1).body,'Message deleted');
  await finishTasks();
});

test('chat accepts PDF and plain text attachments and binds offline reads to the active account',async t=>{
  const {env,request,account}=await fixture(t);
  const leader=account('PdfLeader'),member=account('PdfMember'),outsider=account('PdfOutsider');
  const as=(who,path,body,headers)=>request(path,{cookie:who.cookie,body,headers});
  const group=await as(leader,'groups',{title:'Documents',memberCodes:[member.id]});
  assert.equal(group.status,201);
  const path='groups/'+(await group.json()).id;
  const files=new Map();
  env.MEDIA_BUCKET={put:async(key,data)=>files.set(key,data),get:async key=>({body:files.get(key)})};
  const upload=(content,name,type)=>{
    const form=new FormData();
    form.set('attachment',new Blob([content],{type}),name);
    return as(leader,path+'/messages',form);
  };
  assert.equal((await upload('not a PDF','test.pdf','application/pdf')).status,400);
  for(const [content,name,type] of [['%PDF-1.7\n%%EOF','document.pdf','application/pdf'],['Notes','notes.txt','text/plain']]){
    const sent=await upload(content,name,type);
    assert.equal(sent.status,201,await sent.clone().text());
    const attachment=path+'/attachment?message='+(await sent.json()).id;
    const received=await as(member,attachment,undefined,{'X-ACS-Device-Account':member.id});
    assert.equal(received.headers.get('content-type'),type);
    assert.match(received.headers.get('content-disposition'),/^inline;/);
    assert.equal(await received.text(),content);
    assert.equal((await as(outsider,attachment)).status,403);
    assert.equal((await as(member,attachment,undefined,{'X-ACS-Device-Account':leader.id})).status,401);
  }
});

test('chat mentions notify the intended group members and custom emoji sync in both chat types',async t=>{
  const {db,request,account,finishTasks}=await fixture(t);
  const alice=account('Alice'),bob=account('Bob'),carol=account('Carol'),outsider=account('Outsider');
  const as=(who,path,body,method)=>request(path,{cookie:who.cookie,body,method});
  const ok=async(response,status=200)=>{
    assert.equal(response.status,status,await response.clone().text());
    return response.json();
  };
  const {id}=await ok(await as(alice,'groups',{title:'Study chat'}),201);
  const base='groups/'+id;
  await ok(await as(bob,base+'/join',{}));
  await ok(await as(carol,base+'/join',{}));
  const initial=await ok(await as(alice,base+'/messages'));
  assert.deepEqual(initial.mentionChoices.map(choice=>choice.token).sort(),['@Bob','@Carol','@all']);
  const text='Hi @Bob. Email me at box@all.example or ask @Outsider.';
  const clientToken=randomUUID();
  const {id:message}=await ok(await as(alice,base+'/messages',{body:text,clientToken}),201);
  await ok(await as(alice,base+'/messages',{body:text,clientToken}),201);
  await finishTasks();
  const inbox=who=>db.prepare('SELECT body FROM notification_inbox WHERE user_id=? AND path GLOB ? ORDER BY rowid').all(who.id,'#messages/'+id+'/*').map(row=>row.body);
  assert.deepEqual(inbox(bob),['You were mentioned']);
  assert.deepEqual(inbox(carol),['New group message']);
  assert.deepEqual(inbox(alice),[]);
  assert.deepEqual(inbox(outsider),[]);
  let thread=await ok(await as(bob,base+'/messages'));
  assert.deepEqual(thread.messages[0].mentions.map(({start,end})=>text.slice(start,end)),['@Bob']);
  await ok(await as(alice,base+'/messages',{body:'Reminder for @all!'}),201);
  await finishTasks();
  assert.deepEqual(inbox(bob),['You were mentioned','Everyone was mentioned']);
  assert.deepEqual(inbox(carol),['New group message','Everyone was mentioned']);

  const groupAction=base+'/message?message='+message;
  await ok(await as(alice,groupAction,{body:'Edited for @Carol'},'PATCH'));
  assert.deepEqual(inbox(carol),['New group message','Everyone was mentioned']);
  await ok(await as(bob,groupAction,{reaction:'🔥'},'PUT'));
  thread=await ok(await as(alice,base+'/messages'));
  await ok(await as(bob,groupAction,{reaction:'🧑🏽‍💻'},'PUT'));
  const groupDelta=await ok(await as(alice,base+'/messages?since='+thread.revision));
  assert.equal(groupDelta.updates[0].reactions[0].reaction,'🧑🏽‍💻');
  assert.equal((await as(bob,groupAction,{reaction:'🔥✨'},'PUT')).status,400);

  const {id:direct}=await ok(await as(alice,'direct-messages',{email:bob.email,body:'@Bob hi'}),201);
  const directPath='direct-messages/'+direct;
  const directThread=await ok(await as(alice,directPath));
  assert.deepEqual(directThread.messages[0].mentions,[{start:0,end:4}]);
  assert.deepEqual(directThread.mentionChoices.map(choice=>choice.token),['@all','@Bob']);
  const directAction=directPath+'/message?message='+directThread.messages[0].id;
  const added=await ok(await as(bob,directAction,{reaction:'🇺🇸'},'PUT'));
  assert.equal(added.message.reactions[0].reaction,'🇺🇸');
  await ok(await as(bob,directAction,{reaction:'✨'},'PUT'));
  const directDelta=await ok(await as(alice,directPath+'?since='+added.message.revision));
  assert.equal(directDelta.updates[0].reactions[0].reaction,'✨');
  await ok(await as(bob,directAction,{reaction:null},'PUT'));
  assert.deepEqual((await ok(await as(alice,directAction))).message.reactions,[]);
  await finishTasks();
});

test('chat search finds names and old messages across accessible conversations only',async t=>{
  const {db,request,account,finishTasks}=await fixture(t);
  const alice=account('Alice'),bob=account('Bob'),carol=account('Carol'),outsider=account('Outsider');
  const as=(who,path,body)=>request(path,{cookie:who?.cookie,body});
  const direct=(first,second)=>{
    const id=randomUUID();
    db.prepare('INSERT INTO direct_conversations(id,first_user,second_user) VALUES (?,?,?)').run(id,...[first.id,second.id].sort());
    return id;
  };
  const message=(id,sender,body,deleted=null)=>db.prepare(
    'INSERT INTO direct_messages(conversation_id,sender_id,body,created,deleted_at) VALUES (?,?,?,?,?) RETURNING id'
  ).get(id,sender.id,body,Date.now(),deleted).id;
  const thread=direct(alice,bob);
  const match=message(thread,bob,'An older message with a Unique 100% phrase');
  message(thread,bob,'A recent unrelated message');
  message(thread,bob,'Deleted keyword',Date.now());
  message(direct(carol,outsider),outsider,'Unique 100% private');
  for(let i=0;i<43;i++){
    const peer=account('Peer'+i);
    message(direct(alice,peer),peer,'Other chatter');
  }
  const group=async(owner,title)=>{
    const created=await as(owner,'groups',{title,visibility:'invite'});
    assert.equal(created.status,201);
    return (await created.json()).id;
  };
  const ownGroup=await group(alice,'Study Circle'),otherGroup=await group(carol,'Private Circle');
  assert.equal((await as(alice,'groups/'+ownGroup+'/messages',{body:'A unique 100% group message'})).status,201);
  assert.equal((await as(carol,'groups/'+otherGroup+'/messages',{body:'Unique 100% private'})).status,201);
  await finishTasks();

  const search=async(who,q,offset=0)=>{
    const response=await as(who,'chat-search?'+new URLSearchParams({q,offset}));
    assert.equal(response.status,200,await response.clone().text());
    return response.json();
  };
  assert.ok([401,403].includes((await request('chat-search?q=unique')).status));
  assert.ok(!(await (await as(alice,'direct-messages')).json()).conversations.some(item=>item.id===thread));
  const {chats}=await search(alice,'unique 100%');
  assert.deepEqual(chats.map(item=>item.id).sort(),[thread,ownGroup].sort());
  assert.equal(chats.find(item=>item.kind==='direct').messageId,match);
  assert.match(chats.find(item=>item.kind==='direct').preview,/older message/);
  assert.deepEqual((await search(alice,'deleted keyword')).chats,[]);
  assert.equal((await search(alice,'bOB')).chats[0].id,thread);
  assert.equal((await search(alice,'Study Circle')).chats[0].id,ownGroup);
  assert.deepEqual((await search(outsider,'Study Circle')).chats,[]);
  const first=await search(alice,'Peer');
  const second=await search(alice,'Peer',first.nextOffset);
  assert.equal(new Set([...first.chats,...second.chats].map(item=>item.id)).size,43);
  assert.equal(second.nextOffset,null);
});

test('chat attachments are filtered, paged across chat kinds, and visible only to active participants',async t=>{
  const {db,request,account}=await fixture(t);
  const alice=account('Alice'),bob=account('Bob'),carol=account('Carol'),pending=account('Pending',{approved:false});
  const as=(who,path,body)=>request(path,{cookie:who?.cookie,body});
  const chat=async (owner,title)=>(await (await as(owner,'groups',{title,visibility:'invite'})).json()).id;
  const group=await chat(bob,'Study Circle'),unjoined=await chat(carol,'Private Circle');
  assert.equal((await as(alice,'groups/'+group+'/join',{})).status,200);
  const direct=(first,second)=>{
    const id=randomUUID();
    db.prepare('INSERT INTO direct_conversations(id,first_user,second_user) VALUES (?,?,?)').run(id,...[first.id,second.id].sort());
    return id;
  };
  const thread=direct(alice,bob),foreign=direct(bob,carol);
  const addGroup=db.prepare(`INSERT INTO messages(group_id,user_id,body,created,attachment_key,attachment_mime,deleted_at)
    VALUES (?,?,?, ?,?,?,?)`);
  const addDirect=db.prepare(`INSERT INTO direct_messages(conversation_id,sender_id,body,created,attachment_key,attachment_mime,deleted_at)
    VALUES (?,?,?, ?,?,?,?)`);
  const now=Date.now();
  for(let i=0;i<19;i++) addGroup.run(group,alice.id,'Group photo '+i,now,'group-key-'+i,'image/jpeg',null);
  for(let i=0;i<19;i++) addDirect.run(thread,bob.id,'Direct photo '+i,now,'direct-key-'+i,'image/jpeg',null);
  addDirect.run(thread,alice.id,'Audio note',now+1,'voice-key','audio/ogg',null);
  addDirect.run(thread,bob.id,'Deleted photo',now+2,'deleted-key','image/jpeg',now+3);
  addDirect.run(thread,bob.id,'Plain message',now+2,null,null,null);
  addDirect.run(foreign,carol.id,'Private document',now+5,'foreign-key','application/pdf',null);
  addGroup.run(unjoined,carol.id,'Private video',now+5,'private-key','video/mp4',null);
  const list=async (who,params={})=>{
    const response=await as(who,'chat-attachments?'+new URLSearchParams(params));
    assert.equal(response.status,200,await response.clone().text());
    assert.equal(response.headers.get('cache-control'),'no-store');
    return response.json();
  };

  assert.equal((await as(null,'chat-attachments')).status,401);
  assert.equal((await as(pending,'chat-attachments')).status,403);
  assert.equal((await as(alice,'chat-attachments?kind=direct&id='+foreign)).status,404);
  assert.equal((await as(alice,'chat-attachments?kind=group&id='+unjoined)).status,404);
  assert.equal((await as(alice,'chat-attachments?before=bad')).status,400);
  assert.equal((await as(alice,'chat-attachments?kind=direct')).status,400);
  const first=await list(alice);
  assert.equal(first.attachments.length,30);
  assert.equal(first.attachments[0].body,'Audio note');
  assert.equal(first.attachments[0].sender,'You');
  const second=await list(alice,{before:first.nextBefore});
  const all=[...first.attachments,...second.attachments];
  assert.equal(second.nextBefore,null);
  assert.equal(all.length,39);
  assert.equal(new Set(all.map(item=>item.kind+'/'+item.messageId)).size,39);
  assert.ok(all.every(item=>[group,thread].includes(item.id)&&!('attachment_key' in item)));
  const groupResult=await list(alice,{kind:'group',id:group,type:'photos'});
  assert.equal(groupResult.chat.title,'Study Circle');
  assert.equal(groupResult.attachments.length,19);
  const audio=await list(alice,{kind:'direct',id:thread,type:'audio'});
  assert.equal(audio.chat.title,'Bob');
  assert.deepEqual(audio.attachments.map(item=>item.body),['Audio note']);
  assert.deepEqual((await list(alice,{type:'documents'})).attachments,[]);
  assert.equal((await list(bob,{type:'documents'})).attachments[0].body,'Private document');
  db.prepare('DELETE FROM members WHERE group_id=? AND user_id=?').run(group,alice.id);
  assert.ok((await list(alice)).attachments.every(item=>item.kind==='direct'));
  db.prepare('DELETE FROM community_memberships WHERE user_id=?').run(alice.id);
  assert.equal((await as(alice,'chat-attachments?kind=direct&id='+thread)).status,403);
});

test('direct chat mutes are private and suppress push, email and retries for that conversation',async t=>{
  const {db,env,request,account,configureEmail,emails,finishTasks,advance}=await fixture(t);
  const alice=account('Alice'),bob=account('Bob'),carol=account('Carol');
  const as=(who,path,body,method)=>request(path,{cookie:who.cookie,body,method});
  const start=async sender=>{
    const response=await as(sender,'direct-messages',{email:bob.email,body:'Hello'});
    assert.equal(response.status,201);
    const {id}=await response.json();
    return {id,path:'direct-messages/'+id};
  };
  const first=await start(alice),second=await start(carol);
  await finishTasks();

  configureEmail();
  const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  env.ACS_PUSH_PRIVATE=JSON.stringify(await crypto.subtle.exportKey('jwk',keys.privateKey));
  env.ACS_PUSH_PUBLIC='test-public-key';
  const endpoint='https://fcm.googleapis.com/fcm/send/bob';
  db.prepare('INSERT INTO push_subscriptions(endpoint,user_id,created) VALUES (?,?,?)').run(endpoint,bob.id,1);
  const deliveries=[];
  const emailFetcher=globalThis.fetch;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(url!==endpoint)return emailFetcher(url,options);
    deliveries.push(url);
    return new Response(null,{status:201});
  });
  const recipient={endpoint,user_id:bob.id,created:1};
  const scope='direct:'+first.id;
  const queue=()=>enqueuePushRetry(env,recipient,'messages',scope,new PushProviderError(503));
  await queue();
  const mute=muted=>as(bob,first.path+'/notifications',{muted},'PUT');
  assert.equal((await as(carol,first.path+'/notifications',{muted:true},'PUT')).status,404);
  assert.equal((await mute('true')).status,400);
  assert.deepEqual(await (await mute(true)).json(),{muted:true});
  await queue();
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM push_retries').get().count,0);
  assert.equal((await (await as(alice,first.path)).json()).peer.notificationsMuted,false);
  assert.equal((await (await as(bob,first.path)).json()).peer.notificationsMuted,true);

  assert.equal((await as(alice,first.path,{body:'@all while muted'})).status,201);
  await finishTasks();
  assert.deepEqual([deliveries.length,emails.length],[0,0]);
  const {conversations}=await (await as(bob,'direct-messages')).json();
  assert.equal(conversations.find(item=>item.id===first.id).unread,2);
  assert.equal(conversations.find(item=>item.id===first.id).notificationsMuted,true);
  assert.equal(conversations.find(item=>item.id===second.id).notificationsMuted,false);

  assert.equal((await as(carol,second.path,{body:'Other conversation'})).status,201);
  await finishTasks();
  assert.deepEqual([deliveries.length,emails.length],[1,1]);
  assert.equal(emails[0].to,bob.email);

  db.prepare(`INSERT INTO push_retries(id,endpoint,user_id,subscription_created,category,scope_id,due,expires)
    VALUES (?,?,?,1,'messages',?,?,?)`).run(randomUUID(),endpoint,bob.id,scope,Date.now(),Date.now()+3600000);
  assert.equal(await drainPushRetries(env,()=>assert.fail('Muted retry delivered')),1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM push_retries').get().count,0);

  advance(advanceWindow);
  assert.deepEqual(await (await mute(false)).json(),{muted:false});
  assert.equal((await as(alice,first.path,{body:'Alerts restored'})).status,201);
  await finishTasks();
  assert.deepEqual([deliveries.length,emails.length],[2,2]);
});

test('group mutes suppress push, inbox alerts and queued retries while preserving chat unread counts',async t=>{
  const {db,env,request,account,finishTasks}=await fixture(t);
  const leader=account('Leader'),bob=account('Bob'),carol=account('Carol'),outsider=account('Outsider');
  const as=(who,path,body,method)=>request(path,{cookie:who.cookie,body,method});
  const startGroup=async title=>{
    const response=await as(leader,'groups',{title});
    assert.equal(response.status,201);
    const {id}=await response.json(),path='groups/'+id;
    for(const member of [bob,carol])assert.equal((await as(member,path+'/join',{})).status,200);
    return {id,path};
  };
  const first=await startGroup('First group'),second=await startGroup('Second group');
  const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  env.ACS_PUSH_PRIVATE=JSON.stringify(await crypto.subtle.exportKey('jwk',keys.privateKey));
  env.ACS_PUSH_PUBLIC='test-public-key';
  const pushes=[];
  t.mock.method(globalThis,'fetch',async url=>{pushes.push(new URL(url).pathname.split('/').at(-1));return new Response(null,{status:201});});
  const endpoint=name=>'https://fcm.googleapis.com/fcm/send/'+name;
  for(const [name,member] of [['bob',bob],['carol',carol]]){
    db.prepare('INSERT INTO push_subscriptions(endpoint,user_id,created) VALUES (?,?,?)').run(endpoint(name),member.id,1);
  }
  for(const group of [first,second]){
    db.prepare(`INSERT INTO push_retries(id,endpoint,user_id,subscription_created,category,scope_id,due,expires)
      VALUES (?,?,?,1,'messages',?,?,?)`).run(randomUUID(),endpoint('bob'),bob.id,group.id,Date.now()+300000,Date.now()+3600000);
  }
  const mute=(who,group,muted)=>as(who,group.path+'/notifications',{muted},'PUT');
  assert.equal((await mute(outsider,first,true)).status,403);
  assert.equal((await mute(bob,first,'true')).status,400);
  assert.deepEqual(await (await mute(bob,first,true)).json(),{muted:true});
  assert.deepEqual(await (await mute(bob,first,true)).json(),{muted:true});
  assert.deepEqual(db.prepare('SELECT scope_id FROM push_retries').all().map(row=>row.scope_id),[second.id]);
  assert.equal((await (await as(bob,first.path)).json()).notificationsMuted,true);
  assert.equal((await (await as(carol,first.path)).json()).notificationsMuted,false);
  const send=async(group,body)=>{
    assert.equal((await as(leader,group.path+'/messages',{body})).status,201);
    await finishTasks();
  };
  await send(first,'@all, check this');
  await send(first,'@Bob, check this too');
  assert.deepEqual(pushes,['carol','carol']);
  const inbox=(who,group)=>db.prepare('SELECT body FROM notification_inbox WHERE user_id=? AND path GLOB ? ORDER BY rowid').all(who.id,'#messages/'+group.id+'/*').map(row=>row.body);
  assert.deepEqual(inbox(bob,first),[]);
  assert.deepEqual(inbox(carol,first),['Everyone was mentioned','New group message']);
  await send(second,'Still active');
  assert.deepEqual(pushes.slice(2).sort(),['bob','carol']);
  const {groups}=await (await as(bob,'groups')).json();
  assert.equal(groups.find(group=>group.id===first.id).unread,2);
  const thread=await (await as(bob,first.path+'/messages')).json();
  assert.equal(thread.peer.notificationsMuted,true);
  assert.equal(thread.messages.length,2);
  assert.deepEqual(await (await mute(bob,first,false)).json(),{muted:false});
  await send(first,'@Bob, alerts resume');
  assert.deepEqual(inbox(bob,first),['You were mentioned']);
});

test('group leaders can set, replace and remove a private group picture',async t=>{
  const {db,request,account}=await fixture(t);
  const leader=account('Leader'),member=account('Member'),outsider=account('Outsider');
  const as=(who,path,body,method)=>request(path,{cookie:who.cookie,body,method});
  const start='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';
  const replacement=(await readFile('public/assets/acs-icon.png')).toString('base64');
  const picture=bytes=>'data:image/png;base64,'+bytes;
  const created=await as(leader,'groups',{title:'Private study',visibility:'invite',picture:picture(start)});
  assert.equal(created.status,201,await created.clone().text());
  const {id}=await created.json(), path='groups/'+id;
  assert.equal((await (await as(leader,path)).json()).picture,'/api/'+path+'/picture');
  assert.equal((await (await as(outsider,path)).json()).picture,'');
  assert.equal((await as(outsider,path+'/picture')).status,404);
  assert.equal((await as(member,path+'/join',{})).status,200);
  const first=await as(member,path+'/picture');
  assert.equal(first.headers.get('Cache-Control'),'private, no-store');
  assert.equal(Buffer.from(await first.arrayBuffer()).toString('base64'),start);
  assert.equal((await as(member,path+'/details',{title:'Private study',picture:null})).status,403);
  const updated=await as(leader,path+'/details',{title:'Updated study',picture:picture(replacement)});
  assert.equal(updated.status,200,await updated.clone().text());
  assert.equal(Buffer.from(await (await as(member,path+'/picture')).arrayBuffer()).toString('base64'),replacement);
  assert.equal((await (await as(member,path+'/messages')).json()).peer.photo,'/api/'+path+'/picture');
  const invalid=await as(leader,path+'/details',{title:'Invalid study',picture:'data:image/png;base64,aW52YWxpZA=='});
  assert.equal(invalid.status,400);
  assert.equal((await (await as(member,path)).json()).title,'Updated study');
  assert.equal((await as(leader,path+'/details',{title:'Updated study',picture:null})).status,200);
  assert.equal((await as(member,path+'/picture')).status,404);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM group_pictures').get().n,0);
});

test('group leaders can independently delegate adding members and editing settings',async t=>{
  const {env,db,request,account}=await fixture(t);
  const leader=account('Leader'),member=account('Member'),guest=account('Guest'),other=account('Other');
  const pending=account('Pending',{approved:false});
  const as=(who,path,body)=>request(path,{cookie:who.cookie,body});
  const {id}=await (await as(leader,'groups',{title:'Study group',capacity:3,visibility:'invite'})).json();
  const path='groups/'+id;
  assert.deepEqual((await (await as(leader,'groups?chat=1')).json()).groups[0].avatars,[]);
  const save=(who,fields)=>as(who,path+'/details',{title:'Study group',...fields});
  const add=(who,email)=>as(who,path+'/add-member',{email});
  const capabilities=async who=>{
    const {peer}=await (await as(who,path+'/messages')).json();
    return [peer.canAddMembers,peer.canEditSettings];
  };
  assert.equal((await as(member,path+'/join',{})).status,200);
  assert.deepEqual(await capabilities(leader),[true,true]);
  assert.deepEqual(await capabilities(member),[false,false]);
  assert.equal((await add(member,guest.email)).status,403);
  assert.equal((await save(member,{title:'Unauthorized rename'})).status,403);

  assert.equal((await save(leader,{membersCanAdd:true})).status,200);
  assert.deepEqual(await capabilities(member),[true,false]);
  assert.equal((await save(member,{title:'Still unauthorized'})).status,403);
  assert.equal((await add(guest,other.email)).status,403);
  assert.equal((await add(member,pending.email)).status,404);
  assert.equal((await add(member,guest.email.toUpperCase())).status,201);
  assert.equal((await add(member,guest.email)).status,200);
  assert.equal((await add(member,other.email)).status,409);
  assert.equal((await as(guest,path+'/messages')).status,200);

  assert.equal((await save(leader,{membersCanAdd:false,membersCanEdit:true})).status,200);
  assert.deepEqual(await capabilities(member),[false,true]);
  assert.equal((await add(member,other.email)).status,403);
  assert.equal((await save(member,{membersCanAdd:true,title:'Permission bypass'})).status,403);
  assert.equal((await as(member,path+'/leadership',{member:guest.id,leader:true})).status,403);
  assert.equal((await as(member,path+'/deletion',{operation:'request'})).status,403);
  const photo='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';
  assert.equal((await save(member,{title:'Renamed study',picture:'data:image/png;base64,'+photo})).status,200);
  assert.equal((await (await as(leader,path)).json()).title,'Renamed study');
  assert.equal((await (await as(guest,path+'/picture')).arrayBuffer()).byteLength,Buffer.from(photo,'base64').length);

  const addAvatar=db.prepare('INSERT INTO profile_avatars VALUES (?,?,?,?,?)');
  for(const who of [member,guest])addAvatar.run(who.id,'',photo,'image/png','');
  const {groups:[chatGroup]}=await (await as(member,'groups?chat=1')).json();
  assert.deepEqual(chatGroup.avatars.map(avatar=>avatar.name),['Leader','Guest']);
  const avatarPath=chatGroup.avatars[1].photo.slice('/api/'.length);
  db.prepare('INSERT INTO profile_photo_originals VALUES (?,?,?,?)').run(guest.id,'profile-photo-guest','image/jpeg',8);
  env.MEDIA_BUCKET={get:async key=>key==='profile-photo-guest'?{body:'original'}:null};
  assert.equal(await (await as(member,avatarPath+'&original=1')).text(),'original');
  assert.equal((await as(other,avatarPath+'&original=1')).status,404);
  assert.equal((await as(member,avatarPath)).status,200);
  assert.equal((await as(other,avatarPath)).status,404);
  assert.deepEqual((await (await as(other,'groups?chat=1')).json()).groups,[]);
  assert.deepEqual((await (await as(member,'groups')).json()).groups[0].avatars,[]);
  assert.equal((await save(leader,{membersCanEdit:false})).status,200);
  assert.deepEqual(await capabilities(member),[false,false]);
  assert.equal((await save(member,{title:'Editing revoked'})).status,403);
});

test('direct and group messages preserve leading and trailing whitespace in sends and edits',async t=>{
  const {request,account,env,finishTasks}=await fixture(t);
  const alice=account('Alice'),bob=account('Bob');
  const as=(who,path,body,method)=>request(path,{cookie:who.cookie,body,method});
  const original='\n  First message  \n\n';
  const edited=' \n\tEdited message \t\n';
  const sent=await as(alice,'direct-messages',{email:bob.email,body:original});
  assert.equal(sent.status,201);
  const direct='direct-messages/'+(await sent.json()).id;
  const created=await as(alice,'groups',{title:'Study chat'});
  assert.equal(created.status,201);
  const group='groups/'+(await created.json()).id;
  assert.equal((await as(bob,group+'/join',{})).status,200);
  assert.equal((await as(alice,group+'/messages',{body:original})).status,201);
  for(const [path,base] of [[direct,direct],[group+'/messages',group]]){
    const timeline=async()=> (await (await as(bob,path)).json()).messages;
    const [message]=await timeline();
    assert.equal(message.body,original);
    const action=base+'/message?message='+message.id;
    assert.equal((await as(alice,action,{body:' \n\t',expectedBody:original},'PATCH')).status,400);
    assert.equal((await as(alice,action,{body:edited,expectedBody:original},'PATCH')).status,200);
    assert.equal((await timeline())[0].body,edited);
    assert.equal((await as(alice,path,{body:' \n\t'})).status,400);
    env.MEDIA_BUCKET={put:async()=>{}};
    const attachment=new FormData();
    attachment.set('body','\n  Caption  \n');
    attachment.set('attachment',new File(['Example'],'example.txt',{type:'text/plain'}));
    assert.equal((await as(alice,path,attachment)).status,201);
    assert.equal((await timeline()).at(-1).body,'\n  Caption  \n');
  }
  await finishTasks();
});

test('both direct participants can manage shared pins while blocks and unrelated threads deny changes',async t=>{
  const {db,request,account,advance,finishTasks}=await fixture(t);
  const alice=account('PinAlice'),bob=account('PinBob'),outsider=account('PinOutsider');
  const as=(who,path,body,method)=>request(path,{cookie:who.cookie,body,method});
  const opened=await as(alice,'direct-messages',{email:bob.email,body:'First pin'});
  assert.equal(opened.status,201);
  const base='direct-messages/'+(await opened.json()).id;
  assert.equal((await as(bob,base,{body:'Second pin'})).status,201);
  const {messages:[first,second]}=await (await as(alice,base)).json();
  const put=(who,id,pinned)=>as(who,base+'/pins',{id,pinned},'PUT');
  assert.equal((await put(alice,first.id,true)).status,200);
  advance(1);
  assert.equal((await put(bob,second.id,true)).status,200);
  const ids=async who=>(await (await as(who,base+'/pins')).json()).pins.map(pin=>pin.id);
  assert.deepEqual(await ids(alice),[second.id,first.id]);
  assert.deepEqual(await ids(bob),[second.id,first.id]);
  assert.equal((await as(outsider,base+'/pins')).status,404);
  const foreign=await as(alice,'direct-messages',{email:outsider.email,body:'Foreign message'});
  const foreignPath='direct-messages/'+(await foreign.json()).id;
  const {messages:[foreignMessage]}=await (await as(alice,foreignPath)).json();
  assert.equal((await put(alice,foreignMessage.id,true)).status,404);
  assert.equal((await as(alice,base+'/block',{blocked:true})).status,200);
  assert.equal((await put(alice,first.id,false)).status,403);
  assert.equal((await put(bob,second.id,false)).status,403);
  assert.equal((await (await as(bob,base)).json()).canPin,false);
  assert.deepEqual(await ids(bob),[second.id,first.id]);
  assert.equal((await as(bob,base+'/message?message='+second.id,undefined,'DELETE')).status,200);
  assert.deepEqual(await ids(alice),[first.id]);
  assert.equal((await as(alice,base+'/block',{blocked:false})).status,200);
  assert.equal((await put(bob,first.id,false)).status,200);
  assert.deepEqual(await ids(alice),[]);
  const existing=db.prepare('INSERT INTO direct_messages(conversation_id,sender_id,body,created) VALUES (?,?,?,?) RETURNING id');
  const expected=[];
  for(let index=0;index<21;index++){
    const {id}=existing.get(base.split('/').at(-1),alice.id,'Pin '+index,Date.now());
    assert.equal((await put(alice,id,true)).status,200);
    expected.unshift(id);
  }
  const page=await (await as(bob,base+'/pins')).json();
  assert.deepEqual(page.pins.map(pin=>pin.id),expected.slice(0,20));
  const tail=await (await as(bob,base+'/pins?before='+page.nextBefore)).json();
  assert.deepEqual(tail.pins.map(pin=>pin.id),expected.slice(20));
  assert.equal(tail.nextBefore,null);
  await finishTasks();
});

async function captureWebPush(t,db,env,accounts) {
  const signing=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  env.ACS_PUSH_PRIVATE=JSON.stringify(await crypto.subtle.exportKey('jwk',signing.privateKey));
  env.ACS_PUSH_PUBLIC=Buffer.from(await crypto.subtle.exportKey('raw',signing.publicKey)).toString('base64url');
  const receiver=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
  const publicKey=Buffer.from(await crypto.subtle.exportKey('raw',receiver.publicKey)).toString('base64url');
  const auth=randomBytes(16);
  for(const who of accounts)db.prepare('INSERT INTO push_subscriptions(endpoint,user_id,created,p256dh,auth_secret) VALUES (?,?,?,?,?)').run('https://fcm.googleapis.com/fcm/send/'+who.id,who.id,Date.now(),publicKey,auth.toString('base64url'));
  const delivered=[],previews=[];
  let providerStatus=201;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    delivered.push(url);assert.equal(options.headers.get('Content-Encoding'),'aes128gcm');
    const payload=Buffer.from(options.body),salt=payload.subarray(0,16),keyEnd=21+payload[20],serverKey=payload.subarray(21,keyEnd);
    const remote=await crypto.subtle.importKey('raw',serverKey,{name:'ECDH',namedCurve:'P-256'},false,[]);
    const shared=await crypto.subtle.deriveBits({name:'ECDH',public:remote},receiver.privateKey,256);
    const input=hkdfSync('sha256',Buffer.from(shared),auth,Buffer.concat([Buffer.from('WebPush: info\0'),Buffer.from(publicKey,'base64url'),serverKey]),32);
    const key=hkdfSync('sha256',input,salt,Buffer.from('Content-Encoding: aes128gcm\0'),16);
    const iv=hkdfSync('sha256',input,salt,Buffer.from('Content-Encoding: nonce\0'),12);
    const decipher=createDecipheriv('aes-128-gcm',Buffer.from(key),Buffer.from(iv));
    decipher.setAuthTag(payload.subarray(-16));
    const plain=Buffer.concat([decipher.update(payload.subarray(keyEnd,-16)),decipher.final()]);
    assert.equal(plain.at(-1),2);previews.push(JSON.parse(plain.subarray(0,-1).toString()));
    return new Response(null,{status:providerStatus});
  });
  return {delivered,previews,providerStatus:status=>{providerStatus=status;}};
}

test('direct messages send encrypted push only to the recipient and respect opt-out',async t=>{
  const {db,env,request,account,finishTasks}=await fixture(t);
  const sender=account('Sender'),recipient=account('Recipient'),other=account('Other');
  const {delivered,previews}=await captureWebPush(t,db,env,[sender,recipient,other]);
  const first=await request('direct-messages',{cookie:sender.cookie,body:{email:recipient.email,body:'Hello'}});
  assert.equal(first.status,201);
  const {id}=await first.json();await finishTasks();
  assert.deepEqual(delivered,['https://fcm.googleapis.com/fcm/send/'+recipient.id]);
  assert.equal(previews[0].title,'Sender');assert.equal(previews[0].body,'Hello');
  db.prepare('INSERT INTO push_preferences(user_id,messages) VALUES (?,0)').run(recipient.id);
  assert.equal((await request('direct-messages/'+id,{cookie:sender.cookie,body:{body:'Again'}})).status,201);
  await finishTasks();assert.equal(delivered.length,1);
});

test('immediate, scheduled and retried announcements deliver the same compact preview to subscribers without preferences',async t=>{
  const {db,env,request,account,advance,finishTasks}=await fixture(t);
  const author=account('Author'),subscriber=account('Subscriber'),optedOut=account('Opted out');
  db.prepare('INSERT INTO media_admins VALUES (?)').run(author.id);
  db.prepare('INSERT INTO push_preferences(user_id,announcements) VALUES (?,0)').run(optedOut.id);
  const {delivered,previews,providerStatus}=await captureWebPush(t,db,env,[author,subscriber,optedOut]);
  const post=(title,releaseAt)=>request('admin/announcements',{cookie:author.cookie,body:{
    title,body:'The meeting starts at 7.\n\n[Read the schedule](#events).  '+'Bring your Bible and a friend. '.repeat(15),releaseAt
  }});
  providerStatus(503);
  const immediate=await post('Meeting tonight');
  assert.equal(immediate.status,201);
  const {id}=await immediate.json();
  await finishTasks();
  const path='#announcements/'+id;
  assert.equal(previews[0].title,'Meeting tonight');
  assert.match(previews[0].body,/^The meeting starts at 7\. Read the schedule\. Bring your Bible/);
  assert.match(previews[0].body,/…$/);
  assert.ok([...previews[0].body].length<=180);
  assert.equal(previews[0].path,path);
  assert.equal(previews[0].inboxId,db.prepare('SELECT id FROM notification_inbox WHERE user_id=? AND path=?').get(subscriber.id,path).id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM push_retries').get().n,1);

  providerStatus(201);
  advance(300000);
  assert.equal(await runPushRetries(env),1);
  assert.deepEqual(previews[1],previews[0]);
  const scheduled=await post('Meeting tomorrow',Date.now()+60000);
  assert.equal(scheduled.status,201);
  const {id:scheduledId}=await scheduled.json();
  await finishTasks();
  assert.equal(previews.length,2);
  advance(60000);
  await runScheduledReleases(env);
  assert.equal(previews[2].title,'Meeting tomorrow');
  assert.equal(previews[2].body,previews[0].body);
  assert.equal(previews[2].path,'#announcements/'+scheduledId);
  assert.deepEqual(delivered,Array(3).fill('https://fcm.googleapis.com/fcm/send/'+subscriber.id));
});

test('announcement unread counts are independent of community approval and mark only the current account read',async t=>{
  const {db,env,request,account}=await fixture(t);
  const author=account('Publisher'),pending=account('PendingReader',{approved:false}),reader=account('ApprovedReader');
  const id=randomUUID(),other=randomUUID();
  for(const value of [id,other]){
    db.prepare('INSERT INTO announcements(id,title,body,created) VALUES (?,?,?,?)').run(value,'Notice','Announcement text',Date.now());
    await sendPush(env,'announcements',{sender:author.id},{title:'Notice',body:'Announcement text',path:'#announcements/'+value});
  }
  const count=async who=>(await (await request('notification-unread',{cookie:who.cookie})).json());
  assert.deepEqual(await count(pending),{total:0,announcements:2,notifications:2,deviceTotal:2});
  assert.deepEqual(await count(reader),{total:0,announcements:2,notifications:2,deviceTotal:2});
  assert.equal((await request('notification-unread')).status,401);
  assert.equal((await request('inbox/announcement/'+id,{cookie:pending.cookie,body:{}})).status,200);
  assert.equal((await count(pending)).announcements,1);
  assert.equal((await count(reader)).announcements,2);
  await request('inbox/read',{cookie:pending.cookie,body:{}});
  assert.equal((await count(pending)).announcements,0);
  db.prepare('DELETE FROM announcements WHERE id=?').run(id);
  assert.equal((await count(reader)).announcements,1);
});

test('notification read status supports single and bulk changes without changing other or hidden rows',async t=>{
  const {db,request,account,advance}=await fixture(t);
  const reader=account('Notification reader',{approved:false}),other=account('Other reader');
  const insert=db.prepare(`INSERT INTO notification_inbox(id,user_id,title,body,path,created,read_at)
    VALUES (?,?,'Notice','Text',?,?,NULL)`);
  for (const id of ['one','two','three']) insert.run(id,reader.id,'#events',Date.now());
  insert.run('private',reader.id,'#admin/feedback',Date.now());
  insert.run('other',other.id,'#events',Date.now());
  const change=(ids,read)=>request('inbox/status',{cookie:reader.cookie,body:{ids,read}});
  const read=id=>db.prepare('SELECT read_at FROM notification_inbox WHERE id=?').get(id).read_at;
  assert.equal((await request('inbox/status',{body:{ids:['one'],read:true}})).status,401);
  for (const ids of [[],[' invalid '],Array(101).fill('one')]) assert.equal((await change(ids,true)).status,400);
  assert.equal((await change(['one'],'true')).status,400);
  assert.equal((await change(['one','other','private'],true)).status,200);
  assert.equal(read('one'),Date.now());
  for (const id of ['two','three','other','private']) assert.equal(read(id),null);
  const initial=Date.now();
  advance(1000);
  assert.equal((await change(['one','two'],true)).status,200);
  assert.equal(read('one'),initial);
  assert.equal(read('two'),Date.now());
  assert.equal((await change(['one','two'],false)).status,200);
  assert.equal(read('one'),null);
  assert.equal(read('two'),null);
  const counts=await (await request('notification-unread',{cookie:reader.cookie})).json();
  assert.equal(counts.notifications,3);
  const opened=path=>request('inbox/opened',{cookie:reader.cookie,body:{path}});
  assert.equal((await (await opened('#events/123')).json()).changed,0);
  assert.equal((await (await opened('#admin/feedback')).json()).changed,0);
  assert.equal((await (await opened('#events')).json()).changed,3);
  assert.equal((await (await opened('#events')).json()).changed,0);
  assert.equal(read('other'),null);
});


test('phone lookup and private direct message attachments enforce participant and community access',async t=>{
  const {db,request,account,env,finishTasks}=await fixture(t);
  const alice=account('Alice'),bob=account('Bob'),carol=account('Carol'),pending=account('Pending',{approved:false});
  const files=new Map();env.MEDIA_BUCKET={put:async(key,bytes)=>files.set(key,new Uint8Array(bytes)),delete:async key=>files.delete(key),get:async(key,{range}={})=>{const bytes=files.get(key);return bytes?{body:new Blob([range?bytes.slice(range.offset,range.offset+range.length):bytes]).stream()}:null;}};
  const profile=await request('profile',{cookie:bob.cookie,body:{name:'Bob',phone:'(404) 555-0123'}});assert.equal(profile.status,200);assert.equal((await profile.json()).phone,'+14045550123');
  const lookup=await request('direct-messages/lookup',{cookie:alice.cookie,body:{phone:'+14045550123'}});assert.equal(lookup.status,200);assert.deepEqual(await lookup.json(),{name:'Bob'});
  const send=new FormData();send.set('phone','+1 404 555 0123');send.set('body','');send.set('attachment',new File([Buffer.from([255,216,255,224,0,2])],'photo.jpg',{type:'image/jpeg'}));
  const sent=await request('direct-messages',{cookie:alice.cookie,body:send});assert.equal(sent.status,201,await sent.clone().text());const {id}=await sent.json();
  const thread=await (await request('direct-messages/'+id,{cookie:bob.cookie})).json();assert.equal(thread.messages[0].attachment_mime,'image/jpeg');assert.equal(thread.messages[0].body,'Photo');assert.doesNotMatch(JSON.stringify(thread),/14045550123|dm-[a-f0-9]/);
  const path='direct-messages/'+id+'/attachment?message='+thread.messages[0].id;
  const image=await request(path,{cookie:bob.cookie});assert.equal(image.status,200);assert.equal(image.headers.get('cache-control'),'private, no-store');assert.deepEqual(new Uint8Array(await image.arrayBuffer()),Uint8Array.from([255,216,255,224,0,2]));
  assert.equal((await request(path,{cookie:alice.cookie,headers:{Range:'bytes=0-2'}})).status,206);
  assert.equal((await request(path,{cookie:carol.cookie})).status,404);assert.equal((await request(path,{cookie:pending.cookie})).status,403);
  await request('profile',{cookie:carol.cookie,body:{name:'Carol',phone:'+14045550123'}});
  assert.equal((await request('direct-messages',{cookie:alice.cookie,body:{phone:'+14045550123',body:'Ambiguous'}})).status,404);
  await request('profile',{cookie:carol.cookie,body:{name:'Carol',phone:''}});
  const invalid=new FormData();invalid.set('attachment',new File(['not an image'],'bad.jpg',{type:'image/jpeg'}));assert.equal((await request('direct-messages/'+id,{cookie:alice.cookie,body:invalid})).status,400);
  const audio=new FormData();const wav=Buffer.alloc(24);wav.write('RIFF');wav.writeUInt32LE(16,4);wav.write('WAVE',8);audio.set('attachment',new File([wav],'memo.wav',{type:'audio/wav'}));assert.equal((await request('direct-messages/'+id,{cookie:alice.cookie,body:audio})).status,201);
  const video=new FormData();const mp4=Buffer.alloc(24);mp4.writeUInt32BE(24);mp4.write('ftypisom',4);mp4.write('isommp42',16);video.set('attachment',new File([mp4],'clip.mp4',{type:'video/mp4'}));assert.equal((await request('direct-messages/'+id,{cookie:alice.cookie,body:video})).status,201);
  await finishTasks();db.prepare('DELETE FROM accounts WHERE user_id=?').run(bob.id);assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pending_media_deletions').get().n,3);
});

test('direct-message actions enforce participant ownership and synchronize edits, replies, reactions, and tombstones',async t=>{
  const {db,request,account}=await fixture(t);
  const alice=account('Alice'),bob=account('Bob'),carol=account('Carol'),admin=account('Administrator',{approved:false});
  db.prepare('INSERT INTO media_admins(user_id) VALUES (?)').run(admin.id);
  const to=(owner,path,options={})=>request('direct-messages'+path,{cookie:owner.cookie,...options});
  const send=(owner,address,body)=>to(owner,'',{body:{email:address,body}});
  const original=await send(alice,bob.email,'Original private text');
  const thread='/'+(await original.json()).id;
  const other='/'+(await (await send(carol,bob.email,'Other conversation')).json()).id;
  const first=await (await to(bob,thread)).json();
  const unrelated=(await (await to(bob,other)).json()).messages[0].id;
  const id=first.messages[0].id, message=thread+'/message?message='+id;
  assert.equal(first.revision,0);
  assert.equal((await to(bob,thread,{body:{body:'Wrong quote',replyTo:unrelated}})).status,404);
  assert.equal((await to(bob,thread,{body:{body:'Reply',replyTo:id}})).status,201);
  assert.equal((await to(bob,message,{method:'PATCH',body:{body:'Rewrite someone else'}})).status,404);
  assert.equal((await to(bob,message,{method:'DELETE'})).status,404);
  for(const outsider of [admin,carol]){
    assert.equal((await to(outsider,thread)).status,404);
    assert.equal((await to(outsider,message)).status,404);
    assert.equal((await to(outsider,message,{method:'PUT',body:{reaction:'heart'}})).status,404);
  }
  assert.equal((await to(bob,message,{method:'PUT',body:{reaction:'unsupported'}})).status,400);
  const reaction=(owner,value)=>to(owner,message,{method:'PUT',body:{reaction:value}});
  await reaction(bob,'heart');
  await reaction(alice,'heart');
  await reaction(alice,'heart');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM direct_message_reactions WHERE message_id=?').get(id).n,2);
  const edited=await to(alice,message,{method:'PATCH',body:{body:'Edited private text',expectedBody:'Original private text'}});
  assert.equal(edited.status,200,await edited.clone().text());
  assert.equal((await edited.json()).message.edited_at,Date.now());
  assert.equal((await to(alice,message,{method:'PATCH',body:{body:'Stale draft',expectedBody:'Original private text'}})).status,409);
  const delta=(await (await to(bob,thread+'?after='+id+'&since=0')).json());
  assert.deepEqual(delta.messages[0].reply,{id,body:'Edited private text',mine:false,deleted:false});
  assert.deepEqual(delta.updates[0].reactions.map(({reaction,name,mine})=>[name,reaction,mine]).sort(),
    [['Alice','heart',0],['Bob','heart',1]]);
  assert.equal(delta.revision,3);
  await reaction(bob,'laugh');
  await reaction(alice,null);
  const changed=(await (await to(alice,thread+'?after='+delta.messages[0].id+'&since='+delta.revision)).json());
  assert.equal(changed.messages.length,0);
  assert.deepEqual(changed.updates[0].reactions,[{reaction:'laugh',name:'Bob',mine:0}]);
  const beforeDelete=await (await request('message-unread',{cookie:bob.cookie})).json();
  assert.equal(beforeDelete.direct,2);
  assert.equal((await to(bob,thread+'/block',{body:{blocked:true}})).status,200);
  assert.equal((await reaction(alice,'up')).status,404);
  assert.equal((await to(alice,message,{method:'DELETE'})).status,200);
  assert.equal((await to(alice,message,{method:'DELETE'})).status,200);
  const tombstone=(await (await to(bob,thread)).json()).messages;
  assert.equal(tombstone[0].body,'Message deleted');
  assert.ok(tombstone[0].deleted_at);
  assert.deepEqual(tombstone[0].reactions,[]);
  assert.deepEqual(tombstone[1].reply,{id,body:'Message deleted',mine:false,deleted:true});
  assert.equal(db.prepare('SELECT body FROM direct_messages WHERE id=?').get(id).body,'');
  assert.equal((await (await request('message-unread',{cookie:bob.cookie})).json()).direct,1);
  assert.equal((await to(bob,thread+'/read',{body:{through:tombstone[1].id}})).status,200);
  assert.equal((await (await request('message-unread',{cookie:bob.cookie})).json()).direct,1,
    'reading this thread preserves the unrelated unread conversation');
});

test('direct attachment retries are idempotent and ambiguous upload failures queue only unused objects',async t=>{
  const {db,request,account,env}=await fixture(t);
  const alice=account('Alice'),bob=account('Bob');
  const files=new Map();
  let fail=true,puts=0;
  env.MEDIA_BUCKET={
    put:async(key,bytes)=>{puts++;files.set(key,bytes);if(fail)throw new Error('simulated response interruption');},
    get:async key=>files.has(key)?{body:new Blob([files.get(key)]).stream()}:null,
    delete:async key=>files.delete(key)
  };
  t.mock.method(console,'error',()=>{});
  const token=randomUUID();
  const file=new File([Uint8Array.from([255,216,255,224,0,2])],'photo.jpg',{type:'image/jpeg'});
  const form=()=>{const data=new FormData();data.set('email',bob.email);data.set('clientToken',token);data.set('attachment',file);return data;};
  const send=()=>request('direct-messages',{cookie:alice.cookie,body:form()});
  assert.equal((await send()).status,500);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pending_media_deletions').get().n,1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM direct_messages').get().n,0);
  fail=false;
  const response=await send();
  assert.equal(response.status,201,await response.clone().text());
  const {id}=await response.json();
  assert.deepEqual(await (await send()).json(),{id});
  assert.equal(puts,2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM direct_messages').get().n,1);
  const thread='direct-messages/'+id;
  const message=(await (await request(thread,{cookie:bob.cookie})).json()).messages[0];
  const photo=thread+'/attachment?message='+message.id;
  assert.equal((await request(photo,{cookie:bob.cookie})).status,200);
  const reply=await request(thread,{cookie:bob.cookie,body:{body:'Photo reply',replyTo:message.id}});
  assert.equal(reply.status,201);
  assert.equal((await (await request(thread,{cookie:alice.cookie})).json()).messages[1].reply.body,'Photo');
  assert.equal((await request(thread+'/message?message='+message.id,{cookie:alice.cookie,method:'PATCH',body:{body:'Photo edit'}})).status,404);
  assert.equal((await request(thread+'/message?message='+message.id,{cookie:alice.cookie,method:'DELETE'})).status,200);
  assert.equal((await request(photo,{cookie:bob.cookie})).status,404);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pending_media_deletions').get().n,2);
  assert.deepEqual(await (await send()).json(),{id});
  assert.equal(puts,2,'replaying a deleted message must not create another attachment');
});

test('scheduled cleanup recovers an attachment abandoned by a stopped Worker',async t=>{
  const {db,env}=await fixture(t);
  const now=Date.now();
  const expired='dm-'+randomUUID(),active='dm-'+randomUUID();
  const insert=db.prepare('INSERT INTO direct_message_uploads(attachment_key,purge_after) VALUES (?,?)');
  insert.run(expired,now);
  insert.run(active,now+60000);
  const removed=[];
  env.MEDIA_BUCKET={delete:async key=>removed.push(key)};
  await worker.scheduled({scheduledTime:now},env);
  await worker.scheduled({scheduledTime:now},env);
  assert.deepEqual(removed,[expired]);
  assert.deepEqual(db.prepare('SELECT attachment_key AS key FROM direct_message_uploads').all().map(row=>row.key),[active]);
});


test('display name recipient lookup disambiguates approved unblocked members and sends by selected ID',async t=>{
  const {db,request,account}=await fixture(t);
  const alice=account('Alice'),bob=account('Bob'),carol=account('Carol'),pending=account('Pending',{approved:false}),blocked=account('Blocked');
  for(const who of [bob,carol,pending,blocked])db.prepare('UPDATE profiles SET name=? WHERE user_id=?').run('Same Name',who.id);
  db.prepare('INSERT INTO direct_message_blocks(blocker,blocked) VALUES (?,?)').run(blocked.id,alice.id);
  db.prepare('INSERT INTO account_phones(user_id,phone) VALUES (?,?)').run(bob.id,'+14045550123');
  db.prepare('INSERT INTO profile_avatars(user_id,emoji,photo,mime,frame) VALUES (?,?,?,?,?)').run(bob.id,'','/9j/4AAC','image/jpeg','');
  const lookup=who=>request('direct-messages/lookup',{cookie:who.cookie,body:{name:' same NAME '}});
  assert.equal((await lookup(pending)).status,403);
  const response=await lookup(alice);assert.equal(response.status,200,await response.clone().text());
  const {matches}=await response.json();assert.deepEqual(matches.map(x=>x.memberCode),[bob.id,carol.id]);
  assert.equal(matches[0].email,bob.email);assert.equal(matches[0].phone,'+14045550123');
  const avatarPath=matches[0].photo.replace('/api/','');
  const photo=await request(avatarPath,{cookie:alice.cookie});assert.equal(photo.status,200);assert.equal(photo.headers.get('cache-control'),'private, no-store');
  assert.equal((await request(avatarPath,{cookie:pending.cookie})).status,403);
  assert.equal((await request('direct-messages/lookup/avatar?member='+blocked.id,{cookie:alice.cookie})).status,404);
  const sent=await request('direct-messages',{cookie:alice.cookie,body:{memberCode:carol.id,body:'Selected recipient'}});
  assert.equal(sent.status,201,await sent.clone().text());
  const {id}=await sent.json();assert.equal((await request('direct-messages/'+id,{cookie:carol.cookie})).status,200);
  assert.equal((await request('direct-messages/'+id,{cookie:bob.cookie})).status,404);
  db.prepare('UPDATE profiles SET name=? WHERE user_id=?').run('Unique',bob.id);
  const single=await (await request('direct-messages/lookup',{cookie:alice.cookie,body:{name:'Unique'}})).json();
  assert.equal(single.matches.length,1);assert.equal(single.matches[0].email,undefined);

  const prefix=account('Prefix'),substring=account('Substring');
  const rename=db.prepare('UPDATE profiles SET name=? WHERE user_id=?');
  rename.run('Same Name Jr',prefix.id);
  rename.run('A Same Name',substring.id);
  const ranked=await lookup(alice);
  assert.equal(ranked.status,200,await ranked.clone().text());
  assert.deepEqual((await ranked.json()).matches.map(x=>x.memberCode),[carol.id,prefix.id,substring.id]);
  const partial=await request('direct-messages/lookup',{cookie:alice.cookie,body:{name:'  mE nAm  '}});
  assert.equal(partial.status,200,await partial.clone().text());
  const {matches:partialMatches}=await partial.json();
  assert.deepEqual(partialMatches.map(x=>x.memberCode),[substring.id,carol.id,prefix.id]);
  assert.ok(partialMatches.every(x=>!('email' in x)&&!('phone' in x)));
  const wildcard=await request('direct-messages/lookup',{cookie:alice.cookie,body:{name:'%_'}});
  assert.equal(wildcard.status,404);
});

test('live name suggestions handle ordinary typing with bounded matches and independent contact lookup limits',async t=>{
  const {db,request,account}=await fixture(t);
  const alice=account('Alice'),bob=account('Bob');
  const excluded=account('Excluded',{approved:false}),blocked=account('Blocked');
  const rename=db.prepare('UPDATE profiles SET name=? WHERE user_id=?');
  rename.run('Sample Pending',excluded.id);
  rename.run('Sample Blocked',blocked.id);
  db.prepare('INSERT INTO direct_message_blocks(blocker,blocked) VALUES (?,?)').run(blocked.id,alice.id);
  for(let i=0;i<24;i++)account('Sample '+String(i).padStart(2,'0'));
  const duplicate=account('Duplicate');
  rename.run('Bob',duplicate.id);
  db.prepare('INSERT INTO account_phones(user_id,phone) VALUES (?,?)').run(bob.id,'+14045550123');
  const lookup=(body,who=alice)=>request('direct-messages/lookup',{cookie:who.cookie,body});
  const broad=await lookup({name:'S',live:true});assert.equal(broad.status,200);
  const {matches,more}=await broad.json();
  assert.equal(matches.length,15);assert.equal(more,true);
  assert.ok(matches.every(member=>member.name.startsWith('Sample ')&&
    !('email' in member)&&!('phone' in member)));
  const exact=await (await lookup({name:'Bob',live:true})).json();
  assert.equal(exact.more,false);assert.equal(exact.matches.length,2);
  assert.equal(exact.matches.find(m=>m.memberCode===bob.id).phone,'+14045550123');
  for(const name of ['Sample Pending','Sample Blocked']){
    const empty=await lookup({name,live:true});assert.equal(empty.status,200);
    assert.deepEqual(await empty.json(),{matches:[],more:false});
  }
  assert.equal((await lookup({name:'S',live:true},excluded)).status,403);
  // More than the original 20 lookups are routine during a live search.
  for(let i=0;i<76;i++)assert.equal((await lookup({name:'Sam',live:true})).status,200);
  assert.equal((await lookup({name:'Sam',live:true})).status,429);
  // Passing the live flag cannot relax the existing exact-contact quota.
  for(let i=0;i<20;i++)assert.equal((await lookup({email:bob.email,live:true})).status,200);
  assert.equal((await lookup({email:bob.email,live:true})).status,429);
});

test('group creation selects existing accounts by lookup ID, rejects blocked or pending members and enforces capacity',async t=>{
  const {db,request,account}=await fixture(t);
  const alice=account('Alice'),bob=account('Bob'),carol=account('Carol'),pending=account('Pending',{approved:false}),blocked=account('Blocked');
  db.prepare('INSERT INTO direct_message_blocks(blocker,blocked) VALUES (?,?)').run(blocked.id,alice.id);
  db.prepare('INSERT INTO account_phones(user_id,phone) VALUES (?,?)').run(carol.id,'+14045550123');
  const lookup=async body=>{
    const r=await request('direct-messages/lookup',{cookie:alice.cookie,body:{...body,selectMember:true}});
    assert.equal(r.status,200,await r.clone().text());return (await r.json()).matches[0].memberCode;
  };
  assert.equal(await lookup({name:'Bob'}),bob.id);
  assert.equal(await lookup({email:bob.email}),bob.id);
  assert.equal(await lookup({phone:'+14045550123'}),carol.id);
  const create=memberCodes=>request('groups',{cookie:alice.cookie,body:{title:'Private chat',visibility:'invite',capacity:3,memberCodes}});
  assert.equal((await create([bob.id,pending.id])).status,404);
  assert.equal((await create([blocked.id])).status,404);
  assert.equal((await create([alice.id])).status,400);
  assert.equal((await create([bob.id,bob.id])).status,400);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM groups WHERE owner=?').get(alice.id).n,0);
  const result=await create([bob.id,carol.id]);assert.equal(result.status,201,await result.clone().text());
  const {id}=await result.json();
  const detail=await request('groups/'+id,{cookie:bob.cookie});assert.equal(detail.status,200);
  const group=await detail.json();assert.equal(group.joined,true);assert.equal(group.visibility,'invite');
  assert.deepEqual(new Set(group.members.map(m=>m.id)),new Set([alice.id,bob.id,carol.id]));
  assert.equal((await request('groups/'+id+'/messages',{cookie:carol.cookie})).status,200);
});

test('existing groups accept lookup selections and support custom and unlimited sizes',async t=>{
  const {db,request,account}=await fixture(t);
  const leader=account('GroupOwner'),phone=account('PhoneMember'),named=account('NamedMember');
  const joiner=account('JoinMember'),extra=account('ExtraMember'),blocked=account('BlockedMember');
  db.prepare('INSERT INTO account_phones(user_id,phone) VALUES (?,?)').run(phone.id,'+14045550123');
  db.prepare('INSERT INTO direct_message_blocks(blocker,blocked) VALUES (?,?)').run(blocked.id,leader.id);
  const as=(who,path,body)=>request(path,{cookie:who.cookie,body});
  const create=await as(leader,'groups',{title:'Reading chat',capacity:7});
  assert.equal(create.status,201,await create.clone().text());
  const path='groups/'+(await create.json()).id;
  const detail=async()=> (await as(leader,path)).json();
  assert.equal((await detail()).capacity,7);
  const lookup=async address=>(await (await as(leader,'direct-messages/lookup',{...address,selectMember:true})).json()).matches[0].memberCode;
  const add=(who,memberCode)=>as(who,path+'/add-member',{memberCode});
  assert.equal((await add(leader,await lookup({name:'medmem'}))).status,201);
  assert.equal((await add(named,phone.id)).status,403);
  assert.equal((await add(leader,blocked.id)).status,404);
  assert.equal((await add(leader,await lookup({phone:'(404) 555-0123'}))).status,201);
  const setCapacity=capacity=>as(leader,path+'/details',{title:'Reading chat',capacity});
  assert.equal((await setCapacity(2)).status,409);
  assert.equal((await setCapacity(3)).status,200);
  assert.equal((await as(joiner,path+'/join',{})).status,409);
  assert.equal((await setCapacity(null)).status,200);
  assert.equal((await detail()).capacity,null);
  assert.equal((await detail()).seats,null);
  assert.equal((await as(joiner,path+'/join',{})).status,200);
  assert.equal((await add(leader,extra.id)).status,201);
  assert.equal((await detail()).memberCount,5);
  const unlimited=await as(named,'groups',{title:'Unlimited from creation',capacity:null,memberCodes:[joiner.id]});
  assert.equal(unlimited.status,201,await unlimited.clone().text());
  const unlimitedGroup=await (await as(named,'groups/'+(await unlimited.json()).id)).json();
  assert.equal(unlimitedGroup.capacity,null);
  assert.equal(unlimitedGroup.memberCount,2);
});

test('only group leaders can grant or revoke leadership and remove another member',async t=>{
  const {db,request,account}=await fixture(t);
  const leader=account('Leader'),member=account('Member'),peer=account('Peer');
  const as=(who,path,body)=>request(path,{cookie:who.cookie,body});
  const created=await as(leader,'groups',{title:'Group roster',memberCodes:[member.id,peer.id]});
  const id=(await created.json()).id,path='groups/'+id;
  const role=(who,member,leader)=>as(who,path+'/leadership',{member,leader});
  const remove=(who,member)=>as(who,path+'/remove-member',{member});
  assert.equal((await as(leader,path+'/details',{title:'Group roster',membersCanEdit:true,membersCanAdd:true})).status,200);
  assert.equal((await role(member,peer.id,true)).status,403);
  assert.equal((await remove(member,peer.id)).status,403);
  assert.equal((await remove(leader,leader.id)).status,400);
  assert.equal((await role(leader,peer.id,true)).status,200);
  assert.equal((await role(leader,peer.id,false)).status,200);
  assert.equal((await remove(peer,member.id)).status,403);
  assert.equal((await role(leader,peer.id,true)).status,200);
  assert.equal((await remove(leader,peer.id)).status,200);
  assert.equal((await as(peer,path+'/messages')).status,403);
  const roster=(await (await as(leader,path)).json()).members;
  assert.deepEqual(roster.map(person=>person.id),[leader.id,member.id]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM group_leaders WHERE group_id=?').get(id).n,1);
});

test('members can contribute only their own active chat media and the library keeps a separate copy',async t=>{
  const {db,env,request,account}=await fixture(t);
  const alice=account('AssetAlice'),bob=account('AssetBob'),outsider=account('AssetOutsider'),admin=account('AssetAdmin');
  db.prepare('INSERT INTO media_admins VALUES (?)').run(admin.id);
  const thread=randomUUID(),key='direct-asset-original';
  db.prepare('INSERT INTO direct_conversations(id,first_user,second_user) VALUES (?,?,?)').run(thread,...[alice.id,bob.id].sort());
  const messageId=Number(db.prepare('INSERT INTO direct_messages(conversation_id,sender_id,body,created,attachment_key,attachment_mime) VALUES (?,?,?,?,?,?)').run(thread,alice.id,'Private caption',Date.now(),key,'image/jpeg').lastInsertRowid);
  const objects=new Map([[key,Buffer.from([1,2,3,4])]]);
  env.MEDIA_BUCKET={put:async (id,body)=>objects.set(id,Buffer.from(body)),get:async id=>objects.has(id)?{body:objects.get(id)}:null,head:async id=>objects.has(id)?{size:objects.get(id).length}:null,delete:async id=>objects.delete(id)};
  const share=who=>request('asset-contributions/chat',{cookie:who.cookie,body:{kind:'direct',id:thread,messageId,title:'Picnic memory'}});
  assert.equal((await share(outsider)).status,404);
  assert.equal((await share(bob)).status,404);
  assert.equal((await share(alice)).status,200);
  assert.equal((await share(alice)).status,200);
  assert.equal(objects.size,2);
  const res=await request('admin/assets?category=chat',{cookie:admin.cookie});
  assert.equal(res.status,200);
  const {assets}=await res.json();
  assert.equal(assets.length,1);
  assert.equal(assets[0].title,'Picnic memory');
  assert.ok(!JSON.stringify(assets).includes('Private caption'));
  assert.ok(!JSON.stringify(assets).includes(key));
  objects.delete(key);
  const asset=await request('admin/assets/'+assets[0].id,{cookie:admin.cookie});
  assert.deepEqual(Buffer.from(await asset.arrayBuffer()),Buffer.from([1,2,3,4]));
  assert.equal((await request('gallery/'+assets[0].id,{cookie:outsider.cookie})).status,404);
  const groupResponse=await request('groups',{cookie:alice.cookie,body:{title:'Asset group',visibility:'invite'}});
  assert.equal(groupResponse.status,201);
  const {id:group}=await groupResponse.json();
  const groupKey='group-asset-original';
  objects.set(groupKey,Buffer.from([5,6,7]));
  const groupMessage=Number(db.prepare('INSERT INTO messages(group_id,user_id,body,created,attachment_key,attachment_mime) VALUES (?,?,?,?,?,?)').run(group,alice.id,'Private group photo',Date.now(),groupKey,'image/jpeg').lastInsertRowid);
  const shareGroup=who=>request('asset-contributions/chat',{cookie:who.cookie,body:{kind:'group',id:group,messageId:groupMessage,title:'Group photo'}});
  assert.equal((await shareGroup(outsider)).status,404);
  assert.equal((await shareGroup(alice)).status,200);
  assert.equal(db.prepare("SELECT count(*) n FROM asset_library WHERE category='chat'").get().n,2);
});

test('active devices are private, session scoped, password protected for remote revocation and record security activity',async t=>{
  const {db,request,account,advance}=await fixture(t);
  const email='devices@example.test';
  const registered=await request('auth/register',{body:{email,password,name:'Device test'},headers:{'User-Agent':'Mozilla/5.0 (iPhone) Safari/605.1'}});
  assert.equal(registered.status,201);const first=accountCookie(registered);
  const signin=await request('auth/sign-in',{body:{email,password},headers:{'User-Agent':'Mozilla/5.0 (Windows NT 10.0) Chrome/123.0'}});
  assert.equal(signin.status,200);const second=accountCookie(signin);
  const devices=await (await request('auth/devices',{cookie:first})).json();
  assert.equal(devices.devices.length,2);assert.equal(devices.devices[0].current,1);assert.match(devices.devices[0].label,/iPhone/);assert.match(devices.devices[1].label,/Windows/);
  assert.ok(devices.devices.every(d=>/^[a-f0-9]{32}$/.test(d.id)&&!Object.hasOwn(d,'token_hash')));
  const other=account('Another');
  assert.equal((await request('auth/revoke-device',{cookie:other.cookie,body:{password,deviceId:devices.devices[1].id}})).status,401);
  assert.equal((await request('auth/revoke-device',{cookie:first,body:{password,deviceId:devices.devices[0].id}})).status,409);
  assert.equal((await request('auth/revoke-device',{cookie:first,body:{password:'wrong',deviceId:devices.devices[1].id}})).status,401);
  assert.equal((await request('auth/revoke-device',{cookie:first,body:{password,deviceId:devices.devices[1].id}})).status,200);
  assert.equal((await request('auth/devices',{cookie:second})).status,401);
  const revoked=await request('auth/devices',{cookie:second,headers:{'X-ACS-Device-Account':db.prepare('SELECT user_id FROM accounts WHERE email=?').get(email).user_id}});
  assert.equal(revoked.status,401);assert.equal((await revoked.json()).code,'ACCOUNT_CHANGED');
  assert.equal(revoked.headers.get('cross-origin-resource-policy'),'same-origin');assert.equal(revoked.headers.get('strict-transport-security'),'max-age=31536000');

  assert.equal((await request('auth/devices',{cookie:first})).status,200);
  assert.equal(db.prepare("SELECT count(*) n FROM notification_inbox WHERE title='Account security'").get().n,1);
  assert.equal(db.prepare("SELECT count(*) n FROM account_security_events WHERE action='revoke_device'").get().n,1);
});

test('authenticator enrollment, encrypted storage, one-time recovery, replay protection and staged management requirement',async t=>{
  const {db,env,request,advance}=await fixture(t);env.ACS_MFA_ENCRYPTION_SECRET='fixture-secret-only-not-production-123456';
  const email='mfa@example.test',registered=await request('auth/register',{body:{email,password,name:'MFA test'}});
  assert.equal(registered.status,201);const cookie=accountCookie(registered);
  const user=db.prepare('SELECT user_id FROM accounts WHERE email=?').get(email).user_id;
  db.prepare('INSERT INTO media_admins VALUES (?)').run(user);env.ACS_MANAGER_MFA_REQUIRED='1';
  assert.equal((await (await request('admin/access',{cookie})).json()).admin,false);
  const status=await (await request('account-mfa/status',{cookie})).json();assert.equal(status.required,true);assert.equal(status.enabled,false);
  const setup=await request('account-mfa/setup',{cookie,body:{password}});assert.equal(setup.status,200);
  const {secret}=await setup.json();assert.match(secret,/^[A-Z2-7]{32}$/);
  const alpha='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';let n=0,bits=0;const bytes=[];for(const ch of secret){n=(n<<5)|alpha.indexOf(ch);bits+=5;if(bits>=8){bits-=8;bytes.push((n>>>bits)&255);}}
  const {totp}=await import('../worker/account-mfa.js');const code=await totp(Uint8Array.from(bytes),Math.floor(Date.now()/30000));
  const confirm=await request('account-mfa/confirm',{cookie,body:{code}});assert.equal(confirm.status,200);const {recoveryCodes}=await confirm.json();assert.equal(recoveryCodes.length,8);
  const encrypted=db.prepare('SELECT encrypted_secret FROM account_mfa WHERE user_id=?').get(user).encrypted_secret;assert.ok(!encrypted.includes(secret));
  assert.ok(db.prepare('SELECT code_hash FROM account_mfa_recovery WHERE user_id=?').all().every(r=>!recoveryCodes.includes(r.code_hash)));
  assert.equal((await (await request('admin/access',{cookie})).json()).admin,true);
  assert.equal((await request('auth/sign-in',{body:{email,password}})).status,428);
  assert.equal((await request('auth/sign-in',{body:{email,password,mfaCode:code}})).status,401);
  advance(31000);const next=await totp(Uint8Array.from(bytes),Math.floor(Date.now()/30000));
  const good=await request('auth/sign-in',{body:{email,password,mfaCode:next}});assert.equal(good.status,200);
  assert.equal((await request('auth/sign-in',{body:{email,password,mfaCode:next}})).status,401);
  const recovery=await request('auth/sign-in',{body:{email,password,mfaCode:recoveryCodes[0]}});assert.equal(recovery.status,200);
  assert.equal((await request('auth/sign-in',{body:{email,password,mfaCode:recoveryCodes[0]}})).status,401);
  assert.equal((await request('account-mfa/disable',{cookie,body:{password,code:recoveryCodes[1]}})).status,403);
  assert.equal((await (await request('account-mfa/status',{cookie})).json()).recoveryRemaining,7);
  advance(600000);
  assert.equal((await request('payment-security/unlock',{cookie,body:{password}})).status,428);
  assert.equal((await request('payment-security/unlock',{cookie,body:{password,mfaCode:recoveryCodes[1]}})).status,200);
  assert.equal((await request('auth/export',{cookie,body:{password}})).status,428);
  const exported=await request('auth/export',{cookie,body:{password,mfaCode:recoveryCodes[2]}});assert.equal(exported.status,200);
  assert.equal((await (await request('account-mfa/status',{cookie})).json()).recoveryRemaining,5);
  assert.equal(await totp(new TextEncoder().encode('12345678901234567890'),1),'287082');
});
