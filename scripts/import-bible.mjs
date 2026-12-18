import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chapterWordCountModule } from './bible-word-counts.mjs';

const source=process.argv[2];
if (!source) throw new Error('Pass the path to RcV.txt.');
const index=[
  ['Gen.','Genesis'],['Exo.','Exodus'],['Lev.','Leviticus'],['Num.','Numbers'],
  ['Deut.','Deuteronomy'],['Josh.','Joshua'],['Judg.','Judges'],['Ruth','Ruth'],
  ['1 Sam.','1 Samuel'],['2 Sam.','2 Samuel'],['1 Kings','1 Kings'],['2 Kings','2 Kings'],
  ['1 Chron.','1 Chronicles'],['2 Chron.','2 Chronicles'],['Ezra','Ezra'],['Neh.','Nehemiah'],
  ['Esth.','Esther'],['Job','Job'],['Psa.','Psalms'],['Prov.','Proverbs'],
  ['Eccl.','Ecclesiastes'],['S.S.','Song of Songs'],['Isa.','Isaiah'],['Jer.','Jeremiah'],
  ['Lam.','Lamentations'],['Ezek.','Ezekiel'],['Dan.','Daniel'],['Hosea','Hosea'],
  ['Joel','Joel'],['Amos','Amos'],['Oba.','Obadiah'],['Jonah','Jonah'],
  ['Micah','Micah'],['Nahum','Nahum'],['Hab.','Habakkuk'],['Zeph.','Zephaniah'],
  ['Hag.','Haggai'],['Zech.','Zechariah'],['Mal.','Malachi'],['Matt.','Matthew'],
  ['Mark','Mark'],['Luke','Luke'],['John','John'],['Acts','Acts'],
  ['Rom.','Romans'],['1 Cor.','1 Corinthians'],['2 Cor.','2 Corinthians'],['Gal.','Galatians'],
  ['Eph.','Ephesians'],['Phil.','Philippians'],['Col.','Colossians'],['1 Thes.','1 Thessalonians'],
  ['2 Thes.','2 Thessalonians'],['1 Tim.','1 Timothy'],['2 Tim.','2 Timothy'],['Titus','Titus'],
  ['Philem.','Philemon'],['Heb.','Hebrews'],['James','James'],['1 Pet.','1 Peter'],
  ['2 Pet.','2 Peter'],['1 John','1 John'],['2 John','2 John'],['3 John','3 John'],
  ['Jude','Jude'],['Rev.','Revelation']
];
const books=new Map(index.map(([code])=>[code,[]]));
const lines=(await readFile(source,'utf8')).replace(/^\uFEFF/,'').split(/\r?\n/);
let count=0;
for (const [i,line] of lines.entries()) {
  if (!line.trim()) continue;
  const verse=line.match(/^(.+?)\s+(\d+):(\d+)\s+(.*)$/);
  if (!verse) throw new Error('Invalid verse on source line '+(i+1));
  const [,code,chapter,number,text]=verse;
  const chapters=books.get(code);
  const c=Number(chapter);
  if (!chapters||c<=0||c>chapters.length+1) throw new Error('Unexpected chapter on source line '+(i+1));
  if (c>chapters.length) chapters.push([]);
  const verses=chapters[c-1];
  if (Number(number)!==verses.length+1) throw new Error('Unexpected verse number on source line '+(i+1));
  verses.push(text);
  count++;
}
if ([...books.values()].some(chapters=>!chapters.length)||count!==31103) throw new Error('Incomplete Recovery Version verse file.');

const folder=fileURLToPath(new URL('../public/assets/rcv/',import.meta.url));
await mkdir(folder,{recursive:true});
const write=(name,data)=>writeFile(folder+name,JSON.stringify(data));
await Promise.all([
  write('books.json',index.map(([code,name])=>[name,books.get(code).length])),
  writeFile(folder+'word-counts.js',chapterWordCountModule(index.map(([code])=>books.get(code)))),
  ...index.map(([code],i)=>write(i+'.json',books.get(code)))
]);
console.log('Imported '+count+' Recovery Version verses in '+books.size+' books.');
