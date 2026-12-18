import test from 'node:test';
import assert from 'node:assert/strict';
import {eventIsLive,eventToolRoute,eventManagerActions,rollCallRoute,statsRoute,statsSearchRoute} from '../public/features/event-manage.js';
import {itemRoute} from '../public/item-links.js';

const id='0d3c6a2e-1b2c-4d5e-8f90-a1b2c3d4e5f6';
const hour=3600000;

test('roll call is promoted from 30 minutes before an event until three hours after it ends',()=>{
  const starts=Date.UTC(2026,11,14,23);
  const event={id,title:'Club meeting',starts,ends:starts+2*hour};
  assert.equal(eventIsLive(event,starts-31*60000),false);
  assert.equal(eventIsLive(event,starts-30*60000),true);
  assert.equal(eventIsLive(event,starts+hour),true);
  assert.equal(eventIsLive(event,starts+5*hour),true);
  assert.equal(eventIsLive(event,starts+5*hour+1),false);
  // Without an end time, a two-hour event is assumed.
  assert.equal(eventIsLive({...event,ends:null},starts+5*hour),true);
  assert.equal(eventIsLive({...event,ends:null},starts+5*hour+1),false);
  assert.equal(eventIsLive({...event,archivedAt:1},starts),false);
  assert.equal(eventIsLive({...event,trashedAt:1},starts),false);
});

test('event tool routes parse roll call, statistics and title searches',()=>{
  assert.deepEqual(eventToolRoute(id+'/roll-call'),{tool:'roll-call',id});
  assert.deepEqual(eventToolRoute(id+'/stats'),{tool:'stats',id});
  assert.deepEqual(eventToolRoute('stats'),{tool:'stats',query:''});
  assert.deepEqual(eventToolRoute('stats/find/'+encodeURIComponent('Fall retreat / 2026')),{tool:'stats',query:'Fall retreat / 2026'});
  assert.equal(eventToolRoute(id),null);
  assert.equal(eventToolRoute('calendar'),null);
  assert.equal(eventToolRoute(id+'/roll-call/extra'),null);
  assert.equal(rollCallRoute(id),'#events/'+id+'/roll-call');
  assert.equal(statsRoute(id),'#events/'+id+'/stats');
  assert.equal(statsRoute(),'#events/stats');
  assert.equal(statsSearchRoute('A&B'),'#events/stats/find/A%26B');
});

test('manager actions keep one order and link to the shared routes',()=>{
  const html=eventManagerActions({id,title:'Club <meeting>',starts:0},{more:'<span data-more></span>'});
  const order=['/roll-call','data-manage-rsvps','/stats','data-more'].map(part=>html.indexOf(part));
  assert.ok(order.every((index,i)=>index>=0&&(i===0||index>order[i-1])),html);
  assert.ok(html.includes('Manager tools for Club &lt;meeting&gt;'));
  assert.ok(!html.includes('event-live-badge'));
  assert.ok(eventManagerActions({id,title:'Now',starts:Date.now()}).includes('event-live-badge'));
});

test('roll call and statistics links open in the app from chat',()=>{
  assert.equal(itemRoute('#events/'+id+'/roll-call'),'#events/'+id+'/roll-call');
  assert.equal(itemRoute('#events/'+id+'/stats'),'#events/'+id+'/stats');
  assert.equal(itemRoute('#events/stats'),'#events/stats');
  assert.equal(itemRoute('#events/'+id+'/delete'),null);
});
