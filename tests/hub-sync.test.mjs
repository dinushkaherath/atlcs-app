import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdir,readFile} from 'node:fs/promises';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import worker from '../worker/index.js';
import {runPersonalReminders} from '../worker/personal-reminders.js';
import {searchSongs} from '../public/features/offline-library.js';
import {prunePersonalSongMedia} from '../worker/personal-song-media.js';
import {guidedRevivalCompletionId,morningRevivalKey} from '../public/quiet-hours.js';

async function fixture(t){
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec('PRAGMA foreign_keys=ON');
  for(const file of (await readdir('drizzle')).filter(name=>name.endsWith('.sql')).sort())sql.exec(await readFile('drizzle/'+file,'utf8'));
  function compile(statement,args=[]){
    const query=sql.prepare(statement);
    const execute=()=>{
      if(query.columns().length){
        const results=query.all(...args);
        return {results,meta:{changes:results.length}};
      }
      const meta=query.run(...args);
      return {meta:{...meta,last_row_id:meta.lastInsertRowid},results:[]};
    };
    return {bind:(...values)=>compile(statement,values),first:async()=>query.get(...args)??null,
      all:async()=>({results:query.all(...args)}),run:async()=>execute(),execute};
  }
  const env={DB:{prepare:compile,batch:async statements=>{
    sql.exec('BEGIN');
    try{const result=statements.map(statement=>statement.execute());sql.exec('COMMIT');return result;}
    catch(error){sql.exec('ROLLBACK');throw error;}
  }},ACS_SESSION_SECRET:'fixture',ASSETS:{fetch:async request=>{
    const path=new URL(request.url).pathname;
    return new Response(await readFile(new URL('../public'+path,import.meta.url)));
  }}};
  const account=(name,{approved=true,admin=false}={})=>{
    const id=randomUUID();
    sql.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,id+'@example.test','salt','hash');
    sql.prepare('INSERT INTO profiles(user_id,name) VALUES (?,?)').run(id,name);
    if(approved)sql.prepare('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)').run(id,Date.now());
    if(admin)sql.prepare('INSERT INTO media_admins VALUES (?)').run(id);
    return {id,session(){
      const token=randomBytes(32).toString('base64url');
      sql.prepare('INSERT INTO account_sessions VALUES (?,?,?)')
        .run(createHash('sha256').update(token).digest('base64url'),id,Date.now()+3600000);
      return token;
    }};
  };
  async function request(path,token,method='GET',data,accountId){
    const jobs=[];
    const headers={...(token&&{cookie:'acs_account='+token}),...(accountId&&{'X-ACS-Device-Account':accountId})};
    if(data!==undefined)headers['Content-Type']='application/json';
    const response=await worker.fetch(new Request('https://hub.example.test/api/'+path,
      {method,headers,...(data===undefined?{}:{body:JSON.stringify(data)})}),env,{waitUntil:job=>jobs.push(job)});
    await Promise.all(jobs);
    return {status:response.status,body:await response.json()};
  }
  return {sql,env,account,request};
}
const saved=(item,value,revision=0)=>({item,value,revision,mutation:randomUUID()});

test('seven-minute completions keep independent timestamps private to the account',async t=>{
  const {account,request}=await fixture(t);
  const owner=account('Reader'),device=owner.session(),secondDevice=owner.session(),other=account('Other').session();
  const path='account-content/seven-minutes';
  const now=Date.UTC(2026,11,5,13);
  const key=morningRevivalKey({zone:'America/New_York',revival_mode:'custom',revival_start_min:420,revival_end_min:600},now);
  const first=saved(randomUUID(),now),second=saved(guidedRevivalCompletionId(key),first.value+420000);
  assert.equal((await request(path,null,'PUT',first)).status,401);
  assert.equal((await request(path,device,'PUT',saved('invalid',first.value))).status,400);
  assert.equal((await request(path,device,'PUT',saved(randomUUID(),'invalid'))).status,400);
  for(const completion of [first,second])assert.equal((await request(path,device,'PUT',completion)).status,200);
  const {items}=(await request(path,secondDevice)).body;
  assert.deepEqual(items.map(item=>item.value).sort(),[first.value,second.value]);
  assert.deepEqual((await request(path,other)).body.items,[]);
});

test('personal songs, Scripture overrides, reading plans and completion history use isolated, revisioned account records',async t=>{
  const {account,request}=await fixture(t);
  const owner=account('Reader'),first=owner.session(),second=owner.session(),other=account('Other').session();
  const admin=account('Administrator',{admin:true}).session();
  const date='2026-12-05',defaultVerse={date,reference:'John 3:16'};
  assert.equal((await request('admin/home-scripture',first,'PUT',defaultVerse)).status,403);
  assert.equal((await request('admin/home-scripture',admin,'PUT',defaultVerse)).status,200);
  assert.equal((await request('home-scripture?date='+date,first)).body.scripture.reference,'John 3:16');
  assert.equal((await request('account-content/scripture',first,'PUT',saved(date,'Acts 99:1'))).status,400);
  assert.equal((await request('account-content/scripture',first,'PUT',saved('2034-04-02','John 3:16; Romans 8:28'))).status,200);
  assert.equal((await request('account-content/scripture',first,'PUT',saved('2034-04-03','John 3:1–20; Romans 8:28'))).status,400);
  assert.equal((await request('account-content/song')).status,401);
  assert.equal((await request('account-content/song',other,'GET',undefined,owner.id)).status,401);

  const plan='custom:'+randomUUID();
  const values=[
    ['scripture',saved(date,{reference:'John 1:1; Romans 8:28',custom:['Personal text','']})],
    ['scripture',saved('enabled',true)],
    ['reading-plan',saved(plan,{id:plan,name:'Morning reading',entries:[[date,'John 1']]})],
    ['reading-selection',saved('active',plan)],
    ['reading-progress',saved(plan+'|'+date,{'42:1':'2026-12-05T13:15:44.000Z',previous:true})],
    ['song',saved(randomUUID(),{title:'Personal hymn',lyrics:'[C]Grace shines so brightly',lang:'english',author:'Reader'})]
  ];
  for(const [kind,record] of values){
    const path='account-content/'+kind;
    assert.equal((await request(path,first,'PUT',record)).body.revision,1);
    assert.equal((await request(path,second,'PUT',record)).body.revision,1);
    assert.deepEqual((await request(path,second)).body.items.find(row=>row.item===record.item).value,record.value);
    assert.deepEqual((await request(path,other)).body.items,[]);
  }
  const previous=values[4][1], progress='account-content/reading-progress';
  const update=await request(progress,second,'PUT',saved(previous.item,{previous:'2026-12-05T13:15:44.000Z'},1));
  assert.equal(update.body.revision,2);
  assert.equal((await request(progress,first,'PUT',saved(previous.item,previous.value,1))).status,409);
  assert.deepEqual((await request(progress,first)).body.items[0].value,{previous:'2026-12-05T13:15:44.000Z'});
  const song=values.at(-1)[1];
  assert.equal(searchSongs([{...song.value,custom:true}],'shines so brightly').length,1);
  assert.equal((await request('account-content/song',second,'PUT',saved(song.item,null,1))).status,200);
  assert.equal((await request('account-content/song',first,'PUT',song)).status,409);
  assert.equal((await request('account-content/song',first)).body.items[0].value,null);
  assert.equal((await request('account-content/scripture',second,'PUT',saved('enabled',false,1))).status,200);
  assert.deepEqual((await request('account-content/scripture',first)).body.items.find(row=>row.item===date).value,values[0][1].value);
  assert.equal((await request('home-scripture?date='+date,first)).body.scripture.reference,'John 3:16');
});

