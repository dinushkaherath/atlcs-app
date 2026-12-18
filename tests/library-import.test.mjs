import assert from 'node:assert/strict';
import test from 'node:test';
import {libraryFixture,expect} from './helpers/library-fixture.mjs';

test('imported files arrive converted, are validated, and large ones are stored compressed', async()=>{
  const {library,db,objects}=libraryFixture();
  const doc=await expect(library('staff','','POST',{name:'Plan',kind:'document',content:{text:'# Imported\n\nHello'}}));
  assert.equal(doc.file.content.text,'# Imported\n\nHello');
  assert.equal((await expect(library('otherStaff',doc.id+'?edit=1'))).content.text,'# Imported\n\nHello');
  const activity=await expect(library('staff','?activity=1&item='+doc.id));
  assert.equal(activity.rows[0].action,'import');
  // Spreadsheets and decks are checked like any save.
  assert.equal((await library('staff','','POST',{name:'Bad',kind:'spreadsheet',content:{rows:[['a'],['b','c']]}})).status,400);
  assert.equal((await library('staff','','POST',{name:'Form',kind:'form',content:{questions:[]}})).status,400);
  await expect(library('staff','','POST',{name:'Deck',kind:'presentation',content:{slides:[{title:'Hi',body:'There',theme:'paper',notes:'Say hello'}]}}));
  // A long document is packed into storage rather than kept in the row.
  const long='word '.repeat(30000);
  const big=await expect(library('staff','','POST',{name:'Long',kind:'document',content:{text:long}}));
  const row=db.prepare('SELECT content,object_key,packed_bytes FROM staff_library WHERE id=?').get(big.id);
  assert.equal(row.content,null);assert.ok(row.object_key.startsWith('staff-native-'));assert.ok(row.packed_bytes<long.length);
  assert.ok(objects.has(row.object_key));
  assert.equal((await expect(library('staff',big.id+'?edit=1'))).content.text,long);
});
