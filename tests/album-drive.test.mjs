import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../worker/index.js';
import {libraryFixture,expect} from './helpers/library-fixture.mjs';
import {fakeDrive} from '../tools/fake-google-drive.mjs';
import {albumDriveSummary,albumIndex,moveAlbumsToDrive} from '../worker/album-drive.js';
import {drainMediaDeletions} from '../worker/media-cleanup.js';

const jpeg=(size,fill=7)=>{const bytes=new Uint8Array(size).map((_,i)=>(i*fill)%251);bytes.set([0xff,0xd8,0xff,0xe0,0x00,0x10]);return bytes;};

async function withAlbums(work){
  const fixture=libraryFixture(),drive=fakeDrive({email:'acs-files@example.test'});
  const {db,accounts,env,background}=fixture;
  Object.assign(env,{ACS_DRIVE_CLIENT_ID:'client',ACS_DRIVE_CLIENT_SECRET:'secret',ACS_DRIVE_TEST_GOOGLE:'https://google.test'});
  db.prepare('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)').run(accounts.member.id,Date.now());
  const real=globalThis.fetch;
  globalThis.fetch=(input,init)=>{
    const url=String(input instanceof Request?input.url:input);
    return url.startsWith('https://google.test')?drive.fetch(input,init):real(input,init);
  };
  const call=(person,path='',method='GET',data,headers={})=>{
    const bytes=data instanceof Uint8Array;
    return worker.fetch(new Request('https://example.test/api/albums'+path,{method,
      headers:{...(person?{cookie:'acs_account='+accounts[person].token}:{}),...(data&&!bytes?{'content-type':'application/json'}:{}),
        ...(bytes?{'content-length':String(data.byteLength)}:{}),...headers},
      body:bytes?data:data===undefined?undefined:JSON.stringify(data)}),env,{waitUntil:job=>background.push(job)});
  };
  const connect=async()=>{
    const start=await fixture.library('admin','?drive=connect');
    const back=await globalThis.fetch(start.headers.get('location'),{redirect:'manual'});
    await fixture.library('admin','drive-callback'+new URL(back.headers.get('location')).search);
  };
  try{return await work({...fixture,drive,call,connect});}finally{globalThis.fetch=real;}
}
const upload=(call,person,album,name,bytes)=>expect(call(person,'/'+album+'/items?name='+encodeURIComponent(name)+'&type=image/jpeg&width=40&height=30','POST',bytes,{'content-type':'image/jpeg'}),201);