test('guest reading progress imports once without replacing existing account records',async t=>{
  const {account,request}=await fixture(t);
  const owner=account('Reader'),first=owner.session(),second=owner.session(),other=account('Other').session();
  const path='account-content/reading-progress',plan='custom:'+randomUUID();
  const date='2026-12-05',stamp=date+'T13:15:44.000Z';
  const planEntry={kind:'reading-plan',item:plan,value:{id:plan,name:'Guest reading',entries:[[date,'John 1']]}};
  const progressEntry={kind:'reading-progress',item:plan+'|'+date,value:{'42:1':stamp,previous:true}};
  const selectionEntry={kind:'reading-selection',item:'active',value:plan};
  const entries=[planEntry,progressEntry,selectionEntry];
  assert.equal((await request(path,null,'POST',{entries})).status,401);
  assert.equal((await request(path,other,'POST',{entries},owner.id)).status,401);
  assert.equal((await request(path,first,'POST',{entries:[...entries,{...progressEntry}]})).status,400);
  assert.deepEqual((await request('account-content/reading-plan',first)).body.items,[]);

  await request('account-content/reading-selection',first,'PUT',saved('active','get-rooted'));
  const competing={...progressEntry,item:plan+'|2026-12-06'};
  const outcomes=await Promise.all([
    request(path,first,'POST',{entries},owner.id),request(path,second,'POST',{entries:[planEntry,competing,selectionEntry]},owner.id)
  ]);
  assert.deepEqual(outcomes.map(response=>response.status).sort(),[200,409]);
  const imported=outcomes[0].status===200?progressEntry:competing;
  const {items}=(await request(path,second)).body;
  assert.equal(items.length,1);
  assert.equal(items[0].item,imported.item);
  assert.deepEqual(items[0].value,imported.value);
  assert.deepEqual((await request('account-content/reading-plan',second)).body.items[0].value,planEntry.value);
  assert.equal((await request('account-content/reading-selection',second)).body.items[0].value,'get-rooted');
  assert.deepEqual((await request(path,other)).body.items,[]);
});

test('practice uploads only open for the owner and are cleaned up after removal',async t=>{
  const {sql,env,account,request}=await fixture(t);
  const owner=account('Song owner',{approved:false}),first=owner.session(),second=owner.session();
  const other=account('Other member',{admin:true}).session();
  const objects=new Map();
  env.MEDIA_BUCKET={
    put:async(key,bytes)=>objects.set(key,Buffer.from(bytes)),
    get:async(key,{range}={})=>objects.has(key)?{body:range?objects.get(key).subarray(range.offset,range.offset+range.length):objects.get(key)}:null,
    delete:async key=>objects.delete(key)
  };
  const item=randomUUID();
  const raw=(suffix,token,init={})=>worker.fetch(new Request('https://hub.example.test/api/personal-song-media/'+item+'/'+suffix,
    {...init,headers:{...init.headers,...(token?{cookie:'acs_account='+token}:{})}}),env,{waitUntil(){}});
  const upload=(slot,token,data,mime)=>{
    const form=new FormData();form.append('file',new Blob([data],{type:mime}),'fixture');
    return raw(slot,token,{method:'POST',body:form});
  };
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMycAAAAASUVORK5CYII=','base64');
  const wav=Buffer.alloc(44);
  wav.write('RIFF');wav.writeUInt32LE(36,4);wav.write('WAVE',8);
  assert.equal((await upload('photo',null,png,'image/png')).status,401);
  assert.equal((await upload('photo',first,Buffer.from('<script>'),'image/png')).status,400);
  assert.equal((await upload('recording',first,png,'image/png')).status,400);
  const photoResponse=await upload('photo',first,png,'image/png');
  assert.equal(photoResponse.status,201);
  const photo=await photoResponse.json();
  const audioResponse=await upload('recording',first,wav,'audio/wav');
  assert.equal(audioResponse.status,201);
  const recording=await audioResponse.json();
  assert.equal((await raw(photo.id,first)).status,404);
  const value={title:'Photo hymn',lyrics:'',author:'',lang:'english',photo,recording};
  const path='account-content/song';
  assert.equal((await request(path,other,'PUT',saved(item,value))).status,400);
  assert.equal((await request(path,first,'PUT',saved(randomUUID(),value))).status,400);
  assert.equal((await request(path,first,'PUT',saved(item,value))).status,200);
  assert.deepEqual((await request(path,second)).body.items[0].value,value);
  assert.deepEqual((await request(path,other)).body.items,[]);
  assert.equal((await raw(photo.id,null)).status,401);
  assert.equal((await raw(photo.id,other)).status,404);
  const photoRead=await raw(photo.id,second);
  assert.equal(photoRead.headers.get('Cache-Control'),'private, no-store');
  assert.deepEqual(Buffer.from(await photoRead.arrayBuffer()),png);
  const audioRange=await raw(recording.id,second,{headers:{Range:'bytes=8-11'}});
  assert.equal(audioRange.status,206);
  assert.equal(audioRange.headers.get('Content-Range'),'bytes 8-11/44');
  assert.equal(await audioRange.text(),'WAVE');
  assert.equal((await raw(recording.id,second,{method:'HEAD'})).headers.get('Content-Length'),'44');
  await prunePersonalSongMedia(env.DB,Date.now()+2*86400000);
  assert.equal((await raw(photo.id,second)).status,200);
  const {photo:removed,...recordingOnly}=value;
  assert.equal((await request(path,first,'PUT',saved(item,recordingOnly,1))).status,200);
  assert.equal((await raw(removed.id,second)).status,404);
  assert.equal((await raw(recording.id,second)).status,200);
  await prunePersonalSongMedia(env.DB,Date.now()+2*86400000);
  assert.ok(sql.prepare('SELECT id FROM pending_media_deletions WHERE id=?').get('personal-song-'+removed.id));
  sql.prepare('DELETE FROM accounts WHERE user_id=?').run(owner.id);
  assert.ok(sql.prepare('SELECT id FROM pending_media_deletions WHERE id=?').get('personal-song-'+recording.id));
});

