import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {downloadTranslation,fetchJSON} from '../public/features/data.js';

test('alternate books retain offline copies until a verified replacement is saved',async t=>{
  const path='/assets/bible/kjv/0.json';
  const bytes=await readFile('public'+path);
  const entries=new Map([[path,Response.json(['old edition'])]]);
  const cache={
    match:async path=>entries.get(path)?.clone(),
    put:async (path,response)=>entries.set(path,response)
  };
  t.mock.method(globalThis,'fetch',async()=>Response.json(['unexpected edition']));
  Object.defineProperty(globalThis,'caches',{configurable:true,value:{open:async()=>cache}});
  t.after(()=>delete globalThis.caches);
  assert.deepEqual(await fetchJSON(path),['old edition']);
  await assert.rejects(downloadTranslation('kjv',()=>{}),/changed/);
  globalThis.fetch.mock.mockImplementation(async url=>{
    assert.match(url,/^\/assets\/bible\/kjv\/0\.json\?revision=[a-f0-9]{16}$/);
    return new Response(bytes);
  });
  assert.deepEqual(await fetchJSON(path),JSON.parse(bytes));
  globalThis.fetch.mock.mockImplementation(()=>assert.fail('current book fetched again'));
  assert.deepEqual(await fetchJSON(path),JSON.parse(bytes));
});
