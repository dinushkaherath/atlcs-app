import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzeSongKey,arrangeSong,keyLabel,songCapo,transpose} from '../public/features/transpose.js';
import {chordNotes} from '../public/chord-charts.js';

test('key analysis recognizes major, minor, dominant openings and non-tonic endings',()=>{
  for(const [lyrics,key] of [
    ['[G]Intro [C]one [F]two [Dm]three [G7]four [C]five','C major'],
    ['[G]Intro [C]one [F]two [Am]three [Dm]four [G7]five','C major'],
    ['[Am]one [Dm]two [E7]three [Am]four','A minor'],
    ['[E7]one [Am]two [Dm]three [E7]four [Am]five','A minor'],
    ['# Capo 3\n\n[G]one [C]two [D7]three [G/B]four [G]five','B♭ major'],
    ['#Capo: 2\n\n[Am]one [Dm]two [E7]three [Am]four','B minor'],
    ['[F♯m]one [Bm]two [C♯7]three [F♯m]four','F♯ minor']
  ])assert.equal(keyLabel(analyzeSongKey(lyrics)),key,lyrics);
  assert.equal(analyzeSongKey('No written chords'),null);
  assert.equal(analyzeSongKey('[C]Only chord').uncertain,true);
});

test('transposition selects easy playable shapes and maintains the sounding chord intervals',()=>{
  const lyrics='# Capo 3\n\n[G]one [C]two [D7]three [G/B]four';
  const names=text=>[...text.matchAll(/\[([^\]]+)\]/g)].map(m=>chordNotes(m[1]));
  const original=names(lyrics);
  for(const instrument of ['guitar','ukulele'])for(let shift=-6;shift<=6;shift++){
    const result=arrangeSong(lyrics,shift,instrument);
    assert.equal(songCapo(result.lyrics),result.capo);
    assert.equal(result.key,keyLabel(analyzeSongKey(lyrics),shift));
    for(const [i,chord] of names(result.lyrics).entries()){
      const delta=shift+3-result.capo;
      const pitch=n=>(n+delta+24)%12;
      assert.equal(chord.root,pitch(original[i].root));
      assert.deepEqual(chord.notes,original[i].notes.map(pitch));
      if(original[i].bass!==null)assert.equal(chord.bass,pitch(original[i].bass));
    }
  }
  assert.equal(arrangeSong(lyrics,0).lyrics,lyrics);
  const easy=arrangeSong('[C]one [F]two [G7]three [C]four',1);
  assert.equal(easy.capo,1);
  assert.match(easy.lyrics,/\[C\]one/);
  assert.equal(easy.key,'D♭ major');
  assert.equal(arrangeSong('[C]one [F]two [G7]three [C]four',2).capo,0);
  assert.equal(arrangeSong('Unchorded lyrics',3).lyrics,'Unchorded lyrics');
  assert.equal(transpose('[Bb]hello [F/A–G7]world',0),'[Bb]hello [F/A–G7]world');
  assert.equal(transpose('[Chorus] [F/A–G7] [-F]',1),'[Chorus] [F#/A#–G#7] [-F#]');
});

test('guitar prefers D shapes at capo 2, 3 and 4 unless fingerings are substantially harder',()=>{
  const song='[D]one [G]two [A]three [D]four [Bm]five [Em]six [A7]seven [D]eight';
  for(const [shift,key] of [[2,'E major'],[3,'F major'],[4,'F♯ major']]){
    const result=arrangeSong(song,shift,'guitar');
    assert.equal(result.key,key);
    assert.equal(result.capo,shift);
    assert.equal(result.lyrics,'# Capo '+shift+'\n\n'+song);
  }
  const cSong='[C]one [F]two [G7]three [C]four';
  for(const shift of [4,5,6]){
    const result=arrangeSong(cSong,shift,'guitar');
    assert.equal(result.capo,shift-2);
    assert.match(result.lyrics,/\[D\]one \[G\]two \[A7\]three/);
  }
  // This compound dominant inversion needs ninth-position guitar fingering
  // in D-family shapes, but C9/E is available entirely in first position.
  const difficult='[D]a [G]b [A]c [D]d [A9/C#]e [D]f [A7]g [D]h';
  const exception=arrangeSong(difficult,3,'guitar');
  assert.equal(exception.key,'F major');
  assert.equal(exception.capo,0);
  assert.match(exception.lyrics,/\[C9\/E\]/);
  assert.equal(arrangeSong('[F]one [Bb]two [C]three [F]four',0).capo,0);
  const uke=arrangeSong(song,3,'ukulele');
  assert.equal(uke.key,'F major');
  assert.notEqual(uke.capo,3);
});

