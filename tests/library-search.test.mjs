import assert from 'node:assert/strict';
import test from 'node:test';
import {libraryFixture,expect,upload} from './helpers/library-fixture.mjs';
import {indexPending,normalize} from '../worker/library-search.js';

const find=async(library,who,q)=>(await expect(library(who,'?q='+encodeURIComponent(q)))).matches;

test('contents are searchable by every word, without case or accents, only where people have access', async()=>{
  const {library,settle,env,db}=libraryFixture();
  assert.equal(normalize('  Café\nRÉSUMÉ '),'cafe resume');
  const doc=await expect(library('staff','','POST',{name:'Agenda',kind:'document'}));
  await expect(library('staff',doc.id,'PATCH',{revision:0,content:{text:'# Retreat\n\nMeet at the **Café** near [the lake](https://x.test).'}}));
  const sheet=await expect(library('staff','','POST',{name:'Costs',kind:'spreadsheet',content:{rows:[['Vans','120'],['Cabins','900']]}}));
  const deck=await expect(library('staff','','POST',{name:'Talk',kind:'presentation',content:{slides:[{title:'Welcome',body:'Friday',theme:'paper',notes:'thank the hosts'}]}}));
  await settle();
  const ids=matches=>matches.map(match=>match.id);
  assert.deepEqual(ids(await find(library,'otherStaff','cafe lake')),[doc.id]);
  assert.match((await find(library,'otherStaff','CAFÉ'))[0].snippet,/meet at the cafe near the lake/);
  assert.deepEqual(ids(await find(library,'staff','cabins')),[sheet.id]);
  assert.deepEqual(ids(await find(library,'staff','hosts')),[deck.id]);
  assert.deepEqual(await find(library,'staff','lake zebra'),[]);
  assert.deepEqual(await find(library,'staff','a'),[]);
  assert.deepEqual(await find(library,'staff','100%_'),[]);
  // A restricted item stays out of other people's results.
  await expect(library('staff',doc.id,'PUT',{action:'share',staff_access:'none'}));
  assert.deepEqual(await find(library,'otherStaff','lake'),[]);
  assert.deepEqual(ids(await find(library,'staff','lake')),[doc.id]);
  assert.equal((await library('outsider','?q=lake')).status,403);
  // Uploaded text is read from storage; trashed files drop out.
  const note=await expect(library('staff','','POST',upload('notes.md','Bring the **projector** cable')));
  await settle();
  assert.deepEqual(ids(await find(library,'staff','projector')),[note.id]);
  await expect(library('staff','','PUT',{action:'trash',ids:[note.id],expected:{[note.id]:0}}));
  assert.deepEqual(await find(library,'staff','projector'),[]);
  // The scheduled pass indexes whatever saving skipped.
  db.prepare('DELETE FROM library_text').run();
  assert.equal(await indexPending(env),3);
  assert.deepEqual(ids(await find(library,'staff','cabins')),[sheet.id]);
  assert.equal(await indexPending(env),0);
});
