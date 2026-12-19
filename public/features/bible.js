import {bindForm,jsonRequest,protectDialog,protectInput} from './forms.js';
import {saveContent,syncContent} from '../account-content.js';
import {readingPlans,readingProgress,readingProgressRevision,saveReadingProgress,selectReadingPlan,selectedReadingPlan} from './reading-storage.js';
import {api} from '../api.js';
import {abbreviatedBibleBook,bibleBookTextQuery,expandGetRootedReading,matchingBibleBooks,parseReaderPassages} from '../bible-references.js';
import {bibleBookPath,bibleTranslationAbbreviation,bibleTranslations} from '../bible-translations.js';
import {keyboardShortcutsEnabled,openKeyboardHelp,showDialog,bindSearchEnter,deviceAccountId,initialProfile,addFieldClear,get,put,esc,heading,notice,row,empty,icon,searchField,bindSearchClear,iconButton,confirmAction,linkButton} from '../ui.js';
import {biblePassage,lookupItemRoute,readingPlanDestination} from '../item-links.js';
import {verseDialog,wireSavedVerses,wireVerseTools} from './verse-tools.js';
import {downloadTranslation,fetchJSON} from './data.js';
import {openReadingPlanEditor,readingPlanWeekdays} from './reading-plans.js';
import {focusDirectionalItem,itemDirection} from './navigation.js';
import {consumeSearchPhrase,markSearchPhrase,transientSearchMarks} from './search-phrase.js';
export {expandGetRootedReading,parseBibleReference,parseGetRootedReading} from '../bible-references.js';
let booksPromise;
import {getRootedStart,getRootedWeeks} from '../get-rooted-schedule.js';
export {getRootedWeeks};
const dayMilliseconds=86400000;
const dateKey=date=>date.getFullYear()+'-'+String(date.getMonth()+1).padStart(2,'0')+'-'+String(date.getDate()).padStart(2,'0');
const utcDateKey=timestamp=>new Date(timestamp).toISOString().slice(0,10);
const daysSinceMonday=date=>(date.getUTCDay()+6)%7;
const defaultSchedule=getRootedWeeks.flatMap((days,week)=>days.map((reading,day)=>
  [utcDateKey(getRootedStart+(week*7+day)*dayMilliseconds),reading]
));
export function getRootedScheduleEntry(date=new Date()) {
  if(!(date instanceof Date)||!Number.isFinite(date.getTime()))return null;
  const localDay=new Date(Date.UTC(date.getFullYear(),date.getMonth(),date.getDate()));
  const mondayOffset=daysSinceMonday(localDay);
  const monday=new Date(localDay.getTime()-mondayOffset*dayMilliseconds);
  const weekIndex=Math.round((monday.getTime()-getRootedStart)/(7*dayMilliseconds));
  if(weekIndex<0||weekIndex>=getRootedWeeks.length)return null;
  const weekday=mondayOffset;
  const reading=weekday<5?getRootedWeeks[weekIndex][weekday]:'';
  const weekDate=new Date(getRootedStart+weekIndex*7*dayMilliseconds);
  return {date:dateKey(date),weekStart:utcDateKey(weekDate.getTime()),weekday,weekdayName:weekday<5?readingPlanWeekdays[localDay.getUTCDay()]:'Weekend',reading:reading||null,weekIndex};
}
// Legacy completion flags have no recorded time; never manufacture one.
export function scheduleCompletion(value){
  if(!value)return '';
  const date=typeof value==='string'?new Date(value):null;
  const timestamp=date&&Number.isFinite(date.getTime())
    ?'<time datetime="'+esc(date.toISOString())+'">'+esc(new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'}).format(date))+'</time>':'';
  return '<span class="plan-day-progress"><strong>✓ Complete</strong>'+timestamp+'</span>';
}
const chapterMark=(date,book,chapter)=>date+':'+book+':'+chapter;
const dayIsComplete=(chapters,iso,progress)=>chapters.length>0&&chapters.every(({book,chapter})=>Boolean(progress[chapterMark(iso,book,chapter)]));
function completedAt(marks,progress){
  const latest=Math.max(-Infinity,...marks.map(mark=>typeof progress[mark]==='string'?Date.parse(progress[mark]):NaN)
    .filter(Number.isFinite));
  return Number.isFinite(latest)?new Date(latest).toISOString():null;
}
export function scheduleProgress(readings,throughDate,progress){
  let completed=0,total=0;
  for(const [iso,chapters] of readings){
    if(!chapters.length||(throughDate&&iso>throughDate))continue;
    total++;
    if(dayIsComplete(chapters,iso,progress))completed++;
  }
  return {completed,total,ratio:total?completed/total:0};
}
export function scheduleJump(readings,today,progress){
  let missed;
  for(const [iso,chapters] of readings){
    if(iso<today&&(!missed||iso<missed)&&chapters.length&&!dayIsComplete(chapters,iso,progress))missed=iso;
  }
  if(missed)return {date:missed,missed:true};
  return readings.get(today)?.length?{date:today,missed:false}:null;
}
function scheduleDayCompletion(chapters,iso,progress){
  if(!dayIsComplete(chapters,iso,progress))return '';
  // When older marks have different timestamps, the last marked chapter completed the day.
  const marks=chapters.map(({book,chapter})=>chapterMark(iso,book,chapter));
  return scheduleCompletion(completedAt(marks,progress)??true);
}
export function scheduleDayRow(chapters,iso,progress,reading){
  if(!reading)return '<span class="muted">—</span>';
  return '<button class="get-rooted-reading-link" type="button" data-plan-date="'+esc(iso)+'">'+esc(reading)+'</button>'+
    scheduleDayCompletion(chapters,iso,progress);
}
const wordToken=/^[\p{L}\p{M}\p{N}]/u;
function searchTokens(text){
  return text.normalize('NFC').toLowerCase().replace(/[‘’]/gu,"'").replace(/[“”]/gu,'"')
    .match(/[\p{L}\p{M}\p{N}]+(?:'[\p{L}\p{M}\p{N}]+)*|[^\s]/gu)??[];
}
function* searchPhraseSpans(verse,phrase){
  for(let start=verse.indexOf(phrase[0]);start!==-1;start=verse.indexOf(phrase[0],start+1)){
    let pos=start+1;
    let i=1;
    for(;i<phrase.length;i++){
      // Two query words with no punctuation between them can span punctuation in the verse.
      if(wordToken.test(phrase[i-1])&&wordToken.test(phrase[i])){
        while(pos<verse.length&&!wordToken.test(verse[pos]))pos++;
      }
      if(verse[pos]!==phrase[i])break;
      pos++;
    }
    if(i===phrase.length)yield [start,pos];
  }
}
function* searchPhrasePositions(verse,phrase){
  for(const [start] of searchPhraseSpans(verse,phrase))yield start;
}
function biblePhraseRanges(text,query){
  const tokens=[...text.matchAll(/[\p{L}\p{M}\p{N}]+(?:['‘’][\p{L}\p{M}\p{N}]+)*|[^\s]/gu)];
  const phrase=searchTokens(query);
  if(!phrase.length)return [];
  const normalized=tokens.map(token=>searchTokens(token[0])[0]);
  const ranges=[];
  for(const [start,end] of searchPhraseSpans(normalized,phrase)){
    const range=[tokens[start].index,tokens[end-1].index+tokens[end-1][0].length];
    if(ranges.at(-1)?.[1]>range[0])ranges.at(-1)[1]=range[1];
    else ranges.push(range);
  }
  return ranges;
}
function containsSearchPhrase(verse,phrase){return !searchPhrasePositions(verse,phrase).next().done;}
export function bibleTextRanker(query,mode='any'){
  const phrase=searchTokens(query);
  if(!phrase.length)return null;
  const terms=[];
  let leading=[];
  for(const part of query.match(/\S+/gu)??[]){
    const tokens=searchTokens(part);
    if(tokens.some(token=>wordToken.test(token))){
      terms.push([...leading,...tokens]);
      leading=[];
    }else{
      (terms.at(-1)??leading).push(...tokens);
    }
  }
  const termKeys=terms.map(term=>JSON.stringify(term));
  return text=>{
    const verse=searchTokens(text);
    if(containsSearchPhrase(verse,phrase))return 3;
    if(mode==='phrase'||terms.length<2)return 0;
    // Each occurrence may satisfy only one query term, even when a word repeats.
    const positions=new Map(),owners=new Map();
    function assign(index,seen){
      const key=termKeys[index];
      if(!positions.has(key)){
        const term=terms[index],firstWord=Math.max(0,term.findIndex(token=>wordToken.test(token)));
        positions.set(key,[...searchPhrasePositions(verse,term)].map(start=>start+firstWord));
      }
      for(const position of positions.get(key)){
        if(seen.has(position))continue;
        seen.add(position);
        if(!owners.has(position)||assign(owners.get(position),seen)){
          owners.set(position,index);
          return true;
        }
      }
      return false;
    }
    let matched=0;
    for(let i=0;i<terms.length;i++)if(assign(i,new Set()))matched++;
    if(matched===terms.length)return 2;
    return mode==='any'?matched/terms.length:0;
  };
}
function exactBibleSearchPhrase(query,book,text,books){
  if(bibleTextRanker(query,'phrase')?.(text)===3)return query;
  const scope=bibleBookTextQuery(query,books);
  return scope?.book===book&&bibleTextRanker(scope.text,'phrase')?.(text)===3?scope.text:'';
}
// Search the selected book first, while retaining matches for the literal query.
async function searchBibleVerses(query,{books,translation,mode='any',bookIndexes=books.map((_,i)=>i),chapterFilter=()=>true,limit,isCurrent,load}){
  const rank=bibleTextRanker(query,mode);
  if(!rank)return {matches:[],found:0,failed:0};
  const scope=bibleBookTextQuery(query,books);
  const scopedRank=scope&&bibleTextRanker(scope.text,mode);
  const scopedBook=scopedRank&&bookIndexes.includes(scope.book)?scope.book:null;
  const ordered=scopedBook===null?bookIndexes:[scopedBook,...bookIndexes.filter(i=>i!==scopedBook)];
  const buckets=new Map();
  let found=0,failed=0,exact=0;
  for(let offset=0;offset<ordered.length&&exact<=limit&&isCurrent();){
    const batch=ordered.slice(offset,offset+(offset===0&&scopedBook!==null?1:6));
    offset+=batch.length;
    const loaded=await Promise.allSettled(batch.map(i=>load(bibleBookPath(translation,i))));
    if(!isCurrent())break;
    for(const [index,result] of loaded.entries()){
      if(result.status==='rejected'){failed++;continue;}
      const book=batch[index];
      for(const [c,chapter] of result.value.entries()){
        if(!chapterFilter(book,c+1))continue;
        for(const [v,text] of chapter.entries()){
          if(!text)continue;
          const literal=rank(text),scoped=book===scopedBook?scopedRank(text):0;
          const inChapter=book===scopedBook&&scope?.chapter===c+1;
          const citedVerse=inChapter&&scope.verse===v+1;
          const score=Math.max(literal,scoped);
          if(!score&&!citedVerse)continue;
          found++;
          if(score===3)exact++;
          const preferred=scoped>=literal&&scoped>0;
          const locationRank=citedVerse?2:inChapter&&scoped?1:0;
          const key=[locationRank,score,preferred].join(':');
          if(!buckets.has(key))buckets.set(key,{locationRank,score,preferred,items:[]});
          const bucket=buckets.get(key).items;
          if(bucket.length<limit)bucket.push([book,c+1,v+1,text]);
        }
      }
    }
  }
  return {matches:[...buckets.values()].sort((a,b)=>b.locationRank-a.locationRank||b.score-a.score||Number(b.preferred)-Number(a.preferred)).flatMap(bucket=>bucket.items).slice(0,limit),found,failed};
}
// Keep exact linked verse selections (including nonconsecutive verses) and
// their translation, independently of the current reader's search settings.
function linkedBiblePassage(query){
  const route=lookupItemRoute(query);
  return route?.startsWith('#bible/')?biblePassage(route.slice(7)):null;
}
function linkedVerseNumbers(selection,verses){
  if(!verses||selection.some(number=>number>verses.length))return [];
  return [...new Set(selection)].filter(number=>verses[number-1]);
}
function linkedCitation(books,book,chapter,numbers){
  const ranges=[];
  for(const n of numbers){
    const range=ranges.at(-1);
    if(range&&n===range[1]+1)range[1]=n;
    else ranges.push([n,n]);
  }
  return books[book][0]+' '+chapter+':'+ranges.map(([first,last])=>first===last?first:first+'–'+last).join(', ');
}

// App-wide search uses the same reference parser and verse matching as Read.
export async function searchBible(query,{translation=get('bible-translation','rcv'),limit=8,isCurrent=()=>true,load=fetchJSON}={}){
  if(!Object.hasOwn(bibleTranslations,translation))translation='rcv';
  const books=await load('assets/rcv/books.json');
  if(!isCurrent())return {items:[],unavailable:false};
  const item=(book,chapter,numbers,title,copy)=>({
    title,copy:'Bible · '+bibleTranslationAbbreviation(translation)+(copy?' · '+copy:''),
    href:'#bible/'+[translation,book,chapter,numbers.join(',')].join('/'),glyph:'book'
  });
  const linked=linkedBiblePassage(query);
  if(linked){
    const {book,chapter,verses:selection}=linked;
    translation=linked.translation;
    if(!books[book]||chapter>books[book][1])return {items:[],unavailable:false};
    try{
      const verses=(await load(bibleBookPath(translation,book)))[chapter-1];
      if(!isCurrent())return {items:[],unavailable:false};
      const numbers=linkedVerseNumbers(selection,verses);
      return {items:numbers.length?[item(book,chapter,numbers,linkedCitation(books,book,chapter,numbers),verses[numbers[0]-1])]:[],unavailable:false};
    }catch{return {items:[],unavailable:true};}
  }
  const passages=parseReaderPassages(query,books);
  const matches=passages===null?matchingBibleBooks(books,query):[];
  if(passages!==null||matches.length){
    const slices=passages??matches.map(book=>({book,chapter:1}));
    const items=[];
    let unavailable=false;
    const loaded=new Map();
    for(const {book,chapter,first,last} of slices.slice(0,limit)){
      if(!isCurrent())break;
      try{
        if(!loaded.has(book))loaded.set(book,load(bibleBookPath(translation,book)));
        const verses=(await loaded.get(book))[chapter-1];
        if(!verses||first>verses.length||last>verses.length)continue;
        const numbers=[];
        for(let n=first??1;n<=(last??verses.length);n++)if(verses[n-1])numbers.push(n);
        if(!numbers.length)continue;
        const whole=first===undefined&&last===undefined;
        const title=books[book][0]+' '+chapter+(whole?'':':'+numbers[0]+(numbers.length>1?'–'+numbers.at(-1):''));
        items.push(item(book,chapter,whole?[numbers[0]]:numbers,title,verses[numbers[0]-1]));
      }catch{unavailable=true;}
    }
    return {items,unavailable};
  }
  if(query.length<3)return {items:[],unavailable:false};
  const {matches:verses,failed}=await searchBibleVerses(query,{books,translation,limit,isCurrent,load});
  return {items:verses.map(([b,c,v,text])=>({...item(b,c,[v],books[b][0]+' '+c+':'+v,text),searchPhrase:exactBibleSearchPhrase(query,b,text,books)})),unavailable:failed>0};
}
const verseParagraphs=(verses,book,chapter)=>verses.map((text,i)=>text===null?'':'<p data-verse-number="'+(i+1)+'"><sup>'+
  '<b class="bible-verse-number">'+(i+1)+'</b><b class="bible-verse-reference">'+esc(abbreviatedBibleBook(book))+' '+chapter+':'+(i+1)+'</b></sup><span>'+esc(text)+'</span></p>').join('');
const lineSpacings={compact:1.55,standard:1.85,spacious:2.15};
const minVerseSize=14,maxVerseSize=32;
function numberedVerseNodes(container,selector){
  const nodes=[];
  for(const node of container.querySelectorAll(selector))nodes[Number(node.dataset.verseNumber)-1]=node;
  return nodes;
}
export function reading(view,part='',{searchPhrase}={}) {
  const sharedPassage=biblePassage(part);
  const planDestination=readingPlanDestination(part);
  let todayKey=dateKey(new Date());
  const dayFormat=new Intl.DateTimeFormat(undefined,{weekday:'long',month:'long',day:'numeric',timeZone:'UTC'});
  const dayLabel=date=>dayFormat.format(new Date(date+'T00:00:00Z'));
  let rootedEntries=get('get-rooted-schedule',[]);
  let presets=get('preset-reading-plans',[]);
  let explicitPlan=Boolean(planDestination);
  let requestedPlan=planDestination?.plan??selectedReadingPlan();
  let activePlan;
  let bibleBooks;
  const savedTranslation=get('bible-translation','rcv');
  let translation=Object.hasOwn(bibleTranslations,savedTranslation)?savedTranslation:'rcv';
  const translationOptions=Object.entries(bibleTranslations).map(([code,name])=>
    '<option value="'+code+'">'+esc(bibleTranslationAbbreviation(code)+' — '+name)+'</option>').join('');
  const translationControl=attributes=>`<span class="bible-version"><span data-version-label aria-hidden="true">${bibleTranslationAbbreviation(translation)}</span><span aria-hidden="true">⌄</span><select ${attributes}>${translationOptions}</select></span>`;
  function updateTranslationControl(select){
    select.value=translation;
    select.parentElement.querySelector('[data-version-label]').textContent=bibleTranslationAbbreviation(translation);
  }
  view.classList.add('ux-bible-layout');
  view.innerHTML=heading('Bible')+`<div class="ux-bible-controls">
    <div class="reading-page-actions">
      <label class="reading-plan-picker"><select data-reading-plan aria-label="Reading plan" disabled></select></label>
      <button class="button outline plan-add-button" data-new-reading-plan type="button" aria-label="Add custom reading plan" title="Add custom reading plan" disabled>${icon('plus')}</button>
      ${linkButton('Free ebooks','#ebooks','outline bible-ebooks-button','book')}
    </div>
    <section class="panel get-rooted-today" aria-label="Reading plan">
      <div class="get-rooted-copy"><p class="eyebrow" data-plan-today-title></p><strong data-plan-today-label></strong><span class="muted" data-plan-today-date></span><span class="muted" data-plan-today-progress hidden></span></div>
      <div class="get-rooted-tools">
        <button class="button outline" data-view-plan-schedule type="button" disabled aria-label="View schedule" title="View schedule">${icon('calendar')}</button>
        ${deviceAccountId?'<button class="button outline" type="button" data-plan-reminder aria-label="Reading reminder" title="Reading reminder">'+icon('bell')+'</button>':''}
      </div>
      <div class="get-rooted-actions">
        <button class="button primary" data-plan-today type="button" disabled>Read today</button>
        <a class="button outline" data-plan-groups>Join a reading group</a>
      </div>
    </section>
    <aside class="panel ux-bible-sidebar" aria-label="Chapter navigation">
      <h2>Go to chapter</h2><label class="field">Book<select id="book" aria-label="Book"></select></label>
      <label class="field">Chapter<select id="chapter" aria-label="Chapter"></select></label>
      <p class="muted">Choose any book or chapter to continue reading.</p>
    </aside>
    </div>
    <section class="panel verses bible-reader" aria-label="Bible reader">
      <div class="bible-toolbar">
        <div class="bible-navigation">
          <button class="button outline bible-reference" data-passage type="button" disabled><span data-reference>Loading Bible…</span><span aria-hidden="true">⌄</span></button>
          <button class="button outline bible-search-button" data-bible-search type="button" aria-label="Search Bible" disabled><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></svg></button>
          <button class="button outline" data-bible-settings type="button" aria-label="Bible settings" title="Bible settings" aria-haspopup="dialog" disabled>${icon('settings')}</button>
          <button class="button outline bible-arrow" data-reading="-1" type="button" disabled aria-label="Previous chapter">‹</button>
          <button class="button outline bible-arrow" data-reading="1" type="button" disabled aria-label="Next chapter">›</button>
        </div>
      </div>
      <div data-verse-actions class="bible-actions" hidden></div>
      <div class="bible-secondary">${translationControl('data-bible-translation aria-label="Bible translation" disabled')}<button class="button outline bible-saved-button" data-saved type="button" aria-haspopup="dialog" disabled>${icon('bookmark')}Marked verses</button>${iconButton('fullscreen','Full screen Bible',{attributes:'data-bible-fullscreen aria-keyshortcuts="Space" aria-haspopup="dialog" disabled'})}</div>
      <div id="verses" class="block" aria-live="polite"><p>Loading Bible reader…</p></div>
      <div class="bible-completion-controls" hidden>
        <div class="bible-plan-navigation" role="group" aria-label="Reading plan navigation">
          ${iconButton('back','Previous reading',{attributes:'data-previous-plan-reading disabled'})}
          ${iconButton('next','Next reading',{attributes:'data-next-plan-reading disabled'})}
        </div>
        <button class="button primary bible-complete" data-complete type="button" aria-keyshortcuts="R Shift+R" aria-pressed="false"></button>
      </div>
      <div class="reader-steps">
        <button class="button outline" data-reading="-1" type="button" disabled>‹ Previous chapter</button>
        <button class="button outline" data-reading="1" type="button" disabled>Next chapter ›</button>
      </div>
    </section>`;
  const panel=view;
  const reader=panel.querySelector('.bible-reader');
  const book=panel.querySelector('#book');
  const chapter=panel.querySelector('#chapter');
  const verses=panel.querySelector('#verses');
  const translationPicker=panel.querySelector('[data-bible-translation]');
  const settingsButton=panel.querySelector('[data-bible-settings]');
  const presentationButton=panel.querySelector('[data-bible-fullscreen]');
  updateTranslationControl(translationPicker);
  const savedSize=Number(get('bible-size',18));
  let verseSize=Number.isFinite(savedSize)?Math.max(minVerseSize,Math.min(maxVerseSize,savedSize)):18;
  const savedSpacing=get('bible-line-spacing','standard');
  let lineSpacing=Object.hasOwn(lineSpacings,savedSpacing)?savedSpacing:'standard';
  let showVerseNumbers=get('bible-verse-numbers',true)!==false;
  function applyReaderAppearance(){
    verses.style.setProperty('--verse-size',verseSize/16+'rem');
    verses.style.setProperty('--verse-line-height',lineSpacings[lineSpacing]);
    reader.classList.toggle('hide-verse-numbers',!showVerseNumbers);
  }
  applyReaderAppearance();
  const completeButton=panel.querySelector('[data-complete]');
  const completionControls=panel.querySelector('.bible-completion-controls');
  const previousPlanButton=panel.querySelector('[data-previous-plan-reading]');
  const nextPlanButton=panel.querySelector('[data-next-plan-reading]');
  new ResizeObserver(()=>{
    const height=completionControls.offsetHeight;
    reader.style.setProperty('--bible-completion-space',height?height+8+'px':'0px');
  }).observe(completionControls);
  const todayButton=panel.querySelector('[data-plan-today]');
  const scheduleButton=panel.querySelector('[data-view-plan-schedule]');
  const newPlanButton=panel.querySelector('[data-new-reading-plan]');
  const planPicker=panel.querySelector('[data-reading-plan]');
  let refreshVersion=0;

  function chaptersFor(label){
    const chapters=new Map();
    for(const item of expandGetRootedReading(label,bibleBooks)){
      chapters.set(item.book+':'+item.chapter,item);
    }
    return [...chapters.values()];
  }
  function renderToday(){
    const label=activePlan.entries.get(todayKey);
    const progress=panel.querySelector('[data-plan-today-progress]');
    const chapters=label?chaptersFor(label):[];
    const completed=readingProgress(activePlan.id);
    const marked=chapters.filter(({book,chapter})=>completed[chapterMark(todayKey,book,chapter)]).length;
    panel.querySelector('[data-plan-today-title]').textContent=activePlan.name+' · Today’s reading';
    panel.querySelector('[data-plan-today-label]').textContent=label||'No reading scheduled today';
    panel.querySelector('[data-plan-today-date]').textContent=dayLabel(todayKey);
    progress.hidden=!marked;
    progress.textContent=marked===chapters.length&&marked?'✓ Complete':marked?marked+' of '+chapters.length+' chapters marked':'';
    todayButton.disabled=!chapters.length;
    scheduleButton.disabled=!bibleBooks;
  }
  const groupLink=panel.querySelector('[data-plan-groups]');
  let groupPlanId,currentGroupId,groupRequest=0;
  function updateGroupLink(plan){
    const directory='#groups/plan/'+encodeURIComponent(plan.id)+'/'+encodeURIComponent(plan.name);
    function showLink(){
      groupLink.href=currentGroupId?'#messages/'+encodeURIComponent(currentGroupId):directory;
      groupLink.textContent=currentGroupId?'Go to current group':'Join a reading group';
    }
    if(groupPlanId===plan.id){showLink();return;}
    groupPlanId=plan.id;
    currentGroupId=null;
    showLink();
    const request=++groupRequest;
    if(!deviceAccountId||!(initialProfile.communityApproved||initialProfile.admin))return;
    void api('groups?plan='+encodeURIComponent(plan.id)).then(({groups})=>{
      if(request!==groupRequest)return;
      currentGroupId=groups.find(group=>group.joined)?.id;
      showLink();
    }).catch(()=>{if(request===groupRequest)groupPlanId=null;});
  }
  function renderPlanPicker(){
    const published=[
      {id:'get-rooted',name:'Get Rooted',entries:[...defaultSchedule,...rootedEntries]},
      ...presets.map(plan=>({...plan,id:'preset:'+plan.id}))
    ];
    const custom=readingPlans();
    const options=plans=>plans.map(({id,name})=>'<option value="'+esc(id)+'">'+esc(name)+'</option>').join('');
    planPicker.innerHTML='<optgroup label="Preset plans">'+options(published)+'</optgroup>'+
      (custom.length?'<optgroup label="My plans">'+options(custom)+'</optgroup>':'');
    const selected=[...published,...custom].find(plan=>plan.id===requestedPlan)??published[0];
    updateGroupLink(selected);
    planPicker.value=selected.id;
    activePlan={...selected,entries:new Map(selected.entries)};
    renderToday();
  }
  const reminderButton=panel.querySelector('[data-plan-reminder]');
  if(reminderButton)reminderButton.onclick=async()=>{
    const plan=activePlan;
    reminderButton.disabled=true;
    try{
      const {plans,wordsPerMinute=200}=await api('push/reading-plans');
      if(!panel.isConnected||panel.hidden||activePlan.id!==plan.id)return;
      const reminder=plans.find(entry=>entry.plan===plan.id);
      const zone=reminder?.zone??Intl.DateTimeFormat().resolvedOptions().timeZone;
      const dialog=verseDialog(plan.name+' reminder',`<form class="stack" data-reminder-form>
        <label class="check-label"><input type="checkbox" name="enabled">Remind me on reading days</label>
        <label class="field">Reading time (${esc(zone)})<input type="time" name="time" required></label>
        <small>You’ll be reminded five minutes before your reading time, unless that day’s reading is already marked complete and synced to your account.</small>
        <label class="field">Reading speed (words per minute)<input type="number" name="wordsPerMinute" min="1" max="10000" step="1" inputmode="numeric" required></label>
        <small>This customizes the estimated reading duration for all your plans. Default: 200 words per minute.</small>
        <small><a href="#notifications/settings">Notification delivery settings</a></small>
        <p role="status"></p><button class="button primary" type="submit">Save reminder</button></form>`,reminderButton);
      const form=dialog.querySelector('[data-reminder-form]');
      const {enabled,time}=form.elements;
      enabled.checked=Boolean(reminder?.time);
      time.value=reminder?.time??'09:00';
      form.elements.wordsPerMinute.value=wordsPerMinute;
      time.disabled=!enabled.checked;
      enabled.onchange=()=>{time.disabled=!enabled.checked;};
      const guard=protectInput(form);
      protectDialog(dialog,guard);
      form.querySelector('a').onclick=async event=>{
        event.preventDefault();
        if(await guard.discard()){dialog.close();location.hash='notifications';}
      };
      bindForm(form,async data=>{
        await api('push/reading-plans',jsonRequest('PUT',{plan:plan.id,time:data.has('enabled')?data.get('time'):null,zone,wordsPerMinute:Number(data.get('wordsPerMinute'))}));
        guard.saved();
        dialog.close();
        notice(data.has('enabled')?'Reading reminder saved.':'Reading reminder turned off.');
      },{lockFields:true});
    }catch(error){notice(error.message);}
    finally{reminderButton.disabled=false;}
  };
  function selectPlan(id){
    explicitPlan=false;
    requestedPlan=id;
    if(!selectReadingPlan(id))notice('Device storage could not save your selected plan.');
    renderPlanPicker();
  }
  async function refreshSchedules(){
    const version=++refreshVersion;
    todayKey=dateKey(new Date());
    renderToday();
    const requests=[
      ['reading-schedule','entries','get-rooted-schedule',entries=>{rootedEntries=entries;}],
      ['reading-plans','plans','preset-reading-plans',plans=>{presets=plans;}]
    ];
    await Promise.all(requests.map(async ([path,field,storage,apply])=>{
      try{
        const payload=await api(path);
        if(version!==refreshVersion||!Array.isArray(payload[field]))return;
        apply(payload[field]);
        put(storage,payload[field]);
        renderPlanPicker();
      }catch{/* Keep the cached schedules when offline. */}
    }));
  }
  renderPlanPicker();
  let scheduleRefresh=refreshSchedules();
  function refreshPersonal(event){
    if(!panel.isConnected||!event.detail.startsWith('reading-'))return;
    if(!explicitPlan)requestedPlan=selectedReadingPlan();
    renderPlanPicker();
    panel.dispatchEvent(new Event('reading-progress-updated'));
  }
  window.addEventListener('acs-account-content',refreshPersonal);
  panel.addEventListener('panelhide',()=>window.removeEventListener('acs-account-content',refreshPersonal));
  panel.addEventListener('panelshow',()=>{
    window.addEventListener('acs-account-content',refreshPersonal);
    groupPlanId=null;
    refreshPersonal({detail:'reading-progress'});
    scheduleRefresh=refreshSchedules();
  });
  booksPromise??=fetchJSON('assets/rcv/books.json').catch(e=>{booksPromise=null;throw e;});
  booksPromise.then(books=>{
    if (!book.isConnected) return;
    bibleBooks=books;
    renderToday();
    const saved=get('bible',{book:42,chapter:1});
    book.innerHTML=books.map(([name],i)=>'<option value="'+i+'">'+esc(name)+'</option>').join('');
    book.value=books[saved.book]?saved.book:42;
    function navigate(b,c,v,end,selection,targetTranslation=translation,phrase) {
      savePosition();
      setTranslation(targetTranslation);
      book.value=b;
      chapters(c);
      return show({targetVerse:v,scrollToChapter:true,end,selection,searchPhrase:phrase});
    }
    wireSavedVerses(panel.querySelector('[data-saved]'),books,navigate);
    function openPlanReading(plan,date){
      const label=plan.entries.get(date);
      const readingChapters=chaptersFor(label);
      if(readingChapters.length){
        if(!requestedPlan&&plan.id===activePlan.id)selectPlan(plan.id);
        void showReadingPlan(plan,date,label,readingChapters);
      }
      else notice('This reading could not be opened.');
    }
    function openPlanSchedule(plan,restore){
      const today=dateKey(new Date());
      if(today!==todayKey){todayKey=today;renderToday();}
      const weekStart=date=>date.getTime()-date.getUTCDay()*dayMilliseconds;
      const currentWeek=weekStart(new Date(todayKey+'T00:00:00Z'));
      const sundays=new Set([...plan.entries.keys()].map(date=>weekStart(new Date(date+'T00:00:00Z'))));
      const weekFormat=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
      const progress=readingProgress(plan.id);
      const readings=new Map([...plan.entries].filter(([,label])=>label).map(([iso,label])=>[iso,chaptersFor(label)]));
      const percentFormat=new Intl.NumberFormat(undefined,{style:'percent',maximumFractionDigits:1});
      const summaryText=(throughDate,marks)=>{
        const {completed,total,ratio}=scheduleProgress(readings,throughDate,marks);
        return completed+' of '+total+' reading days complete ('+percentFormat.format(ratio)+')';
      };
      const weeks=[...sundays].sort((a,b)=>a-b).map(sunday=>{
        const cells=readingPlanWeekdays.map((weekday,day)=>{
          const dayDate=new Date(sunday+day*dayMilliseconds);
          const iso=utcDateKey(dayDate.getTime()),reading=plan.entries.get(iso);
          const chapters=readings.get(iso)??[];
          const row=scheduleDayRow(chapters,iso,progress,reading);
          const isToday=todayKey===iso;
          return `<div class="get-rooted-day${isToday?' is-today':''}"${isToday?' aria-current="date"':''}>`+'<span>'+weekday+' · '+
            (dayDate.getUTCMonth()+1)+'/'+dayDate.getUTCDate()+'</span><div class="plan-schedule-reading">'+row+'</div></div>';
        }).join('');
        return '<section class="get-rooted-week'+(sunday===currentWeek?' is-current-week':'')+'"><h3>Week of '+
          esc(weekFormat.format(sunday))+'</h3><div class="get-rooted-days">'+cells+'</div></section>';
      }).join('');
      const dialog=verseDialog(plan.name+' schedule','<div class="plan-schedule-summary">'+
        '<p><span>Through today</span><strong data-schedule-through-today></strong></p><p><span>Full plan</span><strong data-schedule-full-plan></strong></p>'+
        '<button class="button outline" type="button" data-plan-date hidden></button></div><div class="get-rooted-schedule-list">'+
        (weeks||'<p class="muted">No readings scheduled.</p>')+'</div>',restore);
      dialog.classList.add('reading-schedule-dialog');
      const throughToday=dialog.querySelector('[data-schedule-through-today]');
      const fullPlan=dialog.querySelector('[data-schedule-full-plan]');
      const shortcut=dialog.querySelector('button[data-plan-date]');
      const updateSummary=marks=>{
        throughToday.textContent=summaryText(today,marks);
        fullPlan.textContent=summaryText(null,marks);
        const jump=scheduleJump(readings,today,marks);
        shortcut.hidden=!jump;
        shortcut.dataset.planDate=jump?.date??'';
        shortcut.textContent=jump?.missed?'Go to oldest missed reading':'Go to today’s reading';
      };
      updateSummary(progress);
      const list=dialog.querySelector('.get-rooted-schedule-list');
      const refreshProgress=()=>{
        const marks=readingProgress(plan.id);
        updateSummary(marks);
        for(const button of list.querySelectorAll('[data-plan-date]')){
          const iso=button.dataset.planDate;
          const completion=scheduleDayCompletion(readings.get(iso)??[],iso,marks);
          const previous=button.nextElementSibling;
          if(completion===previous?.outerHTML)continue;
          previous?.remove();
          if(completion)button.insertAdjacentHTML('afterend',completion);
        }
      };
      panel.addEventListener('reading-progress-updated',refreshProgress);
      dialog.addEventListener('close',()=>panel.removeEventListener('reading-progress-updated',refreshProgress),{once:true});
      dialog.addEventListener('click',event=>{
        const button=event.target.closest('[data-plan-date]');
        if(!button)return;
        dialog.close();
        openPlanReading(plan,button.dataset.planDate);
      });
      const current=list.querySelector('.is-today');
      if(current){
        const row=current.getBoundingClientRect();
        list.scrollTop+=row.top-list.getBoundingClientRect().top+(row.height-list.clientHeight)/2;
      }
    }
    scheduleButton.onclick=()=>openPlanSchedule(activePlan,scheduleButton);
    todayButton.onclick=()=>openPlanReading(activePlan,todayKey);
    planPicker.onchange=()=>{
      selectPlan(planPicker.value);
      if(activePlan.entries.get(todayKey))openPlanReading(activePlan,todayKey);
      else if(reader.classList.contains('is-reading-plan'))void show();
    };
    planPicker.disabled=false;
    newPlanButton.disabled=false;
    newPlanButton.onclick=()=>openReadingPlanEditor(panel,books,todayKey,newPlanButton,plan=>{
      if(!saveContent('reading-plan',plan.id,plan)){
        throw new Error('Device storage could not save this plan.');
      }
      selectPlan(plan.id);
      if(reader.classList.contains('is-reading-plan'))void show();
    });
    function openPassage() {
      const box=verseDialog('Go to passage',`<div class="bible-testaments" role="group" aria-label="Testament"><button class="button outline" data-testament="all">All</button><button class="button outline" data-testament="ot">Old Testament</button><button class="button outline" data-testament="nt">New Testament</button></div><label class="field"><span>Find a book</span><input type="search" data-book-filter placeholder="e.g. John or Romans" autocomplete="off"></label><div class="bible-book-list" data-book-list></div><div class="bible-chapter-heading"><strong data-selected-book></strong><span class="muted">Select chapter</span></div><div class="bible-chapter-grid" data-chapter-grid></div>`);
      let selected=Number(book.value), testament=selected<39?'ot':'nt';
      const filter=box.querySelector('[data-book-filter]');
      addFieldClear(filter);
      function renderBooks() {
        const q=filter.value.trim().toLowerCase();
        box.querySelectorAll('[data-testament]').forEach(el=>el.setAttribute('aria-pressed',String(el.dataset.testament===testament)));
        const preferred=new Set(matchingBibleBooks(books,q));
        const matches=books.map(([name],i)=>({name,i})).filter(({name,i})=>(testament==='all'||(testament==='ot'?i<39:i>=39))&&
          (name.toLowerCase().includes(q)||preferred.has(i)));
        matches.sort((a,b)=>Number(preferred.has(b.i))-Number(preferred.has(a.i)));
        box.querySelector('[data-book-list]').innerHTML=matches.length?matches.map(({name,i})=>'<button type="button" class="button outline" data-book-index="'+i+'" aria-pressed="'+(i===selected)+'">'+esc(name)+'</button>').join(''):'<p class="muted">No matching books.</p>';
      }
      function renderChapters() {
        box.querySelector('[data-selected-book]').textContent=books[selected][0];
        box.querySelector('[data-chapter-grid]').innerHTML=Array.from({length:books[selected][1]},(_,i)=>'<button type="button" class="button outline" data-chapter-index="'+(i+1)+'" aria-pressed="'+(selected===Number(book.value)&&i+1===Number(chapter.value))+'">'+(i+1)+'</button>').join('');
      }
      box.addEventListener('click',e=>{const target=e.target.closest('button');if(!target)return;if(target.dataset.testament){testament=target.dataset.testament;renderBooks();}if(target.dataset.bookIndex!==undefined){selected=Number(target.dataset.bookIndex);renderBooks();renderChapters();box.querySelector('[data-chapter-grid] button')?.focus({preventScroll:true});}if(target.dataset.chapterIndex){box.close();navigate(selected,Number(target.dataset.chapterIndex));}});
      bindSearchEnter(filter,()=>box.querySelector('[data-book-index]'));
      filter.oninput=()=>{if(filter.value.trim())testament='all';renderBooks();};renderBooks();renderChapters();
    }
    panel.querySelector('[data-passage]').disabled=false;
    panel.querySelector('[data-passage]').onclick=openPassage;
    panel.querySelector('[data-bible-search]').disabled=false;
    panel.querySelector('[data-bible-search]').onclick=()=>{
      const searchTranslation=translation;
      const context=new Map();
      const flowing=flowPosition();
      for(const {book:b,chapter:c} of (flowing?[{book:flowing.b,chapter:flowing.c}]:presentation&&openPlan?[openPlan[3][presentation.planIndex??0]]:openPlan?.[3])??[{book:Number(book.value),chapter:Number(chapter.value)}]){
        if(!context.has(b))context.set(b,new Set());
        context.get(b).add(c);
      }
      const bookOptions=(start,end)=>books.slice(start,end).map(([name],index)=>
        '<option value="'+(start+index)+'">'+esc(name)+'</option>').join('');
      const box=verseDialog('Search Bible',`
        <form data-bible-search-form>
          ${searchField('bible-search-query','Reference, verse text, or link',{name:'query',required:true,autofocus:true,placeholder:'Jn 3:16, eternal life, or a Bible link'})}
          <div class="form-grid">
            <label class="field"><span>Match</span><select name="match">
              <option value="any">Any word</option><option value="all">All words</option><option value="phrase">Exact phrase</option>
            </select></label>
            <label class="field"><span>Search in</span><select name="scope">
              <option value="all">Entire Bible</option>
              <option value="current">${openPlan&&!presentation?'Current reading':'Current chapter'}</option>
              <option value="ot">Old Testament</option><option value="nt">New Testament</option>
              <optgroup label="Old Testament books">${bookOptions(0,39)}</optgroup>
              <optgroup label="New Testament books">${bookOptions(39)}</optgroup>
            </select></label>
          </div>
          <button class="button primary">Search</button>
        </form>
        <p class="muted" role="status" data-search-status></p>
        <div class="bible-search-results" data-results></div>`);
      const results=box.querySelector('[data-results]'),status=box.querySelector('[data-search-status]');
      const form=box.querySelector('[data-bible-search-form]');
      if(presentation){
        const state=presentation;
        state.searchBox=box;
        box.addEventListener('close',()=>{if(state.searchBox===box)state.searchBox=null;},{once:true});
        box.addEventListener('keydown',event=>{
          if(event.key==='Escape'){
            state.secondaryEscape=performance.now();
            event.preventDefault();
            box.close();
            return;
          }
        });
        box.addEventListener('cancel',event=>{
          state.secondaryEscape=performance.now();
          event.preventDefault();
          box.close();
        });
      }
      box.addEventListener('keydown',event=>{
        if(event.defaultPrevented||event.isComposing||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
        if(event.key.length===1&&!keyboardShortcutsEnabled())return;
        const direction=itemDirection(event.key);
        if(!direction)return;
        const input=form.elements.query;
        const first=results.firstElementChild;
        if(!first)return;
        if(event.target===input){
          if(event.key!=='ArrowDown')return;
        }else if(!results.contains(event.target))return;
        if(event.target===first&&(direction==='up'||direction==='left')){
          event.preventDefault();
          input.focus();
          return;
        }
        if(focusDirectionalItem(results,direction,{ordered:true,selector:'.bible-result'}))event.preventDefault();
      });
      function openSearchVerse(b,c,v,selection,targetTranslation=translation,phrase){
        box.addEventListener('close',()=>navigate(b,c,v,undefined,selection,targetTranslation,phrase),{once:true});
        box.close();
      }
      let searchVersion=0,searchTimer;
      function scheduleSearch(){
        clearTimeout(searchTimer);
        searchVersion++;
        results.replaceChildren();
        status.textContent='';
        if(!form.elements.query.value.trim())return;
        status.textContent='Searching…';
        searchTimer=setTimeout(()=>{if(box.open)void runSearch('preview');},220);
      }
      bindSearchClear(form.elements.query,form.querySelector('[data-search-clear]'),scheduleSearch);
      form.elements.match.onchange=form.elements.scope.onchange=scheduleSearch;
      box.addEventListener('close',()=>clearTimeout(searchTimer),{once:true});
      function appendResult(b,c,v,text,phrase){
        const result=document.createElement('button');
        result.type='button';
        result.className='bible-result';
        const label=document.createElement('strong');
        label.textContent=books[b][0]+' '+c+':'+v;
        const passage=document.createElement('span');
        passage.textContent=text;
        result.append(label,passage);
        result.onclick=()=>openSearchVerse(b,c,v,undefined,searchTranslation,phrase);
        results.append(result);
      }
      let keyboardSubmit=false,focusRevision=0;
      form.elements.query.addEventListener('blur',()=>{focusRevision++;});
      form.elements.query.addEventListener('keydown',event=>{
        if(event.key!=='Enter'||event.isComposing||event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
        event.preventDefault();
        if(event.repeat)return;
        if(!form.elements.query.value.trim()){
          if(presentation)box.close();
          return;
        }
        keyboardSubmit=true;
        form.requestSubmit();
        keyboardSubmit=false;
      });
      form.onsubmit=event=>{
        event.preventDefault();
        clearTimeout(searchTimer);
        void runSearch(keyboardSubmit?'keyboard':'submit');
      };
      async function runSearch(action){
        const focusFromKeyboard=action==='keyboard',focusToken=++focusRevision;
        const selectFirst=()=>{
          if(focusFromKeyboard&&focusToken===focusRevision&&document.activeElement===form.elements.query)results.querySelector('.bible-result')?.focus();
        };
        const {query,match,scope}=form.elements;
        const q=query.value.trim();
        const seq=++searchVersion;
        const isCurrent=()=>seq===searchVersion&&box.open;
        results.replaceChildren();
        status.textContent='Searching…';
        const linked=linkedBiblePassage(q);
        if(linked){
          const {book:b,chapter:c,verses:selection,translation:targetTranslation}=linked;
          if(!books[b]||c>books[b][1]){status.textContent='That passage does not exist.';return;}
          try{
            const verses=(await fetchJSON(bibleBookPath(targetTranslation,b)))[c-1];
            if(!isCurrent())return;
            const numbers=linkedVerseNumbers(selection,verses);
            if(!numbers.length){status.textContent='That verse is unavailable in this translation.';return;}
            const open=()=>openSearchVerse(b,c,numbers[0],numbers,targetTranslation);
            if(action==='submit'){open();return;}
            const button=document.createElement('button');
            button.type='button';button.className='bible-result';
            button.textContent=linkedCitation(books,b,c,numbers)+' · '+bibleTranslationAbbreviation(targetTranslation);
            button.onclick=open;
            results.append(button);
            status.textContent='Choose a passage.';selectFirst();
          }catch{if(isCurrent())status.textContent='Passage unavailable. Try again.';}
          return;
        }
        const passages=parseReaderPassages(q,books);
        if(passages){
          if(!passages.length){status.textContent='That passage does not exist.';return;}
          try{
            const indexes=[...new Set(passages.map(slice=>slice.book))];
            const data=new Map(await Promise.all(indexes.map(async i=>[i,await fetchJSON(bibleBookPath(searchTranslation,i))])));
            if(!isCurrent())return;
            const selections=[];
            for(const {book,chapter,first,last} of passages){
              const verses=data.get(book)[chapter-1];
              if(!verses||first>verses.length||last>verses.length){
                status.textContent='That verse does not exist.';return;
              }
              const start=first??1,end=last??verses.length;
              const numbers=[];
              for(let v=start;v<=end;v++)if(verses[v-1])numbers.push(v);
              if(!numbers.length){status.textContent='That verse is unavailable in this translation.';return;}
              selections.push({book,chapter,numbers,whole:first===undefined&&last===undefined});
            }
            for(const {book,chapter,numbers,whole} of selections){
              const open=()=>openSearchVerse(book,chapter,whole?undefined:numbers[0],whole||numbers.length===1?undefined:numbers);
              if(selections.length===1&&action==='submit'){open();return;}
              const button=document.createElement('button');
              button.type='button';
              button.className='bible-result';
              button.textContent=books[book][0]+' '+chapter+(whole?'':':'+numbers[0]+(numbers.length>1?'–'+numbers.at(-1):''));
              button.onclick=open;
              results.append(button);
            }
            status.textContent='Choose a passage.';selectFirst();
          }catch{if(isCurrent())status.textContent='Passage unavailable. Try again.';}
          return;
        }
        const matchingBooks=matchingBibleBooks(books,q);
        if(matchingBooks.length===1&&action==='submit'){
          box.close();
          navigate(matchingBooks[0],1);
          return;
        }
        if(matchingBooks.length){
          status.textContent='Choose a book.';
          for(const index of matchingBooks){
            const result=document.createElement('button');
            result.type='button';
            result.className='bible-result';
            result.textContent=books[index][0];
            result.onclick=()=>{box.close();navigate(index,1);};
            results.append(result);
          }
          selectFirst();return;
        }
        if(!bibleTextRanker(q,match.value)){status.textContent='Enter a Bible reference or search text.';return;}
        const withinScope=scope.value;
        const bookIndexes=books.map((_,i)=>i).filter(i=>withinScope==='all'||
          (withinScope==='current'&&context.has(i))||(withinScope==='ot'&&i<39)||
          (withinScope==='nt'&&i>=39)||String(i)===withinScope);
        const limit=100;
        const {matches,found,failed}=await searchBibleVerses(q,{
          books,translation:searchTranslation,mode:match.value,bookIndexes,limit,isCurrent,load:fetchJSON,
          chapterFilter:(book,chapter)=>withinScope!=='current'||context.get(book).has(chapter)
        });
        if(!isCurrent())return;
        for(const [b,c,v,text] of matches)appendResult(b,c,v,text,exactBibleSearchPhrase(q,b,text,books));
        status.textContent=(found>limit?'First '+limit+' matches':found===1?'1 matching verse':found?found+' matching verses':'No matching verses')+
          (failed?' · '+failed+(failed===1?' book unavailable':' books unavailable'):'');
        selectFirst();
      }
    };
    let bookContent;
    let loadedBookPath;
    let version=0;
    let rendered,positionTimer,tools=[];
    let presentation;
    const searchHighlights=transientSearchMarks(verses);
    const referenceLabel=panel.querySelector('[data-reference]');
    const visibleVerseNodes=()=>[...verses.querySelectorAll('[data-verse-number]')].filter(node=>node.getClientRects().length);
    function currentVerse(nodes=visibleVerseNodes()){
      const focused=document.activeElement;
      const port=verses.getBoundingClientRect();
      const top=presentation?port.top:panel.querySelector('.bible-toolbar').getBoundingClientRect().bottom;
      const bottom=presentation?port.bottom:document.querySelector('#page-scroll').getBoundingClientRect().bottom;
      if(nodes.includes(focused)){
        const bounds=focused.getBoundingClientRect();
        if(bounds.bottom>top&&bounds.top<bottom)return focused;
      }
      const selected=nodes.find(node=>node.classList.contains('verse-selected'));
      if(selected)return selected;
      return nodes.find(node=>node.getBoundingClientRect().bottom>top+1)??nodes.at(-1);
    }
    function clearPresentationInsets(){
      verses.style.removeProperty('--bible-center-before');
      verses.style.removeProperty('--bible-center-after');
    }
    function centerPresentationVerse(node){
      if(!presentation||!node?.isConnected)return;
      clearPresentationInsets();
      const desired=()=>{
        const r=node.getBoundingClientRect(),port=verses.getBoundingClientRect();
        return verses.scrollTop+r.top-port.top+r.height/2-verses.clientHeight/2;
      };
      let top=desired();
      if(top<0){
        verses.style.setProperty('--bible-center-before',Math.ceil(-top)+'px');
        top=desired();
      }
      const maximum=verses.scrollHeight-verses.clientHeight;
      if(top>maximum){
        verses.style.setProperty('--bible-center-after',Math.ceil(top-maximum)+'px');
        top=desired();
      }
      verses.scrollTop=Math.max(0,top);
    }
    function displayPresentationChapter(index){
      if(!presentation||!openPlan)return;
      const sections=[...verses.querySelectorAll('.bible-plan-chapter')];
      index=Math.max(0,Math.min(index??0,sections.length-1));
      presentation.planIndex=index;
      sections.forEach((section,i)=>section.classList.toggle('bible-presented-chapter',i===index));
      const item=openPlan[3][index];
      if(item){
        referenceLabel.textContent=books[item.book][0]+' '+item.chapter;
        book.value=item.book;chapters(item.chapter);
        panel.querySelectorAll('[data-reading="-1"]').forEach(button=>button.disabled=item.book===0&&item.chapter===1);
        panel.querySelectorAll('[data-reading="1"]').forEach(button=>button.disabled=item.book===books.length-1&&item.chapter===books[item.book][1]);
      }
    }
    function startChapterFlow(){
      const state=presentation;
      const item=openPlan?openPlan[3][state.planIndex]:rendered;
      if(!item)return;
      const nodes=visibleVerseNodes();
      if(!nodes.length)return;
      state.flow={generation:version,translation,chapters:[{b:item.book??item.b,c:item.chapter??item.c,nodes,tool:tools[openPlan?state.planIndex:0]}],pending:new Set()};
      extendChapterFlow();
    }
    function extendChapterFlow(){
      const state=presentation,flow=state?.flow;
      if(!flow||flow.generation!==version||!state.dialog.open)return;
      const port=verses.getBoundingClientRect();
      for(const direction of [-1,1]){
        const edge=direction<0?flow.chapters[0]:flow.chapters.at(-1);
        const bounds=(direction<0?edge.nodes[0]:edge.nodes.at(-1)).getBoundingClientRect();
        if(edge.section&&(direction<0?port.top-bounds.top:bounds.bottom-port.bottom)>verses.clientHeight*2)continue;
        if(flow.pending.has(direction))continue;
        let b=edge.b,c=edge.c+direction;
        if(c<1){if(!b)continue;b--;c=books[b][1];}
        if(c>books[b][1]){if(b===books.length-1)continue;b++;c=1;}
        flow.pending.add(direction);
        const path=bibleBookPath(flow.translation,b);
        void (path===loadedBookPath&&bookContent?bookContent:fetchJSON(path)).then(data=>{
          if(presentation!==state||state.flow!==flow||version!==flow.generation||!state.dialog.open||!data[c-1])return;
          const section=document.createElement('section');
          section.className='bible-flow-chapter';
          section.innerHTML='<div data-verse-actions class="bible-actions" hidden></div>'+verseParagraphs(data[c-1],b,c);
          const numbered=numberedVerseNodes(section,':scope > p'),nodes=numbered.filter(Boolean);
          if(!nodes.length)return;
          // Preserve the screen coordinate of the existing visible verse,
          // including when replacing synthetic centering padding.
          const anchor=visibleVerseNodes().find(node=>node.getBoundingClientRect().bottom>verses.getBoundingClientRect().top+1);
          const before=anchor?.getBoundingClientRect().top;
          if(direction<0){
            verses.prepend(section);
            verses.style.removeProperty('--bible-center-before');
          }else{
            verses.append(section);
            verses.style.removeProperty('--bible-center-after');
          }
          const tool=wireVerseTools(section,books,b,c,numbered,{translation:flow.translation,
            onSelect(){tools.forEach(other=>{if(other!==tool)other.clear();});}});
          tools.push(tool);
          const entry={b,c,nodes,tool,section};
          if(direction<0)flow.chapters.unshift(entry);else flow.chapters.push(entry);
          if(anchor){
            const old=verses.scrollTop;
            verses.scrollTop+=anchor.getBoundingClientRect().top-before;
            state.initialScroll+=verses.scrollTop-old;
          }
        }).catch(()=>{}).finally(()=>flow.pending.delete(direction));
      }
    }
    function flowPosition(){
      const flow=presentation?.flow;
      if(!flow||flow.generation!==version)return;
      const top=verses.getBoundingClientRect().top;
      for(const entry of flow.chapters){
        const node=entry.nodes.find(node=>node.getBoundingClientRect().bottom>top+1);
        if(node)return {...entry,node};
      }
      const last=flow.chapters.at(-1);
      return {...last,node:last.nodes.at(-1)};
    }
    let presentationFrame=0;
    function scrollPresentation(){
      trackPosition();
      if(presentationFrame)return;
      presentationFrame=requestAnimationFrame(()=>{presentationFrame=0;extendChapterFlow();});
    }
    function dismissPresentation(restore=true){
      const state=presentation;
      if(!state)return;
      const active=flowPosition();
      const target=active?.node??visibleVerseNodes().find(node=>node.getBoundingClientRect().bottom>verses.getBoundingClientRect().top+1);
      const focusedVerse=visibleVerseNodes().find(node=>node===document.activeElement);
      const sameChapter=state.version===version;
      const unchangedScroll=Math.abs(verses.scrollTop-state.initialScroll)<2;
      if(state.dialog.open)savePosition();
      presentation=null;
      if(state.searchBox?.open)state.searchBox.close();
      document.removeEventListener('fullscreenchange',state.fullscreenChanged);
      verses.removeEventListener('scroll',scrollPresentation);
      for(const entry of state.flow?.chapters??[]){
        if(entry.section){entry.tool.clear();entry.section.remove();tools=tools.filter(tool=>tool!==entry.tool);}
      }
      clearPresentationInsets();
      verses.querySelectorAll('.bible-presented-chapter').forEach(section=>section.classList.remove('bible-presented-chapter'));
      if(openPlan){
        const first=openPlan[3][0];
        book.value=first.book;chapters(first.chapter);
        referenceLabel.textContent=openPlan[2];
        panel.querySelectorAll('[data-reading="-1"]').forEach(button=>button.disabled=first.book===0&&first.chapter===1);
        panel.querySelectorAll('[data-reading="1"]').forEach(button=>button.disabled=first.book===books.length-1&&first.chapter===books[first.book][1]);
      }
      state.marker.replaceWith(reader);
      presentationButton.innerHTML=icon('fullscreen');
      presentationButton.setAttribute('aria-label','Full screen Bible');
      presentationButton.title='Full screen Bible';
      presentationButton.disabled=!tools.length;
      if(state.dialog.open)state.dialog.close();
      state.dialog.remove();
      const exiting=state.native&&document.fullscreenElement===document.documentElement?document.exitFullscreen().catch(()=>{}):null;
      if(restore&&!panel.hidden){
        if(!openPlan&&active?.section&&!unchangedScroll){
          book.value=active.b;chapters(active.c);
          const selection=active.tool.numbers(null);
          void show({targetPosition:Number(active.node.dataset.verseNumber),scrollToChapter:true,selection:selection.length?selection:undefined});
          return;
        }
        if(sameChapter&&unchangedScroll)document.querySelector('#page-scroll').scrollTo({top:state.pageScroll,behavior:'instant'});
        else if(target?.isConnected)target.scrollIntoView({block:'start',behavior:'instant'});
        else document.querySelector('#page-scroll').scrollTo({top:state.pageScroll,behavior:'instant'});
        const focus=sameChapter&&unchangedScroll&&state.restoreFocus?.isConnected?state.restoreFocus:
          (focusedVerse?.isConnected?focusedVerse:target?.isConnected?target:presentationButton);
        focus.focus({preventScroll:true});
        void exiting?.then(()=>{
          if(!presentation&&!panel.hidden&&panel.isConnected&&focus.isConnected&&!document.querySelector('dialog[open]'))focus.focus({preventScroll:true});
        });
      }
    }
    async function openPresentation(){
      if(presentation||!tools.length||panel.hidden||!panel.isConnected)return;
      const nodes=visibleVerseNodes();
      const target=nodes.find(node=>node===document.activeElement&&node.classList.contains('verse-selected'))??nodes.find(node=>node.classList.contains('verse-selected'))??currentVerse(nodes);
      const isSelected=target?.classList.contains('verse-selected');
      const planSection=target?.closest('.bible-plan-chapter');
      const planIndex=planSection?[...verses.querySelectorAll('.bible-plan-chapter')].indexOf(planSection):0;
      const dialog=document.createElement('dialog');
      dialog.className='bible-fullscreen';
      dialog.setAttribute('aria-label','Full screen Bible');
      const marker=document.createComment('bible full screen');
      reader.before(marker);
      const state=presentation={dialog,marker,native:document.fullscreenElement===document.documentElement,version,planIndex,
        restoreFocus:document.activeElement,pageScroll:document.querySelector('#page-scroll').scrollTop,initialScroll:0,secondaryEscape:0};
      dialog.append(reader);
      panel.append(dialog);
      if(openPlan)displayPresentationChapter(planIndex);
      presentationButton.innerHTML=icon('x');
      presentationButton.setAttribute('aria-label','Exit full screen Bible');
      presentationButton.title='Exit full screen Bible';
      const root=document.documentElement;
      state.fullscreenChanged=()=>{
        if(presentation!==state||!state.native||document.fullscreenElement)return;
        if((state.secondaryEscape&&performance.now()-state.secondaryEscape<500)||[...document.querySelectorAll('dialog[open]')].some(other=>other!==dialog)){
          state.native=false;
          // WebKit may consume Escape before the search dialog receives it.
          // Close only the search overlay; never discard a note or editor.
          if(state.searchBox?.open)state.searchBox.close();
        }else dismissPresentation();
      };
      dialog.addEventListener('close',()=>{if(presentation===state)dismissPresentation();},{once:true});
      dialog.addEventListener('cancel',event=>{
        event.preventDefault();
        dismissPresentation();
      });
      dialog.addEventListener('keydown',event=>{
        if(!keyboardShortcutsEnabled()||event.defaultPrevented||event.isComposing||event.altKey||event.ctrlKey||event.metaKey||
          event.target.closest('input,textarea,select,[contenteditable]'))return;
        const focused=document.activeElement;
        const verse=focused?.closest('[data-verse-number]');
        const isControl=event.target.closest('button,a');
        const direction=itemDirection(event.shiftKey&&event.key.length===1?event.key.toLowerCase():event.key);
        if(event.key===' '&&!isControl){
          event.preventDefault();
          if(!event.repeat)dismissPresentation();
        }else if(event.key==='/'){
          event.preventDefault();
          if(!event.repeat)panel.querySelector('[data-bible-search]').click();
        }else if(event.key==='?'){
          event.preventDefault();
          if(!event.repeat)openKeyboardHelp('bible');
        }else if(event.key==='Escape'){
          event.preventDefault();
          dismissPresentation();
        }else if((event.key==='Enter'||event.shiftKey&&direction)&&!isControl){
          // Presentation is read-only; keep focus and scrolling available without selecting verses.
          event.preventDefault();
          event.stopPropagation();
        }else if(direction&&!isControl){
          const nodes=visibleVerseNodes();
          const index=nodes.indexOf(verse);
          const next=direction==='first'?nodes[0]:direction==='last'?nodes.at(-1):
            index<0?currentVerse(nodes):nodes[Math.max(0,Math.min(nodes.length-1,index+(['down','right'].includes(direction)?1:-1)))];
          if(next){
            event.preventDefault();
            next.focus({preventScroll:true});
            next.scrollIntoView({block:'nearest'});
          }
        }else if(!event.shiftKey&&event.key==='v'){
          const command=new CustomEvent('bible-action-key',{cancelable:true,detail:{key:event.key,repeat:event.repeat}});
          if(!panel.dispatchEvent(command))event.preventDefault();
        }else if(['PageUp','PageDown'].includes(event.key)&&!isControl){
          event.preventDefault();
          verses.scrollBy({top:verses.clientHeight*(event.key==='PageDown'?.85:-.85),behavior:'instant'});
        }
      },true);
      if(!document.fullscreenElement&&root.requestFullscreen){
        try{await root.requestFullscreen();state.native=true;}catch{}
      }
      if(presentation!==state){
        if(state.native&&document.fullscreenElement===root)document.exitFullscreen().catch(()=>{});
        return;
      }
      document.addEventListener('fullscreenchange',state.fullscreenChanged);
      showDialog(dialog);
      verses.addEventListener('scroll',scrollPresentation,{passive:true});
      if(target){
        if(isSelected)centerPresentationVerse(target);
        else if(target!==nodes[0])target.scrollIntoView({block:'start'});
        target.focus({preventScroll:true});
      }else verses.focus({preventScroll:true});
      state.initialScroll=verses.scrollTop;
      startChapterFlow();
      // Browser fullscreen and mobile viewport changes can settle after the
      // dialog opens. Recenter the initial selection once geometry settles.
      if(isSelected&&target){
        requestAnimationFrame(()=>{
          if(presentation===state&&Math.abs(verses.scrollTop-state.initialScroll)<2){
            centerPresentationVerse(target);
            state.initialScroll=verses.scrollTop;
          }
        });
      }
    }
    presentationButton.onclick=()=>presentation?dismissPresentation():void openPresentation();

    panel.addEventListener('bible-selection-key',event=>{
      if(panel.hidden||presentation||!tools.length)return;
      const {key,direction}=event.detail;
      const selectedTool=tools.find(tool=>tool.hasSelection());
      if(key==='Escape'){
        if(selectedTool?.cancelSelection())event.preventDefault();
        return;
      }
      const focused=document.activeElement;
      const tool=tools.find(tool=>tool.owns(focused))??selectedTool??(presentation&&openPlan?tools[presentation.planIndex]:tools[0]);
      if(direction&&tool.keyboardRange(direction,focused))event.preventDefault();
    });
    panel.addEventListener('bible-action-key',event=>{
      if(panel.hidden)return;
      const {key,shift,repeat}=event.detail;
      if(key==='r'){
        if(!presentation&&!completionControls.hidden&&completeButton.onclick&&!completeButton.disabled){
          event.preventDefault();
          if(!repeat&&(completeButton.getAttribute('aria-pressed')==='true')===Boolean(shift))completeButton.click();
        }
        return;
      }
      if(key==='t'){
        if(!todayButton.disabled){event.preventDefault();if(!repeat)todayButton.click();}
        return;
      }
      const focused=document.activeElement;
      const tool=tools.find(tool=>tool.owns(focused))??tools.find(tool=>tool.hasSelection());
      if(!tool)return;
      const actions={p:'pronunciation',c:'compare',i:'highlight',n:'note',m:'save',y:'copy'};
      if(key==='v'){
        event.preventDefault();
        if(repeat)return;
        const codes=Object.keys(bibleTranslations);
        const next=codes[(codes.indexOf(translation)+1)%codes.length];
        if(presentation){void changeTranslation(next);return;}
        const index=tools.indexOf(tool), numbers=tool.numbers(focused);
        const focus=tool.focusedNumber(focused)||numbers[0];
        void changeTranslation(next,{index,numbers:numbers.length?numbers:[focus],focus});
      }else if(Object.hasOwn(actions,key)){
        event.preventDefault();
        if(!repeat)tool.keyboardAction(actions[key],focused);
      }
    });
    let openPlan;
    function setTranslation(next){
      if(translation===next)return;
      translation=next;
      updateTranslationControl(translationPicker);
      put('bible-translation',next);
    }
    async function changeTranslation(next,selection){
      if(next===translation)return;
      if(presentation&&!selection){
        const node=document.activeElement?.closest('[data-verse-number]')??flowPosition()?.node??currentVerse();
        const index=tools.findIndex(tool=>tool.owns(node));
        if(index>=0){
          const tool=tools[index],numbers=tool.numbers(null),focused=tool.focusedNumber(node);
          selection={index,numbers,focus:focused||numbers[0]};
        }
      }
      const active=presentation&&Math.abs(verses.scrollTop-presentation.initialScroll)>=2?flowPosition():null;
      const selectedEntry=presentation?.flow?.chapters.find(entry=>entry.tool===tools[selection?.index]);
      const position=savePosition();
      if(!openPlan&&(selectedEntry??active)?.section){
        const entry=selectedEntry??active;
        book.value=entry.b;chapters(entry.c);
        if(selection)selection.index=0;
      }else if(openPlan&&selectedEntry?.section)selection=null;
      setTranslation(next);
      const generation=version+1;
      if(openPlan)await showReadingPlan(...openPlan);
      else await show({targetPosition:selection?.focus??position});
      if(selection&&generation===version&&!panel.hidden){
        const tool=tools[selection.index];
        tool?.select(selection.numbers);
        tool?.focusNumber(selection.focus);
        if(presentation)centerPresentationVerse(visibleVerseNodes().find(node=>tool?.owns(node)&&Number(node.dataset.verseNumber)===selection.focus));
      }
    }
    translationPicker.disabled=false;
    translationPicker.onchange=()=>changeTranslation(translationPicker.value);
    settingsButton.disabled=false;
    settingsButton.onclick=()=>{
      const dialog=verseDialog('Bible settings',`<div class="bible-settings-fields">
        <fieldset class="text-size-controls"><legend>Font size</legend>
          <button class="button outline" type="button" data-size-step="-1" aria-label="Decrease font size">−</button>
          <output aria-label="Font size"></output>
          <button class="button outline" type="button" data-size-step="1" aria-label="Increase font size">+</button>
        </fieldset>
        <label class="field"><span>Bible translation</span>${translationControl('name="translation"')}</label>
        <button class="button outline" type="button" data-download-version>Download translation for offline reading</button>
        <p role="status" data-download-status></p>
        <label class="field"><span>Line spacing</span><select name="spacing">
          <option value="compact">Compact</option><option value="standard">Standard</option><option value="spacious">Spacious</option>
        </select></label>
        <label class="check-label"><input type="checkbox" name="verseNumbers"> Show verse numbers</label>
      </div>`,settingsButton);
      const decrease=dialog.querySelector('[data-size-step="-1"]'),increase=dialog.querySelector('[data-size-step="1"]');
      const size=dialog.querySelector('output');
      const versionSelect=dialog.querySelector('[name=translation]');
      const spacing=dialog.querySelector('[name=spacing]');
      const numbers=dialog.querySelector('[name=verseNumbers]');
      function renderSize(){
        const rootSize=parseFloat(getComputedStyle(document.documentElement).fontSize);
        size.value=Math.round(rootSize*verseSize/16*10)/10+' px';
        decrease.disabled=verseSize<=minVerseSize;
        increase.disabled=verseSize>=maxVerseSize;
      }
      renderSize();
      for(const button of [decrease,increase])button.onclick=()=>{
        verseSize=Math.max(minVerseSize,Math.min(maxVerseSize,verseSize+Number(button.dataset.sizeStep)));
        put('bible-size',verseSize);
        applyReaderAppearance();
        renderSize();
      };
      updateTranslationControl(versionSelect);
      const download=dialog.querySelector('[data-download-version]');
      const downloadStatus=dialog.querySelector('[data-download-status]');
      const updateDownload=()=>{
        download.hidden=versionSelect.value==='rcv';
        downloadStatus.textContent=download.hidden?'The Recovery Version is included with the offline app.':'';
      };
      updateDownload();
      download.onclick=async()=>{
        const name=bibleTranslations[versionSelect.value];
        download.disabled=versionSelect.disabled=true;
        downloadStatus.textContent='Preparing '+name+'…';
        try{
          await downloadTranslation(versionSelect.value,count=>{downloadStatus.textContent=name+' · '+count+' of 66 books';});
          downloadStatus.textContent=name+' is available offline.';
        }catch(error){downloadStatus.textContent=error.message+' Download again to resume.';}
        finally{download.disabled=versionSelect.disabled=false;}
      };
      versionSelect.onchange=()=>{
        updateDownload();
        changeTranslation(versionSelect.value);
        updateTranslationControl(versionSelect);
      };
      spacing.value=lineSpacing;
      spacing.onchange=()=>{
        lineSpacing=spacing.value;
        put('bible-line-spacing',lineSpacing);
        applyReaderAppearance();
      };
      numbers.checked=showVerseNumbers;
      numbers.onchange=()=>{
        showVerseNumbers=numbers.checked;
        put('bible-verse-numbers',showVerseNumbers);
        applyReaderAppearance();
      };
    };
    function clearTools(){
      searchHighlights.clear();
      if(presentation)presentation.flow=null;
      for(const tool of Array.isArray(tools)?tools:[tools])tool?.clear();
      tools=[];
    }
    function setReadingPlanMode(enabled){
      reader.classList.toggle('is-reading-plan',enabled);
      completionControls.hidden=true;
      completeButton.onclick=null;
      previousPlanButton.onclick=null;
      nextPlanButton.onclick=null;
    }
    function showCompletion(plan,date,readingChapters){
      const marks=readingChapters.map(({book,chapter})=>chapterMark(date,book,chapter));
      const previousCompletion='previous:'+date;
      const generation=version;
      const dates=[...plan.entries.keys()].sort();
      const hasReading=iso=>chaptersFor(plan.entries.get(iso)).length>0;
      const nextDate=dates.find(iso=>iso>date&&hasReading(iso));
      const previousDate=dates.reverse().find(iso=>iso<date&&hasReading(iso));
      const isComplete=progress=>marks.every(mark=>Boolean(progress[mark]));
      const render=progress=>{
        const checked=isComplete(progress);
        completeButton.setAttribute('aria-pressed',String(checked));
        const label=checked?'Reading complete':'Mark reading complete';
        completeButton.setAttribute('aria-label',label);
        completeButton.textContent=checked?'✓ '+label:label;
      };
      const current=()=>readingProgress(plan.id);
      render(current());
      for(const [button,adjacentDate] of [[previousPlanButton,previousDate],[nextPlanButton,nextDate]]){
        button.disabled=!adjacentDate;
        button.onclick=adjacentDate?()=>openPlanReading(plan,adjacentDate):null;
      }
      completeButton.onclick=async()=>{
        const expected=readingProgressRevision(plan.id,date);
        let progress=current();
        if(isComplete(progress)){
          if(!await confirmAction('Mark this reading incomplete?',{label:'Mark incomplete',danger:true,restore:completeButton})||
            generation!==version)return;
          progress=current();
          progress[previousCompletion]=completedAt(marks,progress)??true;
          for(const mark of marks)delete progress[mark];
        }else{
          const value=progress[previousCompletion]??new Date().toISOString();
          for(const mark of marks)if(!progress[mark])progress[mark]=value;
          delete progress[previousCompletion];
        }
        if(!saveReadingProgress(plan.id,date,progress,expected)){notice('Reading progress changed or could not be saved. Try again.');return;}
        render(progress);
        renderToday();
      };
      completionControls.hidden=false;
    }
    async function showReadingPlan(plan,date,label,readingChapters,{keepPagePosition=false}={}){
      savePosition();
      const generation=++version;
      const planTranslation=translation;
      openPlan=[plan,date,label,readingChapters];
      rendered=null;
      clearTools();
      presentationButton.disabled=!presentation;
      setReadingPlanMode(true);
      const first=readingChapters[0];
      book.value=first.book;chapters(first.chapter);
      panel.querySelector('[data-reference]').textContent=label;
      panel.querySelectorAll('[data-reading="-1"]').forEach(button=>button.disabled=first.book===0&&first.chapter===1);
      panel.querySelectorAll('[data-reading="1"]').forEach(button=>button.disabled=first.book===books.length-1&&first.chapter===books[first.book][1]);
      verses.innerHTML='<p class="muted">Loading the complete daily reading…</p>';
      const bookIndexes=[...new Set(readingChapters.map(item=>item.book))];
      try{
        const loaded=await Promise.all(bookIndexes.map(async index=>[index,await fetchJSON(bibleBookPath(planTranslation,index))]));
        if(generation!==version||!verses.isConnected)return;
        const content=new Map(loaded);
        const sections=readingChapters.map(({book:bookIndex,chapter:chapterNumber})=>{
          const chapterVerses=content.get(bookIndex)?.[chapterNumber-1];
          if(!chapterVerses)throw new Error('Missing chapter '+bookIndex+':'+chapterNumber);
          return '<section class="bible-plan-chapter"><h2>'+esc(books[bookIndex][0])+' '+chapterNumber+'</h2><div data-verse-actions class="bible-actions" hidden></div><div class="bible-plan-verses">'+verseParagraphs(chapterVerses,bookIndex,chapterNumber)+'</div></section>';
        }).join('');
        verses.innerHTML='<div class="bible-plan-intro"><span class="eyebrow">'+esc(plan.name)+' · '+esc(dayLabel(date))+'</span><strong>Complete daily reading · '+esc(label)+'</strong></div>'+sections;
        const chapterSections=[...verses.querySelectorAll('.bible-plan-chapter')];
        tools=chapterSections.map((section,index)=>{
          const chapterNodes=numberedVerseNodes(section,'.bible-plan-verses > p');
          const {book,chapter}=readingChapters[index];
          return wireVerseTools(section,books,book,chapter,chapterNodes,{
            translation:planTranslation,
            onSelect(){tools.forEach((tool,otherIndex)=>{if(otherIndex!==index)tool.clear();});}
          });
        });
        presentationButton.disabled=false;
        if(presentation)displayPresentationChapter(presentation.planIndex);
        showCompletion(plan,date,readingChapters);
        put('bible',{book:first.book,chapter:first.chapter,verse:1});
        if(!panel.hidden){
          if(presentation){clearPresentationInsets();verses.scrollTop=0;startChapterFlow();}
          else if(!keepPagePosition)verses.scrollIntoView({block:'start'});
        }
      }catch{
        if(generation===version)verses.textContent='The complete daily reading could not load. Try again.';
      }
    }
    function savePosition(){
      if(!rendered||panel.hidden||!panel.isConnected)return;
      const active=presentation&&Math.abs(verses.scrollTop-presentation.initialScroll)>=2?flowPosition():null;
      const {b,c,nodes,positionKey}=active?{...active,positionKey:(translation==='rcv'?'':translation+':')+active.b+':'+active.c}:rendered;
      const toolbarBottom=presentation?verses.getBoundingClientRect().top:panel.querySelector('.bible-toolbar').getBoundingClientRect().bottom;
      let low=0,high=nodes.length-1;
      while(low<high){
        const middle=Math.floor((low+high)/2);
        if(nodes[middle].getBoundingClientRect().bottom<=toolbarBottom)low=middle+1;
        else high=middle;
      }
      const v=Number(nodes[low].dataset.verseNumber),positions=get('bible-positions',{});
      if(positions[positionKey]!==v){positions[positionKey]=v;put('bible-positions',positions);}
      const previous=get('bible',{});
      if(previous.verse!==v||previous.book!==b||previous.chapter!==c)put('bible',{book:b,chapter:c,verse:v});
      return v;
    }
    const trackPosition=()=>{
      if(panel.hidden||!rendered)return;
      clearTimeout(positionTimer);
      positionTimer=setTimeout(savePosition,300);
    };
    function watchPosition(){
      document.querySelector('#page-scroll').addEventListener('scroll',trackPosition,{passive:true});
      window.addEventListener('pagehide',savePosition);
    }
    watchPosition();
    panel.addEventListener('panelshow',watchPosition);
    panel.addEventListener('panelhide',()=>{
      clearTimeout(positionTimer);savePosition();
      document.querySelector('#page-scroll').removeEventListener('scroll',trackPosition);
      window.removeEventListener('pagehide',savePosition);
      searchHighlights.clear();
      if(presentation)dismissPresentation(false);
    });
    function chapters(selected) {
      const count=books[Number(book.value)][1];
      chapter.innerHTML=Array.from({length:count},(_,i)=>'<option>'+(i+1)+'</option>').join('');
      chapter.value=Math.min(count,Math.max(1,Number(selected)||1));
    }
    async function show({targetVerse,scrollToChapter=false,chapterEdge,end,targetPosition,selection,searchPhrase,keepPagePosition=false}={}) {
      const b=Number(book.value), c=Number(chapter.value), generation=++version;
      const chapterTranslation=translation,path=bibleBookPath(chapterTranslation,b);
      const positionKey=(chapterTranslation==='rcv'?'':chapterTranslation+':')+b+':'+c;
      const remembered=targetPosition??get('bible-positions',{})[positionKey];
      openPlan=null;
      rendered=null;
      clearTools();
      presentationButton.disabled=!presentation;
      setReadingPlanMode(false);
      if (loadedBookPath!==path||!bookContent) {
        loadedBookPath=path;
        bookContent=fetchJSON(path);
      }
      panel.querySelector('[data-reference]').textContent=books[b][0]+' '+c;
      panel.querySelectorAll('[data-reading="-1"]').forEach(button=>button.disabled=b===0&&c===1);
      panel.querySelectorAll('[data-reading="1"]').forEach(button=>button.disabled=b===books.length-1&&c===books[b][1]);
      try {
        const data=await bookContent;
        if (generation!==version||!verses.isConnected) return;
        verses.innerHTML='<h2>'+esc(books[b][0])+' '+c+'</h2>'+verseParagraphs(data[c-1],b,c);
        const nodes=numberedVerseNodes(verses,':scope > p');
        rendered={b,c,nodes:nodes.filter(Boolean),positionKey};
        tools=[wireVerseTools(panel,books,b,c,nodes,{translation:chapterTranslation,onSelect(){tools.slice(1).forEach(tool=>tool.clear());}})];
        presentationButton.disabled=false;
        const requested=chapterEdge==='start'?1:targetVerse??remembered??1;
        const last=rendered.nodes.at(-1);
        const target=chapterEdge==='end'?last:nodes[requested-1]??nodes.slice(requested).find(Boolean)??last;
        const position=Number(target.dataset.verseNumber);
        if(selection)tools[0].select(selection);
        else if(targetVerse&&end)tools[0].select(Array.from({length:end-targetVerse+1},(_,i)=>targetVerse+i));
        if(!panel.hidden&&searchPhrase&&targetVerse)markSearchPhrase([target.querySelector('span')],searchPhrase,{findRanges:biblePhraseRanges});
        const match=target.querySelector('mark.search-phrase');
        if(targetVerse&&!match)target.classList.add('bible-target');
        const previous=get('bible',{});
        if(previous.verse!==position||previous.book!==b||previous.chapter!==c)put('bible',{book:b,chapter:c,verse:position});
        if(!panel.hidden){
          consumeSearchPhrase(searchPhrase);
          if(match)searchHighlights.arm();
          if(presentation){
            clearPresentationInsets();
            if(targetVerse||selection)centerPresentationVerse(match??target);
            else if(chapterEdge==='end'||position>1)target.scrollIntoView({block:'start'});
            else verses.scrollTop=0;
            target.focus({preventScroll:true});
            startChapterFlow();
          }else if(!keepPagePosition){
            if(match)match.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
            else if(chapterEdge||targetVerse||position>1)target.scrollIntoView({block:'start'});
            else if(scrollToChapter)verses.scrollIntoView({block:'start'});
            if(targetVerse)target.focus({preventScroll:true});
          }
        }
      } catch {
        if (generation===version) {bookContent=null;verses.textContent='This chapter could not load. Change chapter or try again.';}
      }
    }
    chapters(saved.chapter);
    book.addEventListener('change',()=>{chapters(1);show();});
    chapter.addEventListener('change',()=>show());
    panel.querySelectorAll('[data-reading]').forEach(button=>button.addEventListener('click',()=>{
      savePosition();
      const b=Number(book.value);
      const direction=Number(button.dataset.reading);
      const c=Number(chapter.value)+direction;
      if (c<1) {book.value=b-1;chapters(books[b-1][1]);}
      else if (c>books[b][1]) {book.value=b+1;chapters(1);}
      else chapter.value=c;
      show({chapterEdge:'start'});
    }));
    let entryVersion=0;
    function openBibleEntry(initial=false){
      const entry=++entryVersion;
      const planId=requestedPlan??(Object.keys(readingProgress('get-rooted')).length?'get-rooted':null);
      const date=todayKey=dateKey(new Date());
      renderToday();
      function openIncompleteReading(){
        if(panel.hidden||!panel.isConnected||entry!==entryVersion||activePlan.id!==planId)return false;
        const label=activePlan.entries.get(date),readingChapters=chaptersFor(label);
        if(!readingChapters.length||dayIsComplete(readingChapters,date,readingProgress(activePlan.id)))return false;
        void showReadingPlan(activePlan,date,label,readingChapters,{keepPagePosition:true});
        return true;
      }
      if(openIncompleteReading())return;
      if(initial||openPlan?.[1]===date)void show({targetPosition:initial?saved.verse:undefined,keepPagePosition:true});
      if(planId&&(planId==='get-rooted'||planId.startsWith('preset:'))&&(activePlan.id!==planId||!activePlan.entries.get(date))){
        const currentVersion=version;
        void scheduleRefresh.then(()=>{if(currentVersion===version)openIncompleteReading();});
      }
    }
    panel.addEventListener('panelshow',event=>{if(!event.detail?.restoreScroll)openBibleEntry();});
    panel.addEventListener('bibleentry',()=>openBibleEntry());
    panel.addEventListener('reading-progress-updated',()=>{
      if(openPlan)showCompletion(openPlan[0],openPlan[1],openPlan[3]);
    });
    if(sharedPassage&&sharedPassage.chapter<=books[sharedPassage.book][1]){
      const {book:sharedBook,chapter:sharedChapter,verses:selection,translation:sharedTranslation}=sharedPassage;
      const openSharedPassage=phrase=>void navigate(sharedBook,sharedChapter,selection[0],undefined,phrase?undefined:selection,sharedTranslation,phrase);
      openSharedPassage(searchPhrase);
      panel.addEventListener('searchphrase',event=>openSharedPassage(event.detail));
    }else if(planDestination){
      // Explicit links open the requested day even when its reading is already complete.
      const date=planDestination.date??todayKey;
      const openDestination=()=>{
        if(activePlan.id!==planDestination.plan||!chaptersFor(activePlan.entries.get(date)).length)return false;
        openPlanReading(activePlan,date);
        return true;
      };
      if(!openDestination()){
        const generation=version;
        const refresh=planDestination.plan.startsWith('custom:')?syncContent('reading-plan'):scheduleRefresh;
        void refresh.then(()=>{
          if(!panel.isConnected||panel.hidden||generation!==version||!explicitPlan)return;
          if(!openDestination()){
            notice('This scheduled reading is unavailable.');
            void show({targetPosition:saved.verse});
          }
        });
      }
    }else{
      if(part)notice('This Bible passage is unavailable.');
      openBibleEntry(true);
    }
  }).catch(()=>{if (verses.isConnected) verses.textContent='The Bible reader could not load.';});
}