test('community songs and attached media require current access and explicit publication',async t=>{
  const {sql,env,account,request}=await fixture(t);
  const owner=account('Song owner'),author=owner.session();
  const reader=account('Member').session(),outsider=account('Pending',{approved:false}).session();
  const item=randomUUID(),path='account-content/song',catalog='community-songs';
  env.MEDIA_BUCKET={put:async()=>{},get:async()=>({body:'WAVE'})};
  const raw=(path,token,init={})=>worker.fetch(new Request('https://hub.example.test/api/'+path,
    {...init,headers:{...init.headers,cookie:'acs_account='+token}}),env,{waitUntil(){}});
  const wav=Buffer.alloc(44);
  wav.write('RIFF');wav.writeUInt32LE(36,4);wav.write('WAVE',8);
  const form=new FormData();form.set('file',new Blob([wav],{type:'audio/wav'}),'practice.wav');
  const privatePath='personal-song-media/'+item+'/';
  const upload=await raw(privatePath+'recording',author,{method:'POST',body:form});
  assert.equal(upload.status,201);
  const recording=await upload.json();
  const song={title:'Campus hymn',lyrics:'Sing together',author:'Song author',lang:'english',recording};
  assert.equal((await request(path,author,'PUT',saved(item,song))).body.revision,1);
  assert.deepEqual((await request(catalog,reader)).body.songs,[]);
  assert.equal((await request(path,outsider,'PUT',saved(randomUUID(),{...song,recording:undefined,shared:true}))).status,403);
  const publication=saved(item,{...song,shared:true},1);
  const shared=await request(path,author,'PUT',publication);
  assert.equal(shared.status,200);
  const {sharedId}=shared.body;
  assert.match(sharedId,/^[0-9a-f]{32}$/);
  assert.equal((await request(path,author,'PUT',publication)).body.sharedId,sharedId);
  assert.equal((await request(path,author)).body.items[0].sharedId,sharedId);
  const detail=catalog+'/'+sharedId, media=detail+'/'+recording.id;
  assert.deepEqual((await request(catalog+'?q=author',reader)).body,
    {songs:[{id:sharedId,title:song.title,author:song.author,language:'english'}],hasMore:false});
  assert.deepEqual((await request(catalog+'?language=english&languages=1&id='+sharedId,reader)).body,
    {songs:[{id:sharedId,title:song.title,author:song.author,language:'english'}],hasMore:false,languages:['english']});
  assert.deepEqual((await request(catalog+'?language=français&languages=1',reader)).body,
    {songs:[],hasMore:false,languages:['english']});
  assert.deepEqual((await request(catalog+'?id='+'0'.repeat(32),reader)).body.songs,[]);
  assert.equal((await request(catalog+'?id=invalid',reader)).status,400);
  assert.deepEqual((await request(detail,reader)).body.song,
    {title:song.title,author:song.author,language:'english',lyrics:song.lyrics,recording:{id:recording.id,mime:recording.mime}});
  assert.equal((await raw(privatePath+recording.id,reader)).status,404);
  assert.equal((await raw(detail+'/'+randomUUID(),reader)).status,404);
  assert.equal((await request(detail,reader,'DELETE')).status,404);
  const streamed=await raw(media,reader,{headers:{Range:'bytes=8-11'}});
  assert.equal(streamed.status,206);
  assert.equal(streamed.headers.get('Cache-Control'),'private, no-store');
  assert.equal(await streamed.text(),'WAVE');
  for(const resource of [catalog,detail,media]){
    assert.equal((await request(resource)).status,401);
    assert.equal((await request(resource,outsider)).status,403);
  }
  assert.equal((await request(path,author,'PUT',saved(item,{...song,shared:false},2))).status,200);
  assert.equal((await request(detail,reader)).status,404);
  assert.equal((await raw(media,reader)).status,404);
  assert.equal((await request(path,author,'PUT',saved(item,publication.value,3))).body.sharedId,sharedId);
  sql.prepare('DELETE FROM community_memberships WHERE user_id=?').run(owner.id);
  assert.deepEqual((await request(catalog,reader)).body.songs,[]);
  assert.equal((await request(detail,reader)).status,404);
  assert.equal((await raw(media,reader)).status,404);
  assert.equal((await raw(privatePath+recording.id,author,{method:'HEAD'})).status,200);
});

test('Morning Revival keeps one account timer running after every device leaves',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,11,5,13)});
  const {request,account}=await fixture(t);
  const user=account('Reader'),a=user.session(),b=user.session(),other=account('Other').session();
  const owner=randomUUID(),observer=randomUUID();
  await request('quiet-hours',a,'POST',{start_min:0,end_min:0,zone:'UTC',revival_mode:'custom',
    revival_start_min:720,revival_end_min:840,revival_lock_min:5});
  const initial=await request('revival-timer',a);
  const timer=(token,action,owner,revision)=>request('revival-timer',token,action?'PUT':'GET',
    action?{action,owner,revision,windowKey:initial.body.key}:undefined).then(result=>result.body);
  assert.equal((await timer(other)).key,null);
  assert.equal((await timer(a)).revision,0);
  const [started,simultaneous]=await Promise.all([timer(a,'start',owner,0),timer(b,'start',observer,0)]);
  assert.equal(started.revision,1);
  assert.equal(simultaneous.owner,owner);
  t.mock.timers.tick(5000);
  assert.equal((await timer(a,'renew',owner,1)).revision,1);
  assert.equal((await timer(b)).elapsed,5000);
  assert.equal((await timer(a,'release',owner,1)).running,true);
  t.mock.timers.tick(60000);
  assert.equal((await timer(b)).elapsed,65000);
  assert.equal((await timer(a,'reset',owner,0)).elapsed,65000);
  t.mock.timers.tick(300000);
  assert.equal((await timer(b)).elapsed,300000);
  assert.equal((await timer(b)).running,false);
  assert.equal((await timer(b,'start',observer,1)).revision,1);
});

test('Morning Revival can synchronize a timer that already expired offline',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,11,5,13)});
  const {request,account}=await fixture(t);
  const session=account('Reader').session();
  await request('quiet-hours',session,'POST',{start_min:0,end_min:0,zone:'UTC',revival_mode:'custom',
    revival_start_min:720,revival_end_min:840,revival_lock_min:1});
  const {body:{key}}=await request('revival-timer',session);
  const {body:started}=await request('revival-timer',session,'PUT',{
    action:'start',owner:randomUUID(),revision:0,initial:60000,windowKey:key
  });
  assert.equal(started.elapsed,60000);
  assert.equal(started.running,false);
  assert.equal((await request('revival-timer',session)).body.elapsed,60000);
});

