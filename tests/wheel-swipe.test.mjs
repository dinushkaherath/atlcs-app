import test from 'node:test';
import assert from 'node:assert/strict';
import {wheelSwipes} from '../public/wheel-swipe.js';

// Feeds wheel deltas 16 ms apart on a fake clock and counts the swipes.
function play(deltas,options){
  let now=1000;
  const real=performance.now;
  performance.now=()=>now;
  try{
    const step=wheelSwipes(options);
    let swipes=[];
    for(const delta of deltas){
      if(delta===null){now+=400;continue;}
      const direction=step(delta);
      if(direction)swipes.push(direction);
      now+=16;
    }
    return swipes;
  }finally{performance.now=real;}
}
// A push that ramps up, then a long momentum tail with small wobbles.
const push=(peak=40)=>[...[.3,.6,1].map(f=>peak*f),...Array.from({length:60},(_,i)=>Math.max(1,peak*Math.exp(-i/15))+(i%3===0?.6:0))];

test('one swipe with a long momentum tail moves once', () => {
  assert.deepEqual(play(push()),[1]);
});
test('a second push during the previous tail moves again at once', () => {
  const first=push().slice(0,20);
  assert.deepEqual(play([...first,...push()]),[1,1]);
  assert.deepEqual(play([...first,...push().map(d=>-d)]),[1,-1]);
});
test('swipes separated by a pause each move once', () => {
  assert.deepEqual(play([...push(),null,...push()]),[1,1]);
});
test('a light swipe below the distance does nothing', () => {
  assert.deepEqual(play([5,5,5,4,3,2,1]),[]);
});
