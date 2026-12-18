import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeSeries,seriesInsights,filterEventStats,eventBreakdown} from '../public/features/event-series-stats.js';

test('series insights exclude unrecorded occurrences and distinguish return visits from walk-ins',()=>{
  const occurrences=[{id:'a'},{id:'b',archivedAt:1},{id:'c'}];
  const attendees=[
    {eventId:'a',id:'1',status:'present',rsvp:'going'},
    {eventId:'a',id:'2',status:'absent',rsvp:'going'},
    {eventId:'a',id:'3',status:'unmarked',rsvp:'going'},
    {eventId:'b',id:'1',status:'present',rsvp:'going'},
    {eventId:'b',id:'4',status:'present',walkIn:true},
    {eventId:'c',id:'5',status:'unmarked',rsvp:'going'}
  ];
  const stats=seriesInsights(summarizeSeries(occurrences,attendees),attendees);
  assert.deepEqual(stats.recorded.map(r=>r.id),['a','b']);
  assert.deepEqual({...stats,recorded:undefined},{recorded:undefined,total:3,peak:2,registered:2,walkIns:1,going:4,goingPresent:2,absent:1,unmarked:1,unique:1,repeat:1});
});
test('series insights support empty attendance',()=>{
  const stats=seriesInsights(summarizeSeries([{id:'a'}],[]),[]);
  assert.equal(stats.recorded.length,0);
  assert.equal(stats.total,0);
  assert.equal(stats.unique,0);
});

test('all events filters scope counts and distinct attendees, including archived and one-time events',()=>{
  const data={occurrences:[
    {id:'a',title:'Retreat',category:'Fellowship',audience:'Students',starts:new Date(2026,0,1,12).getTime(),published:1},
    {id:'b',title:'Bible study',category:'Bible',audience:'Students',starts:new Date(2026,0,2,12).getTime(),published:1,series_id:'s',archivedAt:1},
    {id:'c',title:'Bible study',category:'Bible',starts:new Date(2026,0,3,12).getTime(),published:0,series_id:'s'}],
    attendees:[{eventId:'a',id:'1',status:'present',rsvp:'going'},{eventId:'b',id:'1',status:'present',rsvp:'going'},{eventId:'c',id:'2',status:'unmarked',rsvp:'going'}]};
  const filtered=filterEventStats(data,{from:'2026-01-02',until:'2026-01-03',category:'Bible',kind:'series'});
  assert.deepEqual(filtered.occurrences.map(e=>e.id),['b','c']);
  assert.equal(filtered.attendees.length,2);
  const [group]=eventBreakdown(summarizeSeries(filtered.occurrences,filtered.attendees),r=>r.category);
  assert.deepEqual(group,{label:'Bible',events:2,recorded:1,total:1,going:2,notGoing:0,goingPresent:1,recordedGoing:1});
  assert.deepEqual(filterEventStats(data,{status:'Archived'}).occurrences.map(e=>e.id),['b']);
  assert.deepEqual(filterEventStats(data,{query:'retreat',kind:'single'}).occurrences.map(e=>e.id),['a']);
});