test('archiving an album moves its originals to a Drive folder and they still open through ACS', ()=>withAlbums(async fixture=>{
  const {db,env,objects,drive,call,connect,accounts,settle}=fixture;
  const {id}=await expect(call('staff','','POST',{title:'Fall retreat 2026'}),201);
  await expect(call('staff','/'+id+'/people','PUT',{people:[{userId:accounts.member.id,role:'viewer'},{userId:accounts.otherStaff.id,role:'manager'}],notify:false}));
  const first=jpeg(3*256*1024+77),second=jpeg(5000,3);
  const {item:one}=await upload(call,'staff',id,'Campfire',first);
  const {item:two}=await upload(call,'staff',id,'IMG_2.JPG',second);
  await expect(call('staff','/'+id+'/items/'+one.id,'PUT',{caption:'Night one'}));
  await expect(call('member','/'+id+'/items/'+one.id+'/comments','POST',{body:'So good, "really"'}),201);
  await expect(call('member','/'+id+'/items/'+one.id+'/tags','POST',{userId:accounts.member.id}),201);
  // Managers see the archive state; only the owner (or an administrator) can start it, and only with Drive connected.
  const view=await expect(call('otherStaff','/'+id));
  assert.equal(view.album.archive.archivedAt,null);assert.equal(view.album.archive.driveConnected,false);
  assert.equal((await call('member','/'+id)).status,200);
  assert.equal((await expect(call('member','/'+id))).album.archive,undefined);
  assert.equal((await call('otherStaff','/'+id+'/archive','PUT',{archive:true})).status,403);
  assert.equal((await call('staff','/'+id+'/archive','PUT',{archive:true})).status,409);
  await connect();
  const {archive}=await expect(call('staff','/'+id+'/archive','PUT',{archive:true}));
  assert.ok(archive.archivedAt);assert.equal(archive.waiting,2);
  assert.equal((await albumDriveSummary(env.DB)).waiting,2);
  // A move cut short keeps its place and finishes later.
  assert.equal(await moveAlbumsToDrive(env,Date.now(),{part:256*1024,parts:2}),0);
  assert.equal(db.prepare('SELECT sent FROM shared_album_drive WHERE key=?').get('album-'+one.id).sent,2*256*1024);
  db.exec('UPDATE shared_album_drive SET lease_until=0');
  assert.equal(await moveAlbumsToDrive(env,Date.now(),{part:256*1024}),2);
  // Both originals are in Drive under their names, in Shared albums/<title>; the R2 copies are gone.
  const library=drive.state.made.find(folder=>folder.name==='ACS Team Library'),albums=drive.state.made.find(folder=>folder.appProperties?.acsFolder==='albums');
  const folder=drive.state.made.find(made=>made.appProperties?.acsAlbum===id);
  assert.deepEqual(albums.parents,[library.id]);assert.deepEqual(folder.parents,[albums.id]);assert.equal(folder.name,'Fall retreat 2026');
  const files=[...drive.state.files.values()].filter(file=>file.parents?.includes(folder.id));
  assert.deepEqual(files.map(file=>file.name).filter(name=>name!=='album.csv').sort(),['Campfire.jpg','IMG_2.JPG']);
  assert.deepEqual(new Uint8Array(files.find(file=>file.name==='Campfire.jpg').bytes),first);
  assert.ok(!objects.has('album-'+one.id));assert.ok(!objects.has('album-'+two.id));
  const state=(await expect(call('staff','/'+id))).album;
  assert.equal(state.archived,true);assert.equal(state.archive.moved,2);assert.equal(state.archive.waiting,0);assert.equal(state.archive.bytes,first.length+second.length);
  assert.equal(state.archive.folder,'https://drive.google.com/drive/folders/'+folder.id);
  // Viewers still open, download and seek the originals; previews and the thumb fallback come from Drive too.
  const original=await call('member','/'+id+'/items/'+one.id+'?download=1');
  assert.equal(original.status,200);assert.match(original.headers.get('content-disposition'),/Campfire\.jpg/);
  assert.match(original.headers.get('etag'),/^"[0-9a-f]{32}"$/);
  assert.deepEqual(new Uint8Array(await original.arrayBuffer()),first);
  const part=await call('member','/'+id+'/items/'+one.id,'GET',undefined,{range:'bytes=10-19'});
  assert.equal(part.status,206);assert.deepEqual(new Uint8Array(await part.arrayBuffer()),first.slice(10,20));
  assert.deepEqual(new Uint8Array(await (await call('member','/'+id+'/items/'+two.id+'?size=thumb')).arrayBuffer()),second);
  assert.equal((await call('outsider','/'+id+'/items/'+one.id)).status,404);
  // The album.csv lists names, captions, tags and comments with each file's Drive link, once everything has moved.
  await moveAlbumsToDrive(env);
  const csv=[...drive.state.files.values()].find(file=>file.name==='album.csv');
  assert.ok(csv);assert.deepEqual(csv.parents,[folder.id]);
  const text=new TextDecoder("utf-8",{ignoreBOM:true}).decode(csv.bytes);
  assert.match(text,/^\ufeffFile name,Type,/);
  assert.match(text,/Campfire\.jpg,image\/jpeg,.*Night one/);
  assert.match(text,/"[^"]*So good, ""really""[^"]*"/);
  assert.match(text,/https:\/\/drive\.google\.com\/file\/d\/file\d+\/view/);
  // It is rewritten in place when something changes, at most hourly.
  await expect(call('staff','/'+id+'/items/'+two.id,'PUT',{caption:'Lake'}));
  db.prepare('UPDATE shared_albums SET archive_checked_at=0 WHERE id=?').run(id);
  await moveAlbumsToDrive(env);
  assert.match(new TextDecoder().decode(drive.state.files.get(csv.id).bytes),/Lake/);
  assert.equal([...drive.state.files.values()].filter(file=>file.name==='album.csv').length,1);
  // New photos in an archived album move too; removed ones are deleted from Drive.
  const {item:three}=await upload(call,'otherStaff',id,'Later',jpeg(2000,5));
  await moveAlbumsToDrive(env);
  assert.ok(!objects.has('album-'+three.id));
  const moved=db.prepare('SELECT drive_id FROM shared_album_drive WHERE key=?').get('album-'+two.id).drive_id;
  await expect(call('staff','/'+id+'/items/'+two.id,'DELETE'));
  await settle();await drainMediaDeletions(env);
  await moveAlbumsToDrive(env);
  assert.ok(drive.state.deleted.includes(moved));
  assert.equal(db.prepare('SELECT count(*) n FROM shared_album_drive WHERE key=?').get('album-'+two.id).n,0);
  // Stopping keeps what moved; new uploads stay in R2.
  const stopped=await expect(call('staff','/'+id+'/archive','PUT',{archive:false}));
  assert.equal(stopped.archive.archivedAt,null);assert.equal(stopped.archive.moved,2);
  const {item:four}=await upload(call,'staff',id,'Kept',jpeg(1500,2));
  await moveAlbumsToDrive(env);
  assert.ok(objects.has('album-'+four.id));
  assert.equal((await call('member','/'+id+'/items/'+one.id)).status,200);
  // Deleting the album deletes its Drive folder.
  await expect(call('staff','/'+id,'DELETE'));
  await settle();
  assert.ok(drive.state.deleted.includes(folder.id));
  await moveAlbumsToDrive(env);
  assert.equal(db.prepare('SELECT count(*) n FROM shared_album_drive').get().n,0);
}));

