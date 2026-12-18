import {test} from 'node:test';
import assert from 'node:assert/strict';
import {phraseRanges} from '../public/features/search-phrase.js';

test('song search phrase offsets retain authored punctuation, spacing, case and accents',()=>{
  const text="Amazing grace,\n how sweet! C’est la vie. Cafe\u0301; café.";
  const matches=query=>phraseRanges(text,query).map(([start,end])=>text.slice(start,end));
  assert.deepEqual(matches('AMAZING grace how sweet'),['Amazing grace,\n how sweet']);
  assert.deepEqual(matches("cest la vie"),['C’est la vie']);
  assert.deepEqual(matches('CAFÉ'),['Cafe\u0301','café']);
  assert.deepEqual(matches('grace sweet'),[]);
  assert.deepEqual(matches('!!!'),[]);
});
