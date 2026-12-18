import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdir,readFile} from 'node:fs/promises';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import worker from '../worker/index.js';
import {drainMediaDeletions,pruneExpiredGlimmerMedia} from '../worker/media-cleanup.js';
test('glimmer deletion retries and valid viewed IDs',async()=>{
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
 try {
 for(const f of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort())db.exec(await readFile('drizzle/'+f,'utf8'));
 const compile=(sql,args=[])=>({bind:(...v)=>compile(sql,v),first:async()=>db.prepare(sql).get(...args)??null,all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>({meta:db.prepare(sql).run(...args)})});
 const env={ACS_SESSION_SECRET:'test-only',DB:{prepare:compile,batch:async qs=>{db.exec('BEGIN');try{const r=await Promise.all(qs.map(q=>q.run()));db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}}};
 const users=Array.from({length:3},(_,i)=>{const id=randomUUID(),token=randomBytes(32).toString('base64url');db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,`test${i}@example.test`,'salt','hash');db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('base64url'),id,Date.now()+100000);return {id,token};});
 for (const {id} of users) db.prepare('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)').run(id,Date.now());
 db.prepare('INSERT INTO media_admins VALUES (?)').run(users[0].id);
 const tasks=[];let fail=true;env.MEDIA_BUCKET={get:async()=>({body:'original'}),delete:async()=>{if(fail)throw Error('test failure');}};
 const req=(who,path,body,method=body===undefined?'GET':'POST')=>worker.fetch(new Request('https://example.test/api/'+path,{method,headers:{cookie:'acs_account='+users[who].token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})}),env,{waitUntil:p=>tasks.push(p)});
 const id=randomUUID(),missing=randomUUID(),expired=randomUUID(),catalog=randomUUID();
 for(const [rid,expires] of [[id,null],[expired,Date.now()-1000]])db.prepare('INSERT INTO community_reels(id,user_id,caption,mime,size,soundtrack_media,soundtrack_url,created,expires,archived) VALUES (?,?,?,?,?,?,?,?,?,0)').run(rid,users[1].id,'Test','image/jpeg',100,null,'',Date.now(),expires);
 db.prepare('INSERT INTO media_items (id,title,description,collection,video,audio,artwork,duration,reel,created,updated) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(catalog,'Title','','Series','https://example.test/video.mp4','','',10,1,Date.now(),Date.now());
 const old=randomUUID(), archived=randomUUID();
 for(const [rid,arch] of [[old,0],[archived,1]])db.prepare('INSERT INTO community_reels(id,user_id,caption,mime,size,soundtrack_media,soundtrack_url,created,expires,archived) VALUES (?,?,?,?,?,?,?,?,?,?)').run(rid,users[1].id,'Old','image/jpeg',100,null,'',Date.now()-86400001,null,arch);
 db.prepare('INSERT INTO profiles(user_id,name) VALUES (?,?)').run(users[1].id,'Glimmer author');
 db.prepare('INSERT INTO profile_avatars(user_id,photo,mime,frame) VALUES (?,?,?,?)').run(users[1].id,'aW1hZ2U=','image/png','{"x":40,"y":50,"zoom":125}');
 const feed=await (await req(0,'reels')).json();
 assert.deepEqual(feed.reels.map(r=>r.id),[id]);
 assert.ok(feed.reels[0].expires<=Date.now()+86400000);
 assert.equal(feed.reels[0].authorId,users[1].id);
 const avatar=feed.reels[0].authorAvatar;
 assert.deepEqual(avatar.frame,{x:40,y:50,zoom:125});
 const authorPhoto=await req(0,avatar.photo.slice(5));
 assert.equal(authorPhoto.headers.get('cache-control'),'private, no-store');
 assert.equal(await authorPhoto.text(),'image');
 const anonymous=await worker.fetch(new Request('https://example.test'+avatar.photo),env,{waitUntil:p=>tasks.push(p)});
 assert.equal(anonymous.status,401);
 assert.equal((await req(0,'reels/'+expired+'/author-photo')).status,404);
 for(const rid of [old,archived]){
  assert.equal((await req(0,'reels/'+rid)).status,404);
  assert.equal((await req(0,'reels/content/'+rid)).status,404);
  assert.equal((await req(0,'reels/'+rid+'/social')).status,404);
  assert.equal((await req(0,'reels/'+rid+'/seen',{})).status,404);
 }
 assert.deepEqual((await (await req(0,'reels/archive')).json()).reels,[]);
 const archive=await (await req(1,'glimmers/archive')).json();
 assert.deepEqual(new Set(archive.reels.map(r=>r.id)),new Set([old,archived,expired]));
 assert.equal(archive.nextOffset,null);
 assert.equal((await req(1,'glimmers/archive?offset=-1')).status,400);
 for(const rid of [old,archived,expired]){
  const media=await req(1,'glimmers/content/'+rid);
  assert.equal(media.status,200);
  assert.equal(media.headers.get('cache-control'),'private, no-store');
  assert.equal(await media.text(),'original');
  assert.equal((await req(2,'glimmers/content/'+rid)).status,404);
 }
 db.prepare('UPDATE community_reels SET media_pruned_at=? WHERE id=?').run(Date.now(),old);
 assert.equal((await (await req(1,'glimmers/archive')).json()).reels.find(r=>r.id===old).mediaUnavailable,true);
 assert.equal((await req(1,'glimmers/content/'+old)).status,404);

 assert.equal((await req(0,'reels/'+id+'/archive',{})).status,410);
 assert.equal(db.prepare('SELECT count(*) n FROM community_reels WHERE id IN (?,?)').get(old,archived).n,2);
 assert.equal((await (await req(1,'glimmers/'+id+'/social')).json()).commentCount,0);
 for(let i=0;i<30;i++){
  const response=await req(1,'reels/'+id+'/comment',{body:'Comment '+i});
  assert.equal(response.status,200);assert.equal((await response.json()).commentCount,i+1);
 }
 assert.equal((await req(1,'reels/'+id+'/comment',{body:'Blocked'})).status,429);
 assert.equal((await req(2,'reels/'+id+'/comment',{body:'Other member'})).status,200);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM reel_comments WHERE reel_id=?').get(id).n,31);
 assert.equal((await req(1,'reels/'+missing+'/seen',{})).status,404);
 assert.equal((await req(1,'reels/'+expired+'/seen',{})).status,404);
 assert.equal((await req(1,'reels/'+catalog+'/seen',{})).status,200);
 assert.equal((await req(1,'reels/'+id+'/seen',{})).status,200);
 const inbox=db.prepare("INSERT INTO notification_inbox VALUES (?,?,'Notice','',?,?,NULL)");
 for(const [key,who,path] of [['legacy',2,'#reels/'+id],['current',2,'#glimmers/'+id],['other',2,'#events'],['peer',1,'#reels/'+id]]){
   inbox.run(key,users[who].id,path,Date.now());
 }
 assert.equal((await (await req(2,'reels/'+id+'/seen',{})).json()).notificationsRead,2);
 assert.deepEqual(db.prepare("SELECT id FROM notification_inbox WHERE read_at IS NULL AND id IN ('legacy','current','other','peer') ORDER BY id").all().map(r=>r.id),['other','peer']);
 const view=db.prepare('SELECT at FROM glimmer_view_times WHERE user_id=? AND reel_id=?').get(users[2].id,id);
 assert.ok(view.at>0);
 assert.equal((await req(2,'reels/'+id+'/seen',{})).status,200);
 assert.equal(db.prepare('SELECT at FROM glimmer_view_times WHERE user_id=? AND reel_id=?').get(users[2].id,id).at,view.at);
 db.prepare('INSERT INTO profiles(user_id,name) VALUES (?,?)').run(users[2].id,'Third member');
 db.prepare('INSERT INTO profile_avatars(user_id,photo,mime) VALUES (?,?,?)').run(users[2].id,'aW1hZ2U=','image/png');
 const react='reels/'+id+'/reaction';
 const heart={emoji:'❤️',active:true};
 db.prepare('INSERT INTO reel_reactions VALUES (?,?,?)').run(id,users[0].id,'🔥');
 assert.equal((await req(0,react,{emoji:'🔥',active:true})).status,400);
 const one=await (await req(2,react,heart)).json();
 assert.deepEqual(one.reactions,[{emoji:'❤️',count:1}]);
 assert.equal(one.mine,'❤️');
 assert.deepEqual(await (await req(2,react,heart)).json(),one);
 const comment=one.comments.find(c=>c.body==='Other member');
 const commentHeart='reels/'+id+'/comment-heart';
 const selection={commentId:comment.id,active:true};
 assert.equal((await req(0,commentHeart,{...selection,commentId:missing})).status,404);
 assert.equal((await req(0,'reels/'+expired+'/comment-heart',selection)).status,404);
 assert.equal((await req(0,commentHeart,{...selection,active:'true'})).status,400);
 for(const user of [0,0,1])assert.equal((await req(user,commentHeart,selection)).status,200);
 const socialComment=async user=>{
  const {comments}=await (await req(user,'reels/'+id+'/social')).json();
  return comments.find(c=>c.id===comment.id);
 };
 assert.deepEqual(await socialComment(0),{...comment,heartCount:2,hearted:1});
 assert.deepEqual(await socialComment(2),{...comment,heartCount:2,hearted:0});
 assert.equal((await req(0,commentHeart,{...selection,active:false})).status,200);
 assert.deepEqual(await socialComment(0),{...comment,heartCount:1,hearted:0});
 const activity='reels/'+id+'/activity';
 const list=await (await req(1,activity)).json();
 assert.equal(list.views.entries.length,2);
 assert.equal(list.reactions.entries.length,1);
 const secondViewer=await (await req(1,activity+'?list=views&viewsOffset=1')).json();
 assert.equal(secondViewer.views.entries.length,1);
 assert.equal(secondViewer.reactions,undefined);
 assert.equal((await req(1,activity+'?viewsOffset=-1')).status,400);
 const [reaction]=list.reactions.entries;
 assert.equal(reaction.name,'Third member');
 assert.equal(reaction.emoji,'❤️');
 assert.ok(reaction.at>0);
 assert.equal((await req(1,reaction.avatar.photo.slice(5))).headers.get('cache-control'),'private, no-store');
 for(const user of [0,2]){
  assert.equal((await req(user,activity)).status,404);
  assert.equal((await req(user,reaction.avatar.photo.slice(5))).status,404);
 }
 const removed=await (await req(2,react,{...heart,active:false})).json();
 assert.deepEqual(removed.reactions,[]);
 assert.equal(removed.mine,'');
 assert.equal(removed.commentCount,31);
 assert.deepEqual(await (await req(2,react,{...heart,active:false})).json(),removed);
 const insertComment=db.prepare('INSERT INTO reel_comments VALUES (?,?,?,?,?)');
 for(let i=0;i<25;i++)insertComment.run(randomUUID(),id,users[1].id,'Extra comment '+i,Date.now()+i);
 insertComment.run(randomUUID(),expired,users[1].id,'Unrelated comment',Date.now());
 const full=await (await req(2,'glimmers/'+id+'/social')).json();
 assert.equal(full.commentCount,56);
 assert.equal(full.comments.length,50);
 assert.equal(full.comments.some(c=>'commentCount' in c),false);
 for(const [who,allowed] of [[0,true],[1,true],[2,false]]) {
  const response=await req(who,'reels/'+id);
  assert.equal(response.status,200);
  assert.equal((await response.json()).reel.canRemove,allowed);
 }
 assert.equal((await req(2,'reels/'+id,undefined,'DELETE')).status,403);
 assert.equal((await req(0,'reels/'+expired,undefined,'DELETE')).status,200);
 assert.equal((await req(1,'reels/'+id,undefined,'DELETE')).status,200);
 await Promise.all(tasks.splice(0));
 assert.equal(db.prepare('SELECT count(*) n FROM pending_media_deletions WHERE id=?').get(id).n,1);
 assert.equal(db.prepare('SELECT count(*) n FROM community_reels WHERE id=?').get(id).n,0);
 assert.equal(db.prepare('SELECT count(*) n FROM glimmer_views WHERE reel_id=?').get(id).n,0);
 assert.equal(db.prepare('SELECT count(*) n FROM reel_comment_hearts').get().n,0);
 fail=false;
 await drainMediaDeletions(env);
 assert.equal(db.prepare('SELECT count(*) n FROM pending_media_deletions WHERE id=?').get(id).n,0);
 }finally{db.close();}
});

