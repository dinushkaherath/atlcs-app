import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {bibleTextRanker,parseBibleReference} from '../public/features/bible.js';
import {abbreviatedBibleBook,bookIndex,matchingBibleBooks} from '../public/bible-references.js';
import {bibleBookPath,bibleTranslations} from '../public/bible-translations.js';
import {verseReference} from '../public/features/verse-tools.js';
import {pronunciationLookup} from '../public/pronunciations.js';

const books=JSON.parse(await readFile(new URL('../public/assets/rcv/books.json',import.meta.url),'utf8'));

test('verse pronunciation keeps word order, repeated words and dictionary variants',async()=>{
  const entries=JSON.parse(await readFile(new URL('../public/assets/bible-pronunciations.json',import.meta.url),'utf8'));
  const lookup=pronunciationLookup(entries);
  assert.deepEqual(lookup('Abba, ABBA!'),[
    {word:'Abba',variants:['AB-uh','AH-buh']},{word:'ABBA',variants:['AB-uh','AH-buh']}
  ]);
  const words=lookup('For God, Abel Beth Maacah, and Abed‑Nego.');
  assert.deepEqual(words.map(({word})=>word),['For','God','Abel Beth Maacah','and','Abed‑Nego']);
  assert.deepEqual(words[0].variants,[]);
  assert.deepEqual(words[1].variants,['gahd']);
  assert.ok(words[2].variants.length&&words[4].variants.length);
  assert.equal(lookup('Abel, Beth Maacah')[0].word,'Abel');
});

test('verse pronunciation distinguishes names and acrostic labels from common spellings',async()=>{
  const entries=JSON.parse(await readFile(new URL('../public/assets/bible-pronunciations.json',import.meta.url),'utf8'));
  const lookup=pronunciationLookup(entries);
  async function matchingWords(translation,book,chapter,verse,words){
    const chapters=JSON.parse(await readFile(new URL('../public/'+bibleBookPath(translation,book),import.meta.url),'utf8'));
    return lookup(chapters[chapter-1][verse-1],verseReference(books[book][0],chapter,[verse]))
      .filter(({word,variants})=>words.includes(word.toLowerCase())&&variants.length);
  }

  assert.deepEqual(await matchingWords('rcv',42,1,10,['he']),[]); // “He was in the world”
  assert.deepEqual(await matchingWords('csb',24,2,4,['he']),[{word:'He',variants:['hay']}]);
  assert.deepEqual(lookup('He stood on the road. On the road He met On, the son of Peleth.')
    .filter(({word,variants})=>/^(he|on)$/i.test(word)&&variants.length),[{word:'On',variants:['ahn']}]);
  assert.deepEqual(await matchingWords('rcv',0,41,45,['on']),[{word:'On',variants:['ahn']}]);
  assert.deepEqual(await matchingWords('csb',3,16,1,['on']),[{word:'On',variants:['ahn']}]);
  assert.deepEqual(await matchingWords('rcv',25,30,17,['on']),[{word:'On',variants:['ahn']}]);
  assert.deepEqual(await matchingWords('nlt',25,30,17,['on']),[]);
  assert.deepEqual(await matchingWords('rcv',11,17,4,['so']),[{word:'So',variants:['soh']}]);
  assert.deepEqual(await matchingWords('rcv',23,46,25,['no','her']),[{word:'No',variants:['noh']}]);
  assert.deepEqual(await matchingWords('rcv',17,33,31,['mark','job']),[{word:'Job',variants:['johb']}]);
  assert.deepEqual(await matchingWords('rcv',43,15,37,['mark']),[{word:'Mark',variants:['mahrk']}]);
  assert.deepEqual(await matchingWords('nlt',44,6,14,['sin','no']),[]);

  for(const translation of Object.keys(bibleTranslations)){
    const expected=['niv','nlt'].includes(translation)
      ?{word:'Kerub',variants:['KEER-uhb']}
      :{word:'Cherub',variants:['KER-uhb']};
    assert.deepEqual(await matchingWords(translation,14,2,59,['cherub','kerub']),[expected],translation+' Ezra 2:59');
    assert.deepEqual(await matchingWords(translation,15,7,61,['cherub','kerub']),[expected],translation+' Nehemiah 7:61');
  }
  assert.deepEqual(await matchingWords('rcv',25,10,4,['cherub']),[{word:'cherub',variants:['CHAIR-uhb']}]);
});

