import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import worker from '../worker/index.js';
import {libraryFixture} from './helpers/library-fixture.mjs';
import {fakeDrive} from '../tools/fake-google-drive.mjs';
import {mediaDriveSummary,moveRecordingsToDrive} from '../worker/media-drive.js';

async function withDrive(work){
  const fixture=libraryFixture(),drive=fakeDrive({email:'acs-files@example.test'});
  Object.assign(fixture.env,{ACS_DRIVE_CLIENT_ID:'client',ACS_DRIVE_CLIENT_SECRET:'secret',ACS_DRIVE_TEST_GOOGLE:'https://google.test'});
  const real=globalThis.fetch;
  globalThis.fetch=(input,init)=>{
    const url=String(input instanceof Request?input.url:input);
    return url.startsWith('https://google.test')?drive.fetch(input,init):real(input,init);
  };
  cookie='acs_account='+fixture.accounts.member.token;
  try{return await work({...fixture,drive});}finally{globalThis.fetch=real;}
}
async function connect({library}){
  const start=await library('admin','?drive=connect');
  const back=await globalThis.fetch(start.headers.get('location'),{redirect:'manual'});
  await library('admin','drive-callback'+new URL(back.headers.get('location')).search);
}
let cookie='';
const content=(env,key,headers={},method='GET')=>worker.fetch(new Request('https://example.test/api/media/content/'+key,{method,headers:{cookie,...headers}}),env,{waitUntil(){}});

test('uploaded videos of YouTube recordings move to Google Drive and still download through ACS', ()=>withDrive(async fixture=>{
  const {db,env,objects,drive}=fixture;
  const video=randomUUID()+'.mp4',audio=randomUUID()+'.mp3',other=randomUUID()+'.mp4';
  const size=3*256*1024+123,bytes=new Uint8Array(size).map((_,i)=>(i*7)%251);
  objects.set(video,bytes.slice().buffer);objects.set(audio,new Uint8Array(5000).buffer);objects.set(other,new Uint8Array(4000).buffer);
  const insert=db.prepare(`INSERT INTO media_items(id,title,description,collection,video,audio,artwork,duration,reel,created,updated,companion_video)
    VALUES(?,?,'','',?,?,'',0,0,1,1,?)`);
  const item=randomUUID();
  insert.run(item,'Sunday message','https://www.youtube.com/watch?v=4J-Dxb586Ck','/api/media/content/'+audio,'/api/media/content/'+video);
  // A recording without YouTube keeps its video in R2: the app streams it.
  insert.run(randomUUID(),'Retreat','/api/media/content/'+other,'','');
  // Nothing moves until Google Drive is connected.
  assert.equal(await moveRecordingsToDrive(env),0);
  await connect(fixture);
  assert.equal((await mediaDriveSummary(env.DB)).waiting,1);
  // A move cut short keeps its place and finishes on the next run.
  assert.equal(await moveRecordingsToDrive(env,Date.now(),{part:256*1024,parts:2}),0);
  assert.equal(db.prepare('SELECT sent FROM media_drive WHERE key=?').get(video).sent,2*256*1024);
  assert.ok(objects.has(video));
  db.exec('UPDATE media_drive SET lease_until=0');
  assert.equal(await moveRecordingsToDrive(env,Date.now(),{part:256*1024}),1);
  const row=db.prepare('SELECT * FROM media_drive WHERE key=?').get(video);
  assert.ok(row.drive_id);assert.equal(row.size,size);assert.equal(row.mime,'video/mp4');
  assert.deepEqual(new Uint8Array(drive.state.files.get(row.drive_id).bytes),bytes);
  assert.equal(drive.state.files.get(row.drive_id).name,'Sunday message · Video.mp4');
  assert.equal(drive.state.made.find(folder=>folder.appProperties?.acsFolder==='hear').name,'Hear recordings');
  // The R2 copy is gone; audio and recordings without YouTube stay.
  assert.ok(!objects.has(video));assert.ok(objects.has(audio));assert.ok(objects.has(other));
  assert.deepEqual(await mediaDriveSummary(env.DB),{files:1,bytes:size,waiting:0,failed:0});
  // Downloads come from Drive, whole, in ranges (to resume) and as HEAD, with a strong ETag.
  const whole=await content(env,video);
  assert.equal(whole.status,200);
  assert.equal(whole.headers.get('content-type'),'video/mp4');
  assert.match(whole.headers.get('etag'),/^"[0-9a-f]{32}"$/);
  assert.deepEqual(new Uint8Array(await whole.arrayBuffer()),bytes);
  const part=await content(env,video,{range:'bytes=100-199','if-range':whole.headers.get('etag')});
  assert.equal(part.status,206);
  assert.equal(part.headers.get('content-range'),`bytes 100-199/${size}`);
  assert.deepEqual(new Uint8Array(await part.arrayBuffer()),bytes.slice(100,200));
  const head=await content(env,video,{},'HEAD');
  assert.equal(head.headers.get('content-length'),String(size));
  // A stale If-Range gets the whole file instead of a mismatched part.
  assert.equal((await content(env,video,{range:'bytes=0-9','if-range':'"old"'})).status,200);
  // Removing the uploaded video removes the Drive copy too.
  db.prepare("UPDATE media_items SET companion_video='' WHERE id=?").run(item);
  await moveRecordingsToDrive(env);
  assert.deepEqual(drive.state.deleted,[row.drive_id]);
  assert.equal(db.prepare('SELECT count(*) n FROM media_drive').get().n,0);
  assert.equal((await content(env,video)).status,404);
}));

