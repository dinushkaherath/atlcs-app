import './write-version.mjs';
import { readdir, readFile, mkdir, writeFile, copyFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const root=resolve('public');
const types={html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',js:'text/javascript; charset=utf-8',mjs:'text/javascript; charset=utf-8',
  json:'application/json; charset=utf-8',webmanifest:'application/manifest+json',png:'image/png',jpg:'image/jpeg',pdf:'application/pdf',
  wasm:'application/wasm',bcmap:'application/octet-stream',pfb:'application/octet-stream',ttf:'font/ttf',woff2:'font/woff2',icc:'application/octet-stream'};
const assets={};
async function scan(dir) {
  for (const entry of await readdir(dir,{withFileTypes:true})) {
    const file=join(dir,entry.name);
    if (entry.isDirectory()) {await scan(file);continue;}
    const ext=entry.name.split('.').at(-1);
    if (!types[ext]) continue;
    const isBinary=ext==='jpg'||ext==='png'||ext==='pdf'||ext==='woff2';
    const bytes=await readFile(file);
    assets['/'+relative(root,file)]=[types[ext],!isBinary,(isBinary?bytes:gzipSync(bytes)).toString('base64')];
  }
}
await scan(root);
const worker=(await readFile('worker/index.js','utf8'))
  .replace("import { serveAsset } from './assets.js';",'');
const embedded=`
const embedded=JSON.parse(${JSON.stringify(JSON.stringify(assets))});
function serveAsset(request) {
  const { pathname }=new URL(request.url);
  if (request.method!=='GET'&&request.method!=='HEAD') return new Response(null,{status:405});
  const asset=embedded[pathname==='/'?'/index.html':pathname];
  if (!Array.isArray(asset)) return new Response('Page could not be found.',{status:404});
  const [type,compressed,encoded]=asset;
  const headers={'Content-Type':type,'X-Content-Type-Options':'nosniff','Cache-Control':pathname.startsWith('/assets/')?'public, max-age=3600':'no-cache'};
  let body=null;
  if (request.method==='GET') {
    const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
    body=compressed?new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')):bytes;
  }
  return new Response(body,{headers});
}
`;
await mkdir('dist/server',{recursive:true});
await writeFile('dist/server/index.js',worker+embedded);

for (const name of await readdir('worker')) {
  if (name.endsWith('.js')&&name!=='index.js'&&name!=='assets.js') await copyFile('worker/'+name,'dist/server/'+name);
}
// The server shares these parsers with the browser.
await mkdir('dist/public',{recursive:true});
for (const name of ['usage-pages.js','csv.js','youtube.js','bible-references.js','scripture-schedule.js','chat-mentions.js','songbase-data.js','song-media.js','event-calendar.js','event-rsvp-fields.js','quiet-hours.js','staff-calc.js','finance-budget-calc.js','coord-calc.js','schedule-calc.js','headcount-calc.js','announcement-links.js','team-routes.js','notification-categories.js','get-rooted-schedule.js','ebooks.js','office-import.js','unzip.js','document-tabs.js']) await copyFile('public/'+name,'dist/public/'+name);
await mkdir('dist/public/assets/rcv',{recursive:true});
for (const name of ['books.json','word-counts.js']) await copyFile('public/assets/rcv/'+name,'dist/public/assets/rcv/'+name);
await mkdir('dist/public/vendor',{recursive:true});
await copyFile('public/vendor/ot-text.js','dist/public/vendor/ot-text.js');
