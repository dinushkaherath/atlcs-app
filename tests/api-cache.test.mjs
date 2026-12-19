import test from 'node:test';
import assert from 'node:assert/strict';
import {apiCacheControl,notModified,serveMediaFile} from '../worker/media-files.js';

const get=new Request('https://acs.example/api/home-photos/1');
const reply=(headers,status=200)=>new Response(null,{status,headers});

test('API responses stay unstored except private image caching chosen by a route',()=>{
  assert.equal(apiCacheControl(get,reply({})),'private, no-store');
  assert.equal(apiCacheControl(get,reply({'Cache-Control':'no-store'})),'no-store');
  assert.equal(apiCacheControl(get,reply({'Cache-Control':'no-store'}),true),'private, no-store');
  // Public images become private: a shared cache never keeps anything from the API.
  assert.equal(apiCacheControl(get,reply({'Cache-Control':'public, max-age=300'})),'private, max-age=300');
  assert.equal(apiCacheControl(get,reply({'Cache-Control':'private, max-age=86400'}),true),'private, max-age=86400');
  // Not for writes, errors or a response that refreshes the session cookie.
  assert.equal(apiCacheControl(new Request(get,{method:'POST'}),reply({'Cache-Control':'private, max-age=60'})),'private, no-store');
  assert.equal(apiCacheControl(get,reply({'Cache-Control':'private, max-age=60'},404)),'private, no-store');
  assert.equal(apiCacheControl(get,reply({'Cache-Control':'private, max-age=60','Set-Cookie':'a=b'})),'private, no-store');
  assert.equal(apiCacheControl(get,reply({'Cache-Control':'private, no-cache'})),'private, no-store');
});

test('media files answer an unchanged ETag with 304 and no bytes, but never a range',async()=>{
  const data=()=>({mime:'image/jpeg',size:4,etag:'"abc"',body:new Response('abcd').body});
  const unchanged=await serveMediaFile(new Request(get,{headers:{'If-None-Match':'W/"abc", "zzz"'}}),null,'x',data(),'Missing');
  assert.equal(unchanged.status,304);
  assert.equal(unchanged.headers.get('ETag'),'"abc"');
  assert.equal(await unchanged.text(),'');
  assert.equal((await serveMediaFile(new Request(get,{headers:{'If-None-Match':'"old"'}}),null,'x',data(),'Missing')).status,200);
  assert.equal((await serveMediaFile(new Request(get,{headers:{'If-None-Match':'"abc"',Range:'bytes=0-1'}}),null,'x',data(),'Missing')).status,206);
});

test('a cacheable API answer with an ETag the browser has comes back as 304',()=>{
  const reply=()=>new Response('bytes',{headers:{'ETag':'"v1"','Cache-Control':'private, max-age=300'}});
  assert.equal(notModified(new Request(get,{headers:{'If-None-Match':'"v1"'}}),reply()).status,304);
  assert.equal(notModified(new Request(get,{headers:{'If-None-Match':'"v0"'}}),reply()).status,200);
  assert.equal(notModified(new Request(get,{method:'POST',headers:{'If-None-Match':'"v1"'}}),reply()).status,200);
});
