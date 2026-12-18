import assert from 'node:assert/strict';
import test from 'node:test';
import {remotePicture} from '../worker/staff-library.js';

const png=new Uint8Array([137,80,78,71,13,10,26,10,1,2,3]);
const picture=(headers={})=>new Response(png,{headers:{'content-type':'image/png',...headers}});
function recorder(responses){
  const seen=[];
  const fetcher=async(url,init)=>{seen.push([url,init.redirect]);return responses.shift()();};
  return {seen,fetcher};
}
const google='https://lh7-rt.googleusercontent.com/docsz/AD_4nX?key=abc';

test('pictures pasted from Google Docs are fetched and named', async()=>{
  const {seen,fetcher}=recorder([()=>picture()]);
  const file=await remotePicture(google,fetcher);
  assert.deepEqual(seen,[[google,'manual']]);
  assert.equal(file.type,'image/png');
  assert.match(file.name,/^Pasted picture [0-9a-f]{8}\.png$/);
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()),png);
});

test('redirects are followed only to Google image hosts', async()=>{
  const moved=location=>()=>new Response(null,{status:302,headers:{location}});
  const {seen,fetcher}=recorder([moved('/other/path'),moved('https://lh3.googleusercontent.com/x'),()=>picture({'content-type':'image/jpeg; charset=binary'})]);
  const file=await remotePicture(google,fetcher);
  assert.equal(seen.length,3);
  assert.equal(seen[1][0],'https://lh7-rt.googleusercontent.com/other/path');
  assert.match(file.name,/\.jpg$/);
  const away=recorder([moved('https://evil.example/x.png')]);
  await assert.rejects(remotePicture(google,away.fetcher),/Only pictures copied from Google Docs/);
  const loop=recorder(Array.from({length:4},()=>moved('/again')));
  await assert.rejects(remotePicture(google,loop.fetcher),/could not be downloaded/);
});

test('other addresses are refused before any request', async()=>{
  const {seen,fetcher}=recorder([]);
  for(const url of ['http://lh7-rt.googleusercontent.com/x','https://googleusercontent.com.evil.example/x','https://evil.example/googleusercontent.com/x',
    'https://user@lh7-rt.googleusercontent.com/x','https://lh7-rt.googleusercontent.com:8443/x','https://127.0.0.1/x','not a url','data:image/png;base64,AA=='])
    await assert.rejects(remotePicture(url,fetcher),/Google Docs/,url);
  assert.equal(seen.length,0);
});

test('only real pictures within the size limit are kept', async()=>{
  for(const response of [()=>new Response('<html>',{headers:{'content-type':'text/html'}}),()=>new Response(png,{status:403,headers:{'content-type':'image/png'}}),
    ()=>new Response(png,{headers:{'content-type':'image/svg+xml'}}),()=>new Response(new Uint8Array(),{headers:{'content-type':'image/png'}})])
    await assert.rejects(remotePicture(google,recorder([response]).fetcher),/could not be downloaded/);
  await assert.rejects(remotePicture(google,recorder([()=>picture({'content-length':'26000000'})]).fetcher),/at most 25 MB/);
  const big=new ReadableStream({pull(controller){controller.enqueue(new Uint8Array(5_000_000));}});
  await assert.rejects(remotePicture(google,recorder([()=>new Response(big,{headers:{'content-type':'image/gif'}})]).fetcher),/at most 25 MB/);
  await assert.rejects(remotePicture(google,async()=>{throw new TypeError('network');}),/could not be downloaded/);
});
