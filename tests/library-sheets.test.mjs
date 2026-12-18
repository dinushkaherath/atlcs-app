import assert from 'node:assert/strict';
import test from 'node:test';
import {valid} from '../worker/library-editors.js';
import {fitWorkbook,readWorkbook} from '../public/office-import.js';
import {workbookFile} from '../public/features/library-export.js';
import {calculate} from '../public/library-sheet.js';
import {libraryFixture,expect} from './helpers/library-fixture.mjs';

const grid={filters:[]};
test('spreadsheets hold up to 20 sheets of A1:AZ1000', ()=>{
  const wide=[Array(52).fill('x')];
  assert.ok(valid('spreadsheet',{rows:wide}));
  assert.ok(!valid('spreadsheet',{rows:[Array(53).fill('x')]}));
  assert.ok(valid('spreadsheet',{rows:Array.from({length:1000},()=>['']) }));
  assert.ok(!valid('spreadsheet',{rows:Array.from({length:1001},()=>[''])}));
  const tab=(id,name='People')=>({id,name,rows:[['Name']],grid});
  assert.ok(valid('spreadsheet',{rows:[['a']],sheet:'Budget',sheets:[tab('s2'),tab('s3','Cars')]}));
  assert.ok(!valid('spreadsheet',{rows:[['a']],sheets:[tab('s2'),tab('s2')]}),'ids are unique');
  assert.ok(!valid('spreadsheet',{rows:[['a']],sheets:[tab('main')]}),'main is the first sheet');
  assert.ok(!valid('spreadsheet',{rows:[['a']],sheets:[tab('bad id')]}));
  assert.ok(!valid('spreadsheet',{rows:[['a']],sheets:[{...tab('s2'),grid:{filters:[],__proto__x:1,extra:1}}]}));
  assert.ok(!valid('spreadsheet',{rows:[['a']],sheets:Array.from({length:20},(_,i)=>tab('s'+i))}),'twenty sheets in all');
  assert.ok(!valid('spreadsheet',{rows:[['a']],sheet:''}));
  assert.ok(valid('document',{text:'x'.repeat(1_000_000)}));
  assert.ok(!valid('document',{text:'x'.repeat(1_000_001)}));
});

test('a workbook imports as one spreadsheet and exports with its sheets and formulas', async()=>{
  const notes=[];
  const content=fitWorkbook([{name:'Budget',rows:[['Item','Cost'],['Vans','1200'],['Total','=SUM(B2:B2)']]},{name:'People',rows:[['Name'],['Grace']]}],notes);
  assert.equal(content.sheet,'Budget');assert.equal(content.sheets[0].name,'People');assert.ok(valid('spreadsheet',content));
  const book=await readWorkbook(new Uint8Array(await (await workbookFile(content,null)).arrayBuffer()));
  assert.deepEqual(book.sheets.map(sheet=>sheet.name),['Budget','People']);
  assert.equal(book.sheets[0].rows[2][1],'=SUM(B2:B2)');
  assert.deepEqual(calculate([[...Array(27).fill('2'),'=SUM(A1:AA1)']])[0][27],'54');
});

test('a large document is stored outside the database and reads back whole', async()=>{
  const {library,db}=libraryFixture();
  const doc=await expect(library('staff','','POST',{name:'Handbook',kind:'document'}));
  const text='Paragraph of the handbook. '.repeat(30000);
  await expect(library('staff',doc.id,'PATCH',{revision:0,content:{text}}));
  assert.ok(db.prepare('SELECT object_key FROM staff_library WHERE id=?').get(doc.id).object_key);
  assert.equal((await expect(library('otherStaff',doc.id+'?edit=1'))).content.text.length,text.length);
});

test('Document header, footer and page numbers travel beside text changes',async()=>{
  const {db,library}=libraryFixture();
  const {id}=await expect(library('staff','','POST',{kind:'document',name:'Handbook'}));
  let file=await expect(library('staff',id+'?edit=1'));
  const page={header:'ACS Handbook',footer:'Draft',numbers:false};
  let saved=await expect(library('staff',id,'PATCH',{revision:file.revision,op:['Hello'],page}));
  file=await expect(library('staff',id+'?edit=1'));
  assert.deepEqual(file.content,{text:'Hello',page});
  // A later text change keeps the settings; null removes them.
  saved=await expect(library('staff',id,'PATCH',{revision:saved.revision,op:[5,'!']}));
  assert.deepEqual((await expect(library('staff',id+'?edit=1'))).content.page,page);
  saved=await expect(library('staff',id,'PATCH',{revision:saved.revision,op:[],page:null}));
  assert.deepEqual((await expect(library('staff',id+'?edit=1'))).content,{text:'Hello!'});
  assert.equal((await library('staff',id,'PATCH',{revision:saved.revision,op:[],page:{header:'x'.repeat(201)}})).status,400);
  assert.equal((await library('staff',id,'PATCH',{revision:saved.revision,op:[],page:{color:'red'}})).status,400);
  assert.ok(db);
});

