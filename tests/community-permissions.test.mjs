import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdir,readFile} from 'node:fs/promises';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import worker from '../worker/index.js';
import {digest} from '../worker/identity-crypto.js';

async function groupFixture(t,{beforeMigration=false}={}) {
  const now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
  t.after(()=>db.close());
  const migrate=async file=>db.exec(await readFile('drizzle/'+file,'utf8'));
  const migration='0024_small_group_leadership_and_deletion.sql';
  const migrations=(await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort();
  for(const f of migrations) {
    if (beforeMigration&&f===migration) break;
    await migrate(f);
  }
  const compile=(sql,args=[])=>({bind:(...v)=>compile(sql,v),first:async()=>db.prepare(sql).get(...args)??null,all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>/\bRETURNING\b/i.test(sql)?{results:db.prepare(sql).all(...args)}:({meta:db.prepare(sql).run(...args)})});
  const env={ACS_SESSION_SECRET:'test-only',DB:{prepare:compile,batch:async qs=>{db.exec('BEGIN');try{const r=[];for(const q of qs)r.push(await q.run());db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}}};
  const approveUsers=users=>{
    const approve=db.prepare('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)');
    for (const {id} of users) approve.run(id,now);
  };
  const users=Array.from({length:3},(_,i)=>{const id=randomUUID(),token=randomBytes(32).toString('base64url');db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,`community${i}@example.test`,'salt','hash');db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('base64url'),id,now+100000);return {id,token};});
  const req=async(who,path,body,method=body===undefined?'GET':'POST',ip='192.0.2.10')=>{const pending=[];const response=await worker.fetch(new Request('https://example.test/api/'+path,{method,headers:{cookie:'acs_account='+users[who].token,'Content-Type':'application/json','CF-Connecting-IP':ip},...(body===undefined?{}:{body:JSON.stringify(body)})}),env,{waitUntil:promise=>pending.push(promise)});await Promise.all(pending);return response;};
  if (!beforeMigration) approveUsers(users);
  return {db,env,now,req,users,migrate:async()=>{
    for (const file of migrations.slice(migrations.indexOf(migration))) await migrate(file);
    approveUsers(users);
  }};
}

test('group visibility, capacity, rate limits and strict API paths',async t=>{
  const {db,now,req,users}=await groupFixture(t);
  const data={title:'Invite-only group',kind:'Bible reading',language:'English',plan:'John',intro:'',venue:'In person',venueInfo:'Private meeting location',visibility:'invite',zone:'America/New_York',startDate:'2026-12-01',time:'18:00',days:[1],capacity:2,minutes:30,commitment:'on'};
  const created=await req(0,'groups',data);assert.equal(created.status,201);const {id}=await created.json();
  assert.equal((await (await req(1,'groups')).json()).groups.length,0);
  assert.equal((await (await req(1,'groups/'+id)).json()).venueInfo,'');
  assert.equal((await req(1,'groups/'+id+'/messages')).status,403);
  assert.equal((await req(1,'groups/'+id+'/fellowship')).status,403);
  assert.equal((await req(1,'groups/'+id+'/join',{})).status,200);
  assert.equal((await req(1,'groups/'+id+'/join',{})).status,200);
  assert.equal((await req(2,'groups/'+id+'/join',{})).status,409);
  assert.equal((await (await req(1,'groups/'+id)).json()).venueInfo,data.venueInfo);
  const directory=(await (await req(1,'groups')).json()).groups;
  assert.equal(directory.length,1);
  assert.equal(directory[0].memberCount,2);
  for(let i=0;i<4;i++)assert.equal((await req(0,'groups',data)).status,201);
  assert.equal((await req(0,'groups',data)).status,429);
  const other=await req(1,'groups',data);assert.equal(other.status,201);const otherId=(await other.json()).id;
  const networkKey=await digest('community:group-create:network:192.0.2.10');
  db.prepare('UPDATE auth_attempts SET count=40 WHERE scope=? AND window=?').run(networkKey,Math.floor(now/600000));
  assert.equal((await req(2,'groups',data)).status,429);
  assert.equal((await req(2,'groups',data,'POST','192.0.2.11')).status,201);
  const fellowship='groups/'+id+'/fellowship';
  for(let i=0;i<10;i++)assert.equal((await req(0,fellowship,{kind:'prayer',body:'Prayer '+i})).status,200);
  for(let i=0;i<10;i++)assert.equal((await req(0,fellowship,{kind:'poll',question:'Poll '+i,options:['Yes','No']})).status,200);
  assert.equal((await req(0,fellowship,{kind:'song-list',title:'Blocked',songs:['12']})).status,429);
  assert.equal((await req(1,fellowship,{kind:'song-list',title:'Songs',songs:['12']})).status,200);
  // Defense in depth: never expose a cross-group message even if a pin was corrupted.
  const foreign=db.prepare('INSERT INTO messages(group_id,user_id,body,created) VALUES (?,?,?,?)').run(otherId,users[1].id,'Private other group message',now).lastInsertRowid;
  db.prepare('INSERT INTO group_message_pins(group_id,message_id) VALUES (?,?)').run(id,foreign);
  assert.equal((await (await req(0,'groups/'+id+'/messages')).json()).pinned,null);
  for(const path of ['groups//','groups/'+id+'/messages/extra','profile/','profile//ignored','reels/content/extra/'+id,'announcements/extra/'+id+'/ignored'])assert.equal((await req(0,path)).status,404,path);
});

