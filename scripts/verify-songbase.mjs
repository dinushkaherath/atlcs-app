import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {readSongbasePage} from '../worker/songbase.js';

const base='https://songbase.life';
const indexUrl=base+'/english_hymnal/i';
const fetchPublic=async url=>{
  const response=await fetch(url,{signal:AbortSignal.timeout(45000)});
  if(!response.ok)throw Error('Songbase HTTP '+response.status);
  return response;
};
const [page,response]=await Promise.all([fetchPublic(indexUrl),fetchPublic(base+'/api/v2/app_data')]);
const [props,library]=await Promise.all([page.text().then(readSongbasePage),response.json()]);
const book=props?.preloaded_current_book;
const apiBook=library.books.find(item=>item.slug==='english_hymnal');
assert.equal(book.slug,'english_hymnal');
assert.deepEqual(book.songs,apiBook.songs);
assert.equal(library.songCount,library.songs.length);
const shippable={source:indexUrl,updatedAt:book.updated_at,songs:book.songs};
const local=new URL('../public/assets/english-hymnal-index.json',import.meta.url);
assert.deepEqual(JSON.parse(await readFile(local,'utf8')),shippable,'Review and update bundled hymnal metadata.');
const translated=JSON.parse(await readFile(new URL('../public/assets/translated-hymnal-index.json',import.meta.url),'utf8'));
assert.equal(translated.source,base+'/api/v2/app_data');
for(const {slug,songs} of translated.books){
  assert.deepEqual(songs,library.books.find(item=>item.slug===slug)?.songs,'Review and update the bundled '+slug+' metadata.');
}
const songs=new Map(library.songs.map(song=>[song.id,song.title]));
for(const [id,number] of Object.entries(book.songs))assert.ok(songs.has(Number(id)),'Missing hymnal song '+id);
console.table([196,493,1693,2148].map(id=>({number:book.songs[id],songId:id,title:songs.get(id)})));
const cursor=Date.parse(library.data_updated_between[1]);
const delta=await (await fetchPublic(base+'/api/v2/app_data?updated_at='+cursor)).json();
assert.equal(Date.parse(delta.data_updated_between[0]),cursor);
console.log(`${Object.keys(book.songs).length} mappings verified against the published English Hymnal. Snapshot ${library.songCount} songs. Delta contains ${delta.songs.length} changed songs.`);