test('chat search returns each visible match, with paging, senders and protected group profiles',async t=>{
  const {sql,account,request}=await fixture(t);
  const member=account('Member'),author=account('Author'),outsider=account('Outsider');
  const viewer=member.session(),outsiderToken=outsider.session(),now=Date.now();
  const [one,two]=[member.id,author.id].sort(),direct=randomUUID(),group=randomUUID();
  sql.prepare('INSERT INTO direct_conversations(id,first_user,second_user) VALUES (?,?,?)').run(direct,one,two);
  sql.prepare('INSERT INTO groups VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(group,'Fixture group','','English','John','','[1]','2026-12-01','18:00','UTC',30,'In person','','listed',10,author.id,now);
  for(const person of [member,author])sql.prepare('INSERT INTO members VALUES (?,?,?)').run(group,person.id,now);
  sql.prepare('INSERT INTO profile_avatars(user_id,photo,mime) VALUES (?,?,?)').run(author.id,'YWJj','image/png');
  for(let i=0;i<33;i++)sql.prepare('INSERT INTO direct_messages(conversation_id,sender_id,body,created) VALUES (?,?,?,?)').run(direct,author.id,'Fixture needle '+i,now+i);
  for(let i=0;i<2;i++)sql.prepare('INSERT INTO messages(group_id,user_id,body,created) VALUES (?,?,?,?)').run(group,author.id,'Group needle '+i,now+100+i);
  const first=(await request('chat-search?q=needle',viewer)).body;
  assert.equal(first.chats.length,30);
  assert.equal(first.nextOffset,30);
  const second=(await request('chat-search?q=needle&offset=30',viewer)).body;
  assert.equal(second.nextOffset,null);
  assert.equal(new Set([...first.chats,...second.chats].map(row=>[row.kind,row.messageId].join(':'))).size,35);
  assert.ok(first.chats.every(row=>row.sender==='Author'&&row.created>=now&&row.preview.includes('needle')));
  assert.deepEqual((await request('chat-search?q=needle',outsiderToken)).body.chats,[]);
  const directMatch=first.chats.find(row=>row.kind==='direct');
  sql.prepare('INSERT INTO notification_inbox VALUES (?,?,?,?,?,?,?)')
    .run(randomUUID(),member.id,'New chat','Message arrived','#direct-message/'+direct+'/'+directMatch.messageId,now,now);
  const inbox=(await request('inbox?q=Author',viewer)).body.items;
  assert.equal(inbox.length,1);
  assert.equal(inbox[0].sender,'Author');
  const detail=(await request('groups/'+group,viewer)).body;
  assert.match(detail.members.find(person=>person.name==='Author').photo,/\/member-avatar\?member=/);
  assert.equal((await request('groups/'+group,outsiderToken)).body.members,undefined);
});

test('feedback bypasses only the ordinary authenticated administrator limit',async t=>{
  const {account,request}=await fixture(t);
  const standard=account('Member').session(),admin=account('Administrator',{admin:true}).session();
  for(let i=0;i<6;i++){
    const payload={category:'suggestion',message:'Example feedback '+i,admin:true};
    assert.equal((await request('feedback',standard,'POST',payload)).status,i<3?200:429);
    assert.equal((await request('feedback',admin,'POST',payload)).status,200);
  }
});

test('Glimmer tags enforce owner, membership, blocking and deduplication while inbox search includes read history',async t=>{
  const {sql,account,request}=await fixture(t);
  const owner=account('Glimmer author'),member=account('Same Name'),blocked=account('Same Name'),unapproved=account('Waiting',{approved:false});
  const author=owner.session(),recipient=member.session(),id=randomUUID(),now=Date.now();
  sql.prepare("INSERT INTO community_reels(id,user_id,caption,mime,size,created,expires,soundtrack_url) VALUES(?,?,?,?,?,?,?,'')")
    .run(id,owner.id,'Original','image/png',3,now,now+600000);
  sql.prepare('INSERT INTO direct_message_blocks VALUES (?,?)').run(blocked.id,owner.id);
  const path='reels/'+id,edit=(token,tags,revision=null)=>request(path,token,'PATCH',{caption:'Updated',tags,revision});
  assert.equal((await edit(author,[blocked.id])).status,400);
  assert.equal((await edit(author,[unapproved.id])).status,400);
  assert.equal((await edit(recipient,[owner.id])).status,409);
  const updated=await edit(author,[member.id,member.id]);
  assert.equal(updated.status,200);
  let revision=updated.body.revision;
  assert.equal((await edit(author,[],null)).status,409);
  assert.deepEqual((await request(path,recipient)).body.reel.tags,[{name:'Same Name'}]);
  revision=(await edit(author,[],revision)).body.revision;
  assert.equal((await edit(author,[member.id],revision)).status,200);
  const inbox=await request('inbox?q=Glimmer+author',recipient);
  assert.equal(inbox.status,200);
  assert.equal(inbox.body.items.length,1);
  assert.equal(inbox.body.items[0].title,'Tagged in a Glimmer');
  assert.equal((await request('notification-unread',recipient)).body.notifications,1);
  await request('inbox/status',recipient,'POST',{ids:[inbox.body.items[0].id],read:true});
  assert.equal((await request('notification-unread',recipient)).body.notifications,0);
  assert.ok((await request('inbox?q=Glimmer+author',recipient)).body.items[0].read_at);
  assert.equal((await request('inbox?q=Glimmer+author',blocked.session())).body.items.length,0);
  assert.equal((await request('push/delivery',recipient,'PUT',{mentions:{inbox:false,push:false}})).status,200);
  assert.deepEqual((await request('push/delivery',member.session())).body.mentions,{inbox:false,push:false});
  const other=randomUUID();
  sql.prepare("INSERT INTO community_reels(id,user_id,caption,mime,size,created,expires,soundtrack_url) VALUES(?,?,?,?,?,?,?,'')")
    .run(other,owner.id,'Another','image/png',3,now,now+600000);
  await request('reels/'+other,author,'PATCH',{caption:'Another',tags:[member.id]});
  assert.equal((await request('notification-unread',recipient)).body.notifications,0);
});

test('reading and Morning Revival reminder delivery is opt-in and deduplicated across cron runs',async t=>{
  const {account,request,sql,env}=await fixture(t);
  const user=account('Reminder member'),token=user.session(),now=Date.UTC(2026,11,7,9,0);
  await request('quiet-hours',token,'POST',{start_min:0,end_min:0,zone:'UTC',revival_mode:'custom',
    revival_start_min:545,revival_end_min:600,revival_lock_min:5});
  await request('push/delivery',token,'PUT',{reading:{inbox:true},revival:{inbox:true}});
  assert.equal(await runPersonalReminders(env,now-6*60000),0);
  assert.equal(await runPersonalReminders(env,now-5*60000),1);
  assert.equal(await runPersonalReminders(env,now),1);
  assert.equal(await runPersonalReminders(env,now+300000),0);
  assert.deepEqual(sql.prepare('SELECT path FROM notification_inbox ORDER BY path').all().map(row=>row.path),['#bible/plan/get-rooted/2026-12-07','#home']);
});

test('scheduled reading push encrypts and sends once per chosen time, including a same-day change',async t=>{
  const {account,request,sql,env}=await fixture(t);
  const reader=account('Scheduled reader');
  const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  const jwk=await crypto.subtle.exportKey('jwk',keys.privateKey);
  env.ACS_PUSH_PRIVATE=JSON.stringify(JSON.stringify(jwk)).slice(1,-1);
  env.ACS_PUSH_PUBLIC=Buffer.from(await crypto.subtle.exportKey('raw',keys.publicKey)).toString('base64url');
  const endpoint='https://fcm.googleapis.com/fcm/send/fixture';
  const device=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
  const publicKey=Buffer.from(await crypto.subtle.exportKey('raw',device.publicKey)).toString('base64url');
  sql.prepare('INSERT INTO push_subscriptions(endpoint,user_id,created,p256dh,auth_secret) VALUES(?,?,?,?,?)')
    .run(endpoint,reader.id,1,publicKey,randomBytes(16).toString('base64url'));
  const send=t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:201}));
  const token=reader.session();
  const save=time=>request('push/reading-plans',token,'PUT',{plan:'get-rooted',time,zone:'America/New_York'});
  assert.equal((await save('17:37')).status,200);
  const tick=Date.UTC(2026,11,8,22,32);
  const minute=scheduledTime=>worker.scheduled({cron:'* * * * *',scheduledTime},env);
  await minute(tick-60000);
  assert.equal(send.mock.callCount(),0);
  await minute(tick);
  assert.equal(send.mock.callCount(),1,'push sends five minutes before the selected time');
  await minute(tick+60000);
  await minute(tick+180000);
  assert.equal(await runPersonalReminders(env,tick+180000),0);
  assert.equal(send.mock.callCount(),1);
  const [url,options]=send.mock.calls[0].arguments;
  assert.equal(url,endpoint);
  assert.match(options.headers.get('Authorization'),/^vapid t=/);
  assert.equal(options.headers.get('Content-Encoding'),'aes128gcm');
  assert.ok(options.body.byteLength>86);
  assert.equal((await save('18:10')).status,200);
  const later=Date.UTC(2026,11,8,23,5);
  assert.equal(await runPersonalReminders(env,later),1);
  assert.equal((await save('18:10')).status,200);
  assert.equal(await runPersonalReminders(env,later),0);
  assert.equal(send.mock.callCount(),2);
  assert.deepEqual({...sql.prepare('SELECT body,path FROM notification_inbox').get()},{body:'John 15 · About 3 minutes to read.',path:'#bible/plan/get-rooted/2026-12-08'});
  assert.equal((await request('account-content/reading-progress',token,'PUT',saved('get-rooted|2026-12-08',{'42:15':'2026-12-08T23:10:00.000Z'}))).status,200);
  assert.equal((await save('18:40')).status,200);
  assert.equal(await runPersonalReminders(env,Date.UTC(2026,11,8,23,35)),0);
  assert.equal(send.mock.callCount(),2,'a completed reading suppresses the actual push');
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM notification_inbox').get().n,2);
});

