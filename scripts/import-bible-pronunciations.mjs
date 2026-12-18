import {readFile,writeFile} from 'node:fs/promises';

const input=process.argv[2]??new URL('../atlcs-pronunciations.json',import.meta.url);
const {entries}=JSON.parse(await readFile(input,'utf8'));
if(!Array.isArray(entries)||!entries.length)throw new Error('Expected a pronunciation dictionary with an entries array.');
const readings=entries.map(({name,pronunciations},index)=>{
  if(typeof name!=='string'||!name.trim()||!Array.isArray(pronunciations)||!pronunciations.length||
    pronunciations.some(item=>typeof item?.reading!=='string'||!item.reading.trim())){
    throw new Error('Invalid pronunciation dictionary entry '+(index+1)+'.');
  }
  return [name.trim(),[...new Set(pronunciations.map(({reading})=>reading.trim()))]];
});
await writeFile(new URL('../public/assets/bible-pronunciations.json',import.meta.url),JSON.stringify(readings)+'\n');
console.log('Imported '+readings.length+' Bible pronunciation entries.');
