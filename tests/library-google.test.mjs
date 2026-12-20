import assert from 'node:assert/strict';
import test from 'node:test';
import {googleImport,googleLink,pageTabs,parseFolder} from '../worker/library-google.js';

const doc='1TFYNzuZJTgNGzGmjraZ58ZVOh9_YoKeBnU-opWgXQL4',folder='15uNXeRBIhVvZJIhL4yTw4IsStMhUaaxl',file='108RHF3bQb6dgOByv_KMGzHuktJOwU_jL';
const me={email:'staff@example.com'};
const ask=(query,fetcher)=>googleImport(new Request('https://atlcs.app/api/staff/library?'+query),me,fetcher);
const entry=(id,href,name)=>`<div class="flip-entry" id="entry-${id}" tabindex="0" role="link"><div class="flip-entry-info"><a href="${href}" target="_blank"><div class="flip-entry-visual"></div><div class="flip-entry-title">${name}</div></a></div><div class="flip-entry-last-modified"><div>6/25/22</div></div></div>`;
const page=`<html><head><title>Retreat &amp; Camp</title></head><body><div class="flip-entries">
${entry('1oow464Z4Et95RAwtRZn6dLOFb_YYpLwL','https://drive.google.com/drive/folders/1oow464Z4Et95RAwtRZn6dLOFb_YYpLwL','Sub folder')}
${entry(doc,'https://docs.google.com/document/d/'+doc+'/edit?usp=drive_web','Schedule')}
${entry(file,'https://drive.google.com/file/d/'+file+'/view?usp=drive_web','Map &#39;24.pdf')}
</div></body></html>`;

test('Google links are read for each kind of item', ()=>{
  assert.deepEqual(googleLink('https://docs.google.com/document/d/'+doc+'/edit?usp=sharing'),{type:'document',id:doc,key:''});
  assert.equal(googleLink('https://docs.google.com/spreadsheets/u/1/d/'+doc+'/edit#gid=0').type,'spreadsheet');
  assert.equal(googleLink('https://docs.google.com/presentation/d/'+doc+'/edit').type,'presentation');
  assert.deepEqual(googleLink('https://drive.google.com/drive/u/0/folders/'+folder+'?resourcekey=0-abc'),{type:'folder',id:folder,key:'0-abc'});
  assert.equal(googleLink('https://drive.google.com/file/d/'+file+'/view').type,'file');
  assert.equal(googleLink('https://drive.google.com/open?id='+file).type,'file');
  assert.equal(googleLink('https://evil.example/file/d/'+file),null);
  assert.equal(googleLink('http://drive.google.com/file/d/'+file),null);
  assert.equal(googleLink('not a link'),null);
});

test('a shared folder lists its items from the embeddable view', ()=>{
  const listed=parseFolder(page);
  assert.equal(listed.name,'Retreat & Camp');
  assert.deepEqual(listed.items.map(item=>[item.type,item.name]),[['folder','Sub folder'],['document','Schedule'],['file',"Map '24.pdf"]]);
});

test('folders are described through Google only', async()=>{
  const seen=[];
  const response=await ask('google='+encodeURIComponent('https://drive.google.com/drive/folders/'+folder),async(url,init)=>{seen.push([url,init.redirect]);return new Response(page,{headers:{'content-type':'text/html'}});});
  const body=await response.json();
  assert.deepEqual(seen,[['https://drive.google.com/embeddedfolderview?id='+folder,'manual']]);
  assert.equal(body.type,'folder');
  assert.equal(body.items.length,3);
  assert.equal(body.items[1].link,'https://docs.google.com/document/d/'+doc+'/edit');
});

test('Google Docs are exported to Office files and named', async()=>{
  const seen=[];
  const responses=[
    ()=>new Response(null,{status:307,headers:{location:'https://doc-10-4s-docstext.googleusercontent.com/export/abc?format=docx'}}),
    ()=>new Response(new Uint8Array([80,75,3,4]),{headers:{'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document','content-disposition':"attachment; filename=\"Plan.docx\"; filename*=UTF-8''Plan%20%E2%80%93%20Fall.docx"}})
  ];
  const response=await ask('download=1&google='+encodeURIComponent('https://docs.google.com/document/d/'+doc+'/edit'),async url=>{seen.push(url);return responses.shift()();});
  assert.equal(seen[0],'https://docs.google.com/document/d/'+doc+'/export?format=docx');
  assert.equal(decodeURIComponent(response.headers.get('x-file-name')),'Plan – Fall.docx');
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()),new Uint8Array([80,75,3,4]));
});