test('reading reminders skip only the fully completed day for the scheduled account and plan',async t=>{
  const {account,request,sql,env}=await fixture(t);
  const reader=account('Reader'),peer=account('Peer'),token=reader.session(),other=peer.session();
  const plan='preset:reading-completion',date='2026-12-08',previous='2026-12-07';
  const entries=JSON.stringify([[previous,'John 1–2 & Ps. 117'],[date,'John 1–2 & Ps. 117']]);
  sql.prepare('INSERT INTO reading_plans VALUES(?,?,?)').run('reading-completion','Reading completion',entries);
  const mark=(session,item,value,revision=0)=>request('account-content/reading-progress',session,'PUT',saved(item,value,revision));
  const complete={'42:1':true,'42:2':'2026-12-08T10:00:00.000Z','18:117':true};
  for(const session of [token,other]){
    assert.equal((await request('push/reading-plans',session,'PUT',{plan,time:'08:00',zone:'America/New_York'})).status,200);
  }
  assert.equal((await mark(token,plan+'|'+date,complete)).status,200);
  assert.equal((await mark(other,plan+'|'+previous,complete)).status,200);
  assert.equal((await mark(other,'get-rooted|'+date,complete)).status,200);
  assert.equal((await mark(other,plan+'|'+date,{'42:1':true,'42:2':true,previous:true})).status,200);
  const tick=Date.UTC(2026,11,8,12,55);
  assert.equal(await runPersonalReminders(env,tick),1);
  assert.deepEqual(sql.prepare('SELECT user_id,path FROM notification_inbox').all().map(row=>({...row})),
    [{user_id:peer.id,path:'#bible/plan/preset%3Areading-completion/'+date}]);
  assert.equal(await runPersonalReminders(env,tick+60000),0);
  // Suppression does not claim the reminder; reopening the reading makes it eligible again.
  assert.equal((await mark(token,plan+'|'+date,{previous:true},1)).status,200);
  assert.equal(await runPersonalReminders(env,tick+120000),1);
  assert.equal(await runPersonalReminders(env,tick+180000),0);
});

test('legacy reading reminders respect the selected custom plan and the scheduled local date',async t=>{
  const {account,request,sql,env}=await fixture(t);
  const token=account('Legacy reader').session(),plan='custom:'+randomUUID();
  const first='2026-12-08',second='2026-12-09';
  assert.equal((await request('account-content/reading-plan',token,'PUT',saved(plan,{id:plan,name:'Custom plan',entries:[[first,'John 1'],[second,'John 2']]}))).status,200);
  assert.equal((await request('account-content/reading-selection',token,'PUT',saved('active',plan))).status,200);
  assert.equal((await request('quiet-hours',token,'POST',{start_min:0,end_min:0,zone:'America/New_York'})).status,200);
  assert.equal((await request('push/delivery',token,'PUT',{reading:{inbox:true}})).status,200);
  assert.equal((await request('account-content/reading-progress',token,'PUT',saved(plan+'|'+first,{'42:1':true}))).status,200);
  assert.equal(await runPersonalReminders(env,Date.UTC(2026,11,8,13,55)),0);
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM notification_claims').get().n,0);
  assert.equal(await runPersonalReminders(env,Date.UTC(2026,11,9,13,55)),1);
  assert.equal(sql.prepare('SELECT path FROM notification_inbox').get().path,'#bible/plan/'+encodeURIComponent(plan)+'/'+second);
});

test('each reading plan can remind at its own local time and be turned off independently',async t=>{
  const {account,request,sql,env}=await fixture(t);
  const token=account('Reading reminders').session();
  const entries=JSON.stringify([['2026-12-07','John 1'],['2026-12-08','Ps. 117'],['2026-12-09','Jn. 1–2 & Ps. 117']]);
  const save=(plan,time)=>request('push/reading-plans',token,'PUT',{plan:'preset:'+plan,time,zone:'America/New_York'});
  for(const [plan,time] of [['first','07:02'],['second','18:34']]){
    sql.prepare('INSERT INTO reading_plans VALUES(?,?,?)').run(plan,plan,entries);
    assert.equal((await save(plan,time)).status,200);
  }
  assert.equal((await request('push/reading-plans',token)).body.plans.length,2);
  const run=(day,hour,minute)=>runPersonalReminders(env,Date.UTC(2026,11,day,hour,minute));
  assert.equal(await run(7,11,56),0);
  assert.equal(await run(7,11,57),1);
  assert.equal(await run(7,12,0),0);
  assert.equal((await request('push/reading-plans',token)).body.wordsPerMinute,200);
  const speed=wordsPerMinute=>request('push/reading-plans',token,'PUT',{plan:'preset:first',time:'07:02',zone:'America/New_York',wordsPerMinute});
  for(const invalid of [0,-1,1.5,'100',null,10001])assert.equal((await speed(invalid)).status,400);
  assert.equal((await speed(100)).status,200);
  assert.equal((await request('push/reading-plans',token)).body.wordsPerMinute,100);
  assert.equal(await run(7,23,29),1);
  assert.equal((await save('first',null)).status,200);
  assert.equal((await request('push/reading-plans',token)).body.wordsPerMinute,100);
  assert.equal(await run(8,11,57),0);
  assert.equal(await run(8,23,29),1);
  assert.equal(await run(9,23,29),1);
  assert.equal(await run(10,23,29),0);
  assert.deepEqual(sql.prepare('SELECT body FROM notification_inbox ORDER BY rowid').all().map(row=>row.body),[
    'John 1 · About 5 minutes to read.','John 1 · About 10 minutes to read.',
    'Ps. 117 · About 1 minute to read.','Jn. 1–2 & Ps. 117 · About 16 minutes to read.'
  ]);
});

