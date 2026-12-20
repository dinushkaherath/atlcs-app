import assert from 'node:assert/strict';
import test from 'node:test';
import {libraryFixture,expect,upload} from './helpers/library-fixture.mjs';
import {freeName,numberedName} from '../public/features/library-files.js';

const bytes=n=>new Uint8Array(n).fill(65);

test('free names ignore case, as the database does', ()=>{
  assert.equal(freeName('Untitled document',['untitled DOCUMENT']),'Untitled document 2');
  assert.equal(freeName('Copy of Plan',['Copy of plan','copy of plan 2']),'Copy of Plan 3');
  assert.equal(numberedName('Report.pdf',['report.PDF']),'Report (2).pdf');
  assert.equal(numberedName('Report.pdf',new Set(['report.pdf','report (2).pdf'])),'Report (3).pdf');
  assert.equal(numberedName('Notes v2',['notes v2']),'Notes v2 (2)');
  assert.equal(numberedName('Fresh.txt',['other.txt']),'Fresh.txt');
});

test('Replace moves the item using the name to trash in the same write as the upload taking it', async()=>{
  const {library,db}=libraryFixture();
  const row=id=>db.prepare('SELECT name,parent,trashed_at FROM staff_library WHERE id=?').get(id);
  const old=await expect(library('staff','','POST',upload('Budget.pdf',bytes(4))));
  // The same name in another case is still taken.
  assert.equal((await library('staff','','POST',upload('budget.PDF',bytes(5)))).status,409);
  const fresh=await expect(library('staff','','POST',upload('Budget (2).pdf',bytes(6))));
  // Without replace the rename is refused, as before.
  assert.equal((await library('staff','','PUT',{action:'rename',ids:[fresh.id],name:'Budget.pdf'})).status,409);
  // A stale revision changes nothing, including what would have been replaced.
  assert.equal((await library('staff','','PUT',{action:'rename',ids:[fresh.id],expected:{[fresh.id]:7},name:'Budget.pdf',replace:true})).status,409);
  assert.equal(row(old.id).trashed_at,null);
  const done=await expect(library('staff','','PUT',{action:'rename',ids:[fresh.id],expected:{[fresh.id]:0},name:'Budget.pdf',replace:true}));
  assert.deepEqual(done.replaced,[old.id]);
  assert.equal(row(fresh.id).name,'Budget.pdf');
  assert.ok(row(old.id).trashed_at);
  const history=db.prepare(`SELECT action FROM library_activity WHERE item_id=? ORDER BY id`).all(old.id).map(entry=>entry.action);
  assert.ok(history.includes('trash'));
  // The replaced file comes back from trash only once its name is free again.
  assert.equal((await library('staff','','PUT',{action:'restore',ids:[old.id]})).status,409);
  await expect(library('staff','','PUT',{action:'restore',ids:[old.id],names:{[old.id]:'Budget (old).pdf'}}));
  assert.deepEqual([row(old.id).name,row(old.id).trashed_at],['Budget (old).pdf',null]);
});

test('Keep both renames moved items in the same write, and Replace only touches the same type', async()=>{
  const {library,db}=libraryFixture();
  const row=id=>db.prepare('SELECT name,parent,trashed_at FROM staff_library WHERE id=?').get(id);
  const from=await expect(library('staff','','POST',{name:'From',parent:null}));
  const to=await expect(library('staff','','POST',{name:'To',parent:null}));
  const there=await expect(library('staff','','POST',upload('Plan.txt',bytes(3),to.id)));
  const doc=await expect(library('staff','','POST',{name:'Plan.txt',parent:to.id,kind:'document',content:{text:'Hello'}}));
  const moving=await expect(library('staff','','POST',upload('plan.txt',bytes(4),from.id)));
  assert.equal((await library('staff','','PUT',{action:'move',ids:[moving.id],parent:to.id})).status,409);
  await expect(library('staff','','PUT',{action:'move',ids:[moving.id],parent:to.id,names:{[moving.id]:'plan (2).txt'}}));
  assert.deepEqual([row(moving.id).name,row(moving.id).parent],['plan (2).txt',to.id]);
  // Names may only be given to the items being changed.
  assert.equal((await library('staff','','PUT',{action:'move',ids:[moving.id],parent:from.id,names:{[there.id]:'x'}})).status,400);
  // Replace on the way back out and in again: the document of the same name is left alone.
  await expect(library('staff','','PUT',{action:'move',ids:[moving.id],parent:from.id,names:{[moving.id]:'Plan.txt'}}));
  const result=await expect(library('staff','','PUT',{action:'move',ids:[moving.id],parent:to.id,replace:true}));
  assert.deepEqual(result.replaced,[there.id]);
  assert.ok(row(there.id).trashed_at);
  assert.equal(row(doc.id).trashed_at,null);
  assert.deepEqual([row(moving.id).name,row(moving.id).parent],['Plan.txt',to.id]);
});

test('folders are never replaced, and Keep both renames them instead', async()=>{
  const {library,db}=libraryFixture();
  const a=await expect(library('staff','','POST',{name:'Retreat',parent:null}));
  const holder=await expect(library('staff','','POST',{name:'Holder',parent:null}));
  const b=await expect(library('staff','','POST',{name:'retreat',parent:holder.id}));
  const refused=await library('staff','','PUT',{action:'move',ids:[b.id],parent:null,replace:true});
  assert.equal(refused.status,409);
  assert.match((await refused.json()).error,/never replaced/);
  assert.equal(db.prepare('SELECT trashed_at FROM staff_library WHERE id=?').get(a.id).trashed_at,null);
  await expect(library('staff','','PUT',{action:'move',ids:[b.id],parent:null,names:{[b.id]:'Retreat (2)'}}));
  assert.equal(db.prepare('SELECT name FROM staff_library WHERE id=?').get(b.id).name,'Retreat (2)');
});