test('album originals stay in R2 when Drive has no room or the copy does not match', ()=>withAlbums(async fixture=>{
  const {db,env,objects,drive,call,connect}=fixture;
  await connect();
  const {id}=await expect(call('staff','','POST',{title:'Trip'}),201);
  const {item}=await upload(call,'staff',id,'One',jpeg(4000));
  await expect(call('staff','/'+id+'/archive','PUT',{archive:true}));
  drive.state.quota={limit:'10000',usage:'9000'};
  assert.equal(await moveAlbumsToDrive(env),0);
  assert.match(db.prepare('SELECT error FROM shared_album_drive').get().error,/room/);
  assert.ok(objects.has('album-'+item.id));
  drive.state.quota=null;
  db.exec('UPDATE shared_album_drive SET lease_until=0');
  const original=globalThis.fetch;
  globalThis.fetch=async(input,init)=>{
    const response=await original(input,init);
    if(String(input instanceof Request?input.url:input).includes('fields=id,size,md5Checksum')){
      const body=await response.json();return new Response(JSON.stringify({...body,size:'1'}),{headers:{'content-type':'application/json'}});
    }
    return response;
  };
  assert.equal(await moveAlbumsToDrive(env),0);
  globalThis.fetch=original;
  assert.match(db.prepare('SELECT error FROM shared_album_drive').get().error,/does not match/);
  assert.ok(objects.has('album-'+item.id));
  assert.equal((await call('staff','/'+id+'/items/'+item.id)).status,200);
  // A CSV cell that starts like a formula is quoted so spreadsheets show it as text.
  await expect(call('staff','/'+id+'/items/'+item.id,'PUT',{caption:'=HYPERLINK("x")'}));
  assert.match(await albumIndex(env.DB,{id}),/"'=HYPERLINK\(""x""\)"/);
}));