test('a reading reminder just after midnight sends the previous evening and opens the next day',async t=>{
  const {account,request,sql,env}=await fixture(t);
  const token=account('Midnight reader').session();
  sql.prepare('INSERT INTO reading_plans VALUES(?,?,?)').run('midnight','Midnight plan',JSON.stringify([['2026-12-08','John 15'],['2026-12-09','John 16']]));
  assert.equal((await request('push/reading-plans',token,'PUT',{plan:'preset:midnight',time:'00:02',zone:'America/New_York'})).status,200);
  const tick=Date.UTC(2026,11,8,4,57);
  assert.equal(await runPersonalReminders(env,tick-60000),0);
  assert.equal(await runPersonalReminders(env,tick),1);
  assert.equal(await runPersonalReminders(env,tick+60000),0);
  assert.equal(await runPersonalReminders(env,tick+5*60000),0);
  assert.deepEqual({...sql.prepare('SELECT path,created FROM notification_inbox').get()},{path:'#bible/plan/preset%3Amidnight/2026-12-08',created:tick});
  assert.equal((await request('account-content/reading-progress',token,'PUT',saved('preset:midnight|2026-12-09',{'42:16':true}))).status,200);
  assert.equal(await runPersonalReminders(env,tick+86400000),0,'completion for the next local day suppresses the pre-midnight reminder');
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM notification_inbox').get().n,1);
});

test('plan groups filter the directory and enforce one membership across creation, adds and joins',async t=>{
  const {account,request}=await fixture(t);
  const first=account('First'),second=account('Second'),reader=account('Reader');
  const a=first.session(),b=second.session(),c=reader.session();
  const create=(token,title,fields={})=>request('groups',token,'POST',{title,readingPlanId:'get-rooted',...fields});
  const one=(await create(a,'One')).body.id,two=(await create(b,'Two')).body.id;
  assert.ok(one&&two);
  assert.equal((await request('groups',a,'POST',{title:'Other'})).status,201);
  assert.equal((await request('groups?plan=get-rooted',c)).body.groups.length,2);
  assert.equal((await request('groups/'+one+'/join',c,'POST',{})).status,200);
  assert.equal((await request('groups/'+two+'/join',c,'POST',{})).status,409);
  assert.equal((await request('groups/'+two+'/add-member',b,'POST',{memberCode:reader.id})).status,409);
  assert.equal((await create(c,'Three')).status,409);
  assert.equal((await request('groups/'+one+'/leave',c,'POST',{})).status,200);
  assert.equal((await request('groups/'+two+'/join',c,'POST',{})).status,200);
});

test('reading group stats use complete scheduled days, current members, and only the linked plan',async t=>{
  t.mock.method(Date,'now',()=>Date.UTC(2026,11,8,16));
  const {account,request,sql}=await fixture(t);
  const leader=account('Leader'),reader=account('Reader'),outsider=account('Outsider');
  const a=leader.session(),b=reader.session(),c=outsider.session();
  const plan='preset:group-stats';
  const entries=[['2026-12-05','John 1'],['2026-12-06',''],['2026-12-07','John 2–3'],['2026-12-08','John 4'],['2026-12-09','John 5']];
  sql.prepare('INSERT INTO reading_plans VALUES(?,?,?)').run('group-stats','Group reading',JSON.stringify(entries));
  const created=await request('groups',a,'POST',{title:'Readers',readingPlanId:plan});
  assert.equal(created.status,201);
  const path='groups/'+created.body.id;
  assert.equal((await request(path+'/join',b,'POST',{})).status,200);
  const mark=(who,date,marks,id=plan)=>sql.prepare('INSERT INTO account_content(user_id,kind,item,value,revision,mutation) VALUES(?,?,?,?,?,?)')
    .run(who.id,'reading-progress',id+'|'+date,JSON.stringify(marks),1,randomUUID());
  mark(leader,'2026-12-05',{'42:1':true});
  mark(leader,'2026-12-07',{'42:2':true,'42:3':true});
  mark(leader,'2026-12-08',{'42:4':true});
  mark(reader,'2026-12-07',{'42:2':true,'previous':true});
  mark(reader,'2026-12-08',{'42:4':true},'get-rooted');
  mark(outsider,'2026-12-08',{'42:4':true});
  assert.equal((await request(path+'/reading-stats',c)).status,403);
  const stats=await request(path+'/reading-stats',a);
  assert.equal(stats.status,200,JSON.stringify(stats.body));
  assert.deepEqual(stats.body.today,{label:'John 4',completed:1,members:[
    {name:'Leader',mine:true,completed:true},{name:'Reader',mine:false,completed:false}]});
  assert.deepEqual(stats.body.progress,{completed:3,total:8});
  assert.deepEqual(stats.body.throughToday,{completed:3,total:6});
  assert.deepEqual(stats.body.consistency,{completed:2,total:4,days:2});
  assert.equal(stats.body.groupStreak,0);
  assert.equal(stats.body.personalStreak,3);
  assert.equal(stats.body.perfectDays,0);
  assert.equal(stats.body.chapters,4);
  assert.equal(stats.body.remainingDays,1);
  assert.deepEqual(stats.body.weekly.throughToday,{completed:2,total:4});
  assert.deepEqual(stats.body.weekly.previousThroughToday,{completed:0,total:0});
  assert.equal(stats.body.weekly.completed,2);
  assert.equal(stats.body.weekly.total,6);
  assert.deepEqual(stats.body.weekly.days.slice(0,3),[
    {date:'2026-12-06',scheduled:false,completed:0},
    {date:'2026-12-07',scheduled:true,completed:1},
    {date:'2026-12-08',scheduled:true,completed:1}]);
  assert.equal((await request(path+'/leave',b,'POST',{})).status,200);
  assert.equal((await request(path+'/reading-stats',b)).status,403);
  const solo=(await request(path+'/reading-stats',a)).body;
  assert.equal(solo.memberCount,1);
  assert.equal(solo.groupStreak,3);
  assert.equal(solo.perfectDays,3);
  sql.prepare('UPDATE reading_plans SET entries=? WHERE id=?').run(JSON.stringify(entries.filter(([date])=>date!=='2026-12-08')),'group-stats');
  assert.equal((await request(path+'/reading-stats',a)).body.today,null);
  const ordinary=await request('groups',a,'POST',{title:'Ordinary'});
  assert.equal((await request('groups/'+ordinary.body.id+'/reading-stats',a)).status,404);
});

test('reading stats resolve custom owner plans and Get Rooted schedule overrides',async t=>{
  t.mock.method(Date,'now',()=>Date.UTC(2026,11,8,16));
  const {account,request,sql}=await fixture(t);
  const owner=account('Owner'),peer=account('Peer');
  const a=owner.session(),b=peer.session();
  const custom='custom:'+randomUUID();
  sql.prepare('INSERT INTO account_content(user_id,kind,item,value,revision,mutation) VALUES(?,?,?,?,?,?)')
    .run(owner.id,'reading-plan',custom,JSON.stringify({id:custom,name:'Custom plan',entries:[['2026-12-08','John 1']]}),1,randomUUID());
  const create=async plan=>(await request('groups',a,'POST',{title:'Reading group',readingPlanId:plan})).body.id;
  const id=await create(custom),path='groups/'+id;
  assert.equal((await request(path+'/join',b,'POST',{})).status,200);
  const stats=(await request(path+'/reading-stats',b)).body;
  assert.equal(stats.name,'Custom plan');
  assert.equal(stats.today.label,'John 1');
  assert.equal(stats.today.members.length,2);
  assert.deepEqual(stats.progress,{completed:0,total:2});
  assert.deepEqual(stats.consistency,{completed:0,total:0,days:0});
  sql.prepare('INSERT INTO reading_schedule(date,reading) VALUES(?,?)').run('2026-12-08','Romans 1');
  const rooted=await create('get-rooted');
  assert.equal((await request('groups/'+rooted+'/reading-stats',a)).body.today.label,'Romans 1');
});