test('leaders can manage group details and grant or revoke leadership for other members',async t=>{
  const {db,req,users}=await groupFixture(t);
  const {id}=await (await req(0,'groups',{title:'Leadership'})).json();
  const path='groups/'+id;
  const detail=async who=>(await req(who,path)).json();
  const role=(who,target,leader)=>req(who,path+'/leadership',{member:users[target].id,leader});
  assert.equal((await detail(0)).leader,true);
  assert.equal((await role(0,0,false)).status,400);
  assert.equal((await role(0,2,true)).status,409);

  await req(1,path+'/join',{});
  db.prepare('INSERT INTO media_admins VALUES (?)').run(users[2].id);
  await req(2,path+'/join',{});
  assert.equal((await role(1,2,true)).status,403);
  assert.equal((await role(2,1,true)).status,403);
  assert.equal((await req(2,path+'/details',{title:'Admin edit'})).status,403);
  assert.equal((await role(0,1,true)).status,200);
  assert.equal((await detail(0)).members.filter(m=>m.leader).length,2);
  assert.equal((await req(1,path+'/details',{title:'Updated name',intro:'Updated description'})).status,200);
  assert.equal((await detail(1)).title,'Updated name');
  assert.equal((await detail(1)).intro,'Updated description');

  // Simultaneous revocations must leave one leader.
  const revocations=await Promise.all([role(1,0,false),role(0,1,false)]);
  assert.equal(revocations.filter(r=>r.status===200).length,1);
  const remaining=(await detail(0)).members.filter(m=>m.leader);
  assert.equal(remaining.length,1);
  const remainingIndex=users.findIndex(u=>u.id===remaining[0].id);
  const revokedIndex=1-remainingIndex;
  assert.equal((await detail(revokedIndex)).leader,false);
  assert.equal((await req(revokedIndex,path+'/details',{title:'Forbidden'})).status,403);
  assert.equal((await detail(remainingIndex)).title,'Updated name');
  assert.equal(db.prepare('SELECT owner FROM groups WHERE id=?').get(id).owner,remaining[0].id);
  assert.throws(()=>db.prepare('DELETE FROM members WHERE group_id=? AND user_id=?').run(id,remaining[0].id),/A group must have a leader/);
});

test('group deletion requires a distinct current member or explicit sole-member confirmation',async t=>{
  const {db,req,users}=await groupFixture(t);
  const {id}=await (await req(0,'groups',{title:'Deletion workflow'})).json();
  const path='groups/'+id;
  const deletion=(who,operation,extra)=>req(who,path+'/deletion',{operation,...extra});
  const pending=async who=>(await (await req(who,path)).json()).deletion;
  assert.equal((await deletion(0,'request')).status,409);
  assert.equal((await deletion(0,'delete-alone')).status,400);
  await req(1,path+'/join',{});
  assert.equal((await deletion(1,'request')).status,403);
  assert.equal((await deletion(0,'delete-alone',{confirmed:true})).status,409);
  assert.equal((await deletion(0,'request')).status,200);
  assert.equal((await deletion(0,'request')).status,409);
  const first=await pending(1);
  assert.equal(first.mine,0);
  assert.equal((await pending(0)).mine,1);
  assert.equal(await pending(2),undefined);
  assert.equal((await deletion(0,'approve',{requestId:first.id,confirmed:true})).status,403);
  assert.equal((await deletion(2,'approve',{requestId:first.id,confirmed:true})).status,403);
  assert.equal((await deletion(1,'approve',{requestId:first.id})).status,400);
  assert.equal((await deletion(1,'cancel',{requestId:first.id})).status,403);
  assert.equal((await deletion(0,'cancel',{requestId:first.id})).status,200);
  assert.equal(await pending(1),null);

  await req(0,path+'/leadership',{member:users[1].id,leader:true});
  await deletion(1,'request');
  const revoked=await pending(0);
  await req(0,path+'/leadership',{member:users[1].id,leader:false});
  assert.equal(await pending(0),null);
  assert.equal((await deletion(0,'approve',{requestId:revoked.id,confirmed:true})).status,409);

  await deletion(0,'request');
  const second=await pending(1);
  assert.notEqual(second.id,first.id);
  assert.equal((await deletion(1,'approve',{requestId:first.id,confirmed:true})).status,409);
  // A former member can't approve a request after leaving the membership table.
  db.prepare('DELETE FROM members WHERE group_id=? AND user_id=?').run(id,users[1].id);
  assert.equal((await deletion(1,'approve',{requestId:second.id,confirmed:true})).status,403);
  await req(1,path+'/join',{});
  await req(0,path+'/messages',{body:'Group chat'});
  await req(0,path+'/fellowship',{kind:'prayer',body:'Group prayer'});
  assert.equal((await deletion(1,'approve',{requestId:second.id,confirmed:true})).status,200);
  assert.equal((await req(0,path)).status,404);
  for (const table of ['members','group_leaders','group_deletion_requests','messages','group_prayers']) {
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM '+table+' WHERE group_id=?').get(id).count,0,table);
  }

  const solo=await (await req(0,'groups',{title:'Only member'})).json();
  const soloPath='groups/'+solo.id+'/deletion';
  assert.equal((await req(0,soloPath,{operation:'delete-alone',confirmed:'true'})).status,400);
  assert.equal((await req(0,soloPath,{operation:'delete-alone',confirmed:true})).status,200);
  assert.equal((await req(0,'groups/'+solo.id)).status,404);
});

test('reading and meeting schedules are independent and optional, with fellowship and chat available',async t=>{
  const {now,req}=await groupFixture(t);
  const reading={plan:'John, one chapter each week'};
  const meeting={days:[1],startDate:'2026-12-01',time:'19:00',zone:'UTC',minutes:30};
  for (const extras of [{},reading,meeting,{...reading,...meeting}]) {
    const created=await req(0,'groups',{title:'Small group',...extras});
    assert.equal(created.status,201);
    const {id}=await created.json();
    const path='groups/'+id;
    const detail=await (await req(1,path)).json();
    assert.equal(detail.plan,extras.plan??'');
    assert.deepEqual(detail.days,extras.days??[]);
    assert.equal(detail.time,extras.time??'');
    assert.equal((await req(1,path+'/join',{})).status,200);
    assert.equal((await req(1,path+'/messages',{body:'Hello'})).status,201);
    const chat=await (await req(1,path+'/messages')).json();
    assert.equal(chat.messages[0].body,'Hello');
    const fellowship=path+'/fellowship';
    for (const data of [
      {kind:'prayer',body:'Prayer request'},
      {kind:'poll',question:'Question',options:['Yes','No']},
      {kind:'song-list',title:'Songs',songs:['12']}
    ]) assert.equal((await req(1,fellowship,data)).status,200);
    const content=await (await req(0,fellowship)).json();
    for (const entry of [content.prayers[0],content.polls[0],content.lists[0]]) assert.equal(entry.created,now);
  }
  for (const invalid of [{days:'1'}, {...meeting,days:[]}, {...meeting,startDate:'2026-02-30'}, {time:'19:00'}]) {
    assert.equal((await req(0,'groups',{title:'Invalid',...invalid})).status,400);
  }
});