test('the offline Bible recognizes named books, common abbreviations, and verse ranges',()=>{
  assert.deepEqual(parseBibleReference('Jn 3:16',books),{book:42,chapter:3,first:16,last:undefined});
  assert.deepEqual(parseBibleReference('Rom 8:1–4',books),{book:44,chapter:8,first:1,last:4});
  assert.deepEqual(parseBibleReference('1 Cor 13:4–7',books),{book:45,chapter:13,first:4,last:7});
  assert.deepEqual(parseBibleReference('2 Thess. 3',books),{book:52,chapter:3,first:undefined,last:undefined});
  assert.deepEqual(parseBibleReference('Song of Songs 1:1-2',books),{book:21,chapter:1,first:1,last:2});
  assert.equal(parseBibleReference('eternal life',books),null);
});

test('presentation book abbreviations are complete and resolve to the correct Bible book',()=>{
  assert.equal(abbreviatedBibleBook(42),'John');
  assert.equal(abbreviatedBibleBook(39),'Matt');
  assert.equal(abbreviatedBibleBook(12),'1 Chron');
  assert.equal(abbreviatedBibleBook(16),'Esth');
  assert.equal(abbreviatedBibleBook(21),'S.S.');
  assert.equal(abbreviatedBibleBook(51),'1 Thes');
  assert.equal(abbreviatedBibleBook(45),'1 Cor');
  for(const [index] of books.entries()){
    const label=abbreviatedBibleBook(index);
    assert.equal(bookIndex(books,label),index);
    assert.deepEqual(parseBibleReference(label+' 1:2',books),{book:index,chapter:1,first:2,last:undefined},label);
  }
});

test('Bible reference search accepts book prefixes and gives exact abbreviations precedence',()=>{
  const fuzzy={fuzzy:true};
  for(const [query,name] of [['Mat','Matthew'],['jdg','Judges'],['jud','Jude'],['phm','Philemon']]){
    assert.deepEqual(matchingBibleBooks(books,query).map(index=>books[index][0]),[name]);
    const {book,chapter,first}=parseBibleReference(query+' 1:2',books,fuzzy);
    assert.deepEqual([books[book][0],chapter,first],[name,1,2]);
  }
  const reference=parseBibleReference('Matth. 5:3',books,fuzzy);
  assert.deepEqual([books[reference.book][0],reference.chapter,reference.first],['Matthew',5,3]);
  assert.deepEqual(matchingBibleBooks(books,'Phi').map(index=>books[index][0]),['Philippians','Philemon']);
  assert.equal(parseBibleReference('Phi 1:2',books,fuzzy),null);
  assert.equal(parseBibleReference('Matth 5:3',books),null);
  assert.deepEqual(matchingBibleBooks(books,'eternal life'),[]);
});

test('Bible text search ranks exact phrases ahead of other matches in every mode',()=>{
  const phrase=bibleTextRanker('eternal life','phrase');
  const all=bibleTextRanker('eternal life','all');
  const any=bibleTextRanker('eternal life','any');
  for(const rank of [phrase,all,any])assert.equal(rank('He gives ETERNAL LIFE.'),3);
  assert.equal(phrase('Eternal, life-giving words'),3);
  assert.equal(phrase('Life that is eternal'),0);
  assert.equal(all('Life that is eternal'),2);
  assert.equal(all('Life and peace'),0);
  assert.equal(any('Life that is eternal'),2);
  assert.equal(any('Life and peace'),0.5);
  assert.equal(any('Living eternally'),0);
  assert.equal(bibleTextRanker("God's",'phrase')('God’s love'),3);
  assert.equal(bibleTextRanker('  ','any'),null);
});