test('a Drive copy that does not match is not used and the R2 copy stays', ()=>withDrive(async fixture=>{
  const {db,env,objects}=fixture;
  await connect(fixture);
  const video=randomUUID()+'.mp4';
  objects.set(video,new Uint8Array(1000).buffer);
  db.prepare(`INSERT INTO media_items(id,title,description,collection,video,audio,artwork,duration,reel,created,updated,companion_video)
    VALUES(?,?,'','',?,'','',0,0,1,1,?)`).run(randomUUID(),'Message','https://youtu.be/4J-Dxb586Ck','/api/media/content/'+video);
  // Google reports a different size for the finished file.
  const original=globalThis.fetch;
  globalThis.fetch=async(input,init)=>{
    const response=await original(input,init);
    if(String(input instanceof Request?input.url:input).includes('fields=id,size,md5Checksum')){
      const body=await response.json();return new Response(JSON.stringify({...body,size:'999'}),{headers:{'content-type':'application/json'}});
    }
    return response;
  };
  assert.equal(await moveRecordingsToDrive(env),0);
  globalThis.fetch=original;
  const row=db.prepare('SELECT drive_id,failures,error FROM media_drive WHERE key=?').get(video);
  assert.equal(row.drive_id,null);assert.equal(row.failures,1);
  assert.match(row.error,/does not match/);
  assert.ok(objects.has(video));
  assert.equal((await content(env,video)).status,200);
}));

test('recordings stay in R2 when the connected Google Drive has no room', ()=>withDrive(async fixture=>{
  const {db,env,objects,drive}=fixture;
  await connect(fixture);
  drive.state.quota={limit:'10000',usage:'9500'};
  const video=randomUUID()+'.mp4';
  objects.set(video,new Uint8Array(1000).buffer);
  db.prepare(`INSERT INTO media_items(id,title,description,collection,video,audio,artwork,duration,reel,created,updated,companion_video)
    VALUES(?,?,'','',?,'','',0,0,1,1,?)`).run(randomUUID(),'Message','https://youtu.be/4J-Dxb586Ck','/api/media/content/'+video);
  assert.equal(await moveRecordingsToDrive(env),0);
  assert.match(db.prepare('SELECT error FROM media_drive WHERE key=?').get(video).error,/does not have room/);
  assert.ok(objects.has(video));
  assert.equal(drive.state.sessions.size,0);
}));
