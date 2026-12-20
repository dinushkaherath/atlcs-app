import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../worker/index.js';
import {libraryFixture,expect} from './helpers/library-fixture.mjs';
import {pruneAlbumUploads} from '../worker/shared-albums.js';
import {drainMediaDeletions} from '../worker/media-cleanup.js';

const MiB=1048576;
// A minimal JPEG header followed by filler bytes.
const jpeg=(size=2048,fill=7)=>{const bytes=new Uint8Array(size).fill(fill);bytes.set([0xff,0xd8,0xff,0xe0,0x00,0x10]);return new Blob([bytes]);};
const mp4=size=>{const bytes=new Uint8Array(size);bytes.set([0,0,0,24,...'ftypisom'.split('').map(c=>c.charCodeAt(0)),0,0,2,0,...'isom'.split('').map(c=>c.charCodeAt(0)),...'mp41'.split('').map(c=>c.charCodeAt(0))]);return bytes;};

function albums(){
  const fixture=libraryFixture();
  const {db,accounts,env,background}=fixture;
  db.prepare('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)').run(accounts.member.id,Date.now());
  const call=(person,path='',method='GET',data,headers={})=>{
    const blob=data instanceof Blob||data instanceof Uint8Array;
    return worker.fetch(new Request('https://example.test/api/albums'+path,{method,
      headers:{...(person?{cookie:'acs_account='+accounts[person].token}:{}),...(data&&!blob?{'content-type':'application/json'}:{}),
        ...(blob?{'content-length':String(data.size??data.byteLength)}:{}),...headers},
      body:blob?data:data===undefined?undefined:JSON.stringify(data)}),env,{waitUntil:work=>background.push(work)});
  };
  return {...fixture,call};
}

