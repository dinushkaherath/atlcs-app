import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import {songsView} from '../public/features/songs.js';
import {transpose} from '../public/features/transpose.js';

const origin='https://hub.example.test';
const song={title:"A & B’s song",language:'english',lyrics:'[C]Example &quot;\n# Example credit'};
function upstreamSong(id=303) {
  const props=JSON.stringify({preloaded_song:{id,title:song.title,lang:song.language,lyrics:song.lyrics}})
    .replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('’','&#x2019;');
  return new Response(`<div data-react-props='${props}' class="song" data-react-class="SongApp"></div>`);
}
function workerClient(t) {
  const entries=new Map();
  t.mock.method(globalThis,'fetch',()=>{throw Error('Unexpected upstream request');});
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'caches');
  Object.defineProperty(globalThis,'caches',{configurable:true,value:{default:{
    match:async key=>entries.get(key)?.clone(),
    put:async(key,response)=>{entries.set(key,response.clone());},
    delete:async key=>entries.delete(key)
  }}});
  t.after(()=>descriptor?Object.defineProperty(globalThis,'caches',descriptor):delete globalThis.caches);
  return {entries,async request(path='/api/songs/303',method='GET'){
    const work=[];
    const response=await worker.fetch(new Request(origin+path,{method,headers:{Cookie:'acs_account='+'a'.repeat(43),Origin:origin}}),{ACS_SESSION_SECRET:'fixture',DB:{prepare:()=>({bind:()=>({first:async()=>({user_id:'reader',email:'reader@example.test',device_id:'fixture',last_seen:Date.now()})})})}}, {waitUntil:task=>work.push(task)});
    await Promise.all(work);
    return response;
  }};
}

test('song route uses the canonical page with Worker-compatible fetch options and caches only public song data',async t=>{
  const {request,entries}=workerClient(t);
  fetch.mock.mockImplementation((url,options)=>{
    assert.equal(url,'https://songbase.life/303');
    assert.equal(options.redirect,'manual');
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.headers,undefined);
    return upstreamSong();
  });
  const result=await request('/api/songs/303?ignored=1');
  assert.equal(result.status,200);
  assert.equal(result.headers.get('Cache-Control'),'no-store');
  assert.equal(result.headers.has('Access-Control-Allow-Origin'),false);
  assert.deepEqual(await result.json(),song);
  assert.deepEqual(await (await request()).json(),song);
  assert.equal(fetch.mock.callCount(),1);
  assert.deepEqual([...entries.keys()],[origin+'/api/songbase-cache/v1/303']);
});

test('song route retries a transient failure once and caches the recovery',async t=>{
  const {request}=workerClient(t);
  fetch.mock.mockImplementation(()=>upstreamSong());
  fetch.mock.mockImplementationOnce(()=>new Response('outage',{status:503}));
  assert.deepEqual(await (await request()).json(),song);
  assert.deepEqual(await (await request()).json(),song);
  assert.equal(fetch.mock.callCount(),2);
});

test('song body timeouts are retried once and reported as timeouts',async t=>{
  const {request}=workerClient(t);
  t.mock.method(AbortSignal,'timeout',ms=>{assert.equal(ms,4000);return AbortSignal.abort();});
  fetch.mock.mockImplementation((url,{signal})=>({ok:true,text:async()=>signal.throwIfAborted()}));
  const result=await request();
  assert.equal(result.status,504);
  assert.match((await result.json()).error,/too long/i);
  assert.equal(fetch.mock.callCount(),2);
});

test('song route serves a recent copy during rate limits, then expires it and respects upstream removals',async t=>{
  const {request}=workerClient(t);
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  fetch.mock.mockImplementation(()=>upstreamSong());
  await request();
  now+=16*60*1000;
  fetch.mock.mockImplementation(()=>new Response(null,{status:429,headers:{'Retry-After':'60'}}));
  assert.deepEqual(await (await request()).json(),{...song,cached:true});
  fetch.mock.mockImplementation(()=>new Response(null,{status:503,headers:{'Retry-After':'60'}}));
  assert.deepEqual(await (await request()).json(),{...song,cached:true});
  assert.equal(fetch.mock.callCount(),3);
  now+=45*60*1000;
  const expired=await request();
  assert.equal(expired.status,503);
  assert.match((await expired.json()).error,/trouble loading/);
  fetch.mock.mockImplementation(()=>upstreamSong());
  await request();
  now+=16*60*1000;
  fetch.mock.mockImplementation(()=>new Response(null,{status:410}));
  const removed=await request();
  assert.equal(removed.status,404);
  fetch.mock.mockImplementation(()=>new Response(null,{status:429}));
  const limited=await request();
  assert.equal(limited.status,503);
  assert.match((await limited.json()).error,/limiting requests/);
});

