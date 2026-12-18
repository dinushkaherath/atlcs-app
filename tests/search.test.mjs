import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSearch} from '../public/features/search.js';
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
test('global search shows local results immediately, finds events, and cancels outdated remote reads',async()=>{
 const original=globalThis.fetch;
 const handlers={};const calls=[];
 const dialog={open:false,showModal(){this.open=true;},addEventListener(name,fn){handlers[name]=fn;}};
 const input={value:'alpha',focus(){},addEventListener(name,fn){handlers[name]=fn;}};
 const target={innerHTML:''};
 globalThis.fetch=(url,init)=>{
   if(url==='/api/groups')return Promise.resolve(Response.json({groups:[]}));
   if(url==='/assets/english-hymnal-index.json')return Promise.resolve(Response.json({songs:{}}));
   if(url==='/assets/song-index.json')return Promise.resolve(Response.json([{id:123,title:'Beta song',lang:'english'}]));
   return new Promise((resolve,reject)=>{calls.push({url,signal:init.signal,resolve,reject});init.signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true});});
 };
 try{
   const search=createSearch({dialog,input,target,bibleSearch:async()=>({items:[],unavailable:false}),localItems:()=>[{title:'Alpha recording',href:'#play/alpha'},{title:'Beta recording',href:'#play/beta'}]});
   search.open();assert.match(target.innerHTML,/Alpha recording/);assert.match(target.innerHTML,/Searching groups/);assert.equal(calls.length,2);
   input.value='beta';search.open();assert.ok(calls.slice(0,2).every(call=>call.signal.aborted));assert.match(target.innerHTML,/Beta recording/);assert.doesNotMatch(target.innerHTML,/Alpha recording/);
   const betaCalls=calls.slice(2,4);
   betaCalls.find(call=>call.url.includes('view=search')).resolve(Response.json({events:[{id:'beta',title:'Beta event',details:'Gather on campus',starts:0}]}));
   betaCalls.find(call=>call.url.includes('transcripts')).reject(new Error('offline'));
   await tick();assert.match(target.innerHTML,/Beta recording/);assert.match(target.innerHTML,/Beta song/);assert.match(target.innerHTML,/#events\/beta/);assert.match(target.innerHTML,/Some online search results are unavailable/);
   input.value='alpha';search.open();dialog.open=false;handlers.close();assert.ok(calls.slice(4).every(call=>call.signal.aborted));await tick();assert.doesNotMatch(target.innerHTML,/Some online search results are unavailable/);
 }finally{globalThis.fetch=original;}
});

test('app-wide Bible search handles references, ranges and ranked verse matches',async()=>{
 const {searchBible}=await import('../public/features/bible.js');
 const {readFile}=await import('node:fs/promises');
 const load=path=>readFile(new URL('../public/'+path,import.meta.url),'utf8').then(JSON.parse);
 const reference=await searchBible('jn 3:16-17',{translation:'kjv',load});
 assert.equal(reference.items[0].href,'#bible/kjv/42/3/16,17');
 assert.equal(reference.items[0].searchPhrase,undefined);
 assert.match(reference.items[0].title,/John 3:16–17/);
 assert.match(reference.items[0].copy,/Bible · KJV · For God so loved the world/i);
 const chapter=await searchBible('john 3',{translation:'rcv',load});
 assert.equal(chapter.items[0].href,'#bible/rcv/42/3/1');
 const text=await searchBible('Jesus wept',{translation:'kjv',load});
 assert.equal(text.items[0].href,'#bible/kjv/42/11/35');
 assert.equal(text.items[0].searchPhrase,'Jesus wept');
 assert.equal((await searchBible('john 999',{load})).items.length,0);
 const unavailable=await searchBible('John 3:16',{load:path=>path.endsWith('books.json')?load(path):Promise.reject(new Error('offline'))});
 assert.deepEqual(unavailable,{items:[],unavailable:true});
 let reads=0;
 await searchBible('eternal life',{load:path=>{reads++;return load(path);},isCurrent:()=>reads<2});
 assert.equal(reads,7,'obsolete query stops after the current batch');
});

