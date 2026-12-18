import test from 'node:test';
import assert from 'node:assert/strict';
import {homePhotoPosition} from '../public/features/image-upload.js';

test('Home photo centers the selected horizontal line and clamps at image edges',()=>{
  assert.equal(homePhotoPosition(50,400,100,400,200),50);
  assert.equal(homePhotoPosition(25,400,100,400,200),0);
  assert.equal(homePhotoPosition(75,400,100,400,200),100);
  assert.equal(homePhotoPosition(40,400,100,400,200),30);
  assert.equal(homePhotoPosition(40,400,160,400,200),0);
  assert.equal(homePhotoPosition(40,100,200,400,200),50);
  assert.equal(homePhotoPosition(null,400,100,400,200),54);
});
