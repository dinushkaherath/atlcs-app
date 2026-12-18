import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdir,readFile} from 'node:fs/promises';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {validateMediaHeader,validateUploadFields} from '../worker/upload-validation.js';
import worker from '../worker/index.js';
const media=(bytes,type)=>new File([bytes],'test',{type});
// Actual 1x1 PNG; other fixtures intentionally exercise only container headers.
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC1sAAAAASUVORK5CYII=','base64');
function ftyp(major,...compat){const size=16+compat.length*4;const out=Buffer.alloc(size);out.writeUInt32BE(size);out.write('ftyp',4);out.write(major,8);compat.forEach((brand,i)=>out.write(brand,16+4*i));return out;}
test('media headers reject mismatches, truncation and image brands presented as MP4',async()=>{
 for(const [bytes,type] of [[png,'image/png'],[ftyp('isom','mp42'),'video/mp4'],[ftyp('mif1','heic'),'image/heic'],[ftyp('qt  '),'video/quicktime'],[Buffer.from([0xff,0xd8,0xff,0xe0,0,2]),'image/jpeg'],[Buffer.from('47494638396101000100000000','hex'),'image/gif'],[Buffer.from('1a45dfa3874282847765626d','hex'),'video/webm']])assert.equal(await validateMediaHeader(media(bytes,type)),type);
 for(const [bytes,type] of [[png,'image/jpeg'],[png.subarray(0,8),'image/png'],[ftyp('isom','heic'),'video/mp4'],[ftyp('avif','mif1'),'image/heif'],[ftyp('junk'),'video/mp4'],[Buffer.from('000000106674797069736f6d','hex'),'video/mp4'],[Buffer.from('1a45dfa3884282886d6174726f736b61','hex'),'video/webm']])await assert.rejects(validateMediaHeader(media(bytes,type)),/file header/);
});
test('recording audio validation recognizes M4A and rejects mismatched or truncated containers',async()=>{
  assert.equal(await validateMediaHeader(media(ftyp('M4A ','isom','mp42'),'audio/mp4')),'audio/mp4');
  await assert.rejects(validateMediaHeader(media(ftyp('heic','isom'),'audio/mp4')),/file header/);
  await assert.rejects(validateMediaHeader(media(png,'audio/mp4')),/file header/);
  const truncatedAac=Buffer.from('fff15080281ffc','hex');
  await assert.rejects(validateMediaHeader(media(truncatedAac,'audio/aac')),/file header/);
});
test('multipart fields reject duplicates and unexpected files',()=>{
 const form=new FormData();form.set('media',media(png,'image/png'));form.set('caption','test');assert.doesNotThrow(()=>validateUploadFields(form));form.append('caption','duplicate');assert.throws(()=>validateUploadFields(form),/invalid or repeated/);form.delete('caption');form.set('expire',media(png,'image/png'));assert.throws(()=>validateUploadFields(form));form.delete('expire');form.set('unknown','value');assert.throws(()=>validateUploadFields(form));
});
test('invalid uploads consume rate allowance before parsing and never write to storage',async()=>{
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
 try{
 for(const f of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort())db.exec(await readFile('drizzle/'+f,'utf8'));
 const compile=(sql,args=[])=>({bind:(...v)=>compile(sql,v),first:async()=>db.prepare(sql).get(...args)??null,all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>({meta:db.prepare(sql).run(...args)})});
 const user=randomUUID(),token=randomBytes(32).toString('base64url');db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(user,'upload@example.test','salt','hash');db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('base64url'),user,Date.now()+100000);
 db.prepare('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)').run(user,Date.now());
 let writes=0;const tasks=[];const env={ACS_SESSION_SECRET:'test-only',DB:{prepare:compile},MEDIA_BUCKET:{put:async()=>writes++}};
 const post=body=>worker.fetch(new Request('https://example.test/api/reels',{method:'POST',headers:{cookie:'acs_account='+token},body}),env,{waitUntil:p=>tasks.push(p)});
 let form=new FormData();form.set('media',media(png,'image/png'));const uploaded=await post(form);assert.equal(uploaded.status,201);const {id}=await uploaded.json();assert.equal(writes,1);
 env.MEDIA_BUCKET.get=async()=>({body:new Uint8Array([137,80])});
 const read=range=>worker.fetch(new Request('https://example.test/api/reels/content/'+id,{headers:{range,cookie:'acs_account='+token}}),env,{});
 const partial=await read('bytes=0-1');assert.equal(partial.status,206);assert.equal(partial.headers.get('Content-Range'),'bytes 0-1/'+png.length);
 assert.equal((await read('bytes=-999999999999999999999')).status,416);assert.equal((await read('bytes=0-999999999999999999999')).status,416);
 form=new FormData();form.set('media',media(png,'image/jpeg'));assert.equal((await post(form)).status,400);
 for(let i=0;i<6;i++)assert.equal((await post('invalid')).status,400);
 assert.equal((await post('invalid')).status,429);assert.equal(writes,1);await Promise.all(tasks);
 }finally{db.close();}
});

test('image header dimension limits preserve ordinary photos and reject unsupported oversized dimensions',async()=>{
 const large=Buffer.from(png);large.writeUInt32BE(30000,16);large.writeUInt32BE(30000,20);await assert.rejects(validateMediaHeader(media(large,'image/png')),/file header/);
 const ordinary=Buffer.from(png);ordinary.writeUInt32BE(8000,16);ordinary.writeUInt32BE(6000,20);assert.equal(await validateMediaHeader(media(ordinary,'image/png')),'image/png');
});
