import {test} from 'node:test';
import assert from 'node:assert/strict';
import {directionalItemIndex,itemDirection} from '../public/features/navigation.js';
const rect=(left,top,width=100,height=60)=>({left,top,right:left+width,bottom:top+height});

test('arrows move directionally and h/l jump to first/last',()=>{
  for(const [arrow,direction] of [['ArrowLeft','left'],['ArrowDown','down'],['ArrowUp','up'],['ArrowRight','right']]){
    assert.equal(itemDirection(arrow),direction);
  }
  for(const [key,direction] of [['h','first'],['j','down'],['k','up'],['l','last']]){
    assert.equal(itemDirection(key),direction);
  }
  assert.equal(itemDirection('Enter'),undefined);
});

test('directional focus stays in aligned rows and columns within a grid',()=>{
  const rects=[rect(0,0),rect(120,0),rect(0,80),rect(120,80),rect(0,160),rect(120,160)];
  assert.equal(directionalItemIndex(rects,0,'right'),1);
  assert.equal(directionalItemIndex(rects,1,'down'),3);
  assert.equal(directionalItemIndex(rects,3,'left'),2);
  assert.equal(directionalItemIndex(rects,2,'up'),0);
  assert.equal(directionalItemIndex(rects,4,'right'),5);
  assert.equal(directionalItemIndex(rects,3,'first'),0);
  assert.equal(directionalItemIndex(rects,1,'last'),5);
});

test('single-column lists support both key axes and stop at the ends',()=>{
  const rects=[rect(0,0,120),rect(0,80,110),rect(0,160,100)];
  assert.equal(directionalItemIndex(rects,0,'down'),1);
  assert.equal(directionalItemIndex(rects,1,'right'),2);
  assert.equal(directionalItemIndex(rects,2,'left'),1);
  assert.equal(directionalItemIndex(rects,0,'up'),0);
  assert.equal(directionalItemIndex(rects,2,'down'),2);
});
