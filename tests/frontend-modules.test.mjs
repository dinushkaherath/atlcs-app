import {canonicalTeamRoute} from '../public/team-routes.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createCatalog,updateGlimmerLinks} from '../public/features/catalog.js';
import {createMediaViews} from '../public/features/media.js';
import {reelSoundtrack} from '../public/reels.js';
import {eventText} from '../public/features/events.js';
import {eventOccurrences} from '../public/features/event-repeat.js';
import {eventRsvpsCsv} from '../public/features/events-rsvp.js';
import {announcementBody} from '../public/features/announcements.js';
import {announcementPlainText,formatAnnouncementLink,announcementRoute} from '../public/announcement-links.js';
import {hasUnsavedInput,protectInput} from '../public/features/forms.js';
import {localDateKey} from '../public/ui.js';
import {biblePassage,canonicalGlimmerRoute,itemURL,messageItemLinks,namedChatLink,messageChatLinks,chatLinkPreview} from '../public/item-links.js';
import {highlightedBody} from '../public/features/direct-messages.js';
import {resolveScripture,scriptureAssets,splitScriptureRange} from '../public/scripture-schedule.js';
import {parseDailyPassageLine} from '../public/features/scripture-schedule.js';
import {sevenMinutesActivities} from '../public/features/seven-minutes.js';

test('the seven-minute guide has seven timed activities and Scripture only during Pray-read',()=>{
  assert.deepEqual(sevenMinutesActivities.map(({title,seconds})=>[title,seconds]),[
    ['Calling',30],['Pray',60],['Pray-read',150],['Confess',60],['Consecration',30],['Thanksgiving',30],['Petition',60]
  ]);
  assert.equal(sevenMinutesActivities.reduce((sum,activity)=>sum+activity.seconds,0),420);
  assert.deepEqual(sevenMinutesActivities.filter(activity=>activity.scripture).map(activity=>activity.title),['Pray-read']);
});

test('bulk Scripture pairs optional text slots with references in order',()=>{
  const refs='Matthew 3:11; Matthew 3:12';
  assert.equal(parseDailyPassageLine(refs),refs);
  assert.deepEqual(parseDailyPassageLine(refs+' | | One; two.'),{reference:refs,custom:['','One; two.']});
  assert.deepEqual(parseDailyPassageLine(refs+' | First'),{reference:refs,custom:['First','']});
  assert.throws(()=>parseDailyPassageLine('John 1:1 | First | Extra'),/more text slots/);
});

test('Scripture ranges split in Bible order across chapters and books with partial final days',async()=>{
  const asset=scriptureAssets(async key=>JSON.parse(await readFile(new URL('../public/assets/rcv/'+key+'.json',import.meta.url))));
  const acrossChapters=await splitScriptureRange('Jn 3:35','John 4:5',4,asset);
  assert.deepEqual(acrossChapters,['John 3:35–36; John 4:1–2','John 4:3–5']);
  const acrossBooks=await splitScriptureRange('John 21:24','Acts 1:4',3,asset);
  assert.deepEqual(acrossBooks,['John 21:24–25; Acts 1:1','Acts 1:2–4']);
  for(const reference of [...acrossChapters,...acrossBooks]){
    assert.equal((await resolveScripture(reference,asset)).reference,reference);
  }
  assert.deepEqual(await splitScriptureRange('Psalm 23','Psalm 23',6,asset),['Psalms 23:1–6']);
  await assert.rejects(splitScriptureRange('John 4:4','John 4:1',2,asset),/at or after/);
  await assert.rejects(splitScriptureRange('John 3:37','John 4:1',2,asset),/existing verse/);
  await assert.rejects(splitScriptureRange('John 3','John 4',21,asset),/1 to 20/);
  await assert.rejects(splitScriptureRange('Genesis 1','Genesis 4',1,asset),/90 days/);
});

