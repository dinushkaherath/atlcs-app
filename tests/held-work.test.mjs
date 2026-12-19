import test from 'node:test';
import assert from 'node:assert/strict';
import {holdWork,whileHolding,workRunning} from '../public/api.js';

test('held work defers updates, and only non-quiet work warns before leaving', async () => {
  assert.equal(workRunning(), false);
  const quiet = holdWork('Songbase download', {quiet: true});
  assert.equal(workRunning(), true);
  assert.equal(workRunning({leaving: true}), false);
  const loud = holdWork('Recording download');
  assert.equal(workRunning({leaving: true}), true);
  loud();
  loud();
  assert.equal(workRunning({leaving: true}), false);
  quiet();
  assert.equal(workRunning(), false);
  await assert.rejects(whileHolding('Bible translation download', async () => {
    assert.equal(workRunning({leaving: true}), true);
    throw new Error('network');
  }), /network/);
  assert.equal(workRunning(), false);
});
