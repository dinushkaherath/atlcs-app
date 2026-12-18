import {chordShape,chordBarre,parseChordName} from '../chord-charts.js';

const notes=['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
const keyNames=['C','D♭','D','E♭','E','F','F♯','G','A♭','A','B♭','B'];
const minorKeyNames=['C','C♯','D','E♭','E','F','F♯','G','G♯','A','B♭','B'];
const flatNotes=['C','Db','D','Eb','E','F','Gb','G','Ab','A','Bb','B'];
const letters='CDEFGAB';
const scaleSteps={major:[0,2,4,5,7,9,11],minor:[0,2,3,5,7,8,10]};
const flats={Db:'C#',Eb:'D#',Gb:'F#',Ab:'G#',Bb:'A#',Cb:'B',Fb:'E', 'E#':'F','B#':'C'};
const mod=n=>(n%12+12)%12;
const normalize=name=>name.replaceAll('♯','#').replaceAll('♭','b');
const pitch=name=>notes.indexOf(flats[normalize(name)]||normalize(name));
const capoLine=/^[ \t]*(?:#+[ \t]*)?capo[ \t]*:?[ \t]*(\d+)(?:st|nd|rd|th)?(?:[ \t]+fret)?[ \t]*\r?$/im;

function keyTonic(mode,root){
  return (mode==='minor'?minorKeyNames:keyNames)[mod(root)];
}
function spellNote(letter,note){
  const accidental=mod(note-pitch(letter));
  if(accidental===0)return letter;
  if(accidental===1)return letter+'#';
  if(accidental===11)return letter+'b';
}
function chordSpeller(n,key){
  if(!key)return name=>notes[mod(pitch(name)+n)];
  const targetLetter=letters.indexOf(keyTonic(key.mode,key.root)[0]);
  const sourceLetter=letters.indexOf(keyTonic(key.mode,key.root-n)[0]);
  const diatonic=new Map(scaleSteps[key.mode].map((step,degree)=>{
    const note=mod(key.root+step);
    return [note,spellNote(letters[(targetLetter+degree)%7],note)];
  }));
  const accidentalBalance=[...diatonic.values()].reduce((balance,name)=>
    balance+(name?.endsWith('#')?1:name?.endsWith('b')?-1:0),0);
  const fallback=accidentalBalance<0?flatNotes:notes;
  return name=>{
    const note=mod(pitch(name)+n);
    const inKey=diatonic.get(note);
    if(!mod(n))return inKey&&inKey!==normalize(name)?inKey:name;
    // Carry the written scale degree through the transposition for borrowed
    // and altered chords, falling back to a single accidental when needed.
    const letter=letters[(letters.indexOf(name[0])+targetLetter-sourceLetter+7)%7];
    return inKey||spellNote(letter,note)||fallback[note];
  };
}

export function transpose(lyrics,n,key){
  if(!mod(n)&&(!key||key.uncertain))return lyrics;
  const spell=chordSpeller(n,key);
  return lyrics.replace(/\[([^\[\]\n]*)\]/g,(_,s)=>'['+s.split(/(\s+|[-–—](?=[A-G]))/).map(token=>{
    const match=parseChordName(token);
    if(!match)return token;
    const [,root,quality,bass]=match;
    return spell(root)+quality+(bass?'/'+spell(bass):'');
  }).join('')+']');
}
export function songCapo(lyrics){return Number(lyrics.match(capoLine)?.[1]||0);}
function progression(lyrics){
  return [...lyrics.matchAll(/\[([^\[\]\n]*)\]/g)].flatMap(([,group])=>group.trim().split(/\s+|[-–—](?=[A-G])/))
    .map(name=>{
      const match=parseChordName(name);
      if(!match)return null;
      const quality=match[2];
      const kind=/^(?:dim|m7b5|ø|°)/.test(quality)?'dim':
        /^(?:m(?!aj)|-)/.test(quality)?'minor':/^(?:sus|5$)/.test(quality)?'neutral':'major';
      return {name,root:pitch(match[1]),kind,dominant:/^(?:7|9|11|13)(?!sus)/.test(quality)};
    }).filter(Boolean);
}

// Score all 24 tonal centers by chord-function fit, frequency and cadences.
// Endpoints count as evidence but are not required to be tonics (e.g. V–I openings).
export function analyzeSongKey(lyrics){
  const capo=songCapo(lyrics),chords=progression(lyrics);
  if(!chords.length)return null;
  const profiles={
    major:{0:'major',2:'minor',4:'minor',5:'major',7:'major',9:'minor',11:'dim'},
    minor:{0:'minor',2:'dim',3:'major',5:'minor',7:'minor',8:'major',10:'major'}
  };
  const candidates=[];
  for(const mode of ['major','minor'])for(let root=0;root<12;root++){
    const profile=profiles[mode];
    let score=0;
    const tonic=c=>c&&c.root===root&&(c.kind===mode||c.kind==='neutral');
    const dominant=c=>c&&mod(c.root-root)===7&&c.kind!=='minor'&&c.kind!=='dim';
    for(let i=0;i<chords.length;i++){
      const c=chords[i],degree=mod(c.root-root),expected=profile[degree];
      if(tonic(c))score+=3;
      else if(dominant(c))score+=c.dominant?2.8:1.8;
      else if(expected===c.kind||expected&&c.kind==='neutral')score+=1.4;
      else if(expected)score-=0.7;
      else score-=1.8;
      if(c.dominant&&!dominant(c))score-=0.9;
      if(tonic(c)&&dominant(chords[i-1]))score+=3;
      if(tonic(c)&&mod((chords[i-1]?.root??root)-root)===5)score+=1;
    }
    score+=tonic(chords[0])?2:dominant(chords[0])?0.7:0;
    score+=tonic(chords.at(-1))?3:dominant(chords.at(-1))?0.4:0;
    candidates.push({root,mode,score});
  }
  candidates.sort((a,b)=>b.score-a.score);
  const best=candidates[0];
  return {root:mod(best.root+capo),mode:best.mode,uncertain:chords.length<2||best.score-candidates[1].score<1.5};
}
export function keyLabel(key,shift=0){
  if(!key)return '';
  return keyTonic(key.mode,key.root+shift)+' '+key.mode;
}

const difficultyCache=new Map();
function shapeDifficulty(name,instrument){
  const normalized=normalize(name);
  const id=instrument+':'+normalized;
  if(difficultyCache.has(id))return difficultyCache.get(id);
  const shape=chordShape(normalized,instrument);
  let cost=18;
  if(shape){
    const frets=shape.filter(f=>f>0),open=shape.filter(f=>f===0).length;
    const max=Math.max(0,...frets),min=Math.min(...frets);
    const barre=chordBarre(shape);
    cost=frets.length*.65+(max>4?(max-4)*1.1:0)+(frets.length?max-min:0)*.35+
      (open?0:1.5)+(barre&&open===0?1:0)+shape.filter(f=>f<0).length*.2;
  }
  if(difficultyCache.size>=512)difficultyCache.clear();
  difficultyCache.set(id,cost);
  return cost;
}
function withCapo(lyrics,capo){
  if(songCapo(lyrics)===capo)return lyrics;
  if(capoLine.test(lyrics))return lyrics.replace(capoLine,capo?('# Capo '+capo):'').replace(/^(?:[ \t]*\r?\n)+/,'');
  return capo?'# Capo '+capo+'\n\n'+lyrics:lyrics;
}

// Reset uses the author's capo and pitches. Every instrument spells chords
// in the key its player fingers, while the key label shows concert pitch.
export function arrangeSong(lyrics,shift,instrument='guitar'){
  const originalCapo=songCapo(lyrics),key=analyzeSongKey(lyrics);
  function arrangement(capo){
    const writtenKey=key&&{...key,root:mod(key.root+shift-capo)};
    return {lyrics:withCapo(transpose(lyrics,shift+originalCapo-capo,writtenKey),capo),
      capo,writtenKey,key:keyLabel(key,shift),uncertain:key?.uncertain};
  }
  if(instrument==='piano'||instrument==='guitalele')return arrangement(0);
  if(!shift)return arrangement(originalCapo);
  const chords=progression(lyrics);
  if(!chords.length)return {lyrics,capo:originalCapo,key:'',uncertain:false};
  const unique=[...new Set(chords.map(c=>c.name))];
  const candidates=[];
  for(let capo=0;capo<=Math.max(7,Math.min(originalCapo,11));capo++){
    const delta=shift+originalCapo-capo;
    const difficulties=unique.map(name=>{
      const shifted=transpose('['+name+']',delta).slice(1,-1);
      return shapeDifficulty(shifted,instrument);
    });
    const cost=difficulties.reduce((sum,value)=>sum+value,0)/unique.length;
    const unavailable=difficulties.filter(value=>value===18).length;
    const hardest=Math.max(...difficulties);
    // Prefer lower capos and open-position shapes; break near ties toward
    // the authored fingering, avoiding unnecessary chord changes.
    const score=cost+capo*.42+Math.abs(Math.min(mod(delta),12-mod(delta)))*.05;
    candidates.push({capo,score,cost,unavailable,hardest});
  }
  candidates.sort((a,b)=>a.score-b.score||a.capo-b.capo);
  let selected=candidates[0];
  // Prefer D-family shapes for E/F/F# major and Em-family shapes for
  // F#/G/G# minor, at capo 2/3/4. Compare actual fingering difficulty
  // before taking an exception to these capo preferences.
  if(instrument==='guitar'&&key){
    const soundingRoot=mod(key.root+shift);
    if((key.mode==='major'&&soundingRoot>=4&&soundingRoot<=6)||
      (key.mode==='minor'&&soundingRoot>=6&&soundingRoot<=8)){
      const preferredCapo=soundingRoot-(key.mode==='minor'?4:2);
      const preferred=candidates.find(candidate=>candidate.capo===preferredCapo);
      if(preferred&&preferred.unavailable<=selected.unavailable&&
        preferred.cost<=selected.cost+2&&preferred.hardest<=selected.hardest+4)selected=preferred;
    }
  }
  return arrangement(selected.capo);
}
