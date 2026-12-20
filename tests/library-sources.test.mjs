import assert from 'node:assert/strict';
import test from 'node:test';
import {libraryFixture,expect} from './helpers/library-fixture.mjs';
import {sourceLink} from '../worker/library-google.js';

const doc='1Ks-UvZodnnV63yh_qsI7i7aZew0MoLYRkNkHcOc7oos',file='108RHF3bQb6dgOByv_KMGzHuktJOwU_jL',folder='1gjTjI2kakb_JRRw0GLUerp3p5Y9mirTl';
const docLink='https://docs.google.com/document/d/'+doc+'/edit';
async function withFetch(fake,work){
  const real=globalThis.fetch;
  globalThis.fetch=fake;
  try{return await work();}finally{globalThis.fetch=real;}
}
const listed=async(library,user,id)=>(await expect(library(user,'?items=1'))).items.find(item=>item.id===id);

test('source links are written one way and only for Google links', ()=>{
  assert.equal(sourceLink('https://docs.google.com/document/u/0/d/'+doc+'/edit?tab=t.0#heading=h.1'),docLink);
  assert.equal(sourceLink('https://drive.google.com/drive/u/0/folders/'+folder),'https://drive.google.com/drive/folders/'+folder);
  assert.equal(sourceLink('https://drive.google.com/open?id='+file),'https://drive.google.com/file/d/'+file+'/view');
  assert.equal(sourceLink('https://example.com/document/d/'+doc),null);
  assert.equal(sourceLink(42),null);
});

test('imported items keep the Google link they came from', async()=>{
  const {library,db}=libraryFixture();
  // A folder, a converted document and a file copied straight from Google.
  const made=await expect(library('staff','','POST',{name:'Outlines',parent:null,source:'https://drive.google.com/drive/u/0/folders/'+folder}));
  const outline=await expect(library('staff','','POST',{name:'Dive 1',parent:made.id,kind:'document',content:{text:'Old'},source:docLink+'?tab=t.0'}));
  const copied=await withFetch(async()=>new Response(new Uint8Array([37,80,68,70]),{headers:{'content-type':'application/pdf','content-length':'4','content-disposition':'attachment; filename="Map.pdf"'}}),
    ()=>expect(library('staff','','POST',{google:'https://drive.google.com/file/d/'+file+'/view?usp=sharing',name:'Map.pdf',parent:made.id})));
  // Something that is not a Google link is not kept, and the item is still made.
  const other=await expect(library('staff','','POST',{name:'Notes',parent:null,kind:'document',content:{text:'x'},source:'https://example.com/x'}));
  const sources=Object.fromEntries(db.prepare('SELECT file_id,link FROM library_sources').all().map(row=>[row.file_id,row.link]));
  assert.deepEqual(sources,{[made.id]:'https://drive.google.com/drive/folders/'+folder,[outline.id]:docLink,[copied.id]:'https://drive.google.com/file/d/'+file+'/view'});
  assert.equal(sources[other.id],undefined);
  assert.equal((await listed(library,'staff',outline.id)).source,docLink);
  // A file sent in parts records its source afterwards; only people who can edit it may.
  assert.equal((await library('member',other.id,'PUT',{action:'source',link:docLink})).status,403);
  await expect(library('staff',other.id,'PUT',{action:'source',link:docLink}));
  assert.equal(db.prepare('SELECT link FROM library_sources WHERE file_id=?').get(other.id).link,docLink);
  // Deleting the item forever removes its source.
  db.exec('PRAGMA foreign_keys=ON');
  db.prepare('DELETE FROM staff_library WHERE id=?').run(other.id);
  assert.equal(db.prepare('SELECT count(*) AS n FROM library_sources WHERE file_id=?').get(other.id).n,0);
});

test('updating from Google keeps the file as it was in version history', async()=>{
  const {library,db}=libraryFixture();
  const made=await expect(library('staff','','POST',{name:'Dive 2',parent:null,kind:'document',content:{text:'Imported'},source:docLink}));
  // Never edited since the import (revision 0): the update still keeps the imported text as a version.
  const saved=await expect(library('staff',made.id,'PATCH',{revision:0,content:{text:'<!-- acs-tab id="a" title="One" -->\n\nNew\n\n<!-- acs-tab id="b" title="Two" -->\n\nMore'},refresh:true}));
  assert.equal(saved.revision,1);
  const versions=db.prepare('SELECT revision,content FROM library_versions WHERE file_id=?').all(made.id);
  assert.deepEqual(versions.map(row=>[row.revision,JSON.parse(row.content).text]),[[0,'Imported']]);
  assert.ok(db.prepare('SELECT updated_at FROM library_sources WHERE file_id=?').get(made.id).updated_at>0);
  const opened=await expect(library('staff',made.id+'?edit=1'));
  assert.match(opened.content.text,/title="Two"/);
});
