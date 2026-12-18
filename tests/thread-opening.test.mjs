import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {centerChatMessage} from '../public/features/direct-messages.js';

test('centering unread message scrolls only the chat log, not the viewport',()=>{
  const log={clientHeight:400,scrollTop:100,getBoundingClientRect:()=>({top:120})};
  const node={offsetHeight:60,getBoundingClientRect:()=>({top:620}),focus(){assert.fail('Unexpected focus');},scrollIntoView(){assert.fail('Unexpected viewport scroll');}};
  centerChatMessage(log,node);
  assert.equal(log.scrollTop,430);
  log.scrollTop=100;
  centerChatMessage(log,node,{clientHeight:250,getBoundingClientRect:()=>({top:220})});
  assert.equal(log.scrollTop,405);
});

test('opening uses newest unread on initial live load only, and otherwise falls back to bottom',()=>{
  const source=readFileSync(new URL('../public/features/direct-messages.js',import.meta.url),'utf8');
  assert.match(source,/const unreadTarget=initial&&!hasExplicitAnchor&&navigator.onLine!==false&&mode==='live'&&Number.isSafeInteger\(reply.peer.newestUnread\)\?reply.peer.newestUnread:null/);
  assert.match(source,/if\(unreadTarget!==null&&!reply.messages.some/);
  assert.match(source,/else if\(unreadTarget!==null\)\{\s*if\(positionMessage\(unreadTarget\)\)readAnchor=unreadTarget;\s*else scrollBottom\(\);\s*\}else if\(reset\)scrollBottom\(\);\s*else if\(changed\|\|reply.updates.length\|\|visibleLog.clientHeight!==previousHeight\)restore\(\);/);
});

function receipts(overrides={}){
  const source=readFileSync(new URL('../public/features/direct-messages.js',import.meta.url),'utf8');
  const code=source.slice(source.indexOf('  async function markRead(){'),source.indexOf('  let followLatest=true;'));
  const requests=[],events=[];
  const context={
    openingAnchor:false,view:{hasAttribute:()=>false},thread:{isConnected:true},loaded:true,marking:false,
    document:{hidden:false},navigator:{onLine:true,serviceWorker:{getRegistration:()=>new Promise(()=>{})}},
    historyMode:false,backlog:false,nearBottom:()=>false,newestUnread:7,readAnchor:null,lastMarked:null,
    items:new Map(),visibleLog:{getBoundingClientRect:()=>({top:100,bottom:300})},
    path:'groups/example',post:body=>body,api:async(path,{through})=>requests.push([path,through]),
    window:{dispatchEvent:event=>events.push(event.type)},Event,...overrides
  };
  const markRead=runInNewContext(code+'\nmarkRead',context);
  const addRow=(id,top)=>context.items.set(id,{node:{getBoundingClientRect:()=>({top,bottom:top+35})}});
  return {markRead,requests,events,context,addRow};
}

test('opening a centered unread message refreshes badges as soon as its read receipt succeeds',async()=>{
  const {markRead,requests,events,addRow}=receipts();
  addRow(7,130);
  await markRead();
  assert.deepEqual(requests,[['groups/example/read',7]]);
  assert.deepEqual(events,['acs-messages-read']);
});

test('opening a message link marks its visible anchor and leaves newer messages outside the viewport unread',async()=>{
  const {markRead,requests,context,addRow}=receipts({openingAnchor:true,path:'direct-messages/example',newest:9,newestUnread:9,nearBottom:()=>true});
  await markRead();
  assert.deepEqual(requests,[]);

  context.openingAnchor=false;
  context.historyMode=true;
  context.readAnchor=7;
  addRow(7,130);
  addRow(9,350);
  await markRead();
  assert.deepEqual(requests,[['direct-messages/example/read',7]]);
  addRow(9,150);
  await markRead();
  assert.deepEqual(requests,[['direct-messages/example/read',7],['direct-messages/example/read',9]]);
});

test('a receipt that is still saving does not delay the next visible unread until the next poll',async()=>{
  const {markRead,requests,events,context,addRow}=receipts();
  let finishReceipt;
  context.api=async(path,{through})=>{
    requests.push([path,through]);
    if(through===7)await new Promise(resolve=>{finishReceipt=resolve;});
  };
  addRow(7,130);
  const first=markRead();
  context.newestUnread=8;
  addRow(8,180);
  await markRead();
  assert.deepEqual(requests,[['groups/example/read',7]]);
  finishReceipt();
  await first;
  assert.deepEqual(requests,[['groups/example/read',7],['groups/example/read',8]]);
  assert.deepEqual(events,['acs-messages-read','acs-messages-read']);
});