test('reading group streaks skip rest days and open today; weekly comparison uses matching elapsed weekdays',async t=>{
  t.mock.method(Date,'now',()=>Date.UTC(2026,11,8,16));
  const {account,request,sql}=await fixture(t);
  const owner=account('Owner'),peer=account('Peer');
  const a=owner.session(),b=peer.session(),plan='preset:streak';
  const entries=['2026-11-30','2026-12-01','2026-12-03','2026-12-05','2026-12-07','2026-12-08','2026-12-10'].map(date=>[date,'John 1']);
  sql.prepare('INSERT INTO reading_plans VALUES(?,?,?)').run('streak','Streak plan',JSON.stringify(entries));
  const path='groups/'+(await request('groups',a,'POST',{title:'Reading group',readingPlanId:plan})).body.id;
  assert.equal((await request(path+'/join',b,'POST',{})).status,200);
  const mark=(who,date)=>sql.prepare('INSERT INTO account_content(user_id,kind,item,value,revision,mutation) VALUES(?,?,?,?,?,?)')
    .run(who.id,'reading-progress',plan+'|'+date,'{"42:1":true}',1,randomUUID());
  for(const date of ['2026-12-03','2026-12-05','2026-12-07']){
    mark(owner,date);mark(peer,date);
  }
  mark(owner,'2026-11-30');mark(owner,'2026-12-08');
  const stats=(await request(path+'/reading-stats',a)).body;
  assert.equal(stats.groupStreak,3);
  assert.equal(stats.personalStreak,4);
  assert.equal(stats.perfectDays,3);
  assert.deepEqual(stats.weekly.throughToday,{completed:3,total:4});
  assert.deepEqual(stats.weekly.previousThroughToday,{completed:1,total:4});
  assert.equal(stats.weekly.total,6);
  t.mock.method(Date,'now',()=>Date.UTC(2026,11,9,16));
  assert.equal((await request(path+'/reading-stats',peer.session())).body.groupStreak,0);
});

test('synced readings create deduplicated system celebrations for daily, milestone, and plan completion',async t=>{
  t.mock.method(Date,'now',()=>Date.UTC(2026,11,8,16));
  const {account,request,sql}=await fixture(t);
  const owner=account('Owner'),peer=account('Peer'),outsider=account('Outsider');
  const a=owner.session(),b=peer.session(),c=outsider.session(),plan='preset:celebrate';
  const dates=Array.from({length:13},(_,i)=>new Date(Date.UTC(2026,10,26+i)).toISOString().slice(0,10));
  sql.prepare('INSERT INTO reading_plans VALUES(?,?,?)').run('celebrate','Celebration plan',JSON.stringify(dates.map(date=>[date,'John 1'])));
  const path='groups/'+(await request('groups',a,'POST',{title:'Readers',readingPlanId:plan})).body.id;
  assert.equal((await request(path+'/join',b,'POST',{})).status,200);
  for(const user of [owner,peer])for(const date of dates.slice(0,12)){
    sql.prepare('INSERT INTO account_content(user_id,kind,item,value,revision,mutation) VALUES(?,?,?,?,?,?)')
      .run(user.id,'reading-progress',plan+'|'+date,'{"42:1":true}',1,randomUUID());
  }
  const item=plan+'|'+dates.at(-1);
  const save=(token,value,revision=0,mutation=randomUUID())=>request('account-content/reading-progress',token,'PUT',{item,value,revision,mutation});
  const messages=async()=>(await request(path+'/messages',a)).body.messages;
  assert.equal((await save(c,{'42:1':true})).status,200);
  assert.deepEqual(await messages(),[]);
  const mutation=randomUUID();
  assert.equal((await save(a,{'42:1':true},0,mutation)).status,200);
  assert.equal((await save(a,{'42:1':true},0,mutation)).status,200);
  const first=await messages();
  assert.equal(first.length,1);
  assert.equal(first[0].readingCelebration,true);
  assert.equal(first[0].name,'Reading plan');
  assert.match(first[0].body,/25 daily readings/);
  assert.equal((await save(b,{'42:1':true})).status,200);
  const complete=await messages();
  assert.equal(complete.length,3);
  assert.ok(complete.every(message=>message.readingCelebration&&!message.mine));
  assert.ok(complete.some(message=>/whole group has completed/.test(message.body)));
  assert.ok(complete.some(message=>/Everyone marked/.test(message.body)));
  assert.equal((await save(b,{},1)).status,200);
  assert.equal((await save(b,{'42:1':true},2)).status,200);
  assert.equal((await messages()).length,3);
  assert.equal((await request(path+'/message?message='+first[0].id,a,'PUT',{reaction:'heart'})).status,404);
  assert.equal((await request(path+'/message?message='+first[0].id,a,'DELETE')).status,404);
  assert.equal((await request(path+'/messages',c)).status,403);
  const search=await request('chat-search?q=25%20daily',a);
  assert.equal(search.body.chats[0].sender,'Reading plan');
});

test('batched guest progress celebrates a crossed milestone once without posting historical daily messages',async t=>{
  t.mock.method(Date,'now',()=>Date.UTC(2026,11,8,16));
  const {account,request,sql}=await fixture(t);
  const owner=account('Owner'),peer=account('Peer'),a=owner.session(),b=peer.session();
  const plan='preset:batched-milestone';
  const dates=Array.from({length:15},(_,i)=>new Date(Date.UTC(2026,10,24+i)).toISOString().slice(0,10));
  sql.prepare('INSERT INTO reading_plans VALUES(?,?,?)').run('batched-milestone','Batched plan',JSON.stringify(dates.map(date=>[date,'John 1'])));
  const path='groups/'+(await request('groups',a,'POST',{title:'Reading group',readingPlanId:plan})).body.id;
  assert.equal((await request(path+'/join',b,'POST',{})).status,200);
  const entries=dates.map(date=>({kind:'reading-progress',item:plan+'|'+date,value:{'42:1':true}}));
  for(const entry of entries)sql.prepare('INSERT INTO account_content(user_id,kind,item,value,revision,mutation) VALUES(?,?,?,?,?,?)')
    .run(owner.id,entry.kind,entry.item,JSON.stringify(entry.value),1,randomUUID());
  assert.equal((await request('account-content/reading-progress',b,'POST',{entries})).status,200);
  const messages=(await request(path+'/messages',a)).body.messages;
  assert.equal(messages.length,3);
  assert.equal(messages.filter(message=>message.body.includes('25 daily readings')).length,1);
  assert.equal(messages.filter(message=>message.body.includes('today’s reading')).length,1);
  assert.equal(messages.filter(message=>message.body.includes('whole group')).length,1);
});