test('migration preserves existing group data and discovery serves photos only for listed members',async t=>{
  const {db,now,req,users,migrate}=await groupFixture(t,{beforeMigration:true});
  const id=randomUUID();
  db.prepare('INSERT INTO groups VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,'Existing group','Bible reading','English','John','','[1]','2026-12-01','18:00','UTC',30,'Zoom','Private link','listed',6,users[0].id,now);
  for (const u of users.slice(0,2)) db.prepare('INSERT INTO members VALUES (?,?,?)').run(id,u.id,now);
  db.prepare('INSERT INTO profiles VALUES (?,?)').run(users[0].id,'Member One');
  db.prepare('INSERT INTO profile_avatars VALUES (?,?,?,?,?)').run(users[0].id,'','aGVsbG8=','image/png','{"x":50,"y":50,"zoom":125}');
  db.prepare('INSERT INTO group_song_lists VALUES (?,?,?,?,?,?)').run(randomUUID(),id,users[1].id,'Existing list','["12"]',now-5000);
  await migrate();
  const groups=(await (await req(2,'groups')).json()).groups;
  assert.equal(groups[0].title,'Existing group');
  assert.equal(groups[0].plan,'John');
  assert.equal(groups[0].time,'18:00');
  assert.equal(groups[0].venueInfo,'');
  assert.equal(groups[0].avatars.length,2);
  const avatar=groups[0].avatars.find(a=>a.photo);
  assert.equal(avatar.name,'Member One');
  assert.equal(avatar.frame.zoom,125);
  assert.equal(groups[0].avatars.find(a=>!a.photo).frame,null);
  const photoPath=avatar.photo.slice('/api/'.length);
  const photo=await req(2,photoPath);
  assert.equal(photo.status,200);
  assert.equal(photo.headers.get('cache-control'),'private, no-store');
  assert.equal(await photo.text(),'hello');
  const detail=await (await req(0,'groups/'+id)).json();
  assert.equal(detail.leader,true);
  assert.equal(detail.members.length,2);
  const content=await (await req(1,'groups/'+id+'/fellowship')).json();
  assert.equal(content.lists[0].created,now-5000);
  assert.equal(content.lists[0].title,'Existing list');

  db.prepare("UPDATE groups SET visibility='invite' WHERE id=?").run(id);
  assert.equal((await (await req(2,'groups')).json()).groups.length,0);
  assert.deepEqual((await (await req(1,'groups')).json()).groups[0].avatars,[]);
  assert.equal((await req(2,photoPath)).status,404);
  assert.equal((await req(1,photoPath)).status,404);
});

test('group leaders can change group size without removing members',async t=>{
  const {req}=await groupFixture(t);
  const {id}=await (await req(0,'groups',{title:'Size test',capacity:2})).json();
  const path='groups/'+id;
  const resize=(who,capacity)=>req(who,path+'/details',{title:'Size test',capacity});
  assert.equal((await req(1,path+'/join',{})).status,200);
  assert.equal((await req(2,path+'/join',{})).status,409);
  assert.equal((await resize(1,4)).status,403);
  assert.equal((await resize(0,7.5)).status,400);
  assert.equal((await resize(0,7)).status,200);
  assert.equal((await resize(0,4)).status,200);
  assert.equal((await req(2,path+'/join',{})).status,200);
  assert.equal((await resize(0,2)).status,409);
  assert.equal((await resize(0,3)).status,200);
  const detail=await (await req(0,path)).json();
  assert.equal(detail.capacity,3);
  assert.equal(detail.seats,0);
  assert.equal(detail.members.length,3);
});

test('group prayers and polls share the chat timeline and poll votes update the existing message',async t=>{
  const {req}=await groupFixture(t);
  const {id}=await (await req(0,'groups',{title:'Group chat'})).json();
  const path='groups/'+id;
  await req(1,path+'/join',{});
  await req(0,path+'/fellowship',{kind:'prayer',body:'A request'});
  await req(0,path+'/fellowship',{kind:'poll',question:'Which day?',options:['Monday','Tuesday']});
  const {messages:[prayer,poll],revision}=await (await req(1,path+'/messages')).json();
  assert.equal(prayer.fellowship,'prayer');
  assert.match(prayer.body,/A request/);
  assert.deepEqual(poll.poll.options,['Monday','Tuesday']);
  assert.equal((await req(0,path+'/message?message='+poll.id,{body:'Overwrite'},'PATCH')).status,404);
  assert.equal((await req(2,path+'/fellowship',{kind:'vote',id:poll.poll.id,choice:1})).status,403);
  const vote=await (await req(1,path+'/fellowship',{kind:'vote',id:poll.poll.id,choice:1})).json();
  const delta=path+'/messages?since='+revision+'&after='+poll.id;
  const viewer=await (await req(0,delta)).json();
  assert.equal(viewer.messages.length,0);
  assert.equal(viewer.updates[0].id,poll.id);
  assert.equal(vote.messageRevision,viewer.updates[0].revision);
  assert.deepEqual(viewer.updates[0].poll.votes,[{choice:1,count:1,mine:0}]);
  assert.equal((await (await req(1,delta)).json()).updates[0].poll.votes[0].mine,1);
  const fellowship=async()=>(await req(0,path+'/fellowship')).json();
  const {prayers:[entry]}=await fellowship();
  await req(0,path+'/fellowship',{kind:'remove-prayer',id:entry.id});
  await req(0,path+'/message?message='+poll.id,undefined,'DELETE');
  assert.equal((await fellowship()).polls.length,0);
  assert.ok((await (await req(0,path+'/messages')).json()).messages.every(m=>m.deleted_at!==null&&!m.poll&&!m.fellowship));
});

test('locked groups protect invitations, media and membership until a leader approves',async t=>{
  const {req,db,users}=await groupFixture(t);
  const created=await req(0,'groups',{title:'Evening group',intro:'Private description',visibility:'invite',
    locked:true,memberCodes:[users[1].id],capacity:3});
  assert.equal(created.status,201);
  const {id}=await created.json(),path='groups/'+id;
  const detail=async who=>(await req(who,path)).json();
  const directory=async()=>(await (await req(2,'groups')).json()).groups;
  const settings=(who,fields)=>req(who,path+'/details',{title:'Evening group',intro:'Private description',...fields});
  const request=()=>req(2,path+'/join-request',{});
  const review=(who,requestId,approve)=>req(who,path+'/review-request',{requestId,approve});
  assert.deepEqual(await directory(),[]);
  assert.equal((await settings(0,{visibility:'invalid'})).status,400);
  assert.equal((await settings(0,{visibility:'listed',membersCanAdd:true,membersCanEdit:true})).status,200);
  const [listing]=await directory();
  assert.equal(listing.locked,true);
  assert.deepEqual(listing.avatars,[]);
  assert.equal(listing.intro,undefined);
  assert.equal((await detail(0)).capacity,3);
  const invitation=await detail(2);
  assert.deepEqual(invitation,{id,title:'Evening group',visibility:'listed',locked:true,joined:false,requested:false});
  const photo=Buffer.from('group picture').toString('base64');
  db.prepare('INSERT INTO group_pictures VALUES (?,?,?)').run(id,'image/png',photo);
  db.prepare('INSERT INTO profiles VALUES (?,?)').run(users[0].id,'Group leader');
  db.prepare('INSERT INTO profile_avatars VALUES (?,?,?,?,?)').run(users[0].id,'',photo,'image/png','');
  const memberRow=db.prepare('SELECT rowid AS n FROM members WHERE group_id=? AND user_id=?').get(id,users[0].id).n;
  for(const route of ['/picture','/photo?member='+memberRow,'/member-avatar?member='+memberRow])
    assert.equal((await req(2,path+route)).status,404);
  assert.deepEqual((await directory())[0].avatars,[]);
  assert.equal((await req(2,path+'/join',{})).status,403);
  assert.equal((await request()).status,200);
  assert.equal((await request()).status,200);
  assert.equal((await detail(2)).requested,true);
  const notices=title=>db.prepare('SELECT user_id,path FROM notification_inbox WHERE title=? ORDER BY user_id').all(title).map(row=>({...row}));
  assert.deepEqual(notices('Group join request'),[{user_id:users[0].id,path:'#messages/'+id}]);
  assert.deepEqual(notices('Group join request approved'),[]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM notification_emails WHERE category='requests'").get().n,0);
  db.prepare("INSERT INTO email_preferences VALUES(?,'requests',1)").run(users[0].id);
  assert.equal((await req(2,path+'/messages')).status,403);
  assert.equal((await req(2,path+'/fellowship')).status,403);
  assert.equal((await req(1,path+'/add-member',{memberCode:users[2].id})).status,403);
  assert.equal((await settings(1,{locked:false})).status,403);
  assert.equal((await settings(1,{visibility:'invite'})).status,200);
  assert.deepEqual(await directory(),[]);
  assert.equal((await detail(1)).requests,undefined);
  const [first]=(await detail(0)).requests;
  assert.equal((await review(1,first.id,true)).status,403);
  assert.equal((await review(0,first.id,false)).status,200);
  assert.equal((await detail(2)).requested,false);
  assert.equal((await request()).status,200);
  assert.equal((await review(0,first.id,true)).status,409);
  const [second]=(await detail(0)).requests;
  assert.equal((await settings(0,{capacity:2})).status,200);
  assert.equal((await review(0,second.id,true)).status,409);
  assert.equal((await settings(0,{capacity:3})).status,200);
  assert.equal((await review(0,second.id,true)).status,200);
  assert.deepEqual((await detail(0)).requests,[]);
  assert.deepEqual(notices('Group join request approved'),[{user_id:users[2].id,path:'#messages/'+id}]);
  const queued=category=>db.prepare('SELECT user_id FROM notification_emails WHERE category=? ORDER BY user_id').all(category).map(row=>row.user_id);
  assert.deepEqual(queued('requests'),[users[0].id]);
  assert.deepEqual(queued('invitations'),[users[1].id,users[2].id].sort());
  assert.equal((await req(2,path+'/messages')).status,200);
  assert.equal((await detail(2)).intro,'Private description');
  assert.equal((await req(0,path+'/remove-member',{member:users[2].id})).status,200);
  assert.equal((await req(2,path+'/messages')).status,403);
  assert.equal((await req(2,path+'/join',{})).status,403);
  assert.equal((await request()).status,200);
  assert.equal((await settings(0,{locked:false})).status,200);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM group_join_requests').get().n,0);
  assert.equal((await req(2,path+'/join',{})).status,200);
});

test('poll settings enforce selection, deadlines, edit delegation and revision-checked ballots',async t=>{
  const {req,db,now}=await groupFixture(t);
  const {id}=await (await req(0,'groups',{title:'Poll settings'})).json();
  const path='groups/'+id, fellowship=path+'/fellowship';
  await req(1,path+'/join',{});
  const read=async who=>(await (await req(who,fellowship)).json()).polls[0];
  const create={kind:'poll',question:'Which day?',options:['Monday','Tuesday','Wednesday'],multiple:true,deadline:now+60000,membersEdit:false};
  assert.equal((await req(0,fellowship,{...create,deadline:now-1})).status,400);
  assert.equal((await req(0,fellowship,create)).status,200);
  const p=await read(1);
  assert.equal(p.canEdit,false);
  const vote=(who,choices,revision=p.revision)=>req(who,fellowship,{kind:'vote',id:p.id,choices,revision});
  const edit=(who,settings)=>req(who,fellowship,{...create,kind:'edit-poll',id:p.id,revision:p.revision,...settings});
  assert.equal((await vote(2,[0,1])).status,403);
  assert.equal((await vote(1,[0,1])).status,200);
  assert.deepEqual((await read(1)).votes,[{choice:0,count:1,mine:1},{choice:1,count:1,mine:1}]);
  assert.equal((await vote(0,[0,2])).status,200);
  assert.equal((await vote(1,[1])).status,200);
  assert.deepEqual((await read(0)).votes,[{choice:0,count:1,mine:1},{choice:1,count:1,mine:0},{choice:2,count:1,mine:1}]);
  assert.equal((await edit(1,{question:'Not permitted'})).status,403);
  assert.equal((await edit(0,{membersEdit:true,question:'Which meeting day?'})).status,200);
  let latest=await read(1);
  assert.equal(latest.canEdit,true);assert.equal(latest.mine,false);
  assert.equal(latest.votes.length,3);
  assert.equal((await vote(1,[2])).status,409);
  assert.equal((await edit(1,{revision:latest.revision,membersEdit:false})).status,403);
  assert.equal((await edit(1,{revision:latest.revision,membersEdit:true,multiple:false})).status,409);
  assert.equal((await edit(1,{revision:latest.revision,membersEdit:true,multiple:false,resetVotes:true})).status,200);
  latest=await read(1);
  assert.deepEqual(latest.votes,[]);
  assert.equal((await vote(1,[0,1],latest.revision)).status,400);
  assert.equal((await vote(1,[1],latest.revision)).status,200);
  const message=(await (await req(0,path+'/messages')).json()).messages[0];
  assert.equal(message.body,'Which day?');assert.equal(message.poll.multiple,false);assert.equal(message.poll.canEdit,true);
  db.prepare('UPDATE group_polls SET deadline=? WHERE id=?').run(now-1,p.id);
  assert.equal((await vote(1,[],latest.revision)).status,409);
  assert.equal((await edit(0,{revision:latest.revision,membersEdit:true,multiple:false,deadline:null})).status,200);
  latest=await read(1);
  assert.equal(latest.deadline,null);
  assert.equal((await vote(1,[],latest.revision)).status,200);
  assert.deepEqual((await read(0)).votes,[]);
});

test('prayer responses count repeated prayers, undo only the caller and update the timeline',async t=>{
  const {req,db,now,users}=await groupFixture(t);
  const {id}=await (await req(0,'groups',{title:'Prayer group'})).json();
  const path='groups/'+id,fellowship=path+'/fellowship';
  await req(1,path+'/join',{});
  await req(0,fellowship,{kind:'prayer',body:'Pray for the students'});
  const {messages:[message],revision}=await (await req(1,path+'/messages')).json();
  assert.equal(message.body,'Pray for the students');
  assert.deepEqual(message.prayer,{id:message.prayer.id,answeredAt:null,canMarkAnswered:false,total:0,mine:0,lastPrayed:null});
  const respond=(who,kind='prayed')=>req(who,fellowship,{kind,id:message.prayer.id});
  assert.equal((await respond(2)).status,403);
  assert.deepEqual((await (await respond(1)).json()).response,{total:1,mine:1,lastPrayed:now});
  assert.equal((await respond(1)).status,429);
  Date.now.mock.mockImplementation(()=>now+2001);
  assert.deepEqual((await (await respond(1)).json()).response,{total:2,mine:2,lastPrayed:now+2001});
  assert.deepEqual((await (await respond(0)).json()).response,{total:3,mine:1,lastPrayed:now+2001});
  assert.deepEqual((await (await respond(1,'undo-prayed')).json()).response,{total:2,mine:1,lastPrayed:now});
  assert.deepEqual((await (await respond(1,'undo-prayed')).json()).response,{total:1,mine:0,lastPrayed:null});
  assert.deepEqual((await (await respond(1,'undo-prayed')).json()).response,{total:1,mine:0,lastPrayed:null});
  const delta=await (await req(0,path+'/messages?since='+revision+'&after='+message.id)).json();
  assert.equal(delta.updates[0].id,message.id);
  assert.deepEqual(delta.updates[0].prayer,{id:message.prayer.id,answeredAt:null,canMarkAnswered:true,mine:1,total:1,lastPrayed:now+2001});
  const history=await (await req(1,fellowship)).json();
  assert.deepEqual(history.prayers[0].response,{total:1,mine:0,lastPrayed:null});
  const times=db.prepare('SELECT user_id,prayed_at FROM group_prayer_times').all();
  assert.deepEqual(times.map(r=>({...r})),[{user_id:users[0].id,prayed_at:now+2001}]);
  const paged=await (await req(1,fellowship+'?history=prayer')).json();
  assert.deepEqual(paged.items[0].response,{total:1,mine:0,lastPrayed:null});
  const answer=(who,answered)=>req(who,fellowship,{kind:'prayer-answered',id:message.prayer.id,answered});
  assert.equal((await answer(1,true)).status,403);
  assert.equal((await answer(2,true)).status,403);
  assert.equal((await answer(0,'true')).status,400);
  assert.equal((await answer(0,true)).status,200);
  const answered=await (await req(1,path+'/messages?since='+delta.revision+'&after='+message.id)).json();
  assert.equal(answered.updates[0].prayer.answeredAt,now+2001);
  assert.equal(answered.updates[0].prayer.canMarkAnswered,false);
  assert.equal(answered.updates[0].prayer.total,1);
  assert.equal((await (await req(1,fellowship+'?history=prayer')).json()).items[0].answeredAt,now+2001);
  assert.equal((await (await req(1,fellowship)).json()).prayers[0].answeredAt,now+2001);
  assert.equal((await answer(1,false)).status,403);
  assert.equal((await answer(0,false)).status,200);
  assert.equal((await (await req(1,path+'/messages')).json()).messages[0].prayer.answeredAt,null);
  await req(0,path+'/message?message='+message.id,undefined,'DELETE');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM group_prayer_times').get().n,0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM group_prayer_responses').get().n,0);
  assert.equal((await respond(1)).status,404);
});

