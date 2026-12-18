import {esc} from './ui.js';
import {chordToken,inferSongChords} from './song-chords.js';

function chordLabel(name,guitarShape){
  // Keep separators visible while each chord in a progression opens independently.
  return name.split(/(\s+|[-–—](?=[A-G]))/).map(part=>{
    if(!/^[A-G]/.test(part))return esc(part);
    const shape=guitarShape?.(part);
    const description=shape?part+', '+shape+' guitar shape':part;
    const label=esc(part)+(shape?'<span class="lyric-guitar-shape">('+esc(shape)+')</span>':'');
    return '<button type="button" class="chord-chart-trigger" aria-haspopup="dialog" aria-label="Show chord chart for '+esc(description)+'" data-chord-chart="'+esc(part)+'">'+label+'</button>';
  }).join('');
}

function songLine(line,chordsVisible,inferred,guitarShape) {
  if (!chordsVisible&&/^\s*(?:#+[ \t]*)?capo(?:[ \t]*:|[ \t]+\d|\s*$)/i.test(line)) return '';
  if (/^\s*#/.test(line)) {
    const comment=line.replace(/^\s*#+[ \t]*/,'');
    return comment?'<p class="song-comment">'+esc(comment)+'</p>':'';
  }

  const parts=line.split(chordToken);
  const text=parts.filter((_,index)=>index%2===0).join('');
  const chords=parts.filter((part,index)=>index%2===1&&part.trim());
  if (!chordsVisible||!chords.length) {
    return text.trim()?'<p class="song-line">'+esc(text)+'</p>':'';
  }
  const renderChord=name=>chordLabel(name,guitarShape);
  if (!text.trim()) {
    return '<p class="song-line chord-only">'+parts.map((part,index)=>
      index%2&&part?'<span class="chord">'+renderChord(part)+'</span>':esc(part)
    ).join('')+'</p>';
  }

  const label=names=>'<span class="chord">'+names.map(renderChord).join(' · ')+'</span>';
  let markup='';
  let pending=[];
  for (const [index,part] of parts.entries()) {
    if (index%2) {
      if (part.trim()) pending.push(part.trim());
      continue;
    }
    const next=pending.length&&part.match(/^(\s*)(\S)(.*)$/u);
    if (next) {
      const [,space,anchor,rest]=next;
      markup+=esc(space)+'<span class="chord-anchor">'+label(pending)+esc(anchor)+'</span>'+esc(rest);
      pending=[];
    } else markup+=esc(part);
  }
  if (pending.length) markup+='<span class="chord-anchor">'+label(pending)+'</span>';
  return '<p class="song-line with-chords'+(inferred?' inferred-chords':'')+'">'+markup+'</p>';
}

const stanzaNumber=/^[ \t]*(\d{1,3})(?:([.)])(?:[ \t]+(\S.*))?)?[ \t]*$/;
const chorusLabel=/^[ \t]*(?:#+[ \t]*)?\(?(?:chorus|refrain)(?:[ \t]+\d+)?\)?[ \t]*:?[ \t]*$/i;

export function songLyrics(lyrics,chordsVisible,{fillChords=false,language,guitarShape}={}) {
  const stanzas=[];
  let number='', lines=[];
  function finishStanza(){
    const labeledChorus=!number&&chorusLabel.test(lines[0]??'');
    const body=labeledChorus?lines.slice(1):lines;
    // Songbase marks chorus lyrics with leading whitespace.
    const indentedChorus=!number&&body.length>0&&body.every(line=>/^[ \t]*(?: {2}|\t)/.test(line));
    const indent=indentedChorus?Math.min(...body.map(line=>line.match(/^[ \t]*/)[0].length)):0;
    const chorus=labeledChorus||indentedChorus;
    const previous=stanzas.at(-1);
    if(!number&&!chorus&&previous?.number&&body.some(line=>!/^\s*#/.test(line))){
      previous.lines.push('',...body);
    }else if(number||lines.length){
      stanzas.push({
        number,chorus,
        heading:labeledChorus?lines[0]:'',lines:body.map(line=>line.slice(indent))
      });
    }
    number='';
    lines=[];
  }
  for(const line of lyrics.split(/\r?\n/)){
    const numbered=line.match(stanzaNumber);
    if(numbered){
      finishStanza();
      number=numbered[1]+(numbered[2]??'');
      if(numbered[3])lines.push(numbered[3]);
    }else if(chorusLabel.test(line)){
      finishStanza();
      lines.push(line);
    }else if(line.trim()){
      lines.push(line);
    }else if(lines.length&&!(lines.length===1&&chorusLabel.test(lines[0])&&!/^\s*#/.test(lines[0]))){
      finishStanza();
    }
  }
  finishStanza();
  const inferred=chordsVisible&&fillChords?inferSongChords(stanzas,language):[];
  return stanzas.map(({number,chorus,heading,lines},stanzaIndex)=>{
    const filled=inferred[stanzaIndex];
    let content=songLine(heading,chordsVisible);
    let paragraphBreak=false;
    for(const [index,line] of lines.entries()){
      if(!line){
        paragraphBreak=Boolean(content);
        continue;
      }
      const rendered=songLine(filled?.get(index)??line,chordsVisible,filled?.has(index),guitarShape);
      if(!rendered)continue;
      if(paragraphBreak)content+='<div class="song-stanza-gap" aria-hidden="true"></div>';
      content+=rendered;
      paragraphBreak=false;
    }
    if(number)return '<div class="song-stanza song-stanza-numbered"><span class="song-stanza-label">'+esc(number)+'</span>'+content+'</div>';
    return content?'<div class="song-stanza'+(chorus?' song-stanza-chorus':'')+'">'+content+'</div>':'';
  }).join('');
}

// Songbase separates alternate tunes with a triple-hash heading.
export function songVersions(lyrics) {
  return String(lyrics??'').split(/(?=^###(?:[^#]|$))/m).filter(part=>part.trim()).map((part,i)=>{
    const heading=part.match(/^###([^\r\n]*)(?:\r?\n|$)/);
    return {label:heading?.[1].trim()||`Version ${i+1}`,lyrics:heading?part.slice(heading[0].length):part};
  });
}