test('YouTube live alerts are individually opt-in, quiet-hour aware, and deduplicated across overlapping checks',async t=>{
  const {notifyHomeLive}=await import('../worker/youtube-live.js');
  const {account,request,sql,env}=await fixture(t);
  const inbox=account('Inbox only',{approved:false}),push=account('Push only'),both=account('Both'),quiet=account('Quiet'),off=account('Off');
  const now=Date.now();
  assert.deepEqual((await request('push/delivery',off.session())).body.youtube_live,{inbox:false,push:false});
  for(const [user,choice] of [[inbox,{inbox:true}],[push,{push:true}],[both,{inbox:true,push:true}],[quiet,{inbox:true,push:true}]]){
    assert.equal((await request('push/delivery',user.session(),'PUT',{youtube_live:choice})).status,200);
  }
  const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  env.ACS_PUSH_PRIVATE=JSON.stringify(await crypto.subtle.exportKey('jwk',keys.privateKey));
  env.ACS_PUSH_PUBLIC=Buffer.from(await crypto.subtle.exportKey('raw',keys.publicKey)).toString('base64url');
  for(const user of [inbox,push,both,quiet,off]){
    const device=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
    const publicKey=Buffer.from(await crypto.subtle.exportKey('raw',device.publicKey)).toString('base64url');
    sql.prepare('INSERT INTO push_subscriptions(endpoint,user_id,created,p256dh,auth_secret) VALUES(?,?,?,?,?)')
      .run('https://fcm.googleapis.com/fcm/send/'+user.id,user.id,1,publicKey,randomBytes(16).toString('base64url'));
  }
  const utcMinute=new Date(now).getUTCHours()*60+new Date(now).getUTCMinutes();
  await request('quiet-hours',quiet.session(),'POST',{start_min:(utcMinute+1439)%1440,end_min:(utcMinute+2)%1440,zone:'UTC',revival_mode:'off',revival_lock_min:0});
  const send=t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:201}));
  const setStreams=(id,at)=>sql.prepare('UPDATE home_youtube_live SET streams=?,checked_at=? WHERE id=1').run(JSON.stringify([{id,title:'Fellowship Live',embeddable:true}]),at);
  setStreams('aaaaaaaaaaa',now-13*60000);
  assert.equal(await notifyHomeLive(env,now),0,'stale result never sends');
  setStreams('aaaaaaaaaaa',now);
  const counts=await Promise.all([notifyHomeLive(env,now),notifyHomeLive(env,now)]);
  assert.equal(counts.reduce((a,b)=>a+b,0),1);
  assert.deepEqual(sql.prepare('SELECT user_id FROM notification_inbox ORDER BY user_id').all().map(row=>row.user_id),[inbox.id,both.id,quiet.id].sort());
  assert.equal(send.mock.callCount(),2);
  assert.deepEqual(send.mock.calls.map(call=>call.arguments[0].split('/').pop()).sort(),[push.id,both.id].sort());
  for(const call of send.mock.calls){
    assert.equal(call.arguments[1].headers.get('TTL'),'120');
    assert.equal(call.arguments[1].headers.get('Urgency'),'high');
  }
  assert.equal(await notifyHomeLive(env,now+10000),0);
  sql.exec("UPDATE home_youtube_live SET streams='[]'");
  assert.equal(await notifyHomeLive(env,now+20000),0);
  setStreams('aaaaaaaaaaa',now+30000);
  assert.equal(await notifyHomeLive(env,now+30000),0,'same broadcast does not notify after a temporary gap');
  setStreams('bbbbbbbbbbb',now+40000);
  assert.equal(await notifyHomeLive(env,now+40000),1,'a new broadcast can notify');
  assert.equal(sql.prepare('SELECT count(*) AS n FROM youtube_live_notices').get().n,2);
});

test('event email uses the attending account, respects opt-outs and retries without repeating an RSVP',async t=>{
  const {sql,account,request,env}=await fixture(t);
  const attendee=account('Attendee'),other=account('Opted out'),id=randomUUID(),start=sql.prepare('SELECT unixepoch()*1000 AS now').get().now+86400000;
  const {deliverNotificationEmails}=await import('../worker/notification-email.js');
  assert.equal((await request('push/delivery',other.session(),'PUT',{email_rsvps:{email:false}})).status,200);
  sql.prepare("INSERT INTO hub_events(id,title,starts,location,details,published) VALUES (?,'Retreat',?,'Hall','',1)").run(id,start);
  const rsvp=sql.prepare("INSERT INTO hub_event_rsvps(event_id,user_id,response) VALUES (?,?,'going') ON CONFLICT(event_id,user_id) DO UPDATE SET response='going'");
  rsvp.run(id,attendee.id);
  rsvp.run(id,attendee.id);
  rsvp.run(id,other.id);
  const sent=[];
  env.RESET_EMAIL={send:async()=>{throw Error('temporary failure');}};
  await deliverNotificationEmails(env,start-86400000);
  env.RESET_EMAIL.send=async mail=>sent.push(mail);
  await deliverNotificationEmails(env,start-86400000+600001);
  assert.equal(sent.length,1);
  assert.equal(sent[0].to,attendee.id+'@example.test');
  assert.ok(sent[0].text.includes('/api/events/'+id+'/calendar.ics'));
  const calendar=await worker.fetch(new Request('https://atlcs.app/api/events/'+id+'/calendar.ics',{headers:{cookie:'acs_account='+attendee.session()}}),env,{});
  assert.equal(calendar.status,200);
  assert.match(await calendar.text(),/SUMMARY:Retreat/);
  sql.prepare("UPDATE hub_events SET location='Campus center' WHERE id=?").run(id);
  await deliverNotificationEmails(env);
  assert.match(sent[1].text,/Campus center/);
  sql.prepare('UPDATE hub_events SET published=0 WHERE id=?').run(id);
  await deliverNotificationEmails(env);
  assert.equal(sent.length,3);
  assert.match(sent[2].text,/no longer on the ACS schedule/);
});

test('email-only reading reminders use the chosen day and recheck completion before sending',async t=>{
  const {sql,account,request,env}=await fixture(t);
  const reader=account('Reader'),token=reader.session(),tick=Date.UTC(2026,11,8,22,32);
  const mail=[];
  env.RESET_EMAIL={send:async item=>mail.push(item)};
  const {deliverNotificationEmails}=await import('../worker/notification-email.js');
  await request('push/delivery',token,'PUT',{email_reading:{email:true}});
  await request('push/reading-plans',token,'PUT',{plan:'get-rooted',time:'17:37',zone:'America/New_York'});
  sql.prepare('INSERT OR REPLACE INTO reading_schedule(date,reading) VALUES(?,?)').run('2026-12-08','John 1');
  await runPersonalReminders(env,tick,'reading');
  await runPersonalReminders(env,tick,'reading');
  assert.equal(sql.prepare('SELECT count(*) n FROM notification_emails').get().n,1);
  assert.equal(sql.prepare('SELECT count(*) n FROM notification_inbox').get().n,0);
  await deliverNotificationEmails(env,tick);
  assert.equal(mail.length,1);
  assert.ok(mail[0].text.includes('#bible/plan/get-rooted/2026-12-08'));
  await request('push/reading-plans',token,'PUT',{plan:'get-rooted',time:'17:47',zone:'America/New_York'});
  await runPersonalReminders(env,tick+600000,'reading');
  assert.equal(sql.prepare('SELECT count(*) n FROM notification_emails').get().n,1);
  await request('account-content/reading-progress',token,'PUT',saved('get-rooted|2026-12-08',{'42:1':true}));
  await deliverNotificationEmails(env,tick+600000);
  assert.equal(mail.length,1);
});
