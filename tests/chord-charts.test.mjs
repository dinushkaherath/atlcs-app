import test from 'node:test';
import assert from 'node:assert/strict';
import {chordNotes,chordShape,chordDiagram,chordBarre,guitaleleGuitarShape,pianoVoicing,pianoDiagram} from '../public/chord-charts.js';
test('common guitar and ukulele chord shapes use standard tuning',()=>{
  assert.deepEqual(chordShape('C','guitar'),[0,3,2,0,1,0]);
  assert.deepEqual(chordShape('G7','guitar'),[3,2,0,0,0,1]);
  assert.deepEqual(chordShape('C','ukulele'),[0,0,0,3]);
  assert.deepEqual(chordShape('Am','ukulele'),[2,0,0,0]);
  assert.deepEqual(chordNotes('Bbmaj7').notes,[10,2,5,9]);
});

test('guitalele uses the guitar shape a fourth below the sounding chord',()=>{
  assert.equal(guitaleleGuitarShape('F'),'C');
  assert.equal(guitaleleGuitarShape('B♭m7/D♭'),'Fm7/Ab');
  assert.equal(guitaleleGuitarShape('B/F♯'),'F#/C#');
  const shape=chordShape('F','guitalele');
  assert.deepEqual(shape,chordShape('C','guitar'));
  assert.match(chordDiagram(shape,'guitalele'),/A: open, D: fret 3, G: fret 2, C: open, E: fret 1, A: open/);
  assert.deepEqual(chordShape('Bb','guitalele',{barre:true}),[1,3,3,2,1,1]);
  assert.equal(chordShape('unknown','guitalele'),null);
});
test('generated chord diagrams play only correct pitches, including slash bass',()=>{
  for(const [instrument,tuning] of Object.entries({guitar:[40,45,50,55,59,64],ukulele:[67,60,64,69],guitalele:[45,50,55,60,64,69]})){
    for(const name of ['C#','Bb','F#m','G7','Dmaj7','Asus4','Cadd9','G/B']){
      const shape=chordShape(name,instrument);
      assert.ok(shape,instrument+' '+name);
      const pitches=shape.flatMap((f,i)=>f<0?[]:[tuning[i]+f]);
      const chord=chordNotes(name);
      assert.deepEqual([...new Set(pitches.map(p=>p%12))].sort(),[...chord.notes].sort());
      if(chord.bass!==null)assert.equal(Math.min(...pitches)%12,chord.bass);
      assert.match(chordDiagram(shape,instrument),/role="img"/);
    }
  }
  assert.equal(chordShape('not a chord','guitar'),null);
  assert.equal(chordShape('Cmaj9','ukulele'),null);
});

test('compact diagrams trim margins and retain tuning and upper fret labels',()=>{
  const shape=chordShape('C','guitar');
  const compact=chordDiagram(shape,'guitar',{compact:true});
  assert.match(compact,/viewBox="28 8 164 150"/);
  assert.match(compact,/E: open, A: fret 3/);
  assert.match(chordDiagram([5,7,7,6,5,5],'guitar',{compact:true}),/viewBox="0 8 192 150"[^]*>5fr<\/text>/);
  assert.match(chordDiagram(shape,'guitar'),/viewBox="0 0 220 208"/);
});

test('barre mode adds sounding strings without changing already-full chords',()=>{
  assert.deepEqual(chordShape('A#','guitar',{barre:true}),[1,1,3,3,3,1]);
  assert.deepEqual(chordShape('Bb','guitar',{barre:true}),[1,1,3,3,3,1]);
  assert.deepEqual(chordShape('F','guitar',{barre:true}),[1,3,3,2,1,1]);
  for(const instrument of ['guitar','ukulele']){
    for(const name of ['C','G','G7','A','Am','D','Dm','D7','E','Em']){
      assert.equal(chordShape(name,instrument,{barre:true}),null,instrument+' '+name);
    }
  }
  assert.equal(chordShape('A#','ukulele',{barre:true}),null);
  assert.equal(chordBarre([1,0,1]),null);
  assert.equal(chordBarre([1,-1,1]),null);
  assert.deepEqual(chordBarre([1,0,3,3,2,1]),{fret:3,from:2,to:3});
  assert.equal(chordShape('Cmaj9','ukulele',{barre:true}),null);
  assert.doesNotMatch(chordDiagram(chordShape('C','guitar'),'guitar'),/data-barre-mark/);
});

