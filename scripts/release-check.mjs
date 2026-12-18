// Run after building. Validate module dependencies, migration metadata,
// and the compiled preview's asset serving without using production credentials.
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {posix} from 'node:path';
import worker from '../dist/server/index.js';
const sw=await readFile('public/sw.js','utf8');
const match=sw.match(/const SHELL=\[([^\]]+)\]/);
assert.ok(match,'Service worker shell manifest missing');
const shell=new Set([...match[1].matchAll(/'([^']+)'/g)].map(m=>m[1]));
const graph=new Set();
async function visit(path){
 if(graph.has(path))return;
 graph.add(path);
 assert.ok(shell.has(path),'Missing offline shell module: '+path);
 const source=await readFile('public'+path,'utf8');
 for(const m of source.matchAll(/\b(?:from\s*|import\s*(?:\(\s*)?)['"](\.[^'"]+)['"]/g)){
  const dependency=posix.resolve(posix.dirname(path),m[1].split(/[?#]/,1)[0]);
  await visit(dependency);
 }
}
await visit('/app.js');
const html=await readFile('public/index.html','utf8');
for(const m of html.matchAll(/\b(?:src|href)="([^"#]+)"/g)){
 const path=m[1];if(/^(?:https?:|mailto:)/.test(path))continue;
 if(/\.(?:js|css|webmanifest|png|jpg)$/.test(path))await readFile('public/'+path);
 if(path.endsWith('.js'))await visit('/'+path);
 if(path.endsWith('.css'))assert.ok(shell.has('/'+path),'Missing offline stylesheet: '+path);
}
// The synthetic session lets the compiled-asset check read account-only files.
const assetSession={ACS_SESSION_SECRET:'release-fixture',DB:{prepare:()=>({bind:()=>({first:async()=>({
 email:'fixture@example.test',user_id:'fixture',device_id:'fixture',last_seen:Date.now()
})})})}};
for(const path of shell){
 const response=await worker.fetch(new Request('https://release.test'+path,{headers:{cookie:'acs_account='+'a'.repeat(43)}}),assetSession,{});
 assert.equal(response.status,200,'Compiled asset missing: '+path);
 assert.equal(response.headers.get('x-content-type-options'),'nosniff');
 if(path==='/assets/ebooks/himself.pdf'){
  assert.equal(response.headers.get('content-type'),'application/pdf');
  assert.equal(response.headers.get('x-frame-options'),'SAMEORIGIN');
 }
 const expected=await readFile('public'+(path==='/'?'/index.html':path));
 assert.deepEqual(Buffer.from(await response.arrayBuffer()),expected,'Compiled asset differs: '+path);
}
const sql=(await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort();
const journal=JSON.parse(await readFile('drizzle/meta/_journal.json','utf8'));
assert.deepEqual(journal.entries.map(e=>e.tag+'.sql'),sql,'Migration journal differs from SQL files');
assert.deepEqual(journal.entries.map(e=>e.idx),sql.map((_,i)=>i),'Migration sequence is invalid');
console.log(`Release checks passed: ${graph.size} frontend modules, ${shell.size} offline shell URLs, ${sql.length} migrations.`);