test('staff create albums and only people given access can upload', async()=>{
  const {call,accounts,db,objects,settle,env}=albums();
  assert.equal((await call(null)).status,401);
  assert.equal((await call('member','','POST',{title:'Retreat'})).status,403);
  const {id}=await expect(call('staff','','POST',{title:'Fall retreat 2026',description:'Everyone’s photos'}),201);
  // Members-only albums are invisible to people who were not added.
  assert.equal((await call('member','/'+id)).status,404);
  assert.deepEqual((await expect(call('member'))).albums,[]);
  const added=await expect(call('staff','/'+id+'/people','PUT',{people:[{userId:accounts.member.id,role:'viewer'},{userId:accounts.otherStaff.id,role:'contributor'}]}));
  assert.equal(added.people.length,2);
  await settle();
  assert.equal(db.prepare("SELECT count(*) n FROM notification_inbox WHERE id LIKE 'albums:%'").get().n,2);
  const view=await expect(call('member','/'+id));
  assert.equal(view.album.canUpload,false);
  assert.equal(view.album.people.every(p=>p.role!=='viewer'),true);
  // A viewer cannot upload; a contributor can.
  const path=type=>'/'+id+'/items?name=IMG_1.jpg&type='+type+'&width=4032&height=3024&taken=1790000000000';
  assert.equal((await call('member',path('image/jpeg'),'POST',jpeg(),{'content-type':'image/jpeg'})).status,403);
  assert.equal((await call('outsider',path('image/jpeg'),'POST',jpeg(),{'content-type':'image/jpeg'})).status,404);
  const {item}=await expect(call('otherStaff',path('image/jpeg'),'POST',jpeg(),{'content-type':'image/jpeg'}),201);
  assert.equal(item.width,4032);
  assert.equal(item.camera,null);
  // Camera and length are kept; a photo has no length, and control characters are dropped.
  const detailed=await expect(call('otherStaff',path('image/jpeg')+'&camera=Apple%20iPhone%2015%0A&duration=5000','POST',jpeg(2048,7),{'content-type':'image/jpeg'}),201);
  assert.equal(detailed.item.camera,'Apple iPhone 15');
  assert.equal(detailed.item.duration,null);
  // One item's details can be read on their own (for links to a single photo); others get 404.
  const info=await expect(call('member','/'+id+'/items/'+detailed.item.id+'?info=1'));
  assert.equal(info.item.camera,'Apple iPhone 15');assert.equal(info.item.uploader.length>0,true);assert.equal(info.item.canRemove,false);
  assert.equal((await call('outsider','/'+id+'/items/'+detailed.item.id+'?info=1')).status,404);
  await expect(call('otherStaff','/'+id+'/items/'+detailed.item.id,'DELETE'));
  // A file whose bytes are not the claimed type is refused and not kept.
  const before=objects.size;
  assert.equal((await call('otherStaff',path('video/mp4'),'POST',jpeg(),{'content-type':'video/mp4'})).status,400);
  assert.equal(objects.size,before);
  await settle();
  // The owner and the viewer are told once about new photos, the uploader is not.
  const notices=db.prepare("SELECT user_id FROM notification_inbox WHERE title LIKE '%added to%'").all().map(r=>r.user_id).sort();
  assert.deepEqual(notices,[accounts.member.id,accounts.staff.id].sort());
  await expect(call('otherStaff',path('image/jpeg'),'POST',jpeg(3000,9),{'content-type':'image/jpeg'}),201);
  await settle();
  assert.equal(db.prepare("SELECT count(*) n FROM notification_inbox WHERE title LIKE '%added to%'").get().n,2);
  // Viewers can open the original and the preview, and download with a file name.
  const original=await call('member','/'+id+'/items/'+item.id+'?download=1');
  assert.equal(original.status,200);
  assert.match(original.headers.get('content-disposition'),/IMG_1\.jpg/);
  assert.equal((await original.arrayBuffer()).byteLength,2048);
  const {version}=await expect(call('otherStaff','/'+id+'/items/'+item.id+'/thumb','PUT',jpeg(500,1),{'content-type':'image/jpeg'}));
  // The preview's version changes with each new preview, so its address is not served from an old cache.
  assert.equal(version.length,8);
  assert.equal((await expect(call('member','/'+id))).items.find(i=>i.id===item.id).thumbVersion,version);
  const thumb=await call('member','/'+id+'/items/'+item.id+'?size=thumb');
  assert.equal((await thumb.arrayBuffer()).byteLength,500);
  assert.equal((await call('member','/'+id+'/items/'+item.id+'/thumb','PUT',jpeg(500,1),{'content-type':'image/jpeg'})).status,403);
  // Without a display copy the display address serves the original; the uploader can add one, viewers cannot.
  assert.equal((await (await call('member','/'+id+'/items/'+item.id+'?size=display')).arrayBuffer()).byteLength,2048);
  assert.equal((await call('member','/'+id+'/items/'+item.id+'/display','PUT',jpeg(900,1),{'content-type':'image/jpeg'})).status,403);
  await expect(call('otherStaff','/'+id+'/items/'+item.id+'/display','PUT',jpeg(900,1),{'content-type':'image/jpeg'}));
  const shown=await call('member','/'+id+'/items/'+item.id+'?size=display');
  assert.equal(shown.headers.get('content-type'),'image/jpeg');
  assert.equal((await shown.arrayBuffer()).byteLength,900);
  assert.equal((await expect(call('member','/'+id+'/items/'+item.id+'?info=1'))).item.display,true);
  // Replacing it queues the old copy for deletion.
  const firstDisplay=db.prepare('SELECT display_key FROM shared_album_items WHERE id=?').get(item.id).display_key;
  await expect(call('otherStaff','/'+id+'/items/'+item.id+'/display','PUT',jpeg(800,1),{'content-type':'image/jpeg'}));
  await settle();await drainMediaDeletions(env);
  assert.equal(objects.has(firstDisplay),false);
  // Viewers cannot remove other people's uploads; the uploader can, and the stored objects are queued for deletion.
  assert.equal((await call('member','/'+id+'/items/'+item.id,'DELETE')).status,403);
  const keys=db.prepare('SELECT object_key,thumb_key,display_key FROM shared_album_items WHERE id=?').get(item.id);
  await expect(call('otherStaff','/'+id+'/items/'+item.id,'DELETE'));
  await settle();
  await drainMediaDeletions(env);
  assert.equal(objects.has(keys.object_key),false);
  assert.equal(objects.has(keys.thumb_key),false);
  assert.equal(objects.has(keys.display_key),false);
});

