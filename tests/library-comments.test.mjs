import assert from 'node:assert/strict';
import test from 'node:test';
import {libraryFixture,expect} from './helpers/library-fixture.mjs';
import {mentionsIn} from '../worker/library-comments.js';

const inbox=(db,user)=>db.prepare('SELECT title,body,path FROM notification_inbox WHERE user_id=? ORDER BY created').all(user);

test('mentions are read from @[Name](id) tokens', ()=>{
  const id='12345678-1234-1234-1234-123456789012';
  assert.deepEqual(mentionsIn(`Hi @[Grace Kim](${id}) and @[Grace](${id}) @[x](nope)`),[id]);
});

test('threads, replies, mentions and resolving', async()=>{
  const {library,accounts,db,settle}=libraryFixture();
  const doc=await expect(library('staff','','POST',{name:'Agenda',kind:'document'}));
  await expect(library('staff',doc.id,'PATCH',{revision:0,content:{text:'Meet at noon on Friday.'}}));
  const path=doc.id+'?comments=1';
  const empty=await expect(library('otherStaff',path));
  assert.deepEqual(empty.threads,[]);
  assert.ok(empty.people.some(person=>person.user_id===accounts.coach.id));
  assert.ok(!empty.people.some(person=>person.user_id===accounts.member.id));
  // A comment on quoted text mentions someone who can open the file and someone who cannot.
  const posted=await expect(library('otherStaff',path,'POST',{body:`@[Coach Person](${accounts.coach.id}) is noon right? @[Member](${accounts.member.id})`,anchor:{quote:'noon'}}),201);
  assert.equal(posted.skipped,1);
  assert.equal(posted.threads[0].anchor.quote,'noon');
  await settle();
  assert.match(inbox(db,accounts.coach.id)[0].title,/mentioned you in “Agenda”/);
  assert.equal(inbox(db,accounts.member.id).length,0);
  assert.match(inbox(db,accounts.staff.id)[0].title,/commented on “Agenda”/);
  const thread=posted.id;
  const replied=await expect(library('staff',path,'POST',{body:'Yes, noon.',thread}),201);
  assert.equal(replied.threads[0].replies[0].body,'Yes, noon.');
  await settle();
  assert.match(inbox(db,accounts.otherStaff.id).at(-1).title,/replied on “Agenda”/);
  // Resolve, then a reply reopens it.
  const resolved=await expect(library('coach',path,'PUT',{id:thread,action:'resolve'}));
  assert.equal(resolved.threads[0].outcome,'resolved');
  assert.equal(resolved.threads[0].resolved_by,'Coach Person');
  await expect(library('otherStaff',path,'POST',{body:'Thanks',thread}),201);
  assert.equal((await expect(library('staff',path))).threads[0].outcome,null);
  // Only the writer edits; the writer or an editor deletes.
  assert.equal((await library('staff',path,'PUT',{id:thread,action:'edit',body:'changed'})).status,403);
  await expect(library('otherStaff',path,'PUT',{id:thread,action:'edit',body:'Is noon right?'}));
  const activity=await expect(library('staff','?activity=1&item='+doc.id));
  assert.ok(activity.rows.some(row=>row.action==='comment'));
  await expect(library('staff',path,'PUT',{id:thread,action:'delete'}));
  assert.deepEqual((await expect(library('staff',path))).threads,[]);
});

test('commenters comment and suggest; only editors accept', async()=>{
  const {library,accounts,db,settle}=libraryFixture();
  const doc=await expect(library('staff','','POST',{name:'Letter',kind:'document'}));
  await expect(library('staff',doc.id,'PUT',{action:'share',people:[{user_id:accounts.member.id,role:'commenter'},{user_id:accounts.outsider.id,role:'viewer'}]}));
  const path=doc.id+'?comments=1';
  assert.equal((await library('outsider',path,'POST',{body:'hi'})).status,403);
  assert.equal((await expect(library('outsider',path))).people.length,0);
  assert.equal((await library('member',path,'POST',{body:'Fix',suggestion:'Dear all'})).status,400);
  const {id}=await expect(library('member',path,'POST',{body:'Friendlier?',anchor:{quote:'To whom'},suggestion:'Dear friends'}),201);
  await settle();
  assert.match(inbox(db,accounts.staff.id)[0].title,/suggested a change to “Letter”/);
  assert.equal((await library('member',path,'PUT',{id,action:'accept'})).status,403);
  const accepted=await expect(library('staff',path,'PUT',{id,action:'accept'}));
  assert.equal(accepted.threads[0].outcome,'accepted');
  await settle();
  assert.match(inbox(db,accounts.member.id).at(-1).title,/accepted your suggestion/);
  assert.equal((await library(null,path)).status,401);
});

test('followers hear about edits at most once an hour, never about their own', async()=>{
  const {library,accounts,db,settle}=libraryFixture();
  const doc=await expect(library('staff','','POST',{name:'Plan',kind:'document'}));
  assert.deepEqual(await expect(library('otherStaff',doc.id+'?comments=1','PUT',{action:'follow'})),{following:true});
  assert.equal((await expect(library('otherStaff',doc.id+'?comments=1'))).following,true);
  await expect(library('staff',doc.id,'PATCH',{revision:0,content:{text:'one'}}));
  await expect(library('staff',doc.id,'PATCH',{revision:1,content:{text:'two'}}));
  await expect(library('otherStaff',doc.id,'PATCH',{revision:2,content:{text:'three'}}));
  await settle();await settle();
  const notices=inbox(db,accounts.otherStaff.id);
  assert.equal(notices.length,1);
  assert.match(notices[0].title,/edited “Plan”/);
  assert.equal(inbox(db,accounts.staff.id).length,0);
  await expect(library('otherStaff',doc.id+'?comments=1','PUT',{action:'unfollow'}));
  assert.equal((await expect(library('otherStaff',doc.id+'?comments=1'))).following,false);
});
