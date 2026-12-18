export const chordToken=/\[([^\[\]\n]*)\]/;

const chordName=/^[A-G][#b]?(?:(?:maj?|min|sus|dim|aug|add|omit|no|m)|[\d()+°øΔ#b♭♯-])*(?:\/(?:[A-G][#b]?|\d+))?$/i;
const syllabicCharacter=/^[\p{Script=Han}\p{Script=Hangul}]$/u;
const wordPattern=/[\p{Script=Han}\p{Script=Hangul}]|[\p{Script=Latin}\p{M}]+(?:['’][\p{Script=Latin}\p{M}]+)*/gu;

// Common hymnal elisions and optional pronunciations. Values are syllable
// onsets in the unmodified word, so chord placement never rewrites the lyrics.
// Keep the normal pronunciation as an option; the melody decides which fits.
const sungWordStarts=new Map(Object.entries({
  heaven:[0], heavens:[0], heavenly:[0,6],
  every:[0,3], everyone:[0,3,5], everything:[0,3,5], everybody:[0,3,5,7], everywhere:[0,3,5],
  ever:[0], never:[0], even:[0], over:[0], evermore:[0,4], forever:[0,2], forevermore:[0,2,7],
  power:[0], powers:[0], powerful:[0,5], flower:[0], flowers:[0],
  spirit:[0], spirits:[0], given:[0], driven:[0], fallen:[0],
  evening:[0,3], evenings:[0,3], memory:[0,4], memories:[0,4],
  mystery:[0,5], mysteries:[0,5], victory:[0,3], victories:[0,3], history:[0,3],
  wonderful:[0,6], offering:[0,4], offerings:[0,4], suffering:[0,5], sufferings:[0,5],
  different:[0,5], several:[0,4], general:[0,4], family:[0,4], families:[0,4],
  prayer:[0,4], prayers:[0,4], hour:[0,3], hours:[0,3], our:[0,2],
  fire:[0,2], fires:[0,2], desire:[0,2,4], desires:[0,2,4],
  blessed:[0,4], beloved:[0,2,4], glorious:[0,3,5], victorious:[0,2,5,7]
}));
const explicitElisions=new Map(Object.entries({
  "o'er":[0], "e'er":[0], "ne'er":[0], "e'en":[0], "ta'en":[0],
  "o'ercome":[0,4], "o'erflow":[0,4], "e'ermore":[0,4]
}));

function syllableWords(text,english){
  if(/[^\p{Script=Latin}\p{Script=Han}\p{Script=Hangul}\p{M}\P{L}]/u.test(text))return [];
  const words=[];
  for(const {0:word,index} of text.matchAll(wordPattern)){
    let options=[[index]],key;
    if(!syllabicCharacter.test(word)){
      // Preserve original offsets when folding accents and case.
      let normalized='';
      const offsets=[];
      for(const {0:letter,index:offset} of word.matchAll(/\p{L}\p{M}*|['’]/gu)){
        const folded=letter.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace('’',"'");
        normalized+=folded;
        for(let i=0;i<folded.length;i++)offsets.push(offset);
      }
      const vowels=[...normalized.matchAll(english?/i(?=u)|(?:(?!iu)[aeiouy])+/g:/[aeiouy]+/g)];
      const last=vowels.at(-1);
      if(english&&vowels.length>1&&last[0]==='e'&&/e[ds]?$/.test(normalized)
        &&!/(?:[^aeiouyl]le[ds]?|[dt]ed|[csxz]es|[cs]hes)$/.test(normalized))vowels.pop();
      const ordinary=[0];
      for(const nucleus of vowels.slice(1)){
        const onset=normalized.slice(0,nucleus.index).match(/(?:[bcdfgkpt][lr]|s[cklmnptw]|ch|sh|th|ph|wh|qu|[^aeiouy'’])$/)?.[0]??'';
        ordinary.push(nucleus.index-onset.length);
      }
      const explicit=english&&explicitElisions.get(normalized);
      const alternative=english&&sungWordStarts.get(normalized);
      const relative=explicit?[explicit]:alternative&&alternative.length!==ordinary.length?[ordinary,alternative]:[ordinary];
      options=relative.map(starts=>starts.map(start=>index+(offsets[start]??0)));
      if(options.length>1)key=normalized;
    }
    words.push({key,options});
  }
  return words;
}

function syllablePatterns(words,sharedWords){
  // Keep only the least-adjusted pattern for each possible meter. This avoids
  // an exponential search when a lyric contains many flexible words.
  let patterns=new Map([[0,{starts:[],adjustments:0}]]);
  for(const {key,options} of words){
    const next=new Map();
    for(const pattern of patterns.values()){
      for(const [option,starts] of (sharedWords?.has(key)?options.slice(0,1):options).entries()){
        const length=pattern.starts.length+starts.length;
        const adjustments=pattern.adjustments+(option?1:0);
        if(!next.has(length)||next.get(length).adjustments>adjustments){
          next.set(length,{starts:[...pattern.starts,...starts],adjustments});
        }
      }
    }
    patterns=next;
  }
  return [...patterns.values()];
}

const meterCache=new WeakMap();
function lineMeter(source,target){
  let cache=meterCache.get(source);
  if(!cache){cache=new WeakMap();meterCache.set(source,cache);}
  if(cache.has(target))return cache.get(target);
  // Don't manufacture a meter match by contracting a word that appears
  // unchanged in both lines. Explicit contractions use their own spelling.
  const shared=new Set([...source.flexibleWords].filter(word=>target.flexibleWords.has(word)));
  const sourcePatterns=shared.size?syllablePatterns(source.words,shared):source.patterns;
  const targetPatterns=shared.size?syllablePatterns(target.words,shared):target.patterns;
  let best;
  for(const from of sourcePatterns){
    for(const to of targetPatterns){
      const difference=Math.abs(from.starts.length-to.starts.length);
      const adjustments=from.adjustments+to.adjustments;
      if(!best||difference<best.difference||difference===best.difference&&
        (adjustments<best.adjustments||adjustments===best.adjustments&&from.adjustments<best.from.adjustments)){
        best={from,to,difference,adjustments};
      }
    }
  }
  cache.set(target,best);
  return best;
}

function scanLine(line,english){
  let text='';
  const chords=[];
  const parts=line.split(chordToken);
  for(const [index,part] of parts.entries()){
    if(index%2){
      const name=part.trim();
      const symbols=name.split(/\s*[-–—]\s*(?=[A-G])|\s+/).filter(Boolean);
      if(symbols.length&&symbols.every(symbol=>/^[A-G]/.test(symbol)&&chordName.test(symbol)))chords.push({offset:text.length,name});
    }else text+=part;
  }
  const words=syllableWords(text,english);
  const flexibleWords=new Set(words.map(word=>word.key).filter(Boolean));
  return {raw:line,english,text,trimmed:text.trim(),chords,bracketed:parts.length>1,words,flexibleWords,patterns:syllablePatterns(words)};
}

function matchScore(source,target,allowNearMeter=false){
  let differences=0, equalLines=0, adjustments=0;
  let largestDifference=0, twoSyllableLines=0;
  for(const [index,line] of target.entries()){
    const other=source[index];
    if(line.trimmed===other.trimmed){
      equalLines++;
    }else{
      const meter=lineMeter(other,line);
      const {difference}=meter;
      if(!meter.from.starts.length||!meter.to.starts.length||difference>2)return null;
      adjustments+=meter.adjustments;
      differences+=difference;
      largestDifference=Math.max(largestDifference,difference);
      if(difference===2)twoSyllableLines++;
    }
  }
  // A single two-syllable difference can be an estimate error in an otherwise matching stanza.
  const strict=(largestDifference<2||differences===2)&&differences<=Math.max(1,Math.floor(target.length/2));
  if(strict)return {differences,equalLines,adjustments,nearMeter:false};
  // Long numbered verses often vary slightly in sung syllables (or their
  // automatic estimates). Equal line counts and consistently close meter are
  // stronger evidence than the sum of small differences across many lines.
  if(allowNearMeter&&target.length>=6&&twoSyllableLines<=1&&differences<=target.length){
    return {differences,equalLines,adjustments,nearMeter:true};
  }
  return null;
}

function transferChords(source,target){
  const identical=source.trimmed===target.trimmed;
  const meter=identical?null:lineMeter(source,target);
  const sourceStart=source.text.length-source.text.trimStart().length;
  const targetStart=target.text.length-target.text.trimStart().length;
  const sourceEnd=source.text.trimEnd().length;
  const targetEnd=target.text.trimEnd().length;
  let result='', cursor=0;
  for(const {offset,name} of source.chords){
    let position=targetEnd;
    if(offset<sourceEnd){
      if(identical){
        position=Math.max(targetStart,targetStart+offset-sourceStart);
      }else{
        const from=meter.from.starts,to=meter.to.starts;
        const index=Math.max(0,from.findLastIndex(start=>start<=offset));
        const scale=(to.length-1)/Math.max(1,from.length-1);
        position=to[Math.round(index*scale)];
      }
    }
    result+=target.text.slice(cursor,position)+'['+name+']';
    cursor=position;
  }
  return result+target.text.slice(cursor);
}

function chordSignature(line){
  const indent=line.text.length-line.text.trimStart().length;
  return JSON.stringify(line.chords.map(({offset,name})=>[Math.max(0,offset-indent),name]));
}

function matchingGuides(target,sources,targetIndex,{numbered=false}={}){
  const matches=[];
  for(const {index,lines,number} of sources){
    if(lines.length===target.length){
      const score=matchScore(lines,target,numbered&&Boolean(number));
      if(score)matches.push({index,lines,...score});
    }else if(numbered&&number&&target.length>=4&&lines.length===target.length+1){
      // A printed verse can wrap one melodic phrase across two lines while
      // another verse prints it on one. Rejoin only adjacent guide lines and
      // require a uniquely best, consistently close meter across the stanza.
      const joins=[];
      for(let i=0;i<lines.length-1;i++){
        const joined=scanLine(lines[i].raw+' '+lines[i+1].raw,lines[i].english);
        const aligned=[...lines.slice(0,i),joined,...lines.slice(i+2)];
        const score=matchScore(aligned,target,true);
        if(score&&lineMeter(joined,target[i]).difference<=1)joins.push({index,lines:aligned,...score,joined:true});
      }
      joins.sort((a,b)=>a.differences-b.differences||a.adjustments-b.adjustments);
      if(joins.length===1||joins.length>1&&(joins[0].differences<joins[1].differences||joins[0].adjustments<joins[1].adjustments))matches.push(joins[0]);
    }
  }

  return matches.sort((a,b)=>Number(a.nearMeter)-Number(b.nearMeter)||Number(Boolean(a.joined))-Number(Boolean(b.joined))||b.equalLines-a.equalLines||a.differences-b.differences||a.adjustments-b.adjustments
    ||Math.abs(a.index-targetIndex)-Math.abs(b.index-targetIndex));
}

export function inferSongChords(stanzas,language){
  const english=!language||/^(?:en|english|e\/k)$/i.test(language);
  const sections=stanzas.map(({lines,number,chorus},index)=>{
    const paragraphs=[[]];
    for(const [lineIndex,line] of lines.entries()){
      if(!line){
        paragraphs.push([]);
        continue;
      }
      if(/^\s*#/.test(line))continue;
      const scanned=scanLine(line,english);
      if(scanned.trimmed)paragraphs.at(-1).push({...scanned,lineIndex});
    }
    return {number,chorus,index,paragraphs,lines:paragraphs.flat()};
  });
  const templates=sections.filter(section=>section.lines.some(line=>line.chords.length));
  const repeatKey=(section,line)=>(section.chorus?'chorus:':'verse:')+line.trimmed;
  const repeats=new Map();
  for(const source of templates){
    for(const line of source.lines){
      if(!line.chords.length)continue;
      const key=repeatKey(source,line);
      const entries=repeats.get(key)??[];
      entries.push({source,line,signature:chordSignature(line)});
      repeats.set(key,entries);
    }
  }
  return sections.map(target=>{
    const filled=new Map();
    if(target.lines.every(line=>line.bracketed))return filled;
    const sources=templates.filter(source=>source!==target&&source.chorus===target.chorus);
    const stanzaMatches=matchingGuides(target.lines,sources,target.index,{numbered:Boolean(target.number)});
    let stanzaOffset=0;
    for(const [paragraphIndex,paragraph] of target.paragraphs.entries()){
      // Try the same paragraph in another verse if their overall lengths differ.
      const paragraphSources=sources.flatMap(source=>{
        if(!target.number||!source.number||target.paragraphs.length===1&&source.paragraphs.length===1)return [];
        const lines=source.paragraphs[paragraphIndex];
        return lines?.some(line=>line.chords.length)?[{index:source.index,lines}]:[];
      });
      const paragraphMatches=matchingGuides(paragraph,paragraphSources,target.index);
      for(const [index,line] of paragraph.entries()){
        if(line.bracketed)continue;
        const stanzaIndex=stanzaOffset+index;
        let guide=stanzaMatches.find(({lines})=>lines[stanzaIndex].chords.length)?.lines[stanzaIndex]
          ??paragraphMatches.find(({lines})=>lines[index].chords.length)?.lines[index];
        if(!guide){
          // A repeated lyric can carry its chords across a line break or verse-length change.
          const repeated=(repeats.get(repeatKey(target,line))??[]).filter(({source})=>source!==target);
          const first=repeated[0];
          if(first&&repeated.every(({signature})=>signature===first.signature))guide=first.line;
        }
        if(guide)filled.set(line.lineIndex,transferChords(guide,line));
      }
      stanzaOffset+=paragraph.length;
    }
    return filled;
  });
}