test('charts read categories from the first column and a series from each numeric column',async()=>{
  const {chartData,chartSvg}=await import('../public/features/library-chart.js');
  const data=chartData([['Item','2026','2027'],['Vans','$1,200','1500'],['Meals','800',''],['','','']]);
  assert.deepEqual(data,{labels:['Vans','Meals'],series:[{name:'2026',values:[1200,800]},{name:'2027',values:[1500,0]}]});
  assert.deepEqual(chartData([['3'],['4']]).series[0].values,[3,4]);
  assert.equal(chartData([['a','b']]),null);
  for(const type of ['bar','line','pie'])assert.match(chartSvg(data,type,'Budget <draft>'),/^<svg[\s\S]*Budget &lt;draft&gt;[\s\S]*<\/svg>$/);
});

test('saved charts name a type and a range on an existing sheet', ()=>{
  const base={rows:[['Item','Cost'],['Vans','1200']]};
  const chart={id:'c1',type:'bar',title:'Costs',sheet:0,r1:0,c1:0,r2:1,c2:1};
  assert.ok(valid('spreadsheet',{...base,charts:[chart]}));
  assert.ok(!valid('spreadsheet',{...base,charts:[{...chart,sheet:1}]}));
  assert.ok(!valid('spreadsheet',{...base,charts:[{...chart,type:'radar'}]}));
  assert.ok(!valid('spreadsheet',{...base,charts:[{...chart,r2:1000}]}));
  assert.ok(!valid('spreadsheet',{...base,charts:[chart,chart]}));
  assert.ok(!valid('spreadsheet',{...base,charts:Array.from({length:11},(_,i)=>({...chart,id:'c'+i}))}));
});

test('Word copies turn the Notes list into footnotes and keep the header, and read back the same way', async()=>{
  const {wordFile}=await import('../public/features/library-export.js');
  const {readWord,blocksToMarkdown}=await import('../public/office-import.js');
  const root={type:'doc',content:[
    {type:'paragraph',content:[{type:'text',text:'Budget approved'},{type:'text',text:'1',marks:[{type:'superscript'}]}]},
    {type:'heading',attrs:{level:2},content:[{type:'text',text:'Notes'}]},
    {type:'orderedList',content:[{type:'listItem',content:[{type:'paragraph',content:[{type:'text',text:'Voted in May.'}]}]}]}]};
  const blob=await wordFile(root,{header:'ACS Handbook',footer:'Draft'});
  const {blocks,page}=await readWord(new Uint8Array(await blob.arrayBuffer()));
  assert.equal(blocksToMarkdown(blocks),'Budget approved<sup>1</sup>\n\n## Notes\n\n1. Voted in May.\n');
  assert.deepEqual(page,{header:'ACS Handbook',footer:'Draft'});
});

test('saved charts go into Excel copies and come back on import', async()=>{
  const content={rows:[['Item','2026','2027'],['Vans','1200','1500'],['',''],['Meals','=B2*2','800']],sheets:[{id:'a',name:"Pat's tab",rows:[['3'],['4']]}],
    charts:[{id:'a1',type:'bar',title:'Costs',sheet:0,r1:0,c1:0,r2:3,c2:2},{id:'a2',type:'pie',title:'Share',sheet:0,r1:0,c1:0,r2:3,c2:1},{id:'a3',type:'line',title:'',sheet:1,r1:0,c1:0,r2:1,c2:0}]};
  const blob=await workbookFile(content);
  const notes=[],back=fitWorkbook((await readWorkbook(new Uint8Array(await blob.arrayBuffer()))).sheets,notes);
  assert.deepEqual(back.charts,[
    {id:'c1',type:'bar',title:'Costs',sheet:0,r1:0,c1:0,r2:3,c2:2},
    {id:'c2',type:'pie',title:'Share',sheet:0,r1:0,c1:0,r2:3,c2:1},
    {id:'c3',type:'line',title:'',sheet:1,r1:0,c1:0,r2:1,c2:0}]);
  assert.ok(valid('spreadsheet',back));
  assert.deepEqual(notes,[]);
});