test('community albums, managers, revisions and album deletion', async()=>{
  const {call,accounts,db,objects,settle,env}=albums();
  const {id}=await expect(call('staff','','POST',{title:'Upper Room',audience:'community'}),201);
  // Every approved member can view, but not upload. Unapproved accounts cannot view.
  assert.equal((await expect(call('member','/'+id))).album.role,'viewer');
  assert.equal((await call('outsider','/'+id)).status,404);
  assert.equal((await expect(call('member'))).albums.length,1);
  // Managers can add contributors but only the owner chooses managers.
  await expect(call('staff','/'+id+'/people','PUT',{people:[{userId:accounts.otherStaff.id,role:'manager'}]}));
  assert.equal((await call('otherStaff','/'+id+'/people','PUT',{people:[{userId:accounts.coach.id,role:'manager'}]})).status,403);
  await expect(call('otherStaff','/'+id+'/people','PUT',{people:[{userId:accounts.member.id,role:'contributor'}]}));
  const found=await expect(call('otherStaff','/'+id+'/people?q=Coa'));
  assert.equal(found.people[0].userId,accounts.coach.id);
  assert.equal((await call('member','/'+id+'/people?q=Coa')).status,403);
  // Album changes are revision-checked.
  const {album}=await expect(call('staff','/'+id));
  await expect(call('otherStaff','/'+id,'PUT',{title:'Upper Room 2026',revision:album.revision}));
  assert.equal((await call('staff','/'+id,'PUT',{title:'Stale',revision:album.revision})).status,409);
  // A large video goes up in parts.
  const size=20*MiB,video=mp4(size);
  const started=await expect(call('member','/'+id+'/uploads','POST',{name:'Worship.mov',type:'video/quicktime',size}),201);
  assert.equal(started.partSize,16*MiB);
  await expect(call('member','/'+id+'/uploads/'+started.id+'?part=2','PUT',new Blob([video.slice(16*MiB)])));
  assert.deepEqual((await expect(call('member','/'+id+'/uploads/'+started.id))).done,[2]);
  assert.equal((await call('member','/'+id+'/uploads/'+started.id+'/complete','POST',{})).status,409);
  await expect(call('member','/'+id+'/uploads/'+started.id+'?part=1','PUT',new Blob([video.slice(0,16*MiB)])));
  const {item}=await expect(call('member','/'+id+'/uploads/'+started.id+'/complete','POST',{}),201);
  assert.equal(item.size,size);
  assert.equal(objects.get('album-'+item.id).byteLength,size);
  // Unfinished uploads expire.
  const stale=await expect(call('member','/'+id+'/uploads','POST',{name:'b.mp4',type:'video/mp4',size}),201);
  db.prepare('UPDATE shared_album_uploads SET expires=1 WHERE id=?').run(stale.id);
  await pruneAlbumUploads(env);
  assert.equal(db.prepare('SELECT count(*) n FROM shared_album_uploads').get().n,0);
  // Only the owner or an administrator deletes the album; its items go with it.
  assert.equal((await call('otherStaff','/'+id,'DELETE')).status,403);
  await expect(call('admin','/'+id,'DELETE'));
  await settle();
  assert.equal(db.prepare('SELECT count(*) n FROM shared_album_items').get().n,0);
  await drainMediaDeletions(env);
  assert.equal(objects.has('album-'+item.id),false);
});

test('items sort by date added or date taken', async()=>{
  const {call}=albums();
  const {id}=await expect(call('staff','','POST',{title:'Sorting'}),201);
  // Added in this order; taken dates in another, and one photo has no date taken.
  for(const [name,taken] of [['b.jpg',2024],['a.jpg',2020],['none.jpg',null],['c.jpg',2022]]){
    const query='/'+id+'/items?name='+name+'&type=image/jpeg'+(taken?'&taken='+Date.UTC(taken,4,1):'');
    await expect(call('staff',query,'POST',jpeg(),{'content-type':'image/jpeg'}),201);
    await new Promise(resolve=>setTimeout(resolve,3));
  }
  const names=async sort=>(await expect(call('staff','/'+id+(sort?'?sort='+sort:'')))).items.map(i=>i.name);
  assert.deepEqual(await names(),['c.jpg','none.jpg','a.jpg','b.jpg']);
  assert.deepEqual(await names('added-asc'),['b.jpg','a.jpg','none.jpg','c.jpg']);
  // Without a date taken, the date added stands in for it, so that photo sorts as the newest.
  assert.deepEqual(await names('taken'),['none.jpg','b.jpg','c.jpg','a.jpg']);
  assert.deepEqual(await names('taken-asc'),['a.jpg','c.jpg','b.jpg','none.jpg']);
  assert.equal((await call('staff','/'+id+'?sort=random')).status,400);
});