test('Glimmer links are canonical and older Reel shares still resolve',()=>{
  const id='19b48fdf-e911-4cb4-a5f0-7008afed0283',origin='https://hub.example.test';
  const legacy='#reels/'+id,canonical='#glimmers/'+id;
  assert.equal(canonicalGlimmerRoute('#new-reel'),'#new-glimmer');
  assert.equal(canonicalGlimmerRoute('#reels/browse'),'#glimmers/browse');
  assert.equal(announcementRoute(legacy),canonical);
  assert.equal(announcementRoute('#reels'),'#glimmers');
  assert.equal(formatAnnouncementLink('Glimmer',legacy),'[Glimmer]('+canonical+')');
  assert.equal(itemURL(legacy,origin),origin+'/'+canonical);
  assert.equal(messageItemLinks(origin+'/'+legacy,origin)[0].href,canonical);
});

test('Team item URLs round-trip through named chat links',()=>{
  const origin='https://hub.example.test',id='19b48fdf-e911-4cb4-a5f0-7008afed0283';
  for(const path of ['today/team','coor/calendar','coor/library','coor/library/recent','coor/library/'+id,'students/'+id,'coor/links/'+id,'todo/'+id,
    'coor/project/'+id+'/notes','calendar/sheet/'+id+'/2/'+id+'/'+id]){
    // Old #staff links still open and are rewritten to the #team address shown in the app.
    const legacy='#staff/'+path,route=canonicalTeamRoute(legacy);
    assert.match(route,/^#team\//);
    assert.equal(itemURL(legacy,origin),origin+'/'+route);
    assert.equal(itemURL(route,origin),origin+'/'+route);
    assert.equal(messageChatLinks(namedChatLink('Team item',route,origin),origin)[0].href,route);
  }
  for(const path of ['unknown','coor/library/other','coor/library/'+id+'/edit','students/not-an-id','todo/'+id+'/edit','coor/project/'+id+'/delete']){
    assert.equal(itemURL('#staff/'+path,origin),null);
    assert.equal(itemURL(canonicalTeamRoute('#staff/'+path),origin),null);
  }
});

test('shared item links preserve text and mentions, and only trusted item URLs become app links',()=>{
  const origin='https://hub.example.test';
  const route='#events/19b48fdf-e911-4cb4-a5f0-7008afed0283';
  const url=itemURL(route,origin);
  const series='#series/What%20a%20week!%20(ACS).';
  const seriesURL=itemURL(series,origin);
  const body='@all <See> ('+url+').\n'+seriesURL+'! '+route+'?';
  assert.deepEqual(messageItemLinks(body,origin).map(link=>[body.slice(link.start,link.end),link.href]),[
    [url,route],[seriesURL,series],[route,route]
  ]);
  assert.equal(highlightedBody({body,mentions:[{start:0,end:4}]},origin),
    `<span class="chat-mention">@all</span> &lt;See&gt; (<a class="chat-item-link" href="${route}">${url}</a>).\n`+
    `<a class="chat-item-link" href="${series}">${seriesURL}</a>! <a class="chat-item-link" href="${route}">${route}</a>?`);
  const rejected=['https://other.example.test/'+route,'https://hub.example.test@other.example.test/'+route,
    'https://name@hub.example.test/'+route,origin+'/api/events'+route,'#admin/events','#songs/custom-123','javascript:'+route];
  assert.deepEqual(messageItemLinks(rejected.join(' '),origin),[]);
  const sharedSong='#songs/community/7c00bb6aef2920677b7bddcc59376b75';
  const songURL=itemURL(sharedSong,origin);
  assert.equal(songURL,origin+'/'+sharedSong);
  assert.deepEqual(messageItemLinks(songURL+' '+sharedSong,origin).map(link=>link.href),[sharedSong,sharedSong]);
  assert.deepEqual(biblePassage('rcv/42/3/16,18'),{translation:'rcv',book:42,chapter:3,verses:[16,18]});
  assert.equal(biblePassage('bad/42/3/16'),null);
  assert.equal(biblePassage('rcv/66/3/16'),null);
});

test('plain web addresses become chat links and keep surrounding punctuation and hashtags',()=>{
  const body='See (https://example.org/a(b)?x=1&y=2#info), www.example.net or campus.edu. #Prayer';
  const origin='https://hub.example.test';
  const markup=highlightedBody({body},origin);
  assert.match(markup,/href="https:\/\/example\.org\/a\(b\)\?x=1&amp;y=2#info" target="_blank" rel="noopener noreferrer">[^<]+<\/a>\),/);
  assert.match(markup,/href="https:\/\/www.example.net\/"[^>]*>www.example.net<\/a>/);
  assert.match(markup,/href="https:\/\/campus.edu\/"[^>]*>campus.edu<\/a>\. /);
  assert.match(markup,/<span class="chat-hashtag">#Prayer<\/span>/);
  const site='spring-into-christ-web.vercel.app';
  assert.equal(highlightedBody({body:'Visit '+site+'.'},origin),
    'Visit <a class="chat-item-link" href="https://'+site+'/" target="_blank" rel="noopener noreferrer">'+site+'</a>.');
  assert.deepEqual(messageChatLinks('user@campus.edu https://name:pass@example.org javascript:alert(1)',origin),[]);
});

test('chat and event descriptions recognize bare domains from the bundled IANA list',()=>{
  for(const address of ['spring-into-christ-web.vercel.app','youtu.be/example','forms.gle/example','songbase.life','bücher.de/lesen']){
    const body='Visit ('+address+').';
    for(const markup of [eventText(body),highlightedBody({body})]){
      assert.ok(markup.includes('href="'+new URL('https://'+address).href+'"'));
      assert.ok(markup.endsWith('>'+address+'</a>).'));
    }
  }
  const body='person@campus.edu notes.pdf example.invalid';
  assert.equal(eventText(body),body);
  assert.equal(highlightedBody({body}),body);
});

test('named chat links preserve labels and surrounding text, including app shares',()=>{
  const origin='https://hub.example.test';
  const route='#bible/rcv/42/3/16';
  const shared=namedChatLink('John 3:16 [RcV]',itemURL(route,origin),origin);
  const external=namedChatLink('<Read more>','https://example.com/a(b)?x=1&y=2',origin);
  const body='See '+shared+' and '+external+'.';
  assert.deepEqual(messageChatLinks(body,origin).map(({label,href})=>[label,href]),[
    ['John 3:16 [RcV]',route],['<Read more>','https://example.com/a%28b%29?x=1&y=2']
  ]);
  assert.equal(chatLinkPreview(body,origin),'See John 3:16 [RcV] and <Read more>.');
  assert.match(highlightedBody({body},origin),/href="#bible\/rcv\/42\/3\/16" title="[^"]+">John 3:16 \[RcV\]<\/a>/);
  assert.match(highlightedBody({body},origin),/rel="noopener noreferrer"[^>]*>&lt;Read more&gt;<\/a>/);
  assert.equal(namedChatLink('Bad','javascript:alert(1)',origin),null);
  assert.equal(namedChatLink('Bad','https://user:pass@example.com',origin),null);
  assert.equal(highlightedBody({body:'[Bad](javascript:alert)'},origin),'[Bad](javascript:alert)');
  assert.equal(namedChatLink('','https://example.com',origin),null);
});

test('repeat schedules preserve local start times and the day offset of overnight ends',()=>{
  const keys=dates=>dates.map(value=>localDateKey(new Date(value)));
  const monthly=eventOccurrences({starts:'2027-01-31T19:00',ends:'2027-02-01T01:00',repeat:'monthly',count:3});
  assert.deepEqual(keys(monthly.dates),['2027-01-31','2027-02-28','2027-03-31']);
  assert.deepEqual(keys(monthly.endDates),['2027-02-01','2027-03-01','2027-04-01']);
  assert.deepEqual(monthly.dates.map(value=>new Date(value).getHours()),[19,19,19]);
  assert.deepEqual(monthly.endDates.map(value=>new Date(value).getHours()),[1,1,1]);
  const daily=eventOccurrences({starts:'2027-03-13T09:30',rsvpDeadline:'2027-03-12T20:15',repeat:'daily',until:'2027-03-15'});
  assert.deepEqual(keys(daily.dates),['2027-03-13','2027-03-14','2027-03-15']);
  assert.deepEqual(daily.dates.map(value=>new Date(value).getHours()),[9,9,9]);
  assert.deepEqual(keys(daily.rsvpDeadlines),['2027-03-12','2027-03-13','2027-03-14']);
  assert.deepEqual(daily.rsvpDeadlines.map(value=>[new Date(value).getHours(),new Date(value).getMinutes()]),[[20,15],[20,15],[20,15]]);
  assert.deepEqual(keys(eventOccurrences({starts:'2027-01-29T09:00',repeat:'weekdays',count:3}).dates),
    ['2027-01-29','2027-02-01','2027-02-02']);
  assert.deepEqual(keys(eventOccurrences({starts:'2027-01-29T09:00',repeat:'biweekly',count:3}).dates),
    ['2027-01-29','2027-02-12','2027-02-26']);
  const custom={starts:'2027-01-29T09:00',repeat:'custom'};
  assert.deepEqual(keys(eventOccurrences({...custom,customDates:['2027-02-14','2027-02-03']}).dates),
    ['2027-01-29','2027-02-03','2027-02-14']);
  assert.throws(()=>eventOccurrences({...custom,customDates:['2027-02-03','2027-02-03']}),/different day/);
  assert.throws(()=>eventOccurrences({...custom,customDates:['2027-01-28']}),/after the first/);
  assert.throws(()=>eventOccurrences({starts:'2027-01-29T09:00',repeat:'daily',until:'2027-04-02'}),/52 occurrences/);
});

test('announcement links retain labels, escape surrounding text, and only render valid in-app destinations',()=>{
  const event='#events/19b48fdf-e911-4cb4-a5f0-7008afed0283';
  const label='See [event] & details';
  const body='<em>News</em>\n'+formatAnnouncementLink(label,event)+', '+formatAnnouncementLink('Series','#series/Winter%20(2026)')+
    ' or [outside](https://example.test/). [unsupported](#admin).';
  assert.equal(announcementBody(body),'&lt;em&gt;News&lt;/em&gt;\n<a class="inline-link" href="'+event+'">See [event] &amp; details</a>, '+
    '<a class="inline-link" href="#series/Winter%20(2026)">Series</a> or [outside](https://example.test/). [unsupported](#admin).');
  assert.equal(announcementPlainText(body),'<em>News</em>\n'+label+', Series or [outside](https://example.test/). [unsupported](#admin).');
  assert.equal(announcementBody('Unlinked announcement\nSecond line'),'Unlinked announcement\nSecond line');
});

test('RSVP CSV aligns current and historical questions and preserves spreadsheet-safe values',()=>{
  const questions=[{id:'contact',label:'Phone'},{id:'meal',label:'Meal'},{id:'other',label:'Meal'}];
  const respondents=[
    {name:'River, "RJ"',email:'river@example.test',response:'going',updated_at:Date.UTC(2026,11,1),
      requestedRide:true,answers:[{...questions[0],answer:'+1 404 555 0100'},{...questions[1],answer:{other:'Bring my own, thanks'}},
        {id:'meal',label:'Old meal',answer:['Lunch','Dinner']}]},
    {name:null,email:null,response:'not_going',updated_at:null,answers:[{...questions[2],answer:'=note'}]}
  ];
  assert.equal(eventRsvpsCsv(respondents,questions),
    '"Name","Email","RSVP","Updated at (UTC)","Previously requested a ride","Phone","Meal","Meal (2)","Old meal"\r\n'+
    '"River, ""RJ""","river@example.test","Going","2026-12-01T00:00:00.000Z","Yes","\'+1 404 555 0100","Other: Bring my own, thanks","","Lunch\nDinner"\r\n'+
    '"Guest","","Not going","","","","","\'=note",""\r\n');
  assert.equal(eventRsvpsCsv([]),'"Name","Email","RSVP","Updated at (UTC)","Previously requested a ride"\r\n');
});

test('catalog refresh retains array identity and selects oldest unseen Glimmer',async()=>{
 const seen=['old'], items=[{id:'recording',title:'Bible study',collection:'Study',video:'/video.mp4',created:1}];
 let count=0,fail=false,posts=[{id:'old',created:Date.now()-1000,photo:'/old.jpg'},{id:'new',created:Date.now(),photo:'/new.jpg'}];
 let changes=0;
 const store=createCatalog({hash:()=>'',onChange:()=>changes++,request:async(path)=>{
  count++;if(fail)throw Error('Offline');if(path==='media')return {items};if(path==='glimmers')return {reels:[...posts],seen};return {};
 }});
 const streams=store.streams, reels=store.reels;
 const a=store.load(),b=store.load();assert.equal(a,b);assert.equal(await a,true);assert.equal(count,2);
 assert.equal(store.streams,streams);assert.equal(store.reels,reels);assert.equal(store.collections[0].title,'Study');assert.equal(streams[0].art,'assets/acs-icon.png');
 assert.equal(store.mediaFor('glimmers','').id,'new');assert.equal(store.mediaFor('play','recording').title,'Bible study');
 const link={dataset:{},setAttribute(k,v){this[k]=v;}};updateGlimmerLinks([link],store);assert.equal(link.dataset.hasNewReels,'true');
 await store.markSeen(reels[1]);updateGlimmerLinks([link],store);assert.equal(link.dataset.hasNewReels,'false');
 assert.equal(await store.load(),false);fail=true;assert.equal(await store.load(),true);assert.equal(store.status,'Offline');assert.equal(store.streams,streams);assert.equal(streams.length,1);
 fail=false;assert.equal(await store.load(),true);assert.equal(store.status,'');assert.ok(changes>0);
 posts=[];await store.load();assert.equal(reels.length,0);
});

test('Hear finds older playlist imports and can search the recent snapshot offline',async()=>{
 const recent=Array.from({length:1000},(_,i)=>({id:String(i),title:'Recent '+i,collection:'Recent',created:i+1}));
 const archive={id:'archive',title:'Morning',collection:'YouTube playlist',video:'https://www.youtube.com/watch?v=aaaaaaaaaaa',created:0};
 let online=false;
 const store=createCatalog({hash:()=>'#media',includeGlimmers:false,request:async path=>{
   if(path==='media')return {items:recent};
   assert.equal(path,'media?all=1');
   if(!online)throw Error('Offline');
   return {items:[...recent,archive]};
 }});
 await store.load();
 assert.equal(store.catalog.length,recent.length);
 assert.match(store.status,/recent catalog/);
 online=true;
 await store.load();
 assert.equal(store.status,'');
 assert.equal(store.collections.find(row=>row.title===archive.collection).items[0].id,archive.id);
});

test('extracted media renderer reads current catalog and handles missing items',async()=>{
 const store=createCatalog({hash:()=>'',request:async(path)=>path==='media'?{items:[{id:'m',title:'A & B',collection:'Series',audio:'/audio.mp3'}]}:{reels:[]}});
 const player={ordered:()=>[],history:()=>({}),label:()=>'',controls:()=>''};const media=createMediaViews(store,player);
 assert.match(media.media(),/Loading media/);await store.load();assert.match(media.homePlayback(),/A &amp; B/);assert.match(media.mediaCollections(),/Series/);assert.match(media.collection(store.collections[0]),/#play\/m/);
 const view={};media.renderPlay(view,{},null);assert.match(view.innerHTML,/could not be found/);
});

test('recording back links follow direct and nested catalog membership',async()=>{
 const items=[
  {id:'single',collection:''},{id:'direct',collection:''},{id:'series',collection:'Study'},
  {id:'both',collection:'Study & prayer'}
 ].map(item=>({...item,title:item.id}));
 const curatedCollections=[{id:'featured',title:'Featured recordings',entries:[
  {kind:'recording',value:'direct'},{kind:'recording',value:'both'},{kind:'series',value:'Study & prayer'}
 ]},{id:'weekend',title:'Weekend & recordings',entries:[{kind:'series',value:'Study & prayer'}]}];
 const store=createCatalog({hash:()=>'',includeGlimmers:false,request:async()=>({items,curatedCollections})});
 await store.load();
 const media=createMediaViews(store,{controls:()=>'',history:()=>({})});
 globalThis.document={createElement:()=>({querySelector:()=>({})})};
 try{
  const expected={
   single:[['#media','Back to media']],direct:[['#collections/featured','Back to collection']],
   series:[['#series/Study','Back to series']],
   both:[]
  };
  for(const item of store.catalog){
   const view={querySelector:()=>null};
   media.renderPlay(view,{append(){}},item);
   const links=[...view.innerHTML.matchAll(/href="([^"]+)">.*?(Back to [^<]+)<\/a>/g)].map(match=>match.slice(1));
   assert.deepEqual(links,expected[item.id]);
   assert.equal(view.innerHTML.includes('data-open-media-parents'),item.id==='both');
   if(item.id==='both'){
    const picker=view.innerHTML.match(/<dialog[^>]*data-media-parents[^>]*>(.*?)<\/dialog>/)[1];
    const destinations=[...picker.matchAll(/href="([^"]+)">.*?<h3>([^<]+)<\/h3>/g)].map(match=>match.slice(1));
    assert.deepEqual(destinations,[
     ['#series/Study%20%26%20prayer','Study &amp; prayer'],
     ['#collections/featured','Featured recordings'],
     ['#collections/weekend','Weekend &amp; recordings']
    ]);
   }
  }
  assert.match(media.collection(store.collections.find(item=>item.title==='Study & prayer')),/href="#collections\/featured"/);
  // Like the DOM, assigning innerHTML discards elements and their handlers.
  const both=store.catalog.find(item=>item.id==='both');
  for(const alternateReplay of [undefined,'https://youtu.be/M7lc1UVf-VE']){
   let markup='',nodes={},opened=0;
   const view={get innerHTML(){return markup;},set innerHTML(value){markup=value;nodes={};},
    querySelector:selector=>markup.includes(selector.slice(1,-1))?nodes[selector]??={addEventListener(){},showModal(){opened++;}}:null};
   media.renderPlay(view,{append(){}},{...both,alternateReplay});
   assert.equal(markup.includes('Alternate YouTube replay'),Boolean(alternateReplay));
   view.querySelector('[data-open-media-parents]').onclick?.();
   assert.equal(opened,1,'the Back to… button opens its menu');
  }
 }finally{delete globalThis.document;}
});

test('route graph imports and page renderers are callable with explicit view dependencies',async()=>{
 // Stub the document theme, requests and the view. The rest of
 // the static ESM dependency graph must resolve successfully.
 globalThis.document={documentElement:{dataset:{}}};
 const resources=[{title:'Find Small Groups',href:'#groups',description:''},{title:'<Guide>',href:'https://example.test/guide',description:''}];
 globalThis.fetch=async url=>Response.json(url==='/api/more-resources'?{links:resources}:{version:'test'});
 try{
  const {renderRoute}=await import('../public/features/routes.js');
  const store=createCatalog({hash:()=>'',request:async()=>({})});const media=createMediaViews(store,{ordered:()=>[],history:()=>({})});
  const links={},status={},mediaFields=new Map();
  const view={isConnected:true,querySelector(selector){
   if(selector==='[data-more-links]')return links;
   if(selector==='[role=status]')return status;
   if(!mediaFields.has(selector))mediaFields.set(selector,{addEventListener(){},replaceChildren(){}});
   return mediaFields.get(selector);
  }};
  for(const [route,expected] of [['more','data-more-links'],['resources','could not be found'],['media','data-media-collections'],['history','Play History'],['unknown','could not be found']]){
   await renderRoute(route,view,'',null,{store,media});assert.match(view.innerHTML,new RegExp(expected));
  }
  assert.match(links.innerHTML,/Find Small Groups/);
  assert.match(links.innerHTML,/href="#groups"/);
  assert.match(links.innerHTML,/&lt;Guide&gt;/);
  assert.doesNotMatch(links.innerHTML,/href="#gallery"/);
  resources.unshift({title:'Campus photos',href:'#gallery',description:'Shared memories'});
  await renderRoute('more',view,'',null,{store,media});
  assert.equal((links.innerHTML.match(/href="#gallery"/g)||[]).length,1);
  assert.match(links.innerHTML,/Campus photos/);
  assert.ok(links.innerHTML.indexOf('Campus photos')<links.innerHTML.indexOf('Find Small Groups'));
  resources.push(
   {title:'ACS on YouTube',href:'https://www.youtube.com/@atlantachristianstudents',description:'@atlantachristianstudents'},
   {title:'ACS Georgia Tech on Instagram',href:'https://www.instagram.com/acs_gt/',description:'@acs_gt'},
   {title:'ACS Georgia State on Instagram',href:'https://www.instagram.com/acs_gsu/',description:'@acs_gsu'}
  );
  await renderRoute('more',view,'',null,{store,media});
  assert.match(links.innerHTML,/<h2>Social media<\/h2>/);
  for(const resource of resources.slice(-3))assert.ok(links.innerHTML.includes('href="'+resource.href+'"'));
  assert.equal(status.hidden,true);
 }finally{delete globalThis.document;delete globalThis.fetch;}
});

test('Glimmer soundtracks keep in-app playback without outbound links',()=>{
 const audio=reelSoundtrack({track:'/recording.mp3',title:'Recording'});
 const embedded=reelSoundtrack({link:'https://open.spotify.com/track/123'});
 const legacy=reelSoundtrack({link:'https://tidal.com/browse/track/123'});
 assert.match(audio,/<audio [^>]*src="\/recording\.mp3"/);
 assert.match(embedded,/data-url="https:\/\/open\.spotify\.com\/embed\/track\/123"/);
 assert.match(legacy,/Playback unavailable in ACS/);
 for(const markup of [audio,embedded,legacy])assert.doesNotMatch(markup,/<a\s|\bhref=/);
});
test('event text escapes markup and links valid web addresses with punctuation outside the link',()=>{
 const markup=eventText('Meet at (https://example.com/room?a=1&b=2). <b>Bring a pen</b>');
 assert.match(markup,/href="https:\/\/example\.com\/room\?a=1&amp;b=2"[^>]+>https:\/\/example\.com\/room\?a=1&amp;b=2<\/a>\)\./);
 assert.match(markup,/&lt;b&gt;Bring a pen&lt;\/b&gt;/);
 assert.doesNotMatch(eventText('javascript:alert(1) https://user@example.com'),/<a\b/);
});

test('protected input detects changes and can distinguish reloads from navigation',()=>{
 const field={type:'text',value:'saved',hasAttribute:()=>false};
 const search={type:'search',value:'',hasAttribute:()=>false};
 const form={dataset:{},matches:()=>true,querySelectorAll:selector=>selector.startsWith('input')?[field,search]:[]};
 const changes=protectInput(form,{preserveOnNavigation:true});
 search.value='a temporary query';
 assert.equal(hasUnsavedInput(form),false);
 field.value='unsaved text';
 assert.equal(hasUnsavedInput(form),true);
 assert.equal(hasUnsavedInput(form,{leaving:true}),false);
 changes.saved();
 assert.equal(hasUnsavedInput(form),false);
});

test('hashtags highlight standalone Unicode words without breaking links or escaping',async()=>{
  const {glimmerTagText}=await import('../public/features/glimmer-tags.js');
  const body='@Ada Lovelace #Fellowship #信仰 <safe> https://example.org/#fragment #glimmers/browse';
  const html=glimmerTagText(body,[{name:'Ada Lovelace'}]);
  assert.match(html,/<span class="chat-mention">@Ada Lovelace<\/span>/);
  assert.match(html,/<span class="chat-hashtag">#Fellowship<\/span>/);
  assert.match(html,/<span class="chat-hashtag">#信仰<\/span>/);
  assert.match(html,/&lt;safe&gt;/);
  assert.match(html,/https:\/\/example.org\/#fragment #glimmers\/browse/);
  assert.equal(highlightedBody({body:'#Prayer'},'https://hub.example.test'),'<span class="chat-hashtag">#Prayer</span>');
});