test('Bible phrase search requires supplied punctuation at its position',()=>{
  const rank=bibleTextRanker('Peace, be still!','phrase');
  assert.equal(rank('“Peace, be—still!”'),3);
  assert.equal(rank('Peace be still!'),0);
  assert.equal(rank('Peace, be still?'),0);
  assert.equal(rank('Peace be, still!'),0);
  assert.equal(rank('Peace, be still? Peace, be still!'),3);
  assert.equal(bibleTextRanker('"Peace"','phrase')('They said, “Peace”'),3);
  assert.equal(bibleTextRanker('life-giving','phrase')('life giving'),0);
  assert.equal(bibleTextRanker('…','any')('Wait…'),3);
  assert.equal(bibleTextRanker('?','phrase')('Wait!'),0);
});

test('Bible word search keeps punctuation attached to the matching term',()=>{
  const all=bibleTextRanker('peace, joy!','all');
  const any=bibleTextRanker('peace, joy!','any');
  for(const rank of [all,any]){
    assert.equal(rank('Peace, joy!'),3);
    assert.equal(rank('Joy! Love and peace, too.'),2);
    assert.equal(rank('Peace and joy.'),0);
  }
  assert.equal(all('Joy! Peace.'),0);
  assert.equal(any('Joy! Peace.'),0.5);
  assert.equal(bibleTextRanker('peace , joy!','any')('Love, always.'),0);
});

test('Bible default ranks exact, complete and partial matches, counting distinct repeated words',()=>{
  const rank=bibleTextRanker('Jehovah Jehovah');
  assert.equal(rank('Jehovah, Jehovah'),3);
  assert.equal(rank('Jehovah spoke to Jehovah'),2);
  assert.equal(rank('Jehovah spoke'),0.5);
  assert.equal(rank('Jehovahish'),0);
  assert.equal(bibleTextRanker('Jehovah Jehovah','all')('Jehovah spoke'),0);
  assert.equal(bibleTextRanker('Jehovah Jehovah','phrase')('Jehovah spoke to Jehovah'),0);
  const triple=bibleTextRanker('Jehovah Jehovah Jehovah');
  assert.ok(triple('Jehovah spoke to Jehovah')>triple('Jehovah spoke'));
  assert.equal(bibleTextRanker('Jehovah Jehovah,')('Jehovah, spoke'),0.5);
  assert.equal(bibleTextRanker('Jehovah Jehovah,')('Jehovah, spoke to Jehovah'),2);
});

test('the added translations cover all 66 books and retain verse-number gaps',async()=>{
  const loadBook=async(code,index)=>JSON.parse(await readFile(new URL('../public/'+bibleBookPath(code,index),import.meta.url),'utf8'));
  for(const code of Object.keys(bibleTranslations).filter(code=>code!=='rcv')){
    for(const [index,[name,chapterCount]] of books.entries()){
      const chapters=await loadBook(code,index);
      assert.equal(chapters.length,chapterCount,code+' '+name);
      assert.ok(chapters.every(chapter=>typeof chapter.at(-1)==='string'),code+' '+name);
    }
  }
  const esvJohn=await loadBook('esv',42);
  const kjvJohn=await loadBook('kjv',42);
  assert.equal(esvJohn[4][3],null);
  assert.equal(typeof esvJohn[4][4],'string');
  assert.equal(typeof kjvJohn[4][3],'string');
});

