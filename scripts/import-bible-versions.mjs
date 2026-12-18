import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {bookIndex} from '../public/bible-references.js';
import {bibleBookPath,bibleTranslations} from '../public/bible-translations.js';

const source=process.argv[2];
if(!source)throw new Error('Usage: node scripts/import-bible-versions.mjs DIRECTORY_WITH_FOOTNOTE_FREE_TRANSLATION_TXT_FILES');
const books=JSON.parse(await readFile('public/assets/rcv/books.json','utf8'));
const aliases={'1 Chron.':'1 Chronicles','2 Chron.':'2 Chronicles','Esth.':'Esther','S.S.':'Song of Songs','Oba.':'Obadiah'};
const translations=new Map();
for(const code of Object.keys(bibleTranslations).filter(code=>code!=='rcv')){
  const name=code.toUpperCase()+'.txt';
  const lines=(await readFile(join(source,name),'utf8')).replace(/^\uFEFF/,'').trimEnd().split(/\r?\n/);
  const chapters=books.map(([,count])=>Array.from({length:count},()=>[]));
  for(const [index,line] of lines.entries()){
    const match=line.match(/^(.+?) (\d+):(\d+) (\S.*)$/u);
    if(!match)throw new Error(name+' line '+(index+1)+' is not a verse.');
    const [,label,chapter,number,text]=match;
    // The plain-text exports lose the footnote markup. In particular, a
    // flattened "a" can be indistinguishable from the ordinary article.
    // Require a cleaned source instead of silently reintroducing footnotes.
    if(/Footnotes:|[†‡]|\b\d+:\d+(?:-\d+)?\s+(?:Or |Lit |Other mss|Some mss)/u.test(text)||
      (['nasb','nkjv'].includes(code)&&/\[[a-z]{1,2}\]/u.test(text)))
      throw new Error(name+' line '+(index+1)+' contains footnote markup. Import a footnote-free text export.');
    const verses=chapters[bookIndex(books,aliases[label]??label)]?.[Number(chapter)-1];
    const verse=Number(number);
    if(!verses||verse<1||verse<=verses.length)throw new Error(name+' line '+(index+1)+' has an invalid or out-of-order reference.');
    verses[verse-1]=text;
  }
  if(chapters.some(book=>book.some(verses=>!verses.length)))throw new Error(name+' is missing one or more chapters.');
  translations.set(code,chapters);
}

for(const [code,chapters] of translations){
  await mkdir(join('public/assets/bible',code),{recursive:true});
  for(const [book,verses] of chapters.entries()){
    // JSON preserves numbering gaps as null and keeps each chapter on its own line.
    await writeFile(join('public',bibleBookPath(code,book)),'[\n'+verses.map(chapter=>JSON.stringify(chapter)).join(',\n')+'\n]\n');
  }
}