test('scheduled expiry cleanup preserves shared objects and applies grace, dry-run and retry',async()=>{
 const db=new DatabaseSync(':memory:');
 try {
  for(const f of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort())db.exec(await readFile('drizzle/'+f,'utf8'));
  const compile=(sql,args=[])=>({bind:(...v)=>compile(sql,v),first:async()=>db.prepare(sql).get(...args)??null,all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>({meta:db.prepare(sql).run(...args)})});
  const removed=[];
  let fail=true;
  const env={GLIMMER_CLEANUP_GRACE_DAYS:'2',DB:{prepare:compile},MEDIA_BUCKET:{delete:async id=>{
   if(fail)throw Error('R2 temporarily unavailable');
   removed.push(id);
  }}};
  const now=Date.now(),day=86400000;
  const [eligible,grace,active,recording,cover,attachment,staging,art]=Array.from({length:8},randomUUID);
  const post=db.prepare(`INSERT INTO community_reels(id,user_id,caption,mime,size,soundtrack_url,created)
    VALUES (?,'owner','','image/jpeg',10,'',?)`);
  post.run(eligible,now-3*day);
  post.run(grace,now-3*day+1);
  post.run(active,now-day+1);
  for(const id of [recording,cover,attachment,staging,art])post.run(id,now-10*day);
  db.prepare(`INSERT INTO media_items(id,title,description,collection,video,audio,artwork,duration,reel,created,updated)
    VALUES ('published','Recording','','Series',?,'',?,0,0,0,0)`).run('/api/media/content/'+recording,'https://example.test/r2/'+art);
  db.prepare(`INSERT INTO media_collection_artwork(collection,artwork,updated) VALUES ('Series',?,0)`).run('https://example.test/'+cover);
  const account=db.prepare("INSERT INTO accounts VALUES (?,?,'salt','hash')");
  account.run('a','a@example.test');account.run('b','b@example.test');
  db.prepare(`INSERT INTO direct_conversations (id,first_user,second_user) VALUES ('private','a','b')`).run();
  db.prepare(`INSERT INTO direct_messages (conversation_id,sender_id,body,created,attachment_key)
    VALUES ('private','a','',0,?)`).run(attachment);
  db.prepare(`INSERT INTO recording_uploads(key,owner,kind,upload_id,size,part_size,expires)
    VALUES (?,'owner','video','upload',10,10,?)`).run(staging,now+day);
  const queue=db.prepare('INSERT INTO pending_media_deletions VALUES (?)');
  for(const id of [active,recording,cover,attachment,staging,art])queue.run(id);
  await drainMediaDeletions(env);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM pending_media_deletions').get().count,6);
  assert.deepEqual(await pruneExpiredGlimmerMedia(env,now),{dryRun:true,graceDays:2,eligible:1,deleted:0,skipped:0,failed:0});
  assert.deepEqual(removed,[]);
  env.GLIMMER_CLEANUP_MODE='delete';
  assert.equal((await pruneExpiredGlimmerMedia(env,now)).failed,1);
  assert.equal(db.prepare('SELECT media_pruned_at FROM community_reels WHERE id=?').get(eligible).media_pruned_at,null);
  fail=false;
  assert.equal((await pruneExpiredGlimmerMedia(env,now)).deleted,1);
  assert.equal(db.prepare('SELECT media_pruned_at FROM community_reels WHERE id=?').get(eligible).media_pruned_at,now);
  assert.equal((await pruneExpiredGlimmerMedia(env,now)).eligible,0);
  assert.deepEqual(removed,[eligible]);
 }finally{db.close();}
});

