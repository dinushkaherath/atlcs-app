import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {buildReadingPlan} from '../public/features/reading-plans.js';
import {chapterWordCounts} from '../public/assets/rcv/word-counts.js';
import {countChapterWords} from '../scripts/bible-word-counts.mjs';

const books=JSON.parse(await readFile(new URL('../public/assets/rcv/books.json',import.meta.url),'utf8'));
const from=books.findIndex(([name])=>name==='John');
const to=books.findIndex(([name])=>name==='Acts');
const selection={mode:'sections',start:'2027-03-12',weekdays:[1,3,5],sections:[
  {fromBook:from,fromChapter:20,toBook:to,toChapter:4},
  {fromBook:to,fromChapter:4,toBook:to,toChapter:4}
]};

test('daily lines follow the chosen weekdays across weekends and daylight saving',()=>{
  const input={mode:'lines',start:'2027-03-12',weekdays:[1,5],lines:'John 1\n\nJohn 2–3; Acts 1\nJohn 4'};
  assert.deepEqual(buildReadingPlan(input,books),[
    ['2027-03-12','John 1'],['2027-03-15','John 2–3; Acts 1'],['2027-03-19','John 4']
  ]);
  assert.throws(()=>buildReadingPlan({...input,lines:'John 1\n\nActs 99'},books),/Line 3/);
  assert.throws(()=>buildReadingPlan({...input,weekdays:[]},books),/reading day/);
});

test('sections span books and overlapping ranges, at a fixed number of chapters per day',()=>{
  assert.deepEqual(buildReadingPlan({...selection,pace:'count',chaptersPerDay:3},books),[
    ['2027-03-12','John 20–21; Acts 1'],['2027-03-15','Acts 2–4']
  ]);
  assert.throws(()=>buildReadingPlan({...selection,chaptersPerDay:0},books),/whole number/);
});

test('end-date pacing uses Recovery Version word counts and skips inactive days',async()=>{
  const content=JSON.parse(await readFile(new URL('../public/assets/rcv/'+from+'.json',import.meta.url),'utf8'));
  assert.deepEqual(chapterWordCounts[from],content.map(countChapterWords));
  assert.deepEqual(chapterWordCounts.map(counts=>counts.length),books.map(([,count])=>count));
  assert.deepEqual(buildReadingPlan({...selection,pace:'date',end:'2027-03-19'},books),[
    ['2027-03-12','John 20'],['2027-03-15','John 21; Acts 1'],['2027-03-17','Acts 2'],['2027-03-19','Acts 3–4']
  ]);
  const sparse={...selection,pace:'date',end:'2027-03-19',sections:[{fromBook:to,fromChapter:1,toBook:to,toChapter:2}]};
  assert.deepEqual(buildReadingPlan(sparse,books),[['2027-03-12','Acts 1'],['2027-03-19','Acts 2']]);
  assert.throws(()=>buildReadingPlan({...sparse,start:'2027-03-13',end:'2027-03-14'},books),/no selected reading days/);
});

test('end-date pacing assigns fewer long chapters and more short chapters to balance words',()=>{
  const plan={mode:'sections',pace:'date',start:'2027-03-12',end:'2027-03-14',weekdays:[0,5,6],sections:[
    {fromBook:0,fromChapter:1,toBook:0,toChapter:6}
  ]};
  const catalog=[['Genesis',6]];
  assert.deepEqual(buildReadingPlan(plan,catalog,[[80,80,500,70,80,90]]),[
    ['2027-03-12','Genesis 1–2'],['2027-03-13','Genesis 3'],['2027-03-14','Genesis 4–6']
  ]);
});

test('legacy custom plans and dated completion timestamps survive migration and repeat startup',async t=>{
  const {get,put}=await import('../public/ui.js');
  const {contentRows}=await import('../public/account-content.js');
  const {migrateReadingStorage,readingPlans,readingProgress,selectedReadingPlan}=await import('../public/features/reading-storage.js');
  const values=new Map(),previous=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    get length(){return values.size;},key:index=>[...values.keys()][index],
    getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)
  }});
  t.after(()=>{
    if(previous)Object.defineProperty(globalThis,'localStorage',previous);
    else delete globalThis.localStorage;
  });
  const id='custom:11111111-1111-4111-8111-111111111111';
  const date='2026-12-05',stamp=date+'T16:17:18.000Z',plan={id,name:'Legacy plan',entries:[[date,'John 1']]};
  put('custom-reading-plans',[plan]);
  put('active-reading-plan',id);
  put('reading-plan-progress:'+id,{[date+':42:1']:stamp,'previous:2026-12-04':true});
  migrateReadingStorage();
  assert.deepEqual(readingPlans(),[plan]);
  assert.equal(selectedReadingPlan(),id);
  assert.equal(readingProgress(id)[date+':42:1'],stamp);
  const migrated=contentRows('reading-progress');
  assert.equal(migrated[id+'|2026-12-04'].value.previous,true);
  put('account-content:reading-progress',{...migrated,[id+'|'+date]:{
    ...migrated[id+'|'+date],value:{previous:stamp},revision:2,pending:false
  }});
  migrateReadingStorage();
  assert.equal(readingProgress(id)[date+':42:1'],undefined);
  assert.equal(readingProgress(id)['previous:'+date],stamp);
  assert.equal(get('reading-plan-progress:'+id)[date+':42:1'],stamp);
});
