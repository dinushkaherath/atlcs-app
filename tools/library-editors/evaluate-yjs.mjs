import * as Y from 'yjs';
import {apply,transform} from '../../public/vendor/ot-text.js';
import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
const doc=new Y.Doc(),text=doc.getText('content');
const base='Weekly meeting notes.\n'.repeat(4000);
text.insert(0,base);
const seed=Y.encodeStateAsUpdate(doc);
const copy=new Y.Doc();
Y.applyUpdate(copy,seed);
const a=['First '],b=[base.length,' End'];
text.insert(0,a[0]);copy.getText('content').insert(base.length,b[1]);
const fromA=Y.encodeStateAsUpdate(doc,Y.encodeStateVector(copy));
const fromB=Y.encodeStateAsUpdate(copy,Y.encodeStateVector(doc));
Y.applyUpdate(doc,fromB);Y.applyUpdate(copy,fromA);Y.applyUpdate(copy,fromA);
const result=apply(apply(base,a),transform(b,a,'right'));
assert.equal(text.toString(),result);assert.equal(copy.getText('content').toString(),result);
const updates=[];
doc.on('update',u=>updates.push(u));
for(let i=0;i<100;i++)text.insert(i+7,'a');
const t=new Y.Doc();
Y.applyUpdate(t,Y.encodeStateAsUpdate(copy));
for(const update of [...updates].reverse())Y.applyUpdate(t,update);
assert.equal(t.getText('content').toString(),text.toString());
console.log({input:base.length,yjsSeed:seed.byteLength,yjsCompressed:gzipSync(seed).length,plainCompressed:gzipSync(base).length,
  yjsChanges:fromA.length+fromB.length,otChanges:Buffer.byteLength(JSON.stringify([a,b])),
  yjs100Inserts:updates.reduce((n,u)=>n+u.length,0),ot100Inserts:Array.from({length:100},(_,i)=>JSON.stringify([7+i,'a']).length).reduce((n,v)=>n+v,0)});
