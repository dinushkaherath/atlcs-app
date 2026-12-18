const abbreviations=[
  'ge gen gn','ex exo','lev lv','nu num nm','deut dt','josh jos','judg jdg','ru rth',
  '1sa 1sam','2sa 2sam','1ki 1kgs','2ki 2kgs','1ch 1chr','2ch 2chr','ezr','neh','est','jb','ps psa psalm','pr prov','ecc eccl','song sos cant songofsolomon',
  'isa is','jer je','lam','ezek eze','dan dn','hos ho','jl','am','ob obad','jon','mic mi','nah na','hab','zeph zep','hag','zech zec','mal',
  'mt mat matt','mk mrk','lk luk','jn joh','ac act','ro rom','1co 1cor','2co 2cor','gal ga','eph','phil php','col','1th 1thes 1thess','2th 2thes 2thess',
  '1ti 1tim','2ti 2tim','tit','phm philem','heb','jas jam','1pe 1pet','2pe 2pet','1jn 1joh','2jn 2joh','3jn 3joh','jud','rev re'
];
// Book labels used by the official text-only Recovery Version index:
// https://text.recoveryversion.bible/
const displayBookNames=[
  'Gen','Exo','Lev','Num','Deut','Josh','Judg','Ruth',
  '1 Sam','2 Sam','1 Kings','2 Kings','1 Chron','2 Chron','Ezra','Neh','Esth','Job','Psa','Prov','Eccl','S.S.',
  'Isa','Jer','Lam','Ezek','Dan','Hosea','Joel','Amos','Obad','Jonah','Micah','Nahum','Hab','Zeph','Hag','Zech','Mal',
  'Matt','Mark','Luke','John','Acts','Rom','1 Cor','2 Cor','Gal','Eph','Phil','Col','1 Thes','2 Thes',
  '1 Tim','2 Tim','Titus','Philem','Heb','James','1 Pet','2 Pet','1 John','2 John','3 John','Jude','Rev'
];
export const abbreviatedBibleBook=index=>displayBookNames[index];
const bookKey=value=>value.toLowerCase().replace(/[.\s]/g,'');

