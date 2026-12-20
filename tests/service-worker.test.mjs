import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
const source=await readFile('public/sw.js','utf8');
function setup(response,write=async()=>{},match=async()=>undefined){
 const listeners={},writes=[],lifetimes=[],requests=[];
 const cache={put:async(...args)=>{writes.push(args);await write();},match};
 const self={location:{href:'https://example.test/sw.js?v=test',origin:'https://example.test'},addEventListener:(name,fn)=>listeners[name]=fn};
 vm.runInNewContext(source,{self,URL,Headers,Response,caches:{open:async()=>cache},fetch:async req=>{requests.push(req.url);return response;}});
 return {writes,lifetimes,requests,request(path,init,mode){
  let result;
  const request=new Request('https://example.test'+path,init);
  if(mode)Object.defineProperty(request,'mode',{value:mode});
  listeners.fetch({request,respondWith:p=>result=p,waitUntil:p=>lifetimes.push(p)});
  return result;
 }};
}
test('service worker excludes private APIs and range requests, respects no-store and survives cache quota errors',async()=>{let t=setup(new Response('private',{headers:{'Cache-Control':'private, no-store'}}));assert.equal(t.request('/api/profile'),undefined);assert.equal(t.request('/assets/example.jpg',{headers:{range:'bytes=0-1'}}),undefined);assert.equal(await (await t.request('/assets/example.jpg')).text(),'private');assert.equal(t.writes.length,0);t=setup(new Response('online'),()=>{throw Error('quota');});assert.equal(await (await t.request('/assets/example.jpg')).text(),'online');assert.equal(t.writes.length,1);});
test('static responses reach the page while the offline cache write is pending',{timeout:1000},async()=>{
 const write=Promise.withResolvers();
 const t=setup(new Response('online'),()=>write.promise);
 const response=t.request('/assets/example.jpg');
 assert.equal(t.lifetimes.length,1);
 assert.equal(await (await response).text(),'online');
 assert.equal(t.writes.length,1);
 write.resolve();
 await t.lifetimes[0];
});
test('story playback module is included in offline shell',()=>{assert.match(source,/['"]\/story-playback\.js['"]/);});
test('installed shell loads from its versioned cache and the update manifest goes to the network',async()=>{
 const matches=[];
 const t=setup(new Response('online'),undefined,async req=>{
  matches.push(req.url);
  return new Response('cached shell');
 });
 const shell=await t.request('/app.js');
 assert.equal(await shell.text(),'cached shell');
 assert.equal(shell.headers.get('Cache-Control'),'no-store');
 assert.equal(t.request('/version.json'),undefined);
 assert.deepEqual(t.requests,[]);
 assert.deepEqual(matches,['https://example.test/app.js']);
});
test('browser and home-screen launch URLs use the same cached document',async()=>{
 const t=setup(new Response('online'),undefined,async key=>{
  if(key==='https://example.test/')return new Response('cached document');
 });
 for(const path of ['/','/?source=homescreen','/index.html?source=homescreen']){
  assert.equal(await (await t.request(path,undefined,'navigate')).text(),'cached document');
 }
 assert.deepEqual(t.requests,[]);
});
test('the repaired entry loads from the active shell even with a fresh module URL',async()=>{
 const t=setup(new Response('online'),undefined,async key=>{
  if(key==='https://example.test/app.js')return new Response('repaired module');
 });
 assert.equal(await (await t.request('/app.js?acs-recovered=1')).text(),'repaired module');
 assert.deepEqual(t.requests,[]);
});
test('a missing shell file fetched from the network does not mix releases in the cache',async()=>{
 const t=setup(new Response('live module'));
 assert.equal(await (await t.request('/app.js')).text(),'live module');
 assert.equal(t.writes.length,0);
});
test('online app survives Cache Storage open failure',async()=>{
 const handlers={};const self={location:{href:'https://example.test/sw.js?v=test',origin:'https://example.test'},addEventListener:(name,fn)=>handlers[name]=fn};
 vm.runInNewContext(source,{self,URL,caches:{open:async()=>{throw Error('storage disabled');}},fetch:async()=>new Response('online')});
 let result;handlers.fetch({request:new Request('https://example.test/app.js'),respondWith:p=>result=p,waitUntil:()=>{}});
 assert.equal(await (await result).text(),'online');
});
test('failed Bible cache migration preserves original and allows activation and offline reading',async()=>{
 const handlers={},deleted=[];let claimed=false;const req=new Request('https://example.test/assets/rcv/test.json');
 const old={keys:async()=>[req],match:async()=>new Response('verse')};
 const self={location:{href:'https://example.test/sw.js?v=test',origin:'https://example.test'},addEventListener:(name,fn)=>handlers[name]=fn,clients:{claim:async()=>{claimed=true;},get:async()=>({postMessage:(_,ports)=>ports[0].postMessage(true)})}};
 const caches={keys:async()=>['atlcs-static-v2'],delete:async key=>deleted.push(key),open:async name=>name==='atlcs-static-v2'?old:{put:async()=>{throw Error('quota');},match:async()=>undefined}};
 vm.runInNewContext(source,{self,URL,caches,Response,MessageChannel,setTimeout,clearTimeout,fetch:async()=>{throw Error('offline');}});
 let activation;handlers.activate({waitUntil:p=>activation=p});await activation;assert.equal(claimed,true);assert.deepEqual(deleted,[]);
 let result;handlers.fetch({clientId:"signed-in-tab",request:req,respondWith:p=>result=p,waitUntil:()=>{}});assert.equal(await (await result).text(),'verse');
});
test('Bible and Songbase feature modules are in the offline app shell',()=>{for(const path of ['bible','songs','data'])assert.ok(source.includes("'/features/"+path+".js'"));});
test('install automatically precaches all 66 Bible books and the Songbase index',async()=>{
 const handlers={};let paths=[],skipped=false;
 const self={location:{href:'https://example.test/sw.js?v=test',origin:'https://example.test'},addEventListener:(name,fn)=>handlers[name]=fn,skipWaiting:async()=>{skipped=true;}};
 vm.runInNewContext(source,{self,URL,Request,fetch:async()=>Response.json({version:'test',signedIn:true}),caches:{open:async()=>({match:async()=>null,addAll:async items=>{
  assert.ok(items.every(item=>item.cache==='reload'&&item.redirect==='error'));
  paths.push(...items.map(item=>new URL(item.url).pathname));
 }})}});
 let install;handlers.install({waitUntil:p=>install=p});await install;
 assert.equal(skipped,true);assert.ok(paths.includes('/assets/rcv/books.json'));assert.ok(paths.includes('/assets/song-index.json'));
 assert.ok(paths.includes('/'));assert.ok(!paths.includes('/index.html'));
 for(let i=0;i<66;i++)assert.ok(paths.includes('/assets/rcv/'+i+'.json'));
});
test('a release change during shell download prevents activation',async()=>{
 const handlers={};let version='test',skipped=false;
 const self={location:{href:'https://example.test/sw.js?v=test',origin:'https://example.test'},addEventListener:(name,fn)=>handlers[name]=fn,skipWaiting:async()=>{skipped=true;}};
 vm.runInNewContext(source,{self,URL,Request,fetch:async()=>Response.json({version}),caches:{open:async()=>({addAll:async()=>{version='newer';}})}});
 let install;handlers.install({waitUntil:p=>install=p});await assert.rejects(install,/no longer available/);
 assert.equal(skipped,false);
});
test('checking an obsolete worker URL cannot overwrite its installed shell',async()=>{
 const handlers={};let opened=false,skipped=false;
 const self={location:{href:'https://example.test/sw.js?v=older',origin:'https://example.test'},addEventListener:(name,fn)=>handlers[name]=fn,skipWaiting:async()=>{skipped=true;}};
 vm.runInNewContext(source,{self,URL,fetch:async()=>Response.json({version:'newer'}),caches:{open:async()=>{opened=true;}}});
 let install;handlers.install({waitUntil:p=>install=p});await assert.rejects(install,/no longer available/);
 assert.equal(opened,false);assert.equal(skipped,false);
});

test('editor files are saved once, verified against their address, and served without the network',async()=>{
 const stored=new Map(),requests=[],handlers={},work=[];
 const cache={match:async key=>stored.get(key)?.clone(),put:async(key,res)=>stored.set(key,res),
  keys:async()=>[...stored.keys()].map(url=>({url})),delete:async req=>stored.delete(req.url)};
 const self={location:{href:'https://example.test/sw.js?v=test',origin:'https://example.test'},addEventListener:(name,fn)=>handlers[name]=fn};
 let body='engine one';
 vm.runInNewContext(source,{self,URL,Headers,Response,crypto,Uint8Array,caches:{open:async()=>cache},fetch:async req=>{requests.push(req.url);return new Response(body);}});
 const digest=text=>createHash('sha256').update(text).digest('hex').slice(0,12);
 const url=text=>'https://example.test/vendor/editors/sheet.js?v='+digest(text);
 const open=address=>{let result;handlers.fetch({request:new Request(address),respondWith:p=>result=p,waitUntil:p=>work.push(p)});return result.then(res=>res.text());};
 // Two readers share one download.
 assert.deepEqual(await Promise.all([open(url(body)),open(url(body))]),[body,body]);
 await Promise.all(work);
 assert.equal(await open(url(body)),body);
 assert.equal(requests.length,1);
 // Bytes from another release are used but never kept under the new address.
 assert.equal(await open(url('engine two')),body);
 await Promise.all(work);
 assert.deepEqual([...stored.keys()],[url('engine one')]);
 body='engine two';
 assert.equal(await open(url(body)),body);
 await Promise.all(work);
 assert.deepEqual([...stored.keys()],[url('engine two')]);
});

test('an update copies unchanged shell files from the previous release and leaves Team files to staff',async()=>{
 const handlers={},stores=new Map(),downloaded=[];
 const store=name=>{if(!stores.has(name))stores.set(name,new Map());const files=stores.get(name);return {
  match:async key=>files.get(typeof key==='string'?key:key.url)?.clone(),put:async(key,res)=>{files.set(typeof key==='string'?key:key.url,res);},
  addAll:async items=>{for(const item of items){downloaded.push(new URL(item.url).pathname);files.set(item.url,new Response('new '+item.url));}}};};
 const at=path=>'https://example.test'+path;
 const old=store('atlcs-static-old');
 await old.put(at('/shell-hashes.json'),Response.json({'/':'same','/app.js':'same','/ui.js':'old','/features/staff.js':'same'}));
 for(const path of ['/','/app.js','/ui.js','/features/staff.js'])await old.put(at(path),new Response('old '+path));
 const hashes={'/':'same','/app.js':'same','/ui.js':'new','/features/staff.js':'same'};
 const self={location:{href:'https://example.test/sw.js?v=next',origin:'https://example.test'},addEventListener:(name,fn)=>handlers[name]=fn,skipWaiting:async()=>{}};
 vm.runInNewContext(source,{self,URL,Request,Response,caches:{open:async name=>store(name),keys:async()=>[...stores.keys()]},
  fetch:async url=>String(url.url??url).includes('shell-hashes')?Response.json(hashes):Response.json({version:'next',signedIn:false})});
 let install;handlers.install({waitUntil:p=>install=p});await install;
 const next=store('atlcs-static-next');
 assert.equal(await (await next.match(at('/app.js'))).text(),'old /app.js');
 assert.equal(await (await next.match(at('/features/staff.js'))).text(),'old /features/staff.js');
 assert.ok(!downloaded.includes('/app.js')&&!downloaded.includes('/'));
 assert.ok(downloaded.includes('/ui.js'));
 // Team files are never downloaded at install.
 assert.ok(!downloaded.some(path=>/staff|library-/.test(path)));
 assert.deepEqual(await (await next.match(at('/shell-hashes.json'))).json(),hashes);
});

test('PDF/ebook files are deferred at install and kept after first open',async()=>{
 const handlers={},downloaded=[];
 const self={location:{href:'https://example.test/sw.js?v=test',origin:'https://example.test'},addEventListener:(name,fn)=>handlers[name]=fn,skipWaiting:async()=>{}};
 vm.runInNewContext(source,{self,URL,Request,fetch:async()=>Response.json({version:'test',signedIn:true}),caches:{open:async()=>({match:async()=>null,addAll:async items=>{downloaded.push(...items.map(item=>new URL(item.url).pathname));}})}});
 let install;handlers.install({waitUntil:p=>install=p});await install;
 assert.ok(!downloaded.some(path=>/pdfjs|pdf-reader|ebooks/.test(path)),'deferred PDF files downloaded at install: '+downloaded.filter(path=>/pdf|ebook/.test(path)));
 // First open fetches and keeps the file, so later opens work offline.
 const t=setup(new Response('pdf engine'));
 assert.equal(await (await t.request('/assets/pdfjs/5.7.284/pdf.worker.min.mjs')).text(),'pdf engine');
 assert.equal(t.writes.length,1);
});