test('fuller regular and optional barre voicings always contain the right notes and bass',()=>{
  for(const [instrument,tuning] of Object.entries({guitar:[40,45,50,55,59,64],ukulele:[67,60,64,69]})){
    for(const root of ['C','C#','D','Eb','E','F','F#','G','Ab','A','Bb','B']){
      for(const quality of ['','m','7','maj7','m7','6','sus4','sus2','dim','aug','add9','9','m7b5']){
        const name=root+quality, chord=chordNotes(name);
        const regular=chordShape(name,instrument), barre=chordShape(name,instrument,{barre:true});
        for(const shape of [regular,barre]){
          if(!shape)continue;
          const pitches=shape.flatMap((f,i)=>f<0?[]:[tuning[i]+f]);
          assert.deepEqual([...new Set(pitches.map(p=>p%12))].sort(),[...chord.notes].sort(),instrument+' '+name);
          const span=shape.slice(shape.findIndex(f=>f>=0),shape.findLastIndex(f=>f>=0)+1);
          assert.ok(!span.includes(-1));
        }
        if(barre){
          assert.ok(regular&&barre.filter(f=>f>=0).length>regular.filter(f=>f>=0).length);
          const bar=chordBarre(barre);
          assert.ok(bar&&barre.slice(bar.from,bar.to+1).every(f=>f>=bar.fret));
          const saved=barre.slice(bar.from,bar.to+1).filter(f=>f===bar.fret).length-1;
          assert.ok(barre.filter(f=>f>0).length-saved<=4);
          assert.match(chordDiagram(barre,instrument,{barre:true,compact:true}),/data-barre-mark/);
        }
      }
    }
    for(const name of ['G/B','D/F#','C/E','C/G','Am/G']){
      for(const shape of [chordShape(name,instrument),chordShape(name,instrument,{barre:true})]){
        if(!shape)continue;
        const chord=chordNotes(name),pitches=shape.flatMap((f,i)=>f<0?[]:[tuning[i]+f]);
        assert.equal(Math.min(...pitches)%12,chord.bass,instrument+' '+name);
        assert.deepEqual([...new Set(pitches.map(p=>p%12))].sort(),[...chord.notes].sort());
      }
    }
  }
});

test('left-hand piano diagrams highlight every chord tone and retain slash bass',()=>{
  assert.deepEqual(pianoVoicing('C'),[36,40,43]);
  assert.deepEqual(pianoVoicing('Am'),[45,48,52]);
  assert.deepEqual(pianoVoicing('D/F#'),[42,45,50]);
  assert.deepEqual(pianoVoicing('B7'),[47,51,54,57]);
  assert.equal(pianoVoicing('unknown'),null);
  assert.equal(pianoDiagram('unknown'),'');
  for(const name of ['C','G7','Fm','Bbmaj7','F♯m','D/F#','Am/G','Cmaj9','C#dim7','Gaug','Esus4']){
    const chord=chordNotes(name), voicing=pianoVoicing(name);
    assert.equal(voicing[0]%12,chord.bass??chord.root);
    assert.deepEqual(voicing.map(midi=>midi%12).sort((a,b)=>a-b),[...chord.notes].sort((a,b)=>a-b));
    assert.ok(voicing.at(-1)-voicing[0]<12);
    const svg=pianoDiagram(name);
    assert.match(svg,/data-chart-instrument="piano".*role="img".*Left-hand piano keys:/);
    assert.equal([...svg.matchAll(/data-piano-midi=/g)].length,24);
    assert.equal([...svg.matchAll(/data-piano-note=/g)].length,voicing.length);
    assert.match(svg,new RegExp('data-piano-midi="'+voicing[0]+'"[^>]*data-piano-bass'));
  }
});