test('files that are not shared publicly, or redirect away from Google, are refused', async()=>{
  const link='google='+encodeURIComponent('https://drive.google.com/file/d/'+file+'/view')+'&download=1';
  await assert.rejects(ask(link,async()=>new Response('no',{status:404})),/Anyone with the link/);
  await assert.rejects(ask(link,async()=>new Response(null,{status:302,headers:{location:'https://accounts.google.com/ServiceLogin'}})),/Anyone with the link/);
  await assert.rejects(ask(link,async()=>new Response('<html>',{headers:{'content-type':'text/html; charset=utf-8'}})),/Anyone with the link/);
  await assert.rejects(ask('google=https://example.com/x',async()=>{throw new Error('should not fetch');}),/Paste a link/);
  await assert.rejects(googleImport(new Request('https://atlcs.app/api/staff/library?google=x'),{},fetch),/Sign in/);
});

test('photos and videos over 25 MB come back as a link to Google Drive instead of their bytes', async()=>{
  const link='google='+encodeURIComponent('https://drive.google.com/file/d/'+file+'/view?resourcekey=0-k')+'&download=1';
  let cancelled=0;
  const reply=(type,length,name)=>async()=>new Response(new ReadableStream({pull(){},cancel(){cancelled++;}}),{headers:{'content-type':type,'content-length':String(length),'content-disposition':'attachment; filename="'+name+'"'}});
  let response=await ask(link,reply('video/quicktime',900_000_000,'Retreat.MOV'));
  assert.equal(response.headers.get('x-google-link'),'1');
  assert.deepEqual(await response.json(),{link:'https://drive.google.com/file/d/'+file+'/view?resourcekey=0-k',name:'Retreat.MOV',size:900_000_000,type:'video/quicktime'});
  response=await ask(link,reply('application/octet-stream',30_000_000,'Group photo.HEIC'));
  assert.equal((await response.json()).name,'Group photo.HEIC');
  assert.equal(cancelled,2);
  // Small photos, and large files that are not photos or videos, are still copied.
  response=await ask(link,async()=>new Response(new Uint8Array([1,2,3]),{headers:{'content-type':'image/jpeg','content-length':'3','content-disposition':'attachment; filename="a.jpg"'}}));
  assert.equal(response.headers.get('x-google-link'),null);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()),new Uint8Array([1,2,3]));
  response=await ask(link,reply('application/pdf',30_000_000,'Book.pdf'));
  assert.equal(response.headers.get('x-google-link'),null);
  response.body.cancel();
  // Any file too large to copy, such as a long recording, stays in Google Drive too.
  response=await ask(link,reply('audio/wav',300_000_000,'Talk.WAV'));
  assert.equal(response.headers.get('x-google-link'),'1');
  assert.equal((await response.json()).size,300_000_000);
  const slides='google='+encodeURIComponent('https://docs.google.com/presentation/d/'+doc+'/edit')+'&download=1';
  response=await ask(slides,reply('application/vnd.openxmlformats-officedocument.presentationml.presentation',30_000_000,'Deck.pptx'));
  assert.equal(response.headers.get('x-google-link'),null);
  response.body.cancel();
});

test('a Google Doc tab exports on its own, and tabs are listed only through a connected Drive', async()=>{
  const link=encodeURIComponent('https://docs.google.com/document/d/'+doc+'/edit');
  let asked;
  const fetcher=async url=>{asked=url;return new Response('PK',{headers:{'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document','content-disposition':'attachment; filename="Plan.docx"'}});};
  await ask('google='+link+'&download=1&tab=t.abc123',fetcher);
  assert.match(asked,/\/export\?format=docx.*&tab=t\.abc123$/);
  await assert.rejects(ask('google='+link+'&download=1&tab=bad%20id',fetcher),/tab could not be found/);
  // Tabs come from the document's public page; one that cannot be read leaves the document whole.
  const html='<script>DOCS_modelChunk = {"parts":[{"commands":[{"ty":"mkch","d":[[1,"Tab 1"]]},{"ty":"ac","d":["t.abc",[1,"Zion \\"Z\\""],[1]]},{"ty":"ac","d":["t.def",[1,"Nathan "],[2]]},{"ty":"is","ibi":1,"s":"text"}]}]}</script>';
  assert.deepEqual(pageTabs(html),[{id:'t.0',title:'Tab 1'},{id:'t.abc',title:'Zion "Z"'},{id:'t.def',title:'Nathan'}]);
  assert.deepEqual(pageTabs('{"ty":"mkch","d":[[1,"Tab 1"]]}'),[]);
  const listed=await (await ask('google='+link+'&tabs=1',async url=>{assert.match(url,/\/document\/d\/[^/]+\/edit$/);return new Response(html);})).json();
  assert.deepEqual(listed.tabs.map(tab=>tab.id),['t.0','t.abc','t.def']);
  const none=await (await ask('google='+link+'&tabs=1',async()=>new Response('',{status:404}))).json();
  assert.deepEqual(none,{tabs:[]});
});
