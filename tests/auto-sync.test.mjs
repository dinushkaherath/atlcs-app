import {test} from 'node:test';
import assert from 'node:assert/strict';
import {syncDecision} from '../public/preference-sync.js';
test('automatic sync preserves divergent edits and handles first-use and remote changes',()=>{
 const base={value:{note:'old'},revision:1};
 assert.equal(syncDecision({note:'local'},base.value,1,base),'push');
 assert.equal(syncDecision(base.value,{note:'remote'},2,base),'pull');
 assert.equal(syncDecision({note:'local'},{note:'remote'},2,base),'conflict');
 assert.equal(syncDecision({note:'local'},{note:'remote'},2,null),'conflict');
 assert.equal(syncDecision(null,{note:'remote'},2,null),'pull');
 assert.equal(syncDecision({note:'local'},null,0,null),'push');
 assert.equal(syncDecision({note:'same'},{note:'same'},3,base),'equal');
 assert.equal(syncDecision([],['old'],1,{value:['old'],revision:1}),'push');
});
