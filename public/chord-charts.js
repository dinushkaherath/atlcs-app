// Standard tuning, low-to-high string order (ukulele uses high G).
const tunings={guitar:[40,45,50,55,59,64],ukulele:[67,60,64,69]};
const strings={guitar:['E','A','D','G','B','E'],ukulele:['G','C','E','A'],guitalele:['A','D','G','C','E','A']};
const pitch=name=>{
  const match=/^([A-G])([#b]?)$/.exec(name);
  return match?('C D EF G A B'.indexOf(match[1])+(match[2]==='#'?1:match[2]==='b'?-1:0)+12)%12:null;
};
const chordName=/^([A-G][#b♯♭]?)(.*?)(?:\/([A-G][#b♯♭]?))?$/;
const chordQuality=/^(?:(?:maj|min|dim|aug|sus|add|omit|no|m|M|ø|°|Δ|[0-9#b♯♭()+/-])+)?$/;
export function parseChordName(name){
  const match=chordName.exec(name);
  return match&&chordQuality.test(match[2])?match:null;
}
const guitarShapeNotes=['C','C#','D','Eb','E','F','F#','G','Ab','A','Bb','B'];
export function guitaleleGuitarShape(name){
  const match=parseChordName(name.replaceAll('♯','#').replaceAll('♭','b'));
  if(!match)return '';
  const [,root,quality,bass]=match;
  // Guitalele tuning raises every guitar string by five semitones.
  const guitarNote=note=>guitarShapeNotes[(pitch(note)+7)%12];
  return guitarNote(root)+quality+(bass?'/'+guitarNote(bass):'');
}
const qualities={
  '':[0,4,7],m:[0,3,7],min:[0,3,7],maj:[0,4,7],
  '7':[0,4,7,10],maj7:[0,4,7,11],m7:[0,3,7,10],min7:[0,3,7,10],
  '6':[0,4,7,9],m6:[0,3,7,9],sus:[0,5,7],sus4:[0,5,7],sus2:[0,2,7],
  '7sus4':[0,5,7,10],dim:[0,3,6],dim7:[0,3,6,9],aug:[0,4,8],
  m7b5:[0,3,6,10],add9:[0,4,7,2],'9':[0,4,7,10,2],maj9:[0,4,7,11,2],m9:[0,3,7,10,2],'5':[0,7]
};
export function chordNotes(name){
  const match=/^([A-G][#b]?)([^/]*)(?:\/([A-G][#b]?))?$/.exec(name.replaceAll('♯','#').replaceAll('♭','b'));
  if(!match)return null;
  const [,root,quality,bass]=match;
  const intervals=Object.hasOwn(qualities,quality)?qualities[quality]:null;
  if(!intervals)return null;
  const notes=intervals.map(n=>(pitch(root)+n)%12);
  const lowest=bass?pitch(bass):null;
  if(bass&&!notes.includes(lowest))notes.push(lowest);
  return {notes,bass:lowest,root:pitch(root)};
}
// Familiar, independently playable open voicings. Include valid bass notes
// even when they create an inversion; explicit slash chords keep their bass.
const common={
  guitar:{
    C:[0,3,2,0,1,0],D:[2,0,0,2,3,2],E:[0,2,2,1,0,0],F:[-1,0,3,2,1,1],G:[3,2,0,0,0,3],
    A:[0,0,2,2,2,0],Am:[0,0,2,2,1,0],Dm:[1,0,0,2,3,1],Em:[0,2,2,0,0,0],
    C7:[0,1,2,0,1,0],D7:[2,0,0,2,1,2],E7:[0,2,0,1,0,0],G7:[3,2,0,0,0,1],A7:[0,0,2,0,2,0]
  },
  ukulele:{C:[0,0,0,3],D:[2,2,2,0],E:[1,4,0,2],F:[2,0,1,0],G:[0,2,3,2],A:[2,1,0,0],Am:[2,0,0,0],Dm:[2,2,1,0],Em:[0,4,3,2]}
};
const soundingCount=shape=>shape?.filter(f=>f>=0).length??0;
// Identify the most useful single barre, including partial barres with open
// or lower-fretted strings outside the span.
export function chordBarre(shape){
  let best=null,bestSavings=0;
  for(const fret of new Set(shape.filter(f=>f>0))){
    for(let from=0;from<shape.length;from++){
      if(shape[from]!==fret)continue;
      let savings=0;
      for(let to=from+1;to<shape.length&&shape[to]>=fret;to++){
        if(shape[to]!==fret)continue;
        savings++;
        if(savings>bestSavings||(savings===bestSavings&&(!best||to-from>best.to-best.from||
          (to-from===best.to-best.from&&fret<best.fret)))){
          best={fret,from,to};bestSavings=savings;
        }
      }
    }
  }
  return best;
}
function searchShape(chord,tuning,instrument,{barre=false,moreThan=0}={}){
  let best=null,bestCount=0,bestScore=Infinity;
  // Search a compact four-fret span. Every sounding note must belong to the
  // chord, every required pitch must be present, and the shape must be strummable.
  for(let start=1;start<=9;start++){
    const options=tuning.map(open=>[-1,0,...Array.from({length:4},(_,i)=>start+i)]
      .filter(f=>f<0||chord.notes.includes((open+f)%12)));
    function visit(shape){
      if(shape.length<tuning.length){for(const fret of options[shape.length])visit([...shape,fret]);return;}
      const count=soundingCount(shape);
      if(count<=moreThan||count<bestCount)return;
      const played=shape.flatMap((f,i)=>f<0?[]:[tuning[i]+f]);
      const notes=new Set(played.map(n=>n%12));
      if(chord.notes.some(n=>!notes.has(n)))return;
      if(chord.bass!==null&&Math.min(...played)%12!==chord.bass)return;
      const first=shape.findIndex(f=>f>=0),last=shape.findLastIndex(f=>f>=0);
      if(shape.slice(first,last+1).includes(-1))return;
      const frets=shape.filter(f=>f>0);
      const min=Math.min(...frets),max=Math.max(0,...frets);
      const barred=barre?chordBarre(shape):null;
      if(barre&&!barred)return;
      const savings=barred?shape.slice(barred.from,barred.to+1).filter(f=>f===barred.fret).length-1:0;
      const fingers=frets.length-savings;
      if(fingers>4)return;
      // Count comes first; among equally full shapes, favor comfortable lower
      // frets and familiar voicings over unnecessary stretches or inversions.
      const score=max*4+(frets.length?max-min:0)*2+fingers*2+
        (Math.min(...played)%12===chord.root?0:instrument==='guitar'?5:2)-
        (barred?2*(barred.to-barred.from):0);
      if(count>bestCount||score<bestScore){best=shape;bestCount=count;bestScore=score;}
    }
    visit([]);
  }
  return best;
}
export function chordShape(name,instrument,{barre=false}={}){
  if(instrument==='guitalele')return chordShape(guitaleleGuitarShape(name),'guitar',{barre});
  const chord=chordNotes(name),tuning=tunings[instrument];
  if(!chord||!tuning||chord.notes.length>tuning.length)return null;
  const normalized=name.replaceAll('♯','#').replaceAll('♭','b');
  const regular=Object.hasOwn(common[instrument],normalized)?common[instrument][normalized]:
    searchShape(chord,tuning,instrument);
  if(barre){
    const count=soundingCount(regular);
    return !regular||count===tuning.length?null:searchShape(chord,tuning,instrument,{barre:true,moreThan:count});
  }
  // An otherwise unavailable chord can still be shown with a necessary barre.
  return regular||searchShape(chord,tuning,instrument,{barre:true});
}
export function chordDiagram(shape,instrument,{compact=false,barre=false}={}){
  const labels=strings[instrument];
  const first=Math.max(...shape)<=4?1:Math.min(...shape.filter(f=>f>0));
  const step=144/5,x=i=>38+i*step,right=x(shape.length-1),width=right+38;
  const top=compact?38:42, fretHeight=compact?24:32, bottom=top+4*fretHeight;
  const marks=shape.map((f,i)=>f<0
    ?'<path d="M'+(x(i)-5.5)+' 12.5l11 11m0-11-11 11" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" fill="none"/>'
    :f===0?'<circle cx="'+x(i)+'" cy="18" r="5.5" stroke="currentColor" stroke-width="2.2" fill="none"/>'
    :'<circle cx="'+x(i)+'" cy="'+(top+(f-first+.5)*fretHeight)+'" r="8" fill="currentColor"/>').join('');
  const barred=(barre||shape.filter(f=>f>0).length>4)?chordBarre(shape):null;
  const barreMark=barred?'<rect data-barre-mark x="'+(x(barred.from)-8)+'" y="'+(top+(barred.fret-first+.5)*fretHeight-8)+'" width="'+(x(barred.to)-x(barred.from)+16)+'" height="16" rx="8" fill="currentColor"/>':'';
  const viewBox=compact?(first>1?'0 8 '+(right+10)+' 150':'28 8 '+(right-18)+' 150'):'0 0 '+width+' 208';
  return '<svg data-chart-instrument="'+instrument+'" viewBox="'+viewBox+'" role="img" aria-label="'+labels.map((s,i)=>s+': '+(shape[i]<0?'mute':shape[i]===0?'open':'fret '+shape[i])).join(', ')+(barred?', barre at fret '+barred.fret:'')+'">'+
    (first>1?'<text x="2" y="'+(compact?55:60)+'">'+first+'fr</text>':'')+
    labels.map((s,i)=>'<path d="M'+x(i)+' '+top+'V'+bottom+'" stroke="currentColor"/><text x="'+x(i)+'" y="'+(bottom+(compact?16:22))+'" text-anchor="middle">'+s+'</text>').join('')+
    Array.from({length:5},(_,i)=>'<path d="M38 '+(top+i*fretHeight)+'H'+right+'" stroke="currentColor" stroke-width="'+(i===0&&first===1?4:1)+'"/>').join('')+barreMark+marks+'</svg>';
}

// A compact left-hand voicing in the lower register. Root-position unless
// the author specifies a slash bass, which always remains the lowest note.
// All chord tones are shown even for extended chords that may need rolling
// or splitting between hands.
export function pianoVoicing(name){
  const chord=chordNotes(name);
  if(!chord)return null;
  const bass=chord.bass??chord.root;
  const first=36+bass; // C2–B2, voicing extends into the next octave.
  return [...new Set(chord.notes.map(note=>first+(note-bass+12)%12))].sort((a,b)=>a-b);
}

const pianoNames=name=>/^[A-G][b♭]|\/[A-G][b♭]$/.test(name)?
  ['C','D♭','D','E♭','E','F','G♭','G','A♭','A','B♭','B']:
  ['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'];
const pianoName=(names,midi)=>names[midi%12]+(Math.floor(midi/12)-1);
export function pianoVoicingLabels(name){
  const names=pianoNames(name);
  return pianoVoicing(name)?.map(midi=>pianoName(names,midi))??[];
}

export function pianoDiagram(name){
  const voicing=pianoVoicing(name);
  if(!voicing)return '';
  const white=[0,2,4,5,7,9,11],black=[1,3,6,8,10];
  const names=pianoNames(name);
  const noteName=midi=>pianoName(names,midi);
  const keys=(notes,isBlack)=>Array.from({length:2},(_,octave)=>notes.map(note=>{
    const midi=36+12*octave+note,active=voicing.includes(midi),bass=midi===voicing[0];
    const index=white.filter(n=>n<note).length+octave*7;
    const x=index*24-(isBlack?7:0)+1,w=isBlack?14:24,h=isBlack?67:110;
    const cls='piano-key '+(isBlack?'piano-black':'piano-white')+(active?' piano-selected':'');
    return '<rect class="'+cls+'" data-piano-midi="'+midi+'"'+(active?' data-piano-note="'+noteName(midi)+'"':'')+
      (bass?' data-piano-bass':'')+' x="'+x+'" y="1" width="'+w+'" height="'+h+'" rx="2"/>'+
      (active?'<text class="piano-note-label" x="'+(x+w/2)+'" y="'+(isBlack?56:97)+'" text-anchor="middle">'+names[note]+'</text>':'');
  }).join('')).join('');
  return '<svg data-chart-instrument="piano" viewBox="0 0 338 132" role="img" aria-label="Left-hand piano keys: '+voicing.map(noteName).join(', ')+'; lowest note '+noteName(voicing[0])+'">'+
    keys(white,false)+keys(black,true)+
    '<text class="piano-octave-label" x="13" y="126" text-anchor="middle">C2</text><text class="piano-octave-label" x="181" y="126" text-anchor="middle">C3</text></svg>';
}
