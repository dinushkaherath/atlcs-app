import assert from 'node:assert/strict';
import test from 'node:test';
import {libraryFixture,expect,upload} from './helpers/library-fixture.mjs';
import {purgeTrash} from '../worker/library-organize.js';

const item=(items,id)=>items.find(row=>row.id===id);

test('stars are personal; colors, labels and shortcuts belong to the item', async()=>{
  const {library}=libraryFixture();
  const folder=await expect(library('staff','','POST',{name:'Plans'}));
  const doc=await expect(library('staff','','POST',{name:'Agenda',kind:'document',parent:folder.id}));
  await expect(library('otherStaff','','PUT',{action:'star',ids:[doc.id]}));
  assert.equal(item((await expect(library('otherStaff'))).items,doc.id).starred,1);
  assert.equal(item((await expect(library('staff'))).items,doc.id).starred,0);
  await expect(library('staff','','PUT',{action:'color',ids:[folder.id],color:'green'}));
  assert.equal((await library('staff','','PUT',{action:'color',ids:[folder.id],color:'#fff'})).status,400);
  await expect(library('staff','','PUT',{action:'labels',ids:[doc.id],labels:['Retreat',' retreat ','Budget']}));
  assert.equal((await library('staff','','PUT',{action:'labels',ids:[doc.id],labels:['a,b']})).status,400);
  const {items}=await expect(library('otherStaff'));
  assert.equal(item(items,folder.id).color,'green');
  assert.deepEqual(item(items,doc.id).labels,['Retreat','retreat','Budget']);
  // A shortcut opens what it points at, which needs its own access.
  const shortcut=await expect(library('otherStaff','','POST',{name:'Agenda shortcut',kind:'shortcut',target:doc.id}));
  const row=item((await expect(library('otherStaff'))).items,shortcut.id);
  assert.equal(row.kind,'shortcut');assert.equal(row.target,doc.id);assert.equal(row.parent,null);
  assert.equal((await library('otherStaff','','POST',{name:'Loop',kind:'shortcut',target:shortcut.id})).status,404);
  await expect(library('staff',folder.id,'PUT',{action:'share',staff_access:'none'}));
  assert.equal((await library('otherStaff','','POST',{name:'Hidden',kind:'shortcut',target:doc.id})).status,404);
  assert.equal((await library('member','','PUT',{action:'star',ids:[doc.id]})).status,403);
});

test('holds block trash, deletion and version pruning; only administrators place them', async()=>{
  const {library,db,env,objects}=libraryFixture();
  const folder=await expect(library('staff','','POST',{name:'Records'}));
  const file=await expect(library('staff','','POST',upload('minutes.txt','Old minutes',folder.id)));
  assert.equal((await library('staff','','PUT',{action:'hold',ids:[folder.id]})).status,403);
  await expect(library('admin','','PUT',{action:'hold',ids:[folder.id],note:'Audit 2027'}));
  assert.equal((await library('staff','','PUT',{action:'trash',ids:[file.id]})).status,403);
  assert.equal((await library('staff','','PUT',{action:'trash',ids:[folder.id]})).status,403);
  const policy=await expect(library('admin','?policy=1'));
  assert.equal(policy.holds[0].hold_note,'Audit 2027');
  assert.equal((await library('staff','?policy=1')).status,403);
  await expect(library('admin','','PUT',{action:'release',ids:[folder.id]}));
  const activity=(await expect(library('admin','?activity=1&item='+folder.id))).rows.map(row=>row.action);
  assert.deepEqual(activity.slice(0,2),['release','hold']);
  // Anyone who can trash it deletes trash for good, files and all; people without edit access cannot.
  await expect(library('staff','','PUT',{action:'trash',ids:[folder.id]}));
  assert.ok((await library('member','','PUT',{action:'delete',ids:[folder.id]})).status>=400);
  const key=db.prepare('SELECT object_key FROM staff_library WHERE id=?').get(file.id).object_key;
  assert.ok(objects.has(key));
  await expect(library('otherStaff','','PUT',{action:'delete',ids:[folder.id]}));
  assert.equal(db.prepare('SELECT count(*) AS n FROM staff_library WHERE id IN (?,?)').get(folder.id,file.id).n,0);
  assert.ok(!objects.has(key));
  // Automatic deletion follows the administrators' setting and skips holds.
  const old=await expect(library('staff','','POST',{name:'Old',kind:'document'}));
  const kept=await expect(library('staff','','POST',{name:'Kept',kind:'document'}));
  await expect(library('staff','','PUT',{action:'trash',ids:[old.id,kept.id]}));
  await expect(library('admin','','PUT',{action:'hold',ids:[kept.id]}));
  db.prepare('UPDATE staff_library SET trashed_at=? WHERE id IN (?,?)').run(Date.now()-40*86400000,old.id,kept.id);
  assert.equal(await purgeTrash(env,Date.now()),0);
  await expect(library('admin','','PUT',{action:'policy',person_bytes:null,trash_days:30,audit_views:true}));
  assert.equal(await purgeTrash(env,Date.now()),1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM staff_library WHERE id=?').get(kept.id).n,1);
});

test('storage limits per person and the audit of who opened files', async()=>{
  const {library,accounts,settle}=libraryFixture();
  await expect(library('admin','','PUT',{action:'policy',person_bytes:20,trash_days:null,audit_views:true}));
  await expect(library('staff','','POST',upload('a.txt','0123456789')));
  assert.equal((await library('staff','','POST',upload('b.txt','01234567890123'))).status,409);
  assert.equal((await library('staff','?upload=new','POST',{name:'big.bin',size:30_000_000})).status,409);
  // A personal limit overrides the default.
  await expect(library('admin','','PUT',{action:'policy',person_bytes:20,trash_days:null,audit_views:true,people:[{user_id:accounts.staff.id,custom:true,limit_bytes:1000}]}));
  const file=await expect(library('staff','','POST',upload('b.txt','01234567890123')));
  const policy=await expect(library('admin','?policy=1'));
  assert.equal(policy.people.find(person=>person.user_id===accounts.staff.id).used,24);
  // Opening and downloading are recorded once an hour, apart from ordinary history.
  await library('otherStaff',file.id);await library('otherStaff',file.id);
  await settle();
  const audit=await expect(library('staff','?activity=1&audit=1&item='+file.id));
  assert.deepEqual(audit.rows.map(row=>[row.action,row.actor]),[['download','OtherStaff Person']]);
  assert.ok(!(await expect(library('staff','?activity=1&item='+file.id))).rows.some(row=>row.action==='download'));
  assert.equal((await library('otherStaff','?activity=1&audit=1&item='+file.id)).status,403);
});

test('photo previews are small JPEGs that editors save and viewers read', async()=>{
  const {library}=libraryFixture();
  const photo=await expect(library('staff','','POST',upload('team.png','not really a png')));
  const jpeg=new Uint8Array([0xff,0xd8,0xff,0xe0,1,2,3]);
  const send=(who,body,type='image/jpeg')=>library(who,photo.id+'?thumbnail=1','PUT',new Blob([body]),{headers:{'content-type':type}});
  assert.equal((await send('staff',new Uint8Array([1,2,3,4]))).status,415);
  assert.equal((await send('staff',jpeg,'image/png')).status,415);
  assert.equal((await send('member',jpeg)).status,403);
  await expect(send('staff',jpeg));
  const response=await library('otherStaff',photo.id+'?thumbnail=1');
  assert.equal(response.headers.get('content-type'),'image/jpeg');
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()),jpeg);
  assert.equal((await expect(library('otherStaff'))).items.find(row=>row.id===photo.id).thumbnail,1);
});