test('song route rejects redirects, unavailable songs and mismatched payloads without retries',async t=>{
  const {request,entries}=workerClient(t);
  fetch.mock.mockImplementationOnce(()=>new Response(null,{status:302,headers:{Location:'https://elsewhere.example/'}}),0);
  fetch.mock.mockImplementationOnce(()=>new Response(null,{status:404}),1);
  fetch.mock.mockImplementationOnce(()=>upstreamSong(12),2);
  for (const [status,message] of [[502,/redirected/],[404,/no longer available/],[502,/unreadable/]]) {
    const result=await request();
    assert.equal(result.status,status);
    assert.match((await result.json()).error,message);
  }
  assert.equal(fetch.mock.callCount(),3);
  assert.equal(entries.size,0);
});

class Element extends EventTarget {
  isConnected=true;
  innerHTML='';
  attributes=new Map();
  setAttribute(name,value){this.attributes.set(name,String(value));}
  getAttribute(name){return this.attributes.get(name)??null;}
  querySelectorAll(selector) {
    assert.equal(selector,'[data-chord-chart]');
    return [...this.innerHTML.matchAll(/data-chord-chart="([^"]+)"/g)].map(match=>({dataset:{chordChart:match[1]}}));
  }
  querySelector(selector) {
    const marker=selector.startsWith('#')?'id="'+selector.slice(1)+'"'
      :selector.startsWith('.')?selector.slice(1):selector.slice(1,-1).split('=')[0];
    if (!this.innerHTML.includes(marker)) return null;
    this.children??=new Map();
    if (!this.children.has(selector)) this.children.set(selector,new Element());
    return this.children.get(selector);
  }
}
const render=()=>new Promise(resolve=>setImmediate(resolve));