test('app-wide search renders Bible links and ignores outdated Bible results',async()=>{
 const original=globalThis.fetch;
 const handlers={},pending=[];
 const dialog={open:false,showModal(){this.open=true;},addEventListener(name,fn){handlers[name]=fn;}};
 const input={value:'John',focus(){},addEventListener(name,fn){handlers[name]=fn;}};
 const target={innerHTML:''};
 globalThis.fetch=async()=>{throw Error('offline fixture');};
 try{
   const search=createSearch({dialog,input,target,localItems:()=>[],bibleSearch:(query,options)=>new Promise(resolve=>pending.push({query,options,resolve}))});
   search.open();
   input.value='Romans';search.open();
   assert.equal(pending[0].options.isCurrent(),false);
   pending[1].resolve({items:[{title:'Romans 8:1',href:'#bible/rcv/44/8/1'}],unavailable:false});
   await tick();
   assert.match(target.innerHTML,/#bible\/rcv\/44\/8\/1/);
   pending[0].resolve({items:[{title:'John 1:1',href:'#bible/rcv/42/1/1'}],unavailable:false});
   await tick();
   assert.doesNotMatch(target.innerHTML,/John 1:1/);
 }finally{dialog.open=false;handlers.close();globalThis.fetch=original;}
});

test('Bible search recognizes leading book names and ranks any-word matches by completeness',async()=>{
 const {searchBible}=await import('../public/features/bible.js');
 const {bibleBookTextQuery}=await import('../public/bible-references.js');
 const {readFile}=await import('node:fs/promises');
 const load=path=>readFile(new URL('../public/'+path,import.meta.url),'utf8').then(JSON.parse);
 const books=await load('assets/rcv/books.json');
 assert.deepEqual(bibleBookTextQuery('john little child',books),{book:42,text:'little child'});
 assert.deepEqual(bibleBookTextQuery('1 Jn little children',books),{book:61,text:'little children'});
 assert.deepEqual(bibleBookTextQuery('Song of Songs beloved',books),{book:21,text:'beloved'});
 assert.equal(bibleBookTextQuery('is good',books),null);
 const scoped=await searchBible('john little child',{translation:'rcv',load});
 assert.equal(scoped.items[0].href,'#bible/rcv/42/4/49');
 assert.equal(scoped.items[0].searchPhrase,'little child');
 assert.equal(scoped.items[1].href,'#bible/rcv/42/16/21');
 const chapter=await searchBible('john 19 coming to jesus',{translation:'rcv',load});
 assert.equal(chapter.items[0].title,'John 19:33');
 assert.equal(chapter.items[0].searchPhrase,'coming to jesus');
 const verse=await searchBible('Jn 19:32 coming to jesus',{translation:'rcv',load});
 assert.equal(verse.items[0].title,'John 19:32');
 assert.equal(verse.items[1].title,'John 19:33');
 const numbered=await searchBible('1 john little children',{translation:'rcv',load});
 assert.equal(numbered.items[0].href,'#bible/rcv/61/2/1');
 const literal=await searchBible('mark of the beast',{translation:'kjv',load});
 assert.ok(literal.items.some(item=>item.href.startsWith('#bible/kjv/65/')));
 const booksFixture=[['Genesis',1],['Exodus',1]];
 const fixture=path=>Promise.resolve(path.endsWith('books.json')?booksFixture:path.endsWith('0.json')?[['Jehovah spoke','Jehovah told Jehovah']]:[['Jehovah Jehovah','Jehovah spoke']]);
 const repeated=await searchBible('Jehovah Jehovah',{translation:'rcv',load:fixture});
 assert.deepEqual(repeated.items.map(item=>item.href),['#bible/rcv/1/1/1','#bible/rcv/0/1/2','#bible/rcv/0/1/1','#bible/rcv/1/1/2']);
});

test('Bible link lookup preserves the linked translation and nonconsecutive verses',async()=>{
 const {searchBible}=await import('../public/features/bible.js');
 const {readFile}=await import('node:fs/promises');
 const load=path=>readFile(new URL('../public/'+path,import.meta.url),'utf8').then(JSON.parse);
 const result=await searchBible('#bible/kjv/42/3/16,18,19',{translation:'rcv',load});
 assert.equal(result.items[0].href,'#bible/kjv/42/3/16,18,19');
 assert.equal(result.items[0].title,'John 3:16, 18–19');
 assert.match(result.items[0].copy,/Bible · KJV · For God so loved the world/i);
 assert.deepEqual(await searchBible('#bible/kjv/42/999/1',{load}),{items:[],unavailable:false});
 assert.deepEqual(await searchBible('#bible/kjv/42/3/999',{load}),{items:[],unavailable:false});
});