test('Glimmer activity migration preserves legacy views, reactions and rollback writes',async()=>{
 const db=new DatabaseSync(':memory:');
 db.exec('PRAGMA foreign_keys=ON');
 try {
  const files=(await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort();
  const migration='0035_glimmer_activity_cleanup.sql';
  for(const file of files.filter(f=>f<migration))db.exec(await readFile('drizzle/'+file,'utf8'));
  const now=Date.now(),day=86400000,id=randomUUID();
  const create=db.prepare("INSERT INTO community_reels(id,user_id,caption,mime,size,soundtrack_url,created,expires) VALUES (?,'owner','caption','image/png',10,'',?,?)");
  create.run(id,now,null);
  const expired=randomUUID();create.run(expired,now-day/2,now-10000);
  db.prepare('INSERT INTO glimmer_views VALUES (?,?)').run('before',id);
  db.prepare('INSERT INTO reel_reactions VALUES (?,?,?)').run(id,'before','❤️');
  db.exec(await readFile('drizzle/'+migration,'utf8'));
  assert.equal(db.prepare('SELECT expires FROM community_reels WHERE id=?').get(id).expires,now+day);
  assert.equal(db.prepare('SELECT expires FROM community_reels WHERE id=?').get(expired).expires,now-10000);
  assert.equal(db.prepare('SELECT at FROM glimmer_view_times WHERE user_id=? AND reel_id=?').get('before',id).at,null);
  assert.equal(db.prepare('SELECT at FROM reel_reaction_times WHERE user_id=? AND reel_id=?').get('before',id).at,null);
  db.prepare('INSERT OR IGNORE INTO glimmer_views VALUES (?,?)').run('rollback',id);
  db.prepare('INSERT INTO reel_reactions VALUES (?,?,?) ON CONFLICT(reel_id,user_id) DO UPDATE SET emoji=excluded.emoji').run(id,'rollback','🔥');
  assert.ok(db.prepare('SELECT at FROM glimmer_view_times WHERE user_id=? AND reel_id=?').get('rollback',id).at>0);
  assert.ok(db.prepare('SELECT at FROM reel_reaction_times WHERE user_id=? AND reel_id=?').get('rollback',id).at>0);
  db.prepare('DELETE FROM glimmer_views WHERE reel_id=?').run(id);
  db.prepare('DELETE FROM community_reels WHERE id=?').run(id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM glimmer_view_times').get().n,0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reel_reaction_times').get().n,0);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 }finally{db.close();}
});

test('pending media drain stays bounded and clears successful deletions together',async()=>{
  const keys=Array.from({length:25},(_,index)=>'fixture-'+index);
  const queued=new Set(keys),removed=[];
  let statements=0;
  const compile=(sql,args=[])=>({
    bind:(...values)=>compile(sql,values),
    async all(){statements++;const limit=Number(sql.match(/LIMIT (\d+)$/)[1]);return {results:[...queued].slice(0,limit).map(id=>({id}))};},
    async first(){statements++;return queued.has(args[0])?{id:args[0]}:null;},
    async run(){statements++;assert.match(sql,/DELETE .* IN \(/);for(const id of args)queued.delete(id);}
  });
  await drainMediaDeletions({DB:{prepare:compile},MEDIA_BUCKET:{delete:async id=>removed.push(id)}});
  assert.equal(removed.length,10);
  assert.equal(queued.size,15);
  assert.equal(statements,12);
});