test('guitar prefers E minor shapes from F-sharp minor through G-sharp minor',()=>{
  const song='[Em]one [Am]two [B7]three [Em]four';
  for(const [shift,key] of [[2,'F♯ minor'],[3,'G minor'],[4,'G♯ minor']]){
    const result=arrangeSong(song,shift,'guitar');
    assert.equal(result.key,key);
    assert.equal(result.capo,shift);
    assert.equal(result.lyrics,'# Capo '+shift+'\n\n'+song);
    assert.equal(keyLabel(analyzeSongKey(result.lyrics)),key);
  }
  const alternate=arrangeSong('[Am]one [Dm]two [E7]three [Am]four',-3,'guitar');
  assert.equal(alternate.capo,2);
  assert.match(alternate.lyrics,/\[Em\]one/);
  assert.equal(alternate.key,'F♯ minor');
  assert.equal(arrangeSong(song,0).lyrics,song);
});

test('piano shows sounding chords including authored capo and slash bass without recommending a capo',()=>{
  const lyrics='# Capo 3\n\n1\n[G]One [C]two [D/F#]three [G]four';
  const original=arrangeSong(lyrics,0,'piano');
  assert.equal(original.key,'B♭ major');
  assert.equal(original.capo,0);
  assert.equal(original.lyrics,'1\n[Bb]One [Eb]two [F/A]three [Bb]four');
  const shifted=arrangeSong(lyrics,1,'piano');
  assert.equal(shifted.key,'B major');
  assert.equal(shifted.capo,0);
  assert.equal(shifted.lyrics,'1\n[B]One [E]two [F#/A#]three [B]four');
  assert.equal(arrangeSong(lyrics,0,'guitar').lyrics,lyrics);
});

test('printed roots and slash basses follow the written key before and after transposition',()=>{
  const song='[F]one [A#]two [Gm/A#]three [C7]four [F]five';
  for(const instrument of ['guitar','ukulele','piano']){
    const result=arrangeSong(song,0,instrument);
    assert.equal(result.key,'F major');
    assert.equal(result.lyrics,'[F]one [Bb]two [Gm/Bb]three [C7]four [F]five');
  }
  const lyrics='[D]one [G]two [Em/G]three [A7]four [D]five';
  assert.equal(arrangeSong(lyrics,3,'piano').lyrics,'[F]one [Bb]two [Gm/Bb]three [C7]four [F]five');
  const guitar=arrangeSong(lyrics,3,'guitar');
  assert.equal(guitar.capo,3);
  assert.equal(guitar.lyrics,'# Capo 3\n\n'+lyrics);
  assert.equal(arrangeSong(lyrics,4,'piano').lyrics,'[F#]one [B]two [G#m/B]three [C#7]four [F#]five');
  const cSong='[C]one [G/B]two [F]three [C]four';
  assert.equal(arrangeSong(cSong,1,'piano').lyrics,'[Db]one [Ab/C]two [Gb]three [Db]four');
  assert.equal(arrangeSong('[Em]one [Am]two [B7/D#]three [Em]four',2,'piano').lyrics,
    '[F#m]one [Bm]two [C#7/E#]three [F#m]four');
});
