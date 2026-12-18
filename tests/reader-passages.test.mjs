import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {parseBibleReference,parseReaderPassages} from '../public/bible-references.js';
import {getRootedWeeks} from '../public/get-rooted-schedule.js';

const books=JSON.parse(await readFile(new URL('../public/assets/rcv/books.json',import.meta.url)));
const examples=JSON.parse(await readFile(new URL('fixtures/reader-passages.json',import.meta.url)));
const corpus=[...new Set(examples.flatMap(([,refs])=>refs))];

test('reader and bvim reference examples select the same available verses in request order',()=>{
  for(const [query,expected] of examples){
    const matched=parseReaderPassages(query,books).flatMap(({book,chapter,first=1,last=999})=>
      corpus.filter(reference=>{
        const [,name,c,v]=reference.match(/^(.+) (\d+):(\d+)$/u);
        return name===books[book][0]&&Number(c)===chapter&&Number(v)>=first&&Number(v)<=last;
      })
    );
    assert.deepEqual(matched,expected,query);
  }
});

test('every scheduled reading opens from the search box',()=>{
  assert.deepEqual(parseBibleReference('Jude 5',books),{book:64,chapter:1,first:5,last:undefined});
  for(const query of getRootedWeeks.flat().filter(Boolean))assert.ok(parseReaderPassages(query,books)?.length,query);
  for(const query of ['Matthew 4–3','John 4:2–3:18','Jude 6–5'])assert.deepEqual(parseReaderPassages(query,books),[]);
  assert.equal(parseReaderPassages('eternal life',books),null);
});
