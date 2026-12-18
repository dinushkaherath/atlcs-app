import {fetchJSON} from './features/data.js';

const normalize=value=>value.normalize('NFC').toLowerCase().replace(/[’]/g,"'").replace(/[‐‑]/g,'-').replace(/\s+/g,' ');

// These dictionary headwords name people or places that share an English spelling.
const nameReferences=new Map([
  ['beer',/^(Numbers 21:16|Judges 9:21|Joshua 19:8)$/],
  ['core',/^Jude 1:11$/],
  ['hen',/^Zechariah 6:14$/],
  ['iron',/^Joshua 19:38$/],
  ['job',/^(Job \d+:\d+|Genesis 46:13|Ezekiel 14:(14|20)|James 5:11)$/],
  ['lot',/^(Genesis \d+:\d+|Deuteronomy 2:(9|19)|Psalms 83:8|Luke 17:(28|29|32)|2 Peter 2:[78])$/],
  ['mark',/^(Acts (12:(12|25)|13:(5|13)|15:3[7-9])|Colossians 4:10|2 Timothy 4:11|Philemon 1:24|1 Peter 5:13|Mark 16:8)$/],
  ['no',/^(Jeremiah 46:25|Ezekiel 30:1[4-6]|Nahum 3:8)$/],
  ['nod',/^Genesis 4:16$/],
  ['put',/^(Genesis 10:6|1 Chronicles 1:8|Isaiah 66:19|Jeremiah 46:9|Ezekiel (27:10|30:5|38:5)|Nahum 3:9)$/],
  ['ram',/^(Ruth 4:19|1 Chronicles 2:(9|10|25|27)|Job 32:2|Matthew 1:[34]|Luke 3:33)$/],
  ['shamed',/^1 Chronicles 8:12$/],
  ['sin',/^(Exodus (16:1|17:1)|Numbers 33:1[12]|Ezekiel 30:1[56])$/],
  ['so',/^2 Kings 17:4$/],
  ['token',/^1 Chronicles 4:32$/]
]);
// The bundled verses use these spellings only in their ordinary English senses.
const commonSpellings=new Set(['age','dies','her','mane','one','rages','sale','save','seen','side','sores','sue','thou']);
const cherubPlaceReferences=new Set(['Ezra 2:59','Nehemiah 7:61']);

function matchesContext(key,word,reference,text,start){
  if(commonSpellings.has(key))return false;
  // Acrostic headings can appear inline with a pronoun, including in the same verse.
  // Some imported headings retain the Hebrew letters as misdecoded UTF-8.
  const before=text.slice(0,start);
  if(key==='he')return /(?:ה|×\u0094)\s+$/u.test(before);
  if(key==='sin'&&/(?:שׂ|×©×\u0082|×\u0082×©)\s+$/u.test(before))return true;
  if(key==='on'){
    const after=text.slice(start+word.length);
    return word==='On'&&(/\bpriest (?:of|at)\s+$/i.test(before)||
      /^,?\s+(?:(?:the\s+)?son of Peleth\b|and (?:of )?Pi[- ]beseth\b)/i.test(after));
  }
  const references=nameReferences.get(key);
  return !references||/^\p{Lu}/u.test(word)&&references.test(reference);
}

let dictionary;

export function loadPronunciations(){
  return dictionary??=fetchJSON('assets/bible-pronunciations.json').then(pronunciationLookup).catch(error=>{
    dictionary=null;
    throw error;
  });
}

export function pronunciationLookup(entries){
  const readings=new Map();
  let longest=1;
  for(const [headword,variants] of entries){
    const key=normalize(headword);
    readings.set(key,[...new Set([...(readings.get(key)??[]),...variants])]);
    longest=Math.max(longest,key.split(' ').length);
  }
  return (text,reference='')=>{
    const matches=[...text.matchAll(/\p{L}[\p{L}\p{M}]*(?:['’\-‐‑]\p{L}[\p{L}\p{M}]*)*/gu)];
    const words=[];
    for(let index=0;index<matches.length;index++){
      const start=matches[index].index;
      let word=matches[index][0],last=index;
      let key=normalize(word);
      if(key==='cherub'&&cherubPlaceReferences.has(reference))key='cherub (place)';
      let variants=readings.get(key)??[];
      if(variants.length&&!matchesContext(key,word,reference,text,start))variants=[];
      for(let next=index+1;next<matches.length&&next<index+longest;next++){
        const previous=matches[next-1],current=matches[next];
        if(!/^\s+$/.test(text.slice(previous.index+previous[0].length,current.index)))break;
        const phrase=text.slice(start,current.index+current[0].length);
        const found=readings.get(normalize(phrase));
        if(found){word=phrase;variants=found;last=next;}
      }
      words.push({word,variants});
      index=last;
    }
    return words;
  };
}