test('poll and prayer migrations retain existing choices and simplify only fellowship message bodies',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec('PRAGMA foreign_keys=ON');
  const files=(await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort();
  for(const f of files.filter(f=>f<'0086'))db.exec(await readFile('drizzle/'+f,'utf8'));
  const owner=randomUUID(),group=randomUUID(),poll=randomUUID(),prayer=randomUUID(),now=Date.now();
  db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(owner,'legacy-fellowship@example.test','salt','hash');
  db.prepare('INSERT INTO groups VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(group,'Legacy group','','English','John','','[1]','2026-12-01','18:00','UTC',30,'In person','','listed',10,owner,now);
  db.prepare('INSERT INTO members VALUES (?,?,?)').run(group,owner,now);
  db.prepare('INSERT INTO group_polls VALUES (?,?,?,?,?,?)').run(poll,group,owner,'Which day?','["Monday","Tuesday"]',now);
  db.prepare('INSERT INTO group_poll_votes VALUES (?,?,?)').run(poll,owner,1);
  db.prepare('INSERT INTO group_prayers(id,group_id,user_id,body,created) VALUES (?,?,?,?,?)').run(prayer,group,owner,'A request',now);
  db.prepare('INSERT INTO messages(group_id,user_id,body,created) VALUES (?,?,?,?)').run(group,owner,'Poll\nOrdinary message',now);
  const before=db.prepare('SELECT id,body,fellowship_id FROM messages ORDER BY id').all();
  for(const f of files.filter(f=>f>='0086'&&f<'0089'))db.exec(await readFile('drizzle/'+f,'utf8'));
  const after=db.prepare('SELECT id,body,fellowship_id FROM messages ORDER BY id').all();
  assert.deepEqual(after.map(m=>m.id),before.map(m=>m.id));
  assert.deepEqual(after.map(m=>m.body),['Which day?','A request','Poll\nOrdinary message']);
  const settings=db.prepare('SELECT deadline,multiple,members_edit,revision FROM group_polls WHERE id=?').get(poll);
  assert.deepEqual({...settings},{deadline:null,multiple:0,members_edit:0,revision:1});
  assert.deepEqual({...db.prepare('SELECT choice,choices FROM group_poll_votes WHERE poll_id=?').get(poll)},{choice:1,choices:null});
  assert.equal(db.prepare('SELECT count(*) n FROM group_prayer_responses').get().n,0);
  db.prepare('INSERT INTO group_prayer_responses VALUES (?,?,?,?)').run(prayer,owner,2,now);
  db.exec(await readFile('drizzle/0089_group_prayer_timestamps.sql','utf8'));
  assert.equal(db.prepare('SELECT count FROM group_prayer_responses').get().count,2);
  assert.equal(db.prepare('SELECT count(*) n FROM group_prayer_times').get().n,0);
  db.prepare('UPDATE group_prayer_responses SET count=count+1,last_prayed=?').run(now+2001);
  assert.equal(db.prepare('SELECT prayed_at FROM group_prayer_times').get().prayed_at,now+2001);
  db.prepare('UPDATE group_prayer_responses SET count=count-1').run();
  assert.equal(db.prepare('SELECT count(*) n FROM group_prayer_times').get().n,0);
  assert.equal(db.prepare('SELECT count FROM group_prayer_responses').get().count,2);
  db.prepare('DELETE FROM groups WHERE id=?').run(group);
  assert.equal(db.prepare('SELECT count(*) n FROM group_prayer_responses').get().n,0);
});

test('fellowship history reaches every retained request and poll, searches old items and respects membership',async t=>{
  const {req,db,now,users}=await groupFixture(t);
  const {id}=await (await req(0,'groups',{title:'History group'})).json();
  const path='groups/'+id,fellowship=path+'/fellowship';
  await req(1,path+'/join',{});
  const {id:other}=await (await req(2,'groups',{title:'Other group'})).json();
  const prayers=[],polls=[];
  const addPrayer=db.prepare('INSERT INTO group_prayers(id,group_id,user_id,body,created) VALUES (?,?,?,?,?)');
  const addPoll=db.prepare('INSERT INTO group_polls(id,group_id,user_id,question,options,created) VALUES (?,?,?,?,?,?)');
  for(let i=0;i<75;i++){
    const pid=randomUUID();prayers.push(pid);
    addPrayer.run(pid,id,users[0].id,i===0?'Legacy campus prayer':'Prayer '+i,now+(i===0?-1000:0));
  }
  for(let i=0;i<45;i++){
    const pid=randomUUID();polls.push(pid);
    addPoll.run(pid,id,users[0].id,'Question '+i,JSON.stringify(i===0?['legacy choice','other']:['yes','no']),now+(i===0?-1000:0));
  }
  addPrayer.run(randomUUID(),other,users[2].id,'Legacy campus secret',now);
  // Older records created before chat integration still appear, without a chat jump.
  db.prepare('DELETE FROM messages WHERE fellowship_id=?').run(prayers[0]);
  db.prepare('INSERT INTO group_prayer_responses VALUES (?,?,?,?)').run(prayers[0],users[1].id,2,now);
  db.prepare('INSERT INTO group_poll_votes(poll_id,user_id,choice) VALUES (?,?,?)').run(polls[0],users[1].id,0);
  db.prepare('UPDATE group_polls SET deadline=? WHERE id=?').run(now-1,polls[0]);
  const get=async params=>{
    const response=await req(1,fellowship+'?'+new URLSearchParams(params));
    assert.equal(response.status,200);return response.json();
  };
  const all=async kind=>{
    let cursor=null;const result=[];
    do{
      const page=await get({history:kind,...(cursor?{before:cursor.created,beforeId:cursor.id}:{})});
      assert.ok(page.items.length<=20);
      result.push(...page.items);cursor=page.nextCursor;
    }while(cursor);
    return result;
  };
  assert.equal((await req(2,fellowship+'?history=prayer')).status,403);
  for(const invalid of ['history=invalid','history=poll&before=42','history=prayer&before=abc&beforeId='+prayers[0],'history=prayer&item=nope']){
    assert.equal((await req(1,fellowship+'?'+invalid)).status,400);
  }
  const prayerHistory=await all('prayer'),pollHistory=await all('poll');
  assert.equal(prayerHistory.length,75);assert.equal(new Set(prayerHistory.map(p=>p.id)).size,75);
  assert.equal(pollHistory.length,45);assert.equal(new Set(pollHistory.map(p=>p.id)).size,45);
  assert.equal(prayerHistory.at(-1).id,prayers[0]);assert.equal(pollHistory.at(-1).id,polls[0]);
  assert.equal(prayerHistory.at(-1).messageId,null);
  assert.deepEqual(prayerHistory.at(-1).response,{total:2,mine:2,lastPrayed:null});
  assert.equal(pollHistory.at(-1).deadline,now-1);
  assert.deepEqual(pollHistory.at(-1).votes,[{choice:0,count:1,mine:1}]);
  assert.equal('user_id' in pollHistory[0],false);
  const prayerSearch=await get({history:'prayer',q:'legacy campus'});
  assert.deepEqual(prayerSearch.items.map(p=>p.id),[prayers[0]]);
  const pollSearch=await get({history:'poll',q:'legacy choice'});
  assert.deepEqual(pollSearch.items.map(p=>p.id),[polls[0]]);
  assert.ok(Number.isSafeInteger(pollSearch.items[0].messageId));
  assert.equal((await get({history:'poll',item:polls[0]})).items[0].id,polls[0]);
  await req(0,fellowship,{kind:'remove-prayer',id:prayers[0]});
  assert.deepEqual((await get({history:'prayer',item:prayers[0]})).items,[]);
});

test('blind polls hide all other votes in chat and fellowship until the fixed deadline',async t=>{
  const {req,db,now}=await groupFixture(t);
  const {id}=await (await req(0,'groups',{title:'Blind voting'})).json();
  const path='groups/'+id,fellowship=path+'/fellowship';
  await req(1,path+'/join',{});
  const create={kind:'poll',question:'Which day?',options:['Monday','Tuesday','Wednesday'],multiple:true,blind:true,deadline:now+60000};
  assert.equal((await req(0,fellowship,{...create,deadline:now-1})).status,400);
  assert.equal((await req(0,fellowship,{...create,blind:'true'})).status,400);
  assert.equal((await req(0,fellowship,create)).status,200);
  const read=async who=>(await (await req(who,fellowship)).json()).polls[0];
  const p=await read(0);
  const message=(await (await req(0,path+'/messages')).json()).messages[0];
  const vote=(who,choices)=>req(who,fellowship,{kind:'vote',id:p.id,choices,revision:p.revision});
  assert.equal((await vote(0,[0,1])).status,200);
  assert.equal((await vote(1,[1,2])).status,200);
  const snapshots=async who=>[
    await read(who),
    (await (await req(who,fellowship+'?history=poll')).json()).items[0],
    (await (await req(who,path+'/messages')).json()).messages[0].poll,
    (await (await req(who,path+'/message?message='+message.id)).json()).message.poll,
    (await (await req(who,path+'/messages?since='+message.revision+'&after='+message.id)).json()).updates[0].poll
  ];
  for(const who of [0,1]){
    for(const poll of await snapshots(who)){
      assert.equal(poll.blind,true);
      assert.equal(poll.resultsHidden,true);
      assert.deepEqual(poll.votes,(who===0?[0,1]:[1,2]).map(choice=>({choice,count:null,mine:1})));
    }
  }
  const edit={...create,kind:'edit-poll',id:p.id,revision:p.revision};
  assert.equal((await req(0,fellowship,{...edit,blind:false})).status,400);
  assert.equal((await req(0,fellowship,{...edit,deadline:now+120000})).status,400);
  db.prepare('UPDATE group_polls SET deadline=? WHERE id=?').run(now-1,p.id);
  assert.equal((await vote(1,[])).status,409);
  assert.equal((await req(0,fellowship,{...edit,deadline:now-1})).status,409);
  for(const poll of await snapshots(0)){
    assert.equal(poll.resultsHidden,false);
    assert.deepEqual(poll.votes,[{choice:0,count:1,mine:1},{choice:1,count:2,mine:1},{choice:2,count:1,mine:0}]);
  }
});

test('no-deadline blind polls reveal permanently when all current members vote',async t=>{
  const {req,db}=await groupFixture(t);
  const {id}=await (await req(0,'groups',{title:'Everyone votes'})).json();
  const path='groups/'+id,fellowship=path+'/fellowship';
  await req(1,path+'/join',{});
  const create={kind:'poll',question:'Which day?',options:['Monday','Tuesday'],blind:true};
  const createPoll=async()=>{assert.equal((await req(0,fellowship,create)).status,200);return (await (await req(0,fellowship)).json()).polls[0];};
  const p=await createPoll();
  const first=await (await req(0,fellowship,{kind:'vote',id:p.id,revision:p.revision,choices:[0]})).json();
  assert.equal(first.poll.resultsHidden,true);
  assert.deepEqual(first.poll.votes,[{choice:0,count:null,mine:1}]);
  const before=(await (await req(0,path+'/messages')).json());
  const last=await (await req(1,fellowship,{kind:'vote',id:p.id,revision:p.revision,choices:[1]})).json();
  assert.equal(last.poll.resultsHidden,false);
  assert.ok(last.poll.revealedAt);
  assert.deepEqual(last.poll.votes,[{choice:0,count:1,mine:0},{choice:1,count:1,mine:1}]);
  const delta=(await (await req(0,path+'/messages?since='+before.revision+'&after='+before.messages.at(-1).id)).json()).updates[0].poll;
  assert.equal(delta.resultsHidden,false);
  assert.equal(delta.revealedAt,last.poll.revealedAt);
  assert.equal((await req(0,fellowship,{kind:'vote',id:p.id,revision:last.poll.revision,choices:[]})).status,409);
  // Adding another member never hides an already revealed tally.
  await req(2,path+'/join',{});
  const stored=db.prepare('SELECT revealed_at FROM group_polls WHERE id=?').get(p.id);
  assert.equal(stored.revealed_at,last.poll.revealedAt);
  const q=await createPoll();
  await req(0,fellowship,{kind:'vote',id:q.id,revision:q.revision,choices:[0]});
  await req(1,fellowship,{kind:'vote',id:q.id,revision:q.revision,choices:[1]});
  assert.equal(db.prepare('SELECT revealed_at FROM group_polls WHERE id=?').get(q.id).revealed_at,null);
  // Removing the only non-voter satisfies the current membership condition.
  db.prepare('DELETE FROM members WHERE group_id=? AND user_id=?').run(id,db.prepare('SELECT user_id FROM members WHERE group_id=? AND user_id NOT IN (SELECT user_id FROM group_poll_votes WHERE poll_id=?)').get(id,q.id).user_id);
  assert.ok(db.prepare('SELECT revealed_at FROM group_polls WHERE id=?').get(q.id).revealed_at);
});

test('unapproved accounts can privately message all administrators, with per-reply name disclosure',async t=>{
  const {db,req,users}=await groupFixture(t);
  db.exec('DELETE FROM community_memberships');
  for(const user of users.slice(1)){
    db.prepare("INSERT INTO media_admins(user_id) VALUES (?)").run(user.id);
  }
  db.prepare('INSERT INTO profiles(user_id,name) VALUES (?,?)').run(users[1].id,'Admin One');
  db.prepare('INSERT INTO profiles(user_id,name) VALUES (?,?)').run(users[2].id,'Admin Two');
  assert.equal((await req(0,'admin-messages',{body:'   '})).status,400);
  assert.equal((await req(0,'admin-messages',{body:'Help please',reveal:true,admin_id:users[1].id})).status,201);
  assert.equal((await req(0,'admin/messages')).status,403);
  assert.equal((await req(0,'admin-messages/'+users[1].id)).status,404);
  assert.equal((await req(0,'admin/messages/'+users[0].id,{body:'Fake reply'})).status,403);
  const path='admin/messages/'+users[0].id;
  for(const admin of [1,2]){
    const inbox=await (await req(admin,'admin/messages')).json();
    assert.equal(inbox.threads[0].id,users[0].id);
  }
  assert.equal((await req(1,path,{body:'Anonymous reply'})).status,201);
  assert.equal((await req(2,path,{body:'Named reply',reveal:true})).status,201);
  const visible=await (await req(0,'admin-messages')).json();
  assert.deepEqual(visible.messages.map(m=>m.revealed_name),[null,null,'Admin Two']);
  assert.ok(!JSON.stringify(visible).includes('Admin One'));
  assert.ok(!JSON.stringify(visible).includes(users[1].id));
  const admin=await (await req(2,path)).json();
  assert.equal(admin.messages[1].internal_name,'Admin One');
  assert.equal(admin.messages[2].internal_name,'Admin Two');
  assert.equal((await (await req(1,'admin-messages')).json()).messages.length,0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notification_inbox WHERE path='#admin-messages' AND user_id=?").get(users[0].id).n,2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notification_inbox WHERE path=?").get('#admin/messages/'+users[0].id).n,2);
  db.prepare("DELETE FROM media_admins WHERE user_id=?").run(users[2].id);
  assert.equal((await req(2,path)).status,403);
  db.prepare("INSERT INTO account_roles(user_id,role) VALUES (?,'community_manager')").run(users[2].id);
  assert.equal((await req(2,'admin/messages')).status,403);
});

