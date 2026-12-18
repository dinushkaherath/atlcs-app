const wordPattern=/[\p{L}\p{M}\p{N}]+(?:['’‐‑-][\p{L}\p{M}\p{N}]+)*/gu;

export function countChapterWords(verses){
  return verses.reduce((count,verse)=>count+(verse.match(wordPattern)?.length??0),0);
}

export function chapterWordCountModule(books){
  const rows=books.map(chapters=>'  '+JSON.stringify(chapters.map(countChapterWords)));
  return '// Generated from the Recovery Version verse files by scripts/import-bible.mjs.\n'+
    'export const chapterWordCounts=[\n'+rows.join(',\n')+'\n];\n';
}
