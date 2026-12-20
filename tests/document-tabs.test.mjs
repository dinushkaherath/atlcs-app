import test from 'node:test';
import assert from 'node:assert/strict';
import {readTabs,writeTabs,splitTabs,tabText,setTabText,tabLine,tabsAsWords,tabName} from '../public/document-tabs.js';

test('a document without markers is one unnamed tab', ()=>{
  const text='# Plan\n\nHello';
  assert.deepEqual(splitTabs(text),[{id:'',title:null,text}]);
  assert.equal(writeTabs(splitTabs(text)),text);
  assert.equal(tabName(splitTabs(text)[0],0),'Tab 1');
  assert.deepEqual(splitTabs(''),[{id:'',title:null,text:''}]);
});

test('tabs read and write back unchanged, including empty tabs and named first tabs', ()=>{
  const samples=[
    'Intro\n\n'+tabLine('a1','Schedule')+'\n\nDay one\n\n- Vans',
    tabLine('first','Overview')+'\n\nHello\n\n'+tabLine('b2','Empty')+'\n\n'+tabLine('c3','Last')+'\n\nEnd',
    'Intro\n\n'+tabLine('a1','Trailing empty'),
    tabLine('x','Only'),
  ];
  for(const text of samples)assert.equal(writeTabs(splitTabs(text)),text,text);
  const tabs=splitTabs(samples[1]);
  assert.deepEqual(tabs.map(t=>[t.id,t.title,t.text]),[['first','Overview','Hello'],['b2','Empty',''],['c3','Last','End']]);
});

test('titles keep quotes and angle brackets, and a marker inside a paragraph is not a tab', ()=>{
  const text='A\n\n'+tabLine('q','Say "hi" <now> & later');
  assert.equal(splitTabs(text)[1].title,'Say "hi" <now> & later');
  assert.equal(readTabs('text <!-- acs-tab id="z" title="x" --> more').length,1);
  assert.equal(tabsAsWords(text),'A\n\nSay "hi" <now> & later');
});

test('one tab is replaced without touching the others', ()=>{
  const text='Intro\n\n'+tabLine('a1','Schedule')+'\n\nDay one\n\n'+tabLine('b2','Notes')+'\n\nN';
  assert.equal(tabText(text,'a1'),'Day one');
  assert.equal(tabText(text,''),'Intro');
  assert.equal(tabText(text,'gone'),'Intro');
  const next=setTabText(text,'a1','Day one\n\nDay two');
  assert.equal(next,'Intro\n\n'+tabLine('a1','Schedule')+'\n\nDay one\n\nDay two\n\n'+tabLine('b2','Notes')+'\n\nN');
  assert.equal(setTabText(next,'b2',''),'Intro\n\n'+tabLine('a1','Schedule')+'\n\nDay one\n\nDay two\n\n'+tabLine('b2','Notes'));
  assert.equal(setTabText(text,'','New intro').startsWith('New intro\n\n<!--'),true);
});
