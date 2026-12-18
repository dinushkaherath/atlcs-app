import {test} from 'node:test';
import assert from 'node:assert/strict';
import {defaultQuietHours,inMorningRevival,inQuietHours,morningRevivalKey,morningRevivalWindow} from '../public/quiet-hours.js';

test('default Morning Revival uses the last hour of quiet hours, including across midnight',()=>{
  const schedule={...defaultQuietHours,start_min:1320,end_min:30,zone:'UTC'};
  assert.equal(schedule.revival_lock_min,1);
  assert.deepEqual(morningRevivalWindow(schedule),{start:1410,end:30});
  assert.equal(inMorningRevival(schedule,Date.UTC(2026,11,3,23,29)),false);
  assert.equal(inMorningRevival(schedule,Date.UTC(2026,11,3,23,30)),true);
  assert.equal(inMorningRevival(schedule,Date.UTC(2026,11,4,0,30)),false);
  assert.equal(morningRevivalKey(schedule,Date.UTC(2026,11,3,23,45)),morningRevivalKey(schedule,Date.UTC(2026,11,4,0,15)));
  assert.deepEqual(morningRevivalWindow({...schedule,start_min:10,end_min:30}),{start:10,end:30});
  assert.equal(morningRevivalWindow(defaultQuietHours),null);
});

test('a custom Morning Revival window silences notifications independently of quiet hours',()=>{
  const schedule={...defaultQuietHours,revival_mode:'custom',revival_start_min:390,revival_end_min:420,revival_lock_min:0};
  const morning=Date.UTC(2026,11,4,11,30);
  assert.equal(inQuietHours(schedule,morning),true);
  assert.equal(inQuietHours(schedule,morning-1000),false);
  assert.equal(inQuietHours(schedule,morning+1800000),false);
  assert.equal(inQuietHours({...schedule,revival_mode:'off'},morning),false);
});