test('Songbase catalog retries, defaults to English, and remembers language for browse, search and favorites',async t=>{
  const storage=new Map();
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)}});
  t.after(()=>descriptor?Object.defineProperty(globalThis,'localStorage',descriptor):delete globalThis.localStorage);
  const catalog=[{id:1,title:'Praise',lang:'english'},{id:2,title:'Praise aussi',lang:'français'},{id:3,title:'Merci',lang:'français'},
    {id:4,title:'Bilingual hymn',lang:'e/k'}];
  let unavailable=true;
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.endsWith('english-hymnal-index.json'))return Response.json({songs:{}});
    if(unavailable){unavailable=false;throw Error('Offline');}
    return Response.json(catalog);
  });
  const view=new Element();
  songsView(view);
  const list=view.querySelector('#song-list');
  const language=view.querySelector('#song-language');
  const field=view.querySelector('#song-search');
  const clearSearch=view.querySelector('[data-search-clear]');
  assert.equal(clearSearch.hidden,true);
  assert.match(view.innerHTML,/song-search-tools[^]*id="song-search"[^]*data-library-sync[^]*aria-label="Refresh Songbase library"/);
  assert.doesNotMatch(view.innerHTML,/Check for song updates/);
  await render();
  assert.match(list.innerHTML,/could not load/);
  list.querySelector('[data-song-retry]').onclick();
  await render();
  assert.equal(language.value,'english');
  assert.match(list.innerHTML,/#songs\/1"/);
  assert.doesNotMatch(list.innerHTML,/#songs\/2"/);
  field.value=' pRaIse ';
  field.dispatchEvent(new Event('input'));
  assert.equal(clearSearch.hidden,false);
  assert.doesNotMatch(list.innerHTML,/#songs\/2"/);
  language.value='français';
  language.onchange();
  assert.match(list.innerHTML,/#songs\/2"/);
  assert.doesNotMatch(list.innerHTML,/#songs\/[13]"/);
  let focused=false;
  field.focus=()=>{focused=true;};
  clearSearch.dispatchEvent(new Event('click'));
  assert.equal(field.value,'');
  assert.equal(clearSearch.hidden,true);
  assert.equal(focused,true);
  assert.equal(storage.get('atlcs:guest:song-query'),'""');
  assert.match(list.innerHTML,/#songs\/3"/);
  assert.match(language.innerHTML,/<option value="e\/k">E\/K<\/option>/);
  language.value='e/k';
  language.onchange();
  assert.match(list.innerHTML,/#songs\/4"[^]*<small>E\/K<\/small>/);
  language.value='français';
  language.onchange();

  const reopened=new Element();
  songsView(reopened);
  await render();
  assert.equal(reopened.querySelector('#song-language').value,'français');
  const favoritesOnly=reopened.querySelector('[data-favorites-only]');
  storage.set('atlcs:guest:song-favorites','["1","3"]');
  favoritesOnly.onclick();
  const reopenedList=reopened.querySelector('#song-list');
  assert.match(reopenedList.innerHTML,/#songs\/3"/);
  assert.doesNotMatch(reopenedList.innerHTML,/#songs\/[12]"/);
  const savedLanguage=reopened.querySelector('#song-language');
  savedLanguage.value='all';
  savedLanguage.onchange();
  assert.match(reopenedList.innerHTML,/#songs\/1"/);
});

test('Songbase detail offers retry and can still render and transpose cached lyrics',async t=>{
  let unavailable=true;
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.endsWith('english-hymnal-index.json'))return Response.json({songs:{}});
    if(unavailable){unavailable=false;return Response.json({error:'Songbase took too long to respond.'},{status:504});}
    return Response.json({...song,language:'e/k',lyrics:'#Capo 2\n\n1\n'+song.lyrics+'\n\n2\nExample &quot;',cached:true});
  });
  const view=new Element();
  songsView(view,'303');
  const area=view.querySelector('[data-song]');
  await render();
  assert.match(area.innerHTML,/Songbase took too long/);
  assert.doesNotMatch(area.innerHTML,/href="https?:/);
  area.querySelector('[data-song-retry]').onclick();
  await render();
  assert.match(area.innerHTML,/recently saved copy/);
  assert.match(area.innerHTML,/<p class="muted"><span data-song-language>E\/K<\/span><\/p>/);
  assert.equal((area.innerHTML.match(/data-share-route=/g)||[]).length,1);
  assert.match(area.innerHTML,/data-share-route="#songs\/303"/);
  assert.doesNotMatch(area.innerHTML,/Share hymn #/);
  assert.match(area.innerHTML,/aria-label="Favorite song"[^>]*data-favorite[^>]*><svg/);
  assert.doesNotMatch(area.innerHTML,/Presentation/);
  const lyrics=area.querySelector('.song-lyrics');
  assert.match(lyrics.innerHTML,/Example credit/);
  assert.doesNotMatch(lyrics.innerHTML,/Capo 2/);
  const chords=area.querySelector('[data-song-chords]');
  assert.equal(chords.getAttribute('data-chord-mode'),'off');
  assert.equal(chords.getAttribute('aria-label'),'No chords. Show written chords');
  chords.onclick();
  assert.equal(chords.getAttribute('data-chord-mode'),'written');
  assert.equal(chords.getAttribute('aria-label'),'Written chords. Show all chords');
  assert.match(lyrics.innerHTML,/class="song-comment">Capo 2</);
  assert.match(withoutChordButtons(lyrics.innerHTML),/class="chord">C</);
  assert.doesNotMatch(lyrics.innerHTML,/inferred-chords/);
  const row=area.querySelector('.song-chord-charts');
  assert.equal(row.hidden,false);
  assert.match(row.innerHTML,/Guitar chords/);
  assert.equal(row.querySelectorAll('[data-chord-chart]').length,1);
  chords.onclick();
  assert.equal(chords.getAttribute('data-chord-mode'),'all');
  assert.equal(chords.getAttribute('aria-label'),'All chords. Hide chords');
  assert.match(withoutChordButtons(lyrics.innerHTML),/inferred-chords.*class="chord">C</);
  assert.equal(row.querySelectorAll('[data-chord-chart]').length,1);
  const transposeUp=area.querySelector('[data-transpose-up]');
  const transposeReset=area.querySelector('[data-transpose-reset]');
  transposeUp.onclick();
  transposeUp.onclick();
  assert.equal(transposeReset.textContent,'+2');
  assert.match(withoutChordButtons(lyrics.innerHTML),/inferred-chords.*class="chord">D</);
  assert.match(area.querySelector('[data-song-key]').innerHTML,/<strong>E major<\/strong> <span>Capo 2<\/span>/);
  transposeReset.onclick();
  assert.equal(transposeReset.textContent,'0');
  assert.match(area.querySelector('[data-song-key]').innerHTML,/<strong>D major<\/strong> <span>Capo 2<\/span>/);
  assert.match(withoutChordButtons(area.querySelector('.song-lyrics').innerHTML),/class="chord">C</);
  chords.onclick();
  assert.equal(chords.getAttribute('data-chord-mode'),'off');
  assert.equal(chords.getAttribute('aria-label'),'No chords. Show written chords');
  assert.doesNotMatch(lyrics.innerHTML,/class="chord"|Capo 2/);
  assert.equal(row.hidden,true);
  assert.match(lyrics.innerHTML,/Example credit/);
});

import {songLyrics as interactiveSongLyrics,songVersions} from '../public/song-lyrics.js';
import {inferSongChords} from '../public/song-chords.js';
const withoutChordButtons=html=>html.replace(/<button type="button" class="chord-chart-trigger"[^>]*>(.*?)<\/button>/g,'$1');
const songLyrics=(...args)=>withoutChordButtons(interactiveSongLyrics(...args));
test('Songbase alternate versions remain separate and ordinary comments are retained',()=>{
 const variants=songVersions('### Original tune\n[C]First example\n# credit\n### Alternate tune\n[G]Second example');
 assert.deepEqual(variants,[{label:'Original tune',lyrics:'[C]First example\n# credit\n'},{label:'Alternate tune',lyrics:'[G]Second example'}]);
 assert.deepEqual(songVersions('Single tune\n# credit'),[{label:'Version 1',lyrics:'Single tune\n# credit'}]);
});

test('Songbase lyrics group numbered verses and indent chorus blocks with or without a label',()=>{
  const lyrics='#Capo 2\r\n1\r\n[C]First verse line\r\nSecond verse line\r\n\r\n  [G]Chorus line\r\n    Second chorus line\r\n\r\n10. Last verse line\r\n#(Chorus 2)';
  const html=songLyrics(lyrics,true);
  assert.match(html,/class="song-stanza"><p class="song-comment">Capo 2<\/p><\/div>/);
  assert.match(html,/class="song-stanza song-stanza-numbered"><span class="song-stanza-label">1<\/span><p class="song-line with-chords"><span class="chord-anchor"><span class="chord">C<\/span>F<\/span>irst verse line<\/p><p class="song-line">Second verse line<\/p><\/div>/);
  assert.match(html,/class="song-stanza song-stanza-chorus"><p class="song-line with-chords"><span class="chord-anchor"><span class="chord">G<\/span>/);
  assert.match(html,/<p class="song-line">  Second chorus line<\/p>/);
  assert.match(html,/class="song-stanza-label">10\.<\/span><p class="song-line">Last verse line<\/p>/);
  assert.match(html,/class="song-stanza song-stanza-chorus"><p class="song-comment">\(Chorus 2\)<\/p>/);
  assert.match(songLyrics(lyrics,false),/class="song-stanza-label">1<\/span><p class="song-line">First verse line<\/p><p class="song-line">Second verse line<\/p>/);
});

test('unnumbered paragraphs share the preceding verse number and its chord pattern',()=>{
  const lyrics=[
    'Sung introduction',
    '1\n[C]I sing with joy',
    '[G]Lift up your voice',
    '  [Am]Come and sing',
    '2\nWe sing with hope\nRaise up your song'
  ].join('\n\n');
  const html=songLyrics(lyrics,true,{fillChords:true});
  assert.match(html,/<div class="song-stanza"><p class="song-line">Sung introduction<\/p><\/div>/);
  assert.match(html,/song-stanza-label">1<\/span>[^]*?ing with joy<\/p><div class="song-stanza-gap" aria-hidden="true"><\/div><p class="song-line with-chords"><span class="chord-anchor"><span class="chord">G<\/span>L<\/span>ift up your voice<\/p><\/div>/);
  assert.match(html,/song-stanza-chorus"><p class="song-line with-chords"><span class="chord-anchor"><span class="chord">Am<\/span>/);
  assert.equal((html.match(/inferred-chords/g)||[]).length,2);
  assert.match(html,/inferred-chords"><span class="chord-anchor"><span class="chord">G<\/span>R<\/span>aise up your song/);
});

test('auto-fill matches corresponding verse paragraphs when one verse has an extra paragraph',()=>{
  const lyrics='1\n[C]I sing with joy\n\n[G]Lift up your voice\n\n2\nWe sing with hope\n\nRaise up your song\n\nA different ending has many more words';
  const html=songLyrics(lyrics,true,{fillChords:true});
  assert.equal((html.match(/inferred-chords/g)||[]).length,2);
  assert.match(html,/inferred-chords"><span class="chord-anchor"><span class="chord">G<\/span>R<\/span>aise up your song/);
  assert.match(html,/<p class="song-line">A different ending has many more words<\/p><\/div>$/);
});

test('auto-fill transfers chord positions by syllable within matching verses and choruses',()=>{
  const lyrics=[
    '1\n[C]Sing [G]on and on\n[F]He knows my name',
    '  [Am]Love will [Em]lead me home\n  [G]Hear our hymn of praise',
    '2\nWe lift our voice\n[D]God hears my song',
    'Chorus:\n\nHope will guide me home\nJoin our song of praise',
    '3\n[C]Keep this one\nA much longer lyric in a different meter'
  ].join('\n\n');
  const html=songLyrics(lyrics,true,{fillChords:true,language:'english'});
  assert.equal((html.match(/inferred-chords/g)||[]).length,3);
  assert.match(html,/inferred-chords"><span class="chord-anchor"><span class="chord">C<\/span>W<\/span>e <span class="chord-anchor"><span class="chord">G<\/span>l<\/span>ift our voice/);
  assert.match(html,/class="song-line with-chords"><span class="chord-anchor"><span class="chord">D<\/span>G<\/span>od hears my song/);
  assert.match(html,/inferred-chords"><span class="chord-anchor"><span class="chord">Am<\/span>H<\/span>ope will <span class="chord-anchor"><span class="chord">Em<\/span>g<\/span>uide me home/);
  assert.match(html,/<p class="song-line">A much longer lyric in a different meter<\/p>/);
  assert.doesNotMatch(songLyrics(lyrics,false,{fillChords:true}),/class="chord"|inferred-chords/);
});

test('auto-fill counts separated vowels and syllabic endings and transposes compound chords',()=>{
  const lyrics='1\n[C]We sing [G]a song of praise\n\n2\nTriune love has mingled\n\n  [B7-Em]Sing with me\n\n  Hear my song';
  const html=songLyrics(transpose(lyrics,1),true,{fillChords:true,language:'english'});
  assert.match(html,/inferred-chords"><span class="chord-anchor"><span class="chord">C#<\/span>T<\/span>riune <span class="chord-anchor"><span class="chord">G#<\/span>l<\/span>ove has mingled/);
  assert.match(html,/inferred-chords"><span class="chord-anchor"><span class="chord">C7-Fm<\/span>H<\/span>ear my song/);
});

test('auto-fill tolerates one two-syllable difference in an otherwise matching four-line stanza',()=>{
  const lyrics=[
    '1\n[C]We sing a song\n[D]Our hope is strong\n[E]We lift our voice\n[F]God hears our prayer',
    '2\nThis is the song we sing\nOur hope is strong\nWe lift our voice\nGod hears our prayer',
    '3\nThis is the song we sing\nOur hope is still strong\nWe lift our voice\nGod hears our prayer',
  ].join('\n\n');
  const html=songLyrics(lyrics,true,{fillChords:true,language:'english'});
  assert.equal((html.match(/inferred-chords/g)||[]).length,6);
  assert.match(html,/song-stanza-label">3<\/span><p class="song-line">This is the song we sing/);
});

test('auto-fill recognizes straight and curly apostrophe hymnal elisions in both directions',()=>{
  const abbreviated=[
    "[C]Heav’n and [G]pow’r [Am]meet",
    "[D]O'er the [F]hills we sing",
    "[Em]Ev’ry [G]pray’r is heard",
    "[F]Vict’ry and [C]off’rings of praise"
  ];
  const expanded=[
    '[C]Heaven and [G]power [Am]meet',
    '[D]Over the [F]hills we sing',
    '[Em]Every [G]prayer is heard',
    '[F]Victory and [C]offerings of praise'
  ];
  const withoutChords=lines=>lines.map(line=>line.replace(/\[[^\]]+\]/g,''));
  const infer=(source,target,language='english')=>inferSongChords([
    {number:'1',lines:source},{number:'2',lines:target}
  ],language)[1];
  for(const [source,expected] of [[abbreviated,expanded],[expanded,abbreviated]]){
    const target=withoutChords(expected);
    assert.deepEqual([...infer(source,target).values()],expected);
    const lyrics='1\n'+source.join('\n')+'\n\n2\n'+target.join('\n');
    assert.equal((songLyrics(lyrics,true,{fillChords:true}).match(/inferred-chords/g)||[]).length,4);
    assert.doesNotMatch(songLyrics(lyrics,true),/inferred-chords/);
    assert.equal(infer(source,target,'spanish').size,0);
  }
});

test('auto-fill preserves normal sung syllables as well as optional longer pronunciations',()=>{
  const infer=(source,target)=>inferSongChords([
    {number:'1',lines:[source]},{number:'2',lines:[target]}
  ],'english')[1].get(0);
  // Prayer can be sung in two syllables or contracted to one. The matching
  // onset after prayer should be correct without altering either spelling.
  assert.equal(infer('[C]Sing with [G]hope and [Am]joy','Prayer and hope rise'),'[C]Prayer [G]and hope [Am]rise');
  assert.equal(infer('[C]Sing [G]with hope','Prayer and hope'),'[C]Prayer [G]and hope');
  assert.equal(infer('[C]Sing [G]with hope',"Pray'r and hope"),"[C]Pray'r [G]and hope");
  assert.equal(infer('[C]Heav’n [G]gives hope','Heaven gives hope'),'[C]Heaven [G]gives hope');
  // If both lines already have the same meter, retain ordinary pronunciation.
  assert.equal(infer('[C]Sing with [G]hope and [Am]joy','Heaven gives us hope'),'[C]Heaven [G]gives us [Am]hope');
});

test('auto-fill follows the chord pattern of long numbered verses with consistently close meter',()=>{
  // The nine-line meter of Hidden behind every scene has several one-syllable
  // differences and one two-syllable difference in its unchorded second verse.
  const firstCounts=[8,9,8,8,7,7,7,9,3];
  const secondCounts=[7,8,7,10,8,6,7,8,3];
  const chords=['C','F','C','F','C','F','C','Dm','C'];
  const lines=(counts,word)=>counts.map(count=>Array(count).fill(word).join(' '));
  const first=lines(firstCounts,'sing').map((line,i)=>'['+chords[i]+']'+line+'[G]');
  const second=lines(secondCounts,'hope');
  const different=lines([7,8,7,10,9,6,7,8,3],'light');
  const lyrics=['1\n'+first.join('\n'),'2\n'+second.join('\n'),'3\n'+different.join('\n')].join('\n\n');
  const html=songLyrics(lyrics,true,{fillChords:true,language:'english'});
  const verse2=html.split('song-stanza-label">2</span>')[1].split('song-stanza-label">3</span>')[0];
  const verse3=html.split('song-stanza-label">3</span>')[1];
  assert.equal((verse2.match(/inferred-chords/g)||[]).length,9);
  assert.deepEqual([...verse2.matchAll(/class="chord">([^<]+)<\/span>/g)].map(match=>match[1]),chords.flatMap(chord=>[chord,'G']));
  assert.doesNotMatch(verse3,/inferred-chords/);
  assert.doesNotMatch(songLyrics(lyrics,true),/inferred-chords/);
  // A guide with exact meter outranks a near-meter guide.
  const exact=lines(secondCounts,'pray').map(line=>'[A]'+line);
  const withExact=songLyrics(lyrics+'\n\n4\n'+exact.join('\n'),true,{fillChords:true});
  const preferred=withExact.split('song-stanza-label">2</span>')[1].split('song-stanza-label">3</span>')[0];
  assert.equal((preferred.match(/class="chord">A<\/span>/g)||[]).length,9);
});

test('auto-fill copies repeated lyrics across unequal stanzas when the chord guides agree',()=>{
  const source='1\n[C]Sing with me\n[Dm]Lift your voice';
  const target='2\nOpen your heart\nSing with me\nSing all day';
  const html=songLyrics(source+'\n\n'+target,true,{fillChords:true});
  assert.match(html,/inferred-chords"><span class="chord-anchor"><span class="chord">C<\/span>S<\/span>ing with me/);
  assert.doesNotMatch(songLyrics(source+'\n\n'+target+'\n\n3\n[G]Sing with me',true,{fillChords:true}),/inferred-chords/);
});

test('auto-fill preserves stray lyric brackets and carries spaced chord changes',()=>{
  const lyrics='1\n[D – G - D]Hear my song\n[-F]Join with me\n\n2\n[Sing with me\nHear my song';
  const html=songLyrics(transpose(lyrics,1),true,{fillChords:true});
  assert.match(html,/inferred-chords">\[<span class="chord-anchor"><span class="chord">D# – G# - D#<\/span>S<\/span>ing with me/);
  assert.match(html,/inferred-chords"><span class="chord-anchor"><span class="chord">-F#<\/span>H<\/span>ear my song/);
});

test('hymn search matches printed numbers rather than Songbase IDs',async()=>{
 const {matchesSong}=await import('../public/features/songs.js');
 const song={id:123,title:'Example hymn',hymnNumber:'396'};
 for(const q of ['396','#396','Hymn 396','Hymnal #396','0396','example'])assert.equal(matchesSong(song,q),true,q);
 for(const q of ['123','39','397'])assert.equal(matchesSong(song,q),false,q);
});

test('written and inferred chords expose independently accessible chart buttons',()=>{
  const html=interactiveSongLyrics('1\n[C7-Fm][G/B]Sing with me\n\n2\nSing with me',true,{fillChords:true});
  for(const name of ['C7','Fm','G/B'])assert.ok(html.includes('data-chord-chart="'+name+'"'));
  assert.match(html,/aria-haspopup="dialog"/);
  assert.match(html,/inferred-chords[^]*data-chord-chart="C7"/);
  assert.doesNotMatch(interactiveSongLyrics('[C]Sing',false),/data-chord-chart/);
});

test('auto-fill recognizes a uniquely wrapped melodic phrase in a numbered verse',()=>{
  // Hymn 1086 has seven guide lines and six target lines, with guide lines
  // three and four printed together in the second verse.
  const sourceCounts=[8,5,7,5,7,8,11];
  const targetCounts=[8,7,11,7,8,11];
  const chords=['C','G','Em','D','C','Am','G'];
  const source=sourceCounts.map((count,i)=>'['+chords[i]+']'+Array(count).fill('sing').join(' '));
  const target=targetCounts.map(count=>Array(count).fill('hope').join(' '));
  const infer=lines=>inferSongChords([{number:'1',lines:source},{number:'2',lines}],'english')[1];
  const filled=infer(target);
  assert.equal(filled.size,6);
  assert.deepEqual([...filled.values()].map(line=>[...line.matchAll(/\[([^\]]+)\]/g)].map(match=>match[1])),[['C'],['G'],['Em','D'],['C'],['Am'],['G']]);
  assert.equal(infer(target.map((line,i)=>i===4?line+' hope hope hope':line)).size,0);
});

test('song link lookup distinguishes Songbase IDs and language-specific printed hymnal numbers',async()=>{
  const {lookupItemRoute,itemURL}=await import('../public/item-links.js');
  const {searchSongs}=await import('../public/features/offline-library.js');
  const origin='https://atlcs.app';
  const route='#songs/hymnal/spanish_hymnal/396';
  const songs=[{id:396,title:'ID match',lang:'english',hymnNumber:'1'},{id:123,title:'English hymn',lang:'english',hymnNumber:'396'},{id:999,title:'Spanish hymn',lang:'español',hymnNumber:'396'}];
  assert.equal(lookupItemRoute(itemURL(route,origin),origin),route);
  assert.equal(lookupItemRoute('https://songbase.life/spanish_hymnal/396',origin),route);
  assert.equal(lookupItemRoute('https://songbase.life/396',origin),'#songs/396');
  assert.equal(lookupItemRoute('https://songbase.life.evil/396',origin),null);
  assert.equal(lookupItemRoute('#songs/hymnal/unknown/396',origin),null);
  assert.deepEqual(searchSongs(songs,route).map(s=>s.id),[999]);
  assert.deepEqual(searchSongs(songs,'https://songbase.life/396').map(s=>s.id),[396]);
  assert.deepEqual(searchSongs(songs,'396').map(s=>s.id),[123,999]);
});