export function parseGetRootedReading(label,books,{strict=false}={}) {
  if(!label||!Array.isArray(books))return [];
  const parts=label.split(/\s*&\s*|\s*;\s*/).map(part=>part.trim());
  const passages=parts.map(part=>{
    const match=part.match(/^(.+?)\s+(\d+)(?:\s*[—–-]\s*(\d+))?$/u);
    if(match){
      const book=bookIndex(books,match[1]),startChapter=Number(match[2]),endChapter=Number(match[3]??match[2]);
      if(book<0||startChapter<1||endChapter<startChapter||endChapter>books[book][1])return null;
      return {book,startChapter,endChapter,label:part};
    }
    const book=bookIndex(books,part);
    if(book>=0&&books[book][1]===1)return {book,startChapter:1,endChapter:1,label:part};
    return null;
  }).filter(Boolean);
  return strict&&passages.length!==parts.length?[]:passages;
}
export function expandGetRootedReading(label,books) {
  return parseGetRootedReading(label,books).flatMap(passage=>
    Array.from({length:passage.endChapter-passage.startChapter+1},(_,index)=>({
      book:passage.book,chapter:passage.startChapter+index,label:passage.label
    }))
  );
}
export function bookIndex(books,value){
  const key=bookKey(value);
  return books.findIndex(([name],i)=>bookKey(name)===key||(displayBookNames[i]&&bookKey(displayBookNames[i])===key)||abbreviations[i]?.split(' ').includes(key));
}
export function matchingBibleBooks(books,value){
  const exact=bookIndex(books,value);
  if(exact!==-1)return [exact];
  const key=bookKey(value);
  if(key.length<3)return [];
  return books.flatMap(([name],i)=>bookKey(name).startsWith(key)?[i]:[]);
}
// A book name followed by text is a scoped text search, not part of the phrase.
export function bibleBookTextQuery(value,books){
  const query=value.trim();
  const boundaries=[...query.matchAll(/\s+/gu)];
  for(const boundary of boundaries.reverse()){
    const prefix=query.slice(0,boundary.index);
    const name=prefix.replace(/:$/u,'');
    // Avoid treating ordinary 'is' and 'am' as unmarked book abbreviations.
    if(/^(?:is|am)$/iu.test(prefix))continue;
    const book=bookIndex(books,name);
    const text=query.slice(boundary.index+boundary[0].length).trim();
    if(book>=0&&text)return {book,text};
    if(/\d$/u.test(prefix)){
      const ref=parseBibleReference(prefix,books);
      if(ref&&ref.last===undefined&&ref.chapter>=1&&ref.chapter<=books[ref.book][1]&&(ref.first===undefined||ref.first>=1)){
        return {book:ref.book,chapter:ref.chapter,verse:ref.first,text};
      }
    }
  }
  return null;
}
function bookRange(value,books,{fuzzy=false,singleChapterVerses=true}={}){
  const match=value.trim().match(/^(.+?)[.\s]*(\d+)(?:\s*[:.]\s*(\d+))?(?:\s*[–—-]\s*(\d+)(?:\s*[:.]\s*(\d+))?)?$/u);
  if(!match)return null;
  const candidates=fuzzy?matchingBibleBooks(books,match[1]):[bookIndex(books,match[1])];
  if(candidates.length!==1||candidates[0]<0)return null;
  const book=candidates[0];
  let chapter=Number(match[2]),first=match[3]===undefined?undefined:Number(match[3]);
  let endChapter=chapter,last;
  const end=match[4]===undefined?undefined:Number(match[4]);
  if(singleChapterVerses&&books[book][1]===1&&first===undefined){
    if(match[5]!==undefined)return null;
    first=chapter;
    chapter=endChapter=1;
    last=end;
  }else if(match[5]!==undefined){
    if(first===undefined)return null;
    endChapter=end;
    last=Number(match[5]);
  }else if(end!==undefined){
    if(first===undefined)endChapter=end;
    else last=end;
  }
  return {book,chapter,endChapter,first,last};
}

export function parseBibleReference(value,books,options){
  const range=bookRange(value,books,options);
  if(!range||range.chapter!==range.endChapter)return null;
  const {book,chapter,first,last}=range;
  return {book,chapter,first,last};
}

// Expand a reader request into ordered chapter slices. The schedule editors
// keep their own whole-chapter and verse-only input conventions.
export function parseReaderPassages(value,books){
  const ranges=[];
  let previous;
  for(const [index,raw] of value.trim().split(/([,;&])/u).entries()){
    if(index%2){previous=raw;continue;}
    let part=raw.trim();
    const prior=ranges.at(-1);
    if(prior&&/^\d+(?:\s*[:.–—-]|$)/u.test(part)){
      const sameChapter=previous===','&&prior.last!==undefined&&!/^\d+\s*[:.]/u.test(part);
      part=books[prior.book][0]+' '+(sameChapter?prior.chapter+':':'')+part;
    }
    const range=bookRange(part,books,{fuzzy:true});
    if(!range){
      const book=bookIndex(books,part);
      if(book<0||books[book][1]!==1&&!/[;&]/u.test(value))return null;
      for(let chapter=1;chapter<=books[book][1];chapter++)ranges.push({book,chapter});
      continue;
    }
    const {book,chapter,endChapter,first}=range;
    const last=range.last??first;
    if(chapter<1||endChapter<chapter||endChapter>books[book][1]||
       first===0||last===0||endChapter===chapter&&last<first)return [];
    for(let c=chapter;c<=endChapter;c++){
      ranges.push({book,chapter:c,first:c===chapter?first:undefined,last:c===endChapter?last:undefined});
    }
  }
  return ranges;
}
