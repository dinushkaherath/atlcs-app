import {parseBibleReference} from './bible-references.js';

export const scriptureReferenceLimit=300;
export const scriptureScheduleLimit=90;
export const scriptureVersesPerDayLimit=20;

const referenceLabel=(books,book,chapter,first,last)=>
  books[book][0]+' '+chapter+':'+first+(last===first?'':'–'+last);

export function isScriptureDate(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||value.startsWith('0000'))return false;
  const time=Date.parse(value+'T00:00:00Z');
  return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value;
}

export function scriptureDateOffset(date,days){
  const value=new Date(date+'T00:00:00Z');
  value.setUTCDate(value.getUTCDate()+days);
  return value.toISOString().split('T')[0];
}

export async function splitScriptureRange(from,through,versesPerDay,asset){
  if(!Number.isInteger(versesPerDay)||versesPerDay<1||versesPerDay>scriptureVersesPerDayLimit){
    throw new Error('Choose 1 to '+scriptureVersesPerDayLimit+' verses per day.');
  }
  const books=await asset('books');
  function endpoint(value){
    const ref=parseBibleReference(value,books,{fuzzy:true,singleChapterVerses:false});
    if(!ref||ref.last!==undefined||ref.chapter<1||ref.chapter>books[ref.book][1]||ref.first===0){
      throw new Error('Enter a chapter or verse for each end of the range.');
    }
    return ref;
  }
  const start=endpoint(from),end=endpoint(through);
  if(end.book<start.book||end.book===start.book&&end.chapter<start.chapter){
    throw new Error('Choose an ending passage at or after the start.');
  }

  const days=[];
  let remaining=0,day;
  for(let book=start.book;book<=end.book;book++){
    const chapters=await asset(book);
    const firstChapter=book===start.book?start.chapter:1;
    const lastChapter=book===end.book?end.chapter:chapters.length;
    for(let chapter=firstChapter;chapter<=lastChapter;chapter++){
      const verseCount=chapters[chapter-1].length;
      const first=book===start.book&&chapter===start.chapter?start.first??1:1;
      const last=book===end.book&&chapter===end.chapter?end.first??verseCount:verseCount;
      if(first>verseCount||last>verseCount)throw new Error('Choose an existing verse in '+books[book][0]+' '+chapter+'.');
      if(last<first)throw new Error('Choose an ending passage at or after the start.');
      for(let verse=first;verse<=last;){
        if(!remaining){
          if(days.length===scriptureScheduleLimit)throw new Error('Choose a shorter range or schedule more verses per day. The limit is '+scriptureScheduleLimit+' days.');
          days.push(day=[]);
          remaining=versesPerDay;
        }
        const size=Math.min(remaining,last-verse+1);
        day.push(referenceLabel(books,book,chapter,verse,verse+size-1));
        remaining-=size;
        verse+=size;
      }
    }
  }
  return days.map(day=>day.join('; '));
}

export async function resolveScripture(value,asset){
  const structured=value!==null&&typeof value==='object';
  const reference=structured?value.reference:value;
  const custom=structured?value.custom:null;
  if(typeof reference!=='string'||reference.length>scriptureReferenceLimit||!reference.trim()){
    throw new Error('Enter a Bible passage of up to '+scriptureReferenceLimit+' characters.');
  }
  const books=await asset('books');
  const ranges=reference.split(';').map(part=>parseBibleReference(part,books,{fuzzy:true}));
  if(structured&&(!Array.isArray(custom)||custom.length!==ranges.length||
    !custom.every(line=>typeof line==='string'&&line.length<=4000)||custom.join('').length>16000)){
    throw new Error('Provide one optional text per reference, up to 4,000 characters each and 16,000 per day.');
  }
  if(ranges.some(range=>!range?.first||range.chapter<1||range.chapter>books[range.book][1])){
    throw new Error('Enter verses or ranges such as John 3:16–17; Romans 8:28.');
  }
  let count=0;
  const passages=[];
  for(const {book,chapter,first,last=first} of ranges){
    count+=last-first+1;
    if(last<first||count>scriptureVersesPerDayLimit)throw new Error('Choose up to '+scriptureVersesPerDayLimit+' verses per day.');
    const verses=(await asset(book))[chapter-1];
    if(last>verses.length)throw new Error('Choose an existing verse in '+books[book][0]+' '+chapter+'.');
    passages.push({
      reference:referenceLabel(books,book,chapter,first,last),
      text:custom?.[passages.length].trim()||verses.slice(first-1,last).join(' ')
    });
  }
  const canonical=passages.map(passage=>passage.reference).join('; ');
  if(canonical.length>scriptureReferenceLimit)throw new Error('Shorten the passage list to '+scriptureReferenceLimit+' characters.');
  return {reference:canonical,...(custom?.some(line=>line.trim())?{custom:custom.map(line=>line.trim())}:{}),text:passages.map(passage=>passage.text).join('\n\n')};
}

export function scriptureAssets(load){
  const assets=new Map();
  return key=>{
    if(!assets.has(key))assets.set(key,load(key).catch(error=>{assets.delete(key);throw error;}));
    return assets.get(key);
  };
}