test('Bible translations omit footnote labels and note text while retaining articles and supplied words',async()=>{
  const loadBook=async(code,index)=>JSON.parse(await readFile(new URL('../public/'+bibleBookPath(code,index),import.meta.url),'utf8'));
  for(const code of Object.keys(bibleTranslations)){
    for(const [index,[name]] of books.entries()){
      const chapters=await loadBook(code,index);
      for(const [chapter,verses] of chapters.entries()){
        for(const [verse,text] of verses.entries()){
          if(typeof text!=='string')continue;
          const ref=`${code} ${name} ${chapter+1}:${verse+1}`;
          assert.doesNotMatch(text,/Footnotes:|[†‡]|\b\d+:\d+(?:-\d+)?\s+(?:Or |Lit |Other mss|Some mss)/u,ref);
          if(['niv','esv','csb'].includes(code))assert.doesNotMatch(text,/(?:^|\s)[b-z](?=\s|[.,;:!?“”‘’"\)\]]|$)/u,ref);
          if(['nasb','nkjv'].includes(code))assert.doesNotMatch(text,/\[[a-z]{1,2}\]/u,ref);
        }
      }
    }
  }
  const nivJohn=await loadBook('niv',42);
  assert.match(nivJohn[14][1],/he prunes so that/);
  assert.match(nivJohn[14][3],/No branch can bear fruit by itself/);
  const esvGenesis=await loadBook('esv',0);
  assert.match(esvGenesis[3][6],/accepted\? And/);
  assert.match(esvGenesis[3][6],/contrary to you/);
  const csbMark=await loadBook('csb',40);
  assert.match(csbMark[0][3],/for the forgiveness of sins\./);
  const csbCorinthians=await loadBook('csb',46);
  assert.equal(csbCorinthians[12].length,13);
  const rcvJohn=await loadBook('rcv',42);
  assert.match(rcvJohn[14][1],/every \[branch\]/);
});

test('selected verse references collapse adjacent verses and preserve gaps',()=>{
  assert.equal(verseReference('John',1,[4,2,1,3,5]),'John 1:1–5');
  assert.equal(verseReference('1 Corinthians',13,[7,6,4,4]),'1 Corinthians 13:4, 6–7');
});

test('Get Rooted schedule maps the supplied academic-year readings to weekdays',async()=>{
  const {getRootedScheduleEntry,getRootedWeeks,parseGetRootedReading,expandGetRootedReading}=await import('../public/features/bible.js');
  assert.equal(getRootedWeeks.length,36);
  assert.equal(getRootedScheduleEntry(new Date(2026,11,2)).reading,'John 11');
  assert.equal(getRootedScheduleEntry(new Date(2026,11,2)).weekStart,'2026-11-30');
  assert.equal(getRootedScheduleEntry(new Date(2026,7,24)).reading,null);
  assert.equal(getRootedScheduleEntry(new Date(2026,7,25)).reading,'Matt. 1');
  assert.equal(getRootedScheduleEntry(new Date(2026,11,5)).reading,null);
  assert.equal(getRootedScheduleEntry(new Date(2027,4,3)),null);
  assert.deepEqual(parseGetRootedReading('Acts 5–6',books),[{book:43,startChapter:5,endChapter:6,label:'Acts 5–6'}]);
  assert.deepEqual(parseGetRootedReading('2 John & Jude',books),[
    {book:62,startChapter:1,endChapter:1,label:'2 John'},
    {book:64,startChapter:1,endChapter:1,label:'Jude'}
  ]);
  assert.deepEqual(parseGetRootedReading('Philemon',books),[{book:56,startChapter:1,endChapter:1,label:'Philemon'}]);
  assert.deepEqual(expandGetRootedReading('Acts 5–6',books),[
    {book:43,chapter:5,label:'Acts 5–6'},
    {book:43,chapter:6,label:'Acts 5–6'}
  ]);
  assert.deepEqual(expandGetRootedReading('2 John & Jude',books),[
    {book:62,chapter:1,label:'2 John'},
    {book:64,chapter:1,label:'Jude'}
  ]);
});

test('every populated Get Rooted schedule cell resolves to a valid Recovery Version book and chapter',async()=>{
  const {getRootedWeeks,parseGetRootedReading}=await import('../public/features/bible.js');
  const readings=getRootedWeeks.flat().filter(Boolean);
  assert.equal(readings.length,176);
  for(const reading of readings){
    const passages=parseGetRootedReading(reading,books);
    assert.ok(passages.length,`unrecognized schedule reading: ${reading}`);
    for(const passage of passages){
      assert.ok(books[passage.book],`unknown book in ${reading}`);
      assert.ok(passage.startChapter>=1&&passage.endChapter<=books[passage.book][1],`invalid chapter range in ${reading}`);
    }
  }
});


test('schedule displays one completion for the whole reading and preserves legacy chapter marks',async()=>{
  const {scheduleCompletion,scheduleDayRow}=await import('../public/features/bible.js');
  const stamp='2026-12-03T14:15:00.000Z';
  assert.equal(scheduleCompletion(false),'');
  assert.match(scheduleCompletion(true),/✓ Complete/);
  assert.doesNotMatch(scheduleCompletion(true),/<time/);
  assert.match(scheduleCompletion(stamp),/datetime="2026-12-03T14:15:00.000Z"/);
  const date='2026-12-03';
  const chapters=[{book:42,chapter:11},{book:42,chapter:12}];
  const partial={[date+':42:11']:stamp};
  assert.doesNotMatch(scheduleDayRow(chapters,date,partial,'John 11–12'),/✓ Complete/);
  const html=scheduleDayRow(chapters,date,{...partial,[date+':42:12']:'2026-12-03T14:00:00.000Z'},'John 11–12');
  assert.match(html,/John 11–12<\/button><span class="plan-day-progress"><strong>✓ Complete/);
  assert.match(html,/datetime="2026-12-03T14:15:00.000Z"/);
  assert.equal((html.match(/✓ Complete/g)||[]).length,1);
  assert.doesNotMatch(scheduleDayRow(chapters,date,{[date+':42:11']:true,[date+':42:12']:true},'John 11–12'),/<time/);
});

test('schedule progress counts whole reading days through today and across the full plan',async()=>{
  const {scheduleProgress}=await import('../public/features/bible.js');
  const readings=new Map([
    ['2026-08-24',[]],
    ['2026-08-25',[{book:39,chapter:1}]],
    ['2026-08-26',[{book:39,chapter:2}]],
    ['2026-08-27',[{book:39,chapter:3},{book:39,chapter:4}]],
    ['2026-08-28',[{book:39,chapter:5}]]
  ]);
  const marks={'2026-08-25:39:1':true,'2026-08-27:39:3':true,'2026-08-28:39:5':true};
  assert.deepEqual(scheduleProgress(readings,'2026-08-24',marks),{completed:0,total:0,ratio:0});
  assert.deepEqual(scheduleProgress(readings,'2026-08-27',marks),{completed:1,total:3,ratio:1/3});
  assert.deepEqual(scheduleProgress(readings,null,marks),{completed:2,total:4,ratio:1/2});
  marks['2026-08-27:39:4']=true;
  assert.deepEqual(scheduleProgress(readings,'2026-08-27',marks),{completed:2,total:3,ratio:2/3});
  assert.deepEqual(scheduleProgress(readings,null,marks),{completed:3,total:4,ratio:3/4});
});

test('schedule shortcut opens the oldest missed reading, then falls back to today',async()=>{
  const {scheduleJump}=await import('../public/features/bible.js');
  const chapters=[{book:39,chapter:1},{book:39,chapter:2}];
  const readings=new Map([
    ['2026-12-03',chapters],
    ['2026-12-01',chapters],
    ['2026-12-02',[]],
    ['2026-11-30',chapters],
    ['2026-12-04',chapters]
  ]);
  const marks={'2026-12-01:39:1':true,'2026-11-30:39:1':true};
  assert.deepEqual(scheduleJump(readings,'2026-12-03',marks),{date:'2026-11-30',missed:true});
  marks['2026-11-30:39:2']=true;
  assert.deepEqual(scheduleJump(readings,'2026-12-03',marks),{date:'2026-12-01',missed:true});
  marks['2026-12-01:39:2']=true;
  assert.deepEqual(scheduleJump(readings,'2026-12-03',marks),{date:'2026-12-03',missed:false});
  assert.equal(scheduleJump(readings,'2026-12-02',marks),null);
});