test('people who can open an album react to and comment on its items', async()=>{
  const {call,accounts,db,settle}=albums();
  const {id}=await expect(call('staff','','POST',{title:'Retreat'}),201);
  await expect(call('staff','/'+id+'/people','PUT',{people:[{userId:accounts.member.id,role:'viewer'},{userId:accounts.otherStaff.id,role:'contributor'}],notify:false}));
  const {item}=await expect(call('otherStaff','/'+id+'/items?name=a.jpg&type=image/jpeg','POST',jpeg(),{'content-type':'image/jpeg'}),201);
  assert.equal(item.reactions,0);assert.equal(item.comments,0);
  await settle();
  db.prepare('DELETE FROM notification_inbox').run();
  const social=path=>'/'+id+'/items/'+item.id+'/'+path;
  // People without access to the album get 404 for everything.
  assert.equal((await call('outsider',social('social'))).status,404);
  assert.equal((await call('outsider',social('reaction'),'PUT',{reaction:'heart'})).status,404);
  assert.equal((await call('outsider',social('comments'),'POST',{body:'Hi'})).status,404);
  // A viewer reacts; choosing another reaction replaces it, choosing none removes it.
  let state=await expect(call('member',social('reaction'),'PUT',{reaction:'heart'}));
  assert.equal(state.mine,'heart');assert.equal(state.counts.heart,1);assert.equal(state.total,1);
  state=await expect(call('member',social('reaction'),'PUT',{reaction:'fire'}));
  assert.equal(state.counts.heart,0);assert.equal(state.counts.fire,1);
  assert.equal((await call('member',social('reaction'),'PUT',{reaction:'angry'})).status,400);
  await expect(call('staff',social('reaction'),'PUT',{reaction:'heart'}));
  await settle();
  // The uploader hears once per person per day, not on every change.
  const reactNotices=db.prepare("SELECT user_id FROM notification_inbox WHERE title LIKE '%reacted%'").all();
  assert.equal(reactNotices.length,2);
  assert.equal(reactNotices.every(r=>r.user_id===accounts.otherStaff.id),true);
  state=await expect(call('member',social('reaction'),'PUT',{reaction:null}));
  assert.equal(state.mine,null);assert.equal(state.total,1);
  // Comments: empty and overlong comments are refused; control characters are dropped.
  assert.equal((await call('member',social('comments'),'POST',{body:'   '})).status,400);
  assert.equal((await call('member',social('comments'),'POST',{body:'x'.repeat(1001)})).status,400);
  state=await expect(call('member',social('comments'),'POST',{body:'What a day!\u0007\nSo good.'}),201);
  assert.equal(state.comments.length,1);
  assert.equal(state.comments[0].body,'What a day!\nSo good.');
  assert.equal(state.comments[0].mine,true);assert.equal(state.comments[0].canDelete,true);
  await settle();
  // The uploader is told about the comment; the writer is not.
  let commentNotices=db.prepare("SELECT user_id,path FROM notification_inbox WHERE title LIKE '%commented%'").all();
  assert.deepEqual(commentNotices.map(r=>r.user_id),[accounts.otherStaff.id]);
  assert.equal(commentNotices[0].path,'#albums/'+id+'/'+item.id);
  // A reply tells the uploader and the earlier commenter.
  const reply=await expect(call('otherStaff',social('comments'),'POST',{body:'Thanks!'}),201);
  await settle();
  commentNotices=db.prepare("SELECT user_id FROM notification_inbox WHERE title LIKE '%commented%' AND body='Thanks!'").all();
  assert.deepEqual(commentNotices.map(r=>r.user_id),[accounts.member.id]);
  // Counts appear in the album listing.
  const listed=(await expect(call('member','/'+id))).items.find(i=>i.id===item.id);
  assert.equal(listed.reactions,1);assert.equal(listed.comments,2);
  // Viewers delete only their own comments; managers delete any.
  const theirs=reply.comments.find(c=>!c.mine);
  assert.equal(theirs.canDelete,false);
  assert.equal((await call('member',social('comments')+'?comment='+reply.comments.find(c=>c.mine).id,'DELETE')).status,403);
  await expect(call('member',social('comments')+'?comment='+theirs.id,'DELETE'));
  state=await expect(call('staff',social('social')));
  assert.equal(state.comments.length,1);assert.equal(state.comments[0].canDelete,true);
  await expect(call('staff',social('comments')+'?comment='+state.comments[0].id,'DELETE'));
  assert.equal((await call('staff',social('comments')+'?comment='+state.comments[0].id,'DELETE')).status,404);
  // Someone removed from the album can no longer react or comment.
  await expect(call('staff','/'+id+'/people','PUT',{people:[{userId:accounts.member.id,role:null}]}));
  assert.equal((await call('member',social('comments'),'POST',{body:'Still here?'})).status,404);
  // Removing the item removes its reactions and comments.
  await expect(call('otherStaff',social('comments'),'POST',{body:'Last one'}),201);
  await expect(call('otherStaff','/'+id+'/items/'+item.id,'DELETE'));
  assert.equal(db.prepare('SELECT count(*) n FROM shared_album_comments').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM shared_album_reactions').get().n,0);
});

test('people who can open an album tag people in its photos, with or without a face box', async()=>{
  const {call,accounts,db,settle}=albums();
  const {id}=await expect(call('staff','','POST',{title:'Retreat'}),201);
  await expect(call('staff','/'+id+'/people','PUT',{people:[{userId:accounts.member.id,role:'viewer'},{userId:accounts.otherStaff.id,role:'contributor'}],notify:false}));
  const {item}=await expect(call('otherStaff','/'+id+'/items?name=a.jpg&type=image/jpeg','POST',jpeg(),{'content-type':'image/jpeg'}),201);
  const {item:video}=await expect(call('otherStaff','/'+id+'/items?name=v.mp4&type=video/mp4','POST',mp4(4096),{'content-type':'video/mp4'}),201);
  await settle();
  db.prepare('DELETE FROM notification_inbox').run();
  const tags=(entry=id&&item)=>'/'+id+'/items/'+entry.id+'/tags';
  // Looking up people to tag finds only people who can open the album, the searcher first; outsiders get 404.
  const names=async(person,q)=>(await expect(call(person,'/'+id+'/people?tag=1&q='+encodeURIComponent(q)))).people.map(p=>p.userId);
  const otherName=db.prepare('SELECT name FROM profiles WHERE user_id=?').get(accounts.otherStaff.id).name;
  assert.deepEqual(await names('member',otherName.split(' ')[0]),[accounts.otherStaff.id]);
  const outsiderName=db.prepare('SELECT name FROM profiles WHERE user_id=?').get(accounts.outsider.id).name;
  assert.deepEqual(await names('member',outsiderName),[]);
  assert.equal((await call('outsider','/'+id+'/people?tag=1&q=a')).status,404);
  // A viewer tags someone's face; the box is kept as fractions of the picture.
  let state=await expect(call('member',tags(),'POST',{userId:accounts.otherStaff.id,box:{x:.2,y:.1,w:.15,h:.2}}),201);
  assert.deepEqual(state.tags.map(t=>[t.userId,t.box]),[[accounts.otherStaff.id,{x:.2,y:.1,w:.15,h:.2}]]);
  assert.equal(state.tags[0].canRemove,true);
  // Someone who cannot open the album cannot be tagged; outsiders cannot tag.
  assert.equal((await call('member',tags(),'POST',{userId:accounts.outsider.id})).status,403);
  assert.equal((await call('outsider',tags(),'POST',{userId:accounts.member.id})).status,404);
  // Bad boxes are refused; a box running off the edge is trimmed to the picture.
  assert.equal((await call('member',tags(),'POST',{userId:accounts.member.id,box:{x:.5,y:.5,w:0,h:.2}})).status,400);
  assert.equal((await call('member',tags(),'POST',{userId:accounts.member.id,box:{x:'a',y:.5,w:.1,h:.2}})).status,400);
  state=await expect(call('member',tags(),'POST',{userId:accounts.member.id,box:{x:.9,y:.9,w:.3,h:.3}}),201);
  assert.deepEqual(state.tags.find(t=>t.me).box,{x:.9,y:.9,w:.1,h:.1});
  // Videos take tags without a face box.
  assert.equal((await call('member',tags(video),'POST',{userId:accounts.staff.id,box:{x:.1,y:.1,w:.2,h:.2}})).status,400);
  state=await expect(call('member',tags(video),'POST',{userId:accounts.staff.id}),201);
  assert.equal(state.tags[0].box,null);
  // Tagging someone again moves the box without telling them twice; tagging yourself tells no one.
  await expect(call('staff',tags(),'POST',{userId:accounts.otherStaff.id,box:{x:.3,y:.1,w:.15,h:.2}}),201);
  await settle();
  const notices=db.prepare("SELECT user_id,path,title FROM notification_inbox WHERE title LIKE '%tagged you%'").all();
  assert.deepEqual(notices.map(n=>n.user_id).sort(),[accounts.otherStaff.id,accounts.staff.id].sort());
  assert.equal(notices.find(n=>n.user_id===accounts.otherStaff.id).path,'#albums/'+id+'/'+item.id);
  // The listing counts tags and the People filter shows only that person's items.
  const view=await expect(call('member','/'+id));
  assert.equal(view.items.find(i=>i.id===item.id).tags,2);
  assert.deepEqual(view.album.tagged.map(p=>p.userId).sort(),[accounts.member.id,accounts.otherStaff.id,accounts.staff.id].sort());
  assert.deepEqual((await expect(call('member','/'+id+'?person='+accounts.staff.id))).items.map(i=>i.id),[video.id]);
  // Removing: the person tagged, the tagger, the uploader or a manager. Someone else cannot.
  await expect(call('staff','/'+id+'/people','PUT',{people:[{userId:accounts.outsider.id,role:'viewer'}],notify:false}));
  assert.equal((await call('outsider',tags()+'?user='+accounts.member.id,'DELETE')).status,403);
  state=await expect(call('member',tags()+'?user='+accounts.member.id,'DELETE'));
  assert.equal(state.tags.some(t=>t.me),false);
  assert.equal((await call('member',tags()+'?user='+accounts.member.id,'DELETE')).status,404);
  await expect(call('otherStaff',tags(video)+'?user='+accounts.staff.id,'DELETE'));
  // Removing the item removes its tags.
  await expect(call('otherStaff','/'+id+'/items/'+item.id,'DELETE'));
  assert.equal(db.prepare('SELECT count(*) n FROM shared_album_tags').get().n,0);
});

test('uploaders and managers edit an item’s details; the details first recorded are kept and can be restored', async()=>{
  const {call,accounts,db}=albums();
  const {id}=await expect(call('staff','','POST',{title:'Details'}),201);
  await expect(call('staff','/'+id+'/people','PUT',{people:[{userId:accounts.member.id,role:'viewer'},{userId:accounts.otherStaff.id,role:'contributor'}],notify:false}));
  const taken=Date.UTC(2026,9,3,13,15);
  const {item}=await expect(call('otherStaff','/'+id+'/items?name=IMG_4021.jpg&type=image/jpeg&taken='+taken+'&camera=Apple%20iPhone%2015','POST',jpeg(),{'content-type':'image/jpeg'}),201);
  // The insert records the originals, whichever Worker added the item.
  const stored=db.prepare('SELECT original_name,original_taken_at,original_camera FROM shared_album_items WHERE id=?').get(item.id);
  assert.deepEqual({...stored},{original_name:'IMG_4021.jpg',original_taken_at:taken,original_camera:'Apple iPhone 15'});
  const path='/'+id+'/items/'+item.id;
  // Viewers cannot edit; the uploader can, and the change is attributed.
  assert.equal((await call('member',path,'PUT',{name:'Mine.jpg'})).status,403);
  const later=Date.UTC(2026,9,4,9,0);
  let edited=(await expect(call('otherStaff',path,'PUT',{name:'Sunrise on the lake.jpg',takenAt:later,camera:'Canon EOS R6'}))).item;
  assert.equal(edited.name,'Sunrise on the lake.jpg');assert.equal(edited.takenAt,later);assert.equal(edited.camera,'Canon EOS R6');
  assert.deepEqual(edited.original,{name:'IMG_4021.jpg',takenAt:taken,camera:'Apple iPhone 15'});
  assert.equal(edited.edited.by.length>0,true);
  // Bad values are refused; a date can be cleared, and a manager can edit too.
  assert.equal((await call('otherStaff',path,'PUT',{name:'  '})).status,400);
  assert.equal((await call('otherStaff',path,'PUT',{takenAt:-5})).status,400);
  edited=(await expect(call('staff',path,'PUT',{takenAt:null,camera:''}))).item;
  assert.equal(edited.takenAt,null);assert.equal(edited.camera,null);
  // A caption change alone does not mark the details edited.
  const {item:other}=await expect(call('otherStaff','/'+id+'/items?name=b.jpg&type=image/jpeg','POST',jpeg(),{'content-type':'image/jpeg'}),201);
  const captioned=await expect(call('otherStaff','/'+id+'/items/'+other.id,'PUT',{caption:'Hello'}));
  assert.equal(captioned.caption,'Hello');assert.equal(captioned.item.edited,null);
  // The originals cannot be overwritten, even directly in the database.
  assert.throws(()=>db.prepare("UPDATE shared_album_items SET original_name='x' WHERE id=?").run(item.id),/kept as first recorded/);
  // Restore puts the originals back and clears the edit mark.
  const restored=(await expect(call('otherStaff',path,'PUT',{restore:true}))).item;
  assert.equal(restored.name,'IMG_4021.jpg');assert.equal(restored.takenAt,taken);assert.equal(restored.camera,'Apple iPhone 15');
  assert.equal(restored.edited,null);
  // The listing carries the same details.
  const listed=(await expect(call('member','/'+id))).items.find(i=>i.id===item.id);
  assert.deepEqual(listed.original,{name:'IMG_4021.jpg',takenAt:taken,camera:'Apple iPhone 15'});
});

test('people opening an album link without access ask to be let in, and managers approve or decline', async()=>{
  const {call,accounts,db,settle}=albums();
  const {id}=await expect(call('staff','','POST',{title:'Retreat'}),201);
  await expect(call('staff','/'+id+'/people','PUT',{people:[{userId:accounts.otherStaff.id,role:'manager'}],notify:false}));
  // Unknown albums stay unavailable; signed-out visitors must sign in.
  assert.equal((await call('outsider','/'+crypto.randomUUID()+'/access')).status,404);
  assert.equal((await call(null,'/'+id+'/access')).status,401);
  assert.deepEqual((await expect(call('staff','/'+id+'/access'))).status,'member');
  // The album itself still answers 404 and reveals nothing until they are let in.
  assert.equal((await call('outsider','/'+id)).status,404);
  assert.equal((await expect(call('outsider','/'+id+'/access'))).status,'none');
  const asked=await expect(call('outsider','/'+id+'/access','POST',{message:'I was there too'}),201);
  assert.equal(asked.status,'pending');
  // Asking again changes nothing; the owner and the manager were told once.
  await expect(call('outsider','/'+id+'/access','POST',{}));
  await settle?.();
  const notices=db.prepare("SELECT user_id,title,body,path FROM notification_inbox WHERE path=?").all('#albums/'+id);
  assert.deepEqual(notices.map(n=>n.user_id).sort(),[accounts.staff.id,accounts.otherStaff.id].sort());
  assert.match(notices[0].body,/I was there too/);
  // Managers see the request; viewers do not.
  let album=(await expect(call('otherStaff','/'+id))).album;
  assert.equal(album.requests.length,1);assert.equal(album.requests[0].userId,accounts.outsider.id);assert.equal(album.requests[0].message,'I was there too');
  await expect(call('staff','/'+id+'/people','PUT',{people:[{userId:accounts.member.id,role:'viewer'}],notify:false}));
  assert.equal((await expect(call('member','/'+id))).album.requests,undefined);
  assert.equal((await call('member','/'+id+'/access','PUT',{userId:accounts.outsider.id,decline:true})).status,409);
  // Declining hides the request and blocks asking again for a day.
  const declined=await expect(call('otherStaff','/'+id+'/access','PUT',{userId:accounts.outsider.id,decline:true}));
  assert.equal(declined.requests.length,0);
  const state=await expect(call('outsider','/'+id+'/access'));
  assert.equal(state.status,'declined');assert.ok(state.retryAt>Date.now());
  assert.equal((await call('outsider','/'+id+'/access','POST',{})).status,409);
  // A day later they can ask again; withdrawing removes it.
  db.prepare('UPDATE shared_album_access_requests SET declined_at=declined_at-86400001').run();
  await expect(call('outsider','/'+id+'/access','POST',{}),201);
  assert.equal((await expect(call('outsider','/'+id+'/access','DELETE'))).status,'none');
  await expect(call('outsider','/'+id+'/access','POST',{}),201);
  // Approving adds them and clears the request.
  const approved=await expect(call('otherStaff','/'+id+'/people','PUT',{people:[{userId:accounts.outsider.id,role:'contributor'}]}));
  assert.equal(approved.requests.length,0);
  assert.equal((await expect(call('outsider','/'+id+'/access'))).status,'member');
  assert.equal((await expect(call('outsider','/'+id))).album.canUpload,true);
  assert.equal(db.prepare('SELECT count(*) n FROM shared_album_access_requests').get().n,0);
});