test('group email invitations respect member permissions and open the invitation without granting access',async t=>{
  const {env,req,users,db}=await groupFixture(t);
  const group=await (await req(0,'groups',{title:'Evening group',visibility:'invite',locked:true})).json();
  const invite='groups/'+group.id+'/email-invite',recipient={email:'community2@example.test'};
  assert.equal((await req(1,invite,recipient)).status,403);
  assert.equal((await req(0,invite,recipient)).status,200);
  assert.equal((await req(0,invite,recipient)).status,200);
  const sent=[];
  env.RESET_EMAIL={send:async message=>sent.push(message)};
  const {deliverNotificationEmails}=await import('../worker/notification-email.js');
  await deliverNotificationEmails(env);
  assert.equal(sent.length,1);
  assert.equal(sent[0].to,recipient.email);
  assert.ok(sent[0].text.includes('#invite/'+group.id));
  assert.equal(db.prepare('SELECT 1 FROM members WHERE group_id=? AND user_id=?').get(group.id,users[2].id),undefined);
});

test('staff chat backfills the roster and follows overlapping staff role grants',async t=>{
  const {db,req,users,migrate}=await groupFixture(t,{beforeMigration:true});
  db.prepare('INSERT INTO media_admins(user_id) VALUES (?)').run(users[0].id);
  await migrate();
  const {id}=db.prepare("SELECT id FROM groups WHERE visibility='staff'").get();
  const path='groups/'+id;
  const roster=async()=>(await (await req(0,path)).json()).members.map(m=>m.id).sort();
  assert.deepEqual(await roster(),[users[0].id]);
  assert.equal((await req(1,path+'/join',{})).status,404);
  assert.equal((await req(1,path+'/join-request',{})).status,404);
  const grant=db.prepare('INSERT INTO account_roles(user_id,role) VALUES (?,?)');
  grant.run(users[1].id,'staff_coach');
  grant.run(users[1].id,'staff');
  db.prepare('INSERT INTO staff_intern_grants VALUES (?,?)').run(users[2].id,Date.now());
  assert.deepEqual(await roster(),users.map(u=>u.id).sort());
  assert.ok((await (await req(2,'groups?chat=1')).json()).groups.some(g=>g.id===id));
  db.prepare("DELETE FROM account_roles WHERE user_id=? AND role='staff'").run(users[1].id);
  assert.equal((await req(1,path+'/messages')).status,200);
  db.prepare('DELETE FROM account_roles WHERE user_id=?').run(users[1].id);
  db.prepare('DELETE FROM staff_intern_grants WHERE user_id=?').run(users[2].id);
  assert.deepEqual(await roster(),[users[0].id]);
  assert.equal((await req(1,path+'/messages')).status,404);
});
