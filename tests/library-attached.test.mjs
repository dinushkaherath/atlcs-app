import assert from 'node:assert/strict';
import test from 'node:test';
import {libraryFixture,expect,upload} from './helpers/library-fixture.mjs';
import {indexItem} from '../worker/library-search.js';

const png=new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82]);
const listed=async(library,id)=>(await expect(library('staff','?items=1'))).items.find(item=>item.id===id);

test("a document's own pictures are marked, hidden from lists, and move and go to trash with it", async()=>{
  const {library,db,env,settle}=libraryFixture();
  const folder=await expect(library('staff','','POST',{name:'Outlines',parent:null}));
  const other=await expect(library('staff','','POST',{name:'Elsewhere',parent:null}));
  const imported=await expect(library('staff','',  'POST',upload('Dive 4 picture 1.png',png,folder.id)));
  const pasted=await expect(library('staff','','POST',upload('Pasted picture 1a2b3c4d.png',png.slice(0,15),folder.id)));
  // A photo someone uploaded on its own and then chose with Insert photo stays listed.
  const chosen=await expect(library('staff','','POST',upload('Team photo.png',png.slice(0,14),folder.id)));
  // A copy left by an earlier import is no longer in the document but is hidden with it; a similar name of someone's own is not.
  const leftover=await expect(library('staff','','POST',upload('Dive 4 picture 1 (2).png',png.slice(0,13),folder.id)));
  const spaced=await expect(library('staff','','POST',upload('Dive 4  picture 3.png',png.slice(0,11),folder.id)));
  const similar=await expect(library('staff','','POST',upload('Dive 4 picture day.png',png.slice(0,12),folder.id)));
  const doc=await expect(library('staff','','POST',{name:'Dive 4',parent:folder.id,kind:'document',
    content:{text:`![](acs:${imported.id})\n\n![](acs:${pasted.id})\n\n![](acs:${chosen.id})`}}));
  await settle();
  await indexItem(env,doc.id);
  const owner=id=>db.prepare('SELECT attached_to FROM staff_library WHERE id=?').get(id).attached_to;
  assert.equal(owner(imported.id),doc.id);
  assert.equal(owner(pasted.id),doc.id);
  assert.equal(owner(chosen.id),null);
  assert.equal(owner(leftover.id),doc.id);
  assert.equal(owner(similar.id),null);
  assert.equal(owner(spaced.id),doc.id);
  assert.equal((await listed(library,imported.id)).attached,1);
  assert.equal((await listed(library,chosen.id)).attached,0);
  // A picture pasted into an open document says which document it is for.
  const fresh=upload('Pasted picture 9f9f9f9f.png',png.slice(0,13),folder.id);
  fresh.set('attach',doc.id);
  const made=await expect(library('staff','','POST',fresh));
  assert.equal(owner(made.id),doc.id);
  // ...but only a document in the same folder can own it.
  const stray=upload('Pasted picture 8e8e8e8e.png',png.slice(0,12),other.id);
  stray.set('attach',doc.id);
  assert.equal(owner((await expect(library('staff','','POST',stray))).id),null);
  // Moving the document takes its pictures; the chosen photo stays.
  const revision=id=>db.prepare('SELECT revision FROM staff_library WHERE id=?').get(id).revision;
  await expect(library('staff','','PUT',{action:'move',ids:[doc.id],parent:other.id}));
  const parent=id=>db.prepare('SELECT parent FROM staff_library WHERE id=?').get(id).parent;
  assert.deepEqual([parent(imported.id),parent(pasted.id),parent(made.id),parent(chosen.id)],[other.id,other.id,other.id,folder.id]);
  // Trash takes them too, and Restore brings them back.
  await expect(library('staff','','PUT',{action:'trash',ids:[doc.id]}));
  const trashed=id=>db.prepare('SELECT trashed_at FROM staff_library WHERE id=?').get(id).trashed_at;
  assert.ok(trashed(imported.id)&&trashed(imported.id)===trashed(doc.id));
  assert.equal(trashed(chosen.id),null);
  await expect(library('staff','','PUT',{action:'restore',ids:[doc.id]}));
  assert.equal(trashed(imported.id),null);
  assert.equal(trashed(made.id),null);
  assert.ok(revision(imported.id)>0);
});

test('PDF words read by a browser are searchable and survive the indexer', async()=>{
  const {library,db,env,settle}=libraryFixture();
  const pdf=await expect(library('staff','','POST',upload('Retreat plan.pdf',new Uint8Array([37,80,68,70,45]))));
  await settle();
  // The Worker cannot read it, so it is waiting for a browser.
  assert.deepEqual((await expect(library('staff','?pdf-text=1'))).ids,[pdf.id]);
  assert.equal((await library('member',pdf.id,'PUT',{action:'text',text:'x'})).status,403);
  await expect(library('staff',pdf.id,'PUT',{action:'text',text:'Saturday: Café hike at Stone Mountain'}));
  assert.deepEqual((await expect(library('staff','?pdf-text=1'))).ids,[]);
  let found=await expect(library('staff','?q=stone+mountain'));
  assert.deepEqual(found.matches.map(match=>match.id),[pdf.id]);
  assert.equal((await expect(library('staff','?q=cafe'))).matches.length,1);
  // Renaming changes the revision; reading the file again keeps the words.
  await expect(library('staff','','PUT',{action:'rename',ids:[pdf.id],name:'Retreat 2027.pdf'}));
  await indexItem(env,pdf.id);
  found=await expect(library('staff','?q=stone'));
  assert.equal(found.matches.length,1);
  // A scan with no words is not asked for again.
  const scan=await expect(library('staff','','POST',upload('Scan.pdf',new Uint8Array([37,80,68,70,46]))));
  await settle();
  await expect(library('staff',scan.id,'PUT',{action:'text',text:'   '}));
  assert.deepEqual((await expect(library('staff','?pdf-text=1'))).ids,[]);
  // Only PDFs take text this way.
  const note=await expect(library('staff','','POST',upload('Notes.txt','hello')));
  assert.equal((await library('staff',note.id,'PUT',{action:'text',text:'x'})).status,400);
  assert.equal(db.prepare("SELECT count(*) AS n FROM library_text WHERE body LIKE '%stone%'").get().n,1);
});
