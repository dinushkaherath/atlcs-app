import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import {ebookVolumes,ebookBooklets} from '../public/ebooks.js';

const request=id=>worker.fetch(new Request('https://hub.test/api/ebooks/'+id),{},{});

test('publisher ebook routes no longer proxy or redistribute copyrighted PDFs',async t=>{
  const upstream=t.mock.method(globalThis,'fetch',async ()=>{throw new Error('Unexpected upstream fetch');});
  for(const book of [...ebookVolumes,...ebookBooklets].filter(book=>book.publisher)){
    const response=await request(book.id);
    assert.equal(response.status,410);
    assert.match((await response.json()).error,/directly from the publisher/);
    assert.equal(book.pdf,undefined);
    assert.match(book.publisher,/^https:\/\/(?:biblesforamerica\.org\/books|www\.lsm\.org\/booklets\/#)/);
  }
  assert.equal((await request('himself')).status,404);
  assert.equal((await request('unknown')).status,404);
  assert.equal(upstream.mock.callCount(),0);
  assert.equal(ebookBooklets.find(book=>book.id==='himself').pdf,'/assets/ebooks/himself.pdf');
});
