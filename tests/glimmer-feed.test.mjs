import {test} from 'node:test';
import assert from 'node:assert/strict';
import {glimmerFeedMarkup,glimmerAge,renderGlimmer,glimmerPreloadTargets} from '../public/features/glimmers.js';
test('Glimmer feed shows one ring per author and opens their oldest unseen post',()=>{
 const now=Date.now();
 const reels=[
  {id:'old',created:now-4000,author:'Same name',authorId:'a',community:true},
  {id:'viewed',created:now-3000,author:'Same name',authorId:'b',community:true},
  {id:'unseen',created:now-2000,author:'Same name',authorId:'a',community:true,caption:'<script>'},
  {id:'newest',created:now-1000,author:'Same name',authorId:'a',community:true},
  {id:'expired',created:now-86400000,author:'Expired',authorId:'c',community:true}
 ];
 const store={reels,viewed:new Set(['old','viewed']),glimmerStatus:''};
 const markup=glimmerFeedMarkup(store);
 assert.ok(markup.indexOf('glimmer-profile is-new')<markup.indexOf('href="#glimmers/viewed"'));
 assert.equal((markup.match(/data-glimmer-profile=/g)||[]).length,2);
 assert.match(markup,/href="#glimmers\/unseen"/);
 assert.match(markup,/aria-label="Same name · New Glimmers"/);
 assert.doesNotMatch(markup,/<video|script|#glimmers\/(?:old|newest|expired)/);
 const view={dataset:{},querySelectorAll:()=>[]};
 renderGlimmer(view,null,{store,part:'browse'});
 assert.match(view.innerHTML,/glimmer-profiles/);
 const caughtUp=glimmerFeedMarkup({...store,viewed:new Set(reels.map(item=>item.id))});
 assert.match(caughtUp,/href="#glimmers\/old"/);
 assert.doesNotMatch(caughtUp,/is-new/);
});

test('logo playback skips previously viewed Glimmers until caught up',async()=>{
 const {glimmerPlayback}=await import('../public/features/catalog.js');
 const now=Date.now();
 const reels=[
  {id:'expired',created:now-86400000},
  ...['oldest','first-new','seen','second-new'].map((id,index)=>({id,created:now-10+index}))
 ];
 const viewed=new Set(['oldest','seen']);
 assert.deepEqual(glimmerPlayback(reels,viewed).map(item=>item.id),['first-new','second-new']);
 reels.forEach(item=>viewed.add(item.id));
 assert.deepEqual(glimmerPlayback(reels,viewed).map(item=>item.id),['oldest','first-new','seen','second-new']);
});

test('Glimmer feed keeps archive in the header and share outside the scrolling content',()=>{
 const markup=glimmerFeedMarkup({reels:[],viewed:new Set(),glimmerStatus:''});
 assert.match(markup,/<header class="glimmer-feed-head">.*href="#glimmer-archive".*My archive<\/a><\/header>/);
 assert.match(markup,/<\/div><a class="button primary glimmer-feed-share" href="#new-glimmer">.*Share a glimmer<\/a><\/section>$/);
});

test('Glimmer feed supports empty and failed loading states',()=>{
 const store={reels:[],viewed:new Set(),glimmerStatus:''};
 assert.match(glimmerFeedMarkup(store),/No glimmers yet/);
 assert.match(glimmerFeedMarkup({...store,glimmerStatus:'Offline'}),/Offline/);
 assert.equal(glimmerAge(0,3600000),'1h');
});

test('community Glimmers are separate from the Hear recording catalog',async()=>{
 const {createCatalog}=await import('../public/features/catalog.js');
 const {primaryTab}=await import('../public/features/navigation.js');
 const store=createCatalog({hash:()=>'',request:async path=>path==='media'?{items:[{id:'recording',collection:'Study',video:'/study.mp4',created:1}]}:{reels:[{id:'seen',community:true,video:'/seen.mp4',created:Date.now()-1000},{id:'unseen',community:true,video:'/new.mp4',created:Date.now()}],seen:['seen']}});
 await store.load();
 assert.equal(store.mediaFor('glimmers','').id,'unseen');
 assert.equal(store.mediaFor('play','unseen'),undefined);
 assert.deepEqual(store.streams.map(r=>r.id),['recording']);
 assert.equal(primaryTab('glimmers'),'more');
});

test('Glimmers expire at 24 hours and catalog recordings remain playable',async()=>{
 const {createCatalog,glimmerIsActive}=await import('../public/features/catalog.js');
 const now=Date.now();
 assert.equal(glimmerIsActive({created:now-86400000},now),false);
 assert.equal(glimmerIsActive({created:now-86400000+1},now),true);
 const store=createCatalog({hash:()=>'',request:async path=>path==='media'?{items:[{id:'old-recording',created:now-86400001,reel:true,video:'/old.mp4'}]}:{reels:[{id:'old-post',created:now-86400001},{id:'new-post',created:now}],seen:[]}});
 await store.load();assert.deepEqual(store.reels.map(r=>r.id),['new-post']);
 assert.equal(store.mediaFor('play','old-recording').id,'old-recording');
 store.reels[0].created=now-86400001;assert.equal(store.pruneExpired(),true);assert.equal(store.reels.length,0);
});

test('feed refresh keeps active playback during connection errors and clears it when approval is revoked',async()=>{
 const {createCatalog}=await import('../public/features/catalog.js');
 const reel={id:'one',community:true,photo:'/one.jpg',created:Date.now()};
 let error,seenRequests=0,completeSeen;
 const store=createCatalog({hash:()=>'',request:async path=>{
  if(path==='media')return {items:[]};
  if(path==='glimmers'){
   if(error)throw error;
   return {reels:[reel],seen:[]};
  }
  seenRequests++;
  return new Promise(resolve=>{completeSeen=resolve;});
 }});
 await store.load();
 const mark=store.markSeen(reel);
 await store.load();store.markSeen(reel);
 assert.equal(seenRequests,1);
 completeSeen();await mark;
 error=new Error('Offline');
 await store.load();
 assert.equal(store.mediaFor('glimmers','one'),reel);
 assert.ok(store.viewed.has('one'));
 error=Object.assign(new Error('Approval required'),{status:403});
 await store.load();
 assert.equal(store.mediaFor('glimmers','one'),undefined);
 assert.ok(!store.viewed.has('one'));
});

test('author swipes skip remaining posts and open the adjacent author at their oldest unseen post',async()=>{
 const {glimmerAuthorPlayback}=await import('../public/features/glimmers.js');
 const now=Date.now();
 const posts=['a','b','a','b','c'].map((authorId,i)=>({id:String(i),community:true,authorId,created:now-10+i}));
 const viewed=new Set(['0','1']);
 const {glimmerAuthorOrder}=await import('../public/features/catalog.js');
 const order=glimmerAuthorOrder(posts,viewed);
 assert.deepEqual(glimmerAuthorPlayback(posts,viewed,posts[0],1,order).map(p=>p.id),['3']);
 viewed.add('3');
 assert.deepEqual(glimmerAuthorPlayback(posts,viewed,posts[2],1,order).map(p=>p.id),['1','3']);
 assert.deepEqual(glimmerAuthorPlayback(posts,viewed,posts[3],1,order).map(p=>p.id),['4']);
 assert.deepEqual(glimmerAuthorPlayback(posts,viewed,posts[4],-1,order).map(p=>p.id),['1','3']);
 assert.deepEqual(glimmerAuthorPlayback(posts,viewed,posts[4],1,order),[]);
 assert.deepEqual(glimmerAuthorPlayback(posts,viewed,posts[0],-1,order),[]);
});

test('Glimmer playback keeps interleaved authors together and preserves unseen-first behavior',async()=>{
 const {glimmerPlayback,glimmerSequence,glimmerPlaybackWithAuthor}=await import('../public/features/catalog.js');
 const now=Date.now();
 const posts=['a','b','a','c','b','a','c','d'].map((authorId,i)=>({id:String(i),community:true,authorId,created:now-20+i}));
 posts[7].expires=now-1;
 const viewed=new Set(['0','1','3','6']);
 assert.deepEqual(glimmerPlayback(posts,viewed).map(p=>p.id),['2','5','4']);
 assert.deepEqual(glimmerSequence(posts).map(p=>p.id),['0','2','5','1','4','3','6']);
 assert.deepEqual(glimmerSequence(posts,['4','5','2','6']).map(p=>p.id),['2','5','4','6']);
 assert.deepEqual(glimmerPlaybackWithAuthor(posts,viewed,posts[3]).map(p=>p.id),['2','5','4','3','6']);
 // Explicitly swiping to a viewed author retains every other author in the session.
 assert.deepEqual(glimmerPlaybackWithAuthor(posts,viewed,posts[3],['0','2','5','4']).map(p=>p.id),['0','2','5','4','3','6']);
 assert.deepEqual(glimmerPlayback(posts,new Set(posts.map(p=>p.id))).map(p=>p.id),['0','2','5','1','4','3','6']);
});

test('Glimmer progress counts only active posts from the current author, including earlier viewed posts',async()=>{
 const {glimmerProgress}=await import('../public/features/glimmers.js');
 const now=Date.now();
 const posts=['a','b','a','a','b'].map((authorId,i)=>({id:String(i),community:true,authorId,created:now-10+i}));
 assert.deepEqual(glimmerProgress(posts,posts[2]),{position:2,total:3,segments:[
  {id:'0',state:'seen'},{id:'2',state:'active'},{id:'3',state:'upcoming'}
 ]});
 posts[0].expires=now-1;
 assert.deepEqual(glimmerProgress(posts,posts[2]),{position:1,total:2,segments:[
  {id:'2',state:'active'},{id:'3',state:'upcoming'}
 ]});
 assert.deepEqual(glimmerProgress(posts,posts[4]),{position:2,total:2,segments:[
  {id:'1',state:'seen'},{id:'4',state:'active'}
 ]});
});

test('profile rings and initial playback sort by the oldest unwatched post, with caught-up authors last',async()=>{
 const {glimmerAuthorOrder,glimmerPlayback,glimmerSequence}=await import('../public/features/catalog.js');
 const now=Date.now();
 // A's older post is already seen, B has the oldest unseen post, and C is caught up.
 const posts=['a','c','b','a','b','a'].map((authorId,i)=>({id:String(i),author:authorId,community:true,authorId,created:now-20+i}));
 const viewed=new Set(['0','1']);
 const order=glimmerAuthorOrder(posts,viewed);
 assert.deepEqual(order,['member:b','member:a','member:c']);
 assert.deepEqual(glimmerPlayback(posts,viewed).map(p=>p.id),['2','4','3','5']);
 const markup=glimmerFeedMarkup({reels:posts,viewed,glimmerStatus:''});
 assert.deepEqual([...markup.matchAll(/data-glimmer-profile="([^"]+)"/g)].map(m=>m[1]),['2','3','1']);
 assert.match(markup,/glimmer-profile is-viewed" data-glimmer-profile="1"/);
 viewed.add('2');viewed.add('4');
 assert.deepEqual(glimmerAuthorOrder(posts,viewed),['member:a','member:c','member:b']);
 // The active session still has the original order when B finishes.
 assert.deepEqual(glimmerSequence(posts,['2','4','3','5'],order).map(p=>p.id),['2','4','3','5']);
 const refreshed=glimmerFeedMarkup({reels:posts,viewed,glimmerStatus:''});
 assert.deepEqual([...refreshed.matchAll(/data-glimmer-profile="([^"]+)"/g)].map(m=>m[1]),['3','1','2']);
 assert.match(refreshed,/glimmer-profile is-viewed" data-glimmer-profile="2"/);
});

test('adjacent Glimmer preloads cover tap and author swipe targets, deduplicated and active only',()=>{
 const now=Date.now(),post=(id,authorId,age)=>({id,authorId,community:true,created:now-age});
 const reels=[post('a1','a',7000),post('a2','a',6000),post('b1','b',5000),post('b2','b',4000),post('b3','b',3000),post('c1','c',2000),post('c2','c',1000),post('expired','d',86400000)];
 const order=['member:a','member:b','member:c','member:d'],viewed=new Set(['a1','b1','b2','c1']);
 const targets=glimmerPreloadTargets(reels,viewed,reels[3],undefined,order);
 assert.deepEqual(targets.map(item=>item.id),['b3','b1','c2','a2']);
 assert.deepEqual(glimmerPreloadTargets(reels,viewed,reels[4],['b3','c2'],order).map(item=>item.id),['c2','a2']);
 assert.ok(targets.length<=4);
});

test('Glimmer dual camera excludes iOS and desktop-mode iPadOS but not Android or desktop Mac',async()=>{
 const {supportsDualCamera}=await import('../public/features/glimmer-camera.js');
 for(const userAgent of ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)', 'Mozilla/5.0 (iPad; CPU OS 18_0)', 'iPod touch','CriOS iPhone'])assert.equal(supportsDualCamera({userAgent}),false);
 assert.equal(supportsDualCamera({userAgent:'Macintosh',platform:'MacIntel',maxTouchPoints:5}),false);
 assert.equal(supportsDualCamera({userAgent:'Macintosh',platform:'MacIntel',maxTouchPoints:0}),true);
 assert.equal(supportsDualCamera({userAgent:'Android',platform:'Linux armv8l',maxTouchPoints:5}),true);
});
