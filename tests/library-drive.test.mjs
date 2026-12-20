import assert from 'node:assert/strict';
import test from 'node:test';
import {libraryFixture,expect} from './helpers/library-fixture.mjs';
import {fakeDrive} from '../tools/fake-google-drive.mjs';

async function withDrive(work){
  const fixture=libraryFixture(),drive=fakeDrive({email:'acs-files@example.test'});
  Object.assign(fixture.env,{ACS_DRIVE_CLIENT_ID:'client',ACS_DRIVE_CLIENT_SECRET:'secret',ACS_DRIVE_TEST_GOOGLE:'https://google.test'});
  const real=globalThis.fetch;
  globalThis.fetch=(input,init)=>{
    const url=String(input instanceof Request?input.url:input);
    return url.startsWith('https://google.test')?drive.fetch(input,init):real(input,init);
  };
  try{return await work({...fixture,drive});}finally{globalThis.fetch=real;}
}
// Connects the administrator's Google account: Google sends them back with a code.
async function connect({library}){
  const start=await library('admin','?drive=connect');
  assert.equal(start.status,302);
  const consent=new URL(start.headers.get('location'));
  assert.equal(consent.searchParams.get('scope'),'https://www.googleapis.com/auth/drive openid email');
  assert.equal(consent.searchParams.get('access_type'),'offline');
  const back=await globalThis.fetch(consent.href,{redirect:'manual'});
  const callback=new URL(back.headers.get('location'));
  assert.equal(callback.pathname,'/api/staff/library/drive-callback');
  const done=await library('admin','drive-callback'+callback.search);
  assert.equal(done.headers.get('location'),'https://example.test/?drive=connected#team/coord/library');
}

test('only administrators connect Google Drive, and the token is stored encrypted', ()=>withDrive(async fixture=>{
  const {library,db,drive}=fixture;
  assert.equal((await library('staff','?drive=connect')).status,403);
  // Before connecting, large uploads use ACS storage as before.
  assert.equal((await expect(library('staff'))).drive.connected,false);
  await connect(fixture);
  const row=db.prepare('SELECT refresh_cipher,email FROM library_drive').get();
  assert.equal(row.email,'acs-files@example.test');
  assert.ok(!row.refresh_cipher.includes(drive.state.refresh));
  const staff=await expect(library('staff')),admin=await expect(library('admin'));
  assert.deepEqual(staff.drive,{connected:true,max:50e9});
  assert.equal(admin.drive.email,'acs-files@example.test');
  // A callback with someone else's or a forged state is refused.
  const forged=await library('admin','drive-callback?code=x&state=abc.def');
  assert.equal(forged.headers.get('location'),'https://example.test/?drive=expired#team/coord/library');
  await expect(library('admin','?drive=disconnect','POST',{}));
  assert.equal((await expect(library('staff'))).drive.connected,false);
}));

test('a large file goes to Google Drive in parts and opens through the Library with its permissions', ()=>withDrive(async fixture=>{
  const {library,db,drive}=fixture;
  await connect(fixture);
  const size=3*1024*1024+17,bytes=new Uint8Array(size).map((_,i)=>i%251);
  // Uploads to Drive do not reserve ACS storage, but names in the folder still count.
  const start=await expect(library('staff','?upload=new','POST',{name:'Retreat video.mp4',size,type:'video/mp4',parent:null,drive:true}),201);
  assert.ok(start.drive.startsWith('https://google.test/session/'));
  assert.equal(db.prepare('SELECT upload_id FROM library_uploads WHERE id=?').get(start.id).upload_id,'gdrive:'+start.drive);
  assert.equal(drive.state.sessions.values().next().value.meta.appProperties.acsUpload,start.id);
  assert.equal(drive.state.sessions.values().next().value.origin,'https://example.test');
  // The browser sends parts to Google; the Worker reports what arrived.
  const put=(from,to)=>drive.fetch(start.drive,{method:'PUT',headers:{'Content-Range':`bytes ${from}-${to-1}/${size}`},body:bytes.slice(from,to)});
  assert.equal((await put(0,2*1024*1024)).status,308);
  assert.equal((await expect(library('staff','?upload='+start.id))).received,2*1024*1024);
  // Finishing too early is refused; someone else cannot see the upload.
  assert.equal((await library('staff','?upload='+start.id+'&complete=1','POST',{})).status,409);
  assert.equal((await library('otherStaff','?upload='+start.id)).status,404);
  assert.equal((await put(2*1024*1024,size)).status,200);
  const made=await expect(library('staff','?upload='+start.id+'&complete=1','POST',{}));
  const row=db.prepare('SELECT object_key,bytes,kind FROM staff_library WHERE id=?').get(made.id);
  assert.match(row.object_key,/^gdrive:file\d{12}$/);
  assert.equal(row.bytes,size);
  assert.equal(db.prepare('SELECT count(*) n FROM library_uploads').get().n,0);
  // It opens from Drive, whole or in ranges.
  const whole=await library('otherStaff',made.id);
  assert.equal(whole.status,200);
  assert.deepEqual(new Uint8Array(await whole.arrayBuffer()),bytes);
  const part=await library('otherStaff',made.id,'GET',undefined,{headers:{range:'bytes=10-19'}});
  assert.equal(part.status,206);
  assert.deepEqual(new Uint8Array(await part.arrayBuffer()),bytes.slice(10,20));
  // People without access cannot open it.
  assert.ok([401,403,404].includes((await library(null,made.id)).status));
  assert.ok([403,404].includes((await library('member',made.id)).status));
  // Delete forever removes it from Drive too.
  await expect(library('staff','','PUT',{action:'trash',ids:[made.id]}));
  await expect(library('staff','','PUT',{action:'delete',ids:[made.id]}));
  assert.deepEqual(drive.state.deleted,[row.object_key.slice(7)]);
}));

test('files imported from Drive links open as the connected account, which can read them', ()=>withDrive(async fixture=>{
  const {library,db,drive,accounts}=fixture;
  await connect(fixture);
  assert.equal((await expect(library('admin','?drive=status'))).read_all,true);
  const id='1YXZ2IEN5-2Ys7tfIXFQmckdEuI_yIAOm',bytes=new Uint8Array(1000).map((_,i)=>i%251);
  drive.state.files.set(id,{id,name:'IMG_6938.MOV',type:'video/quicktime',bytes});
  db.prepare("INSERT INTO staff_library(id,parent,name,bytes,creator,created_at,object_key) VALUES('11111111-2222-4333-8444-555555555555',NULL,'IMG_6938.MOV',1000,?,1,?)").run(accounts.staff.id,'gdrive-ref:'+id);
  const whole=await library('staff','11111111-2222-4333-8444-555555555555');
  assert.equal(whole.status,200);
  assert.equal(whole.headers.get('content-type'),'video/quicktime');
  assert.deepEqual(new Uint8Array(await whole.arrayBuffer()),bytes);
  const part=await library('staff','11111111-2222-4333-8444-555555555555','GET',undefined,{headers:{Range:'bytes=10-12'}});
  assert.equal(part.status,206);
  assert.deepEqual([...new Uint8Array(await part.arrayBuffer())],[10,11,12]);
  // Delete forever keeps the original in Drive: ACS did not make it.
  await expect(library('staff','11111111-2222-4333-8444-555555555555','PUT',{action:'trash'}));
  await expect(library('admin','','PUT',{action:'delete',ids:['11111111-2222-4333-8444-555555555555']}));
  assert.ok(drive.state.files.has(id));
  assert.deepEqual(drive.state.deleted,[]);
}));

test('administrators move large files already in ACS storage into Drive, part by part', ()=>withDrive(async fixture=>{
  const {library,db,drive,accounts,objects}=fixture;
  await connect(fixture);
  const size=40*1024*1024,bytes=new Uint8Array(size).map((_,i)=>(i*7)%256),id='22222222-3333-4444-8555-666666666666';
  objects.set('staff-library-'+id,bytes.buffer);
  db.prepare("INSERT INTO staff_library(id,parent,name,bytes,creator,created_at,object_key) VALUES(?,NULL,'P1001162.MOV',?,?,1,?)").run(id,size,accounts.staff.id,'staff-library-'+id);
  assert.deepEqual([(await expect(library('admin'))).drive.movable,(await expect(library('staff'))).drive.movable],[1,undefined]);
  assert.equal((await library('staff','?drive=move','POST',{})).status,403);
  let step=null,calls=0;
  for(;;){
    step=await expect(library('admin','?drive=move','POST',step?{id:step.id,session:step.session,sig:step.sig,offset:step.offset}:{}));
    calls++;
    if(step.none)break;
    assert.equal(step.name,'P1001162.MOV');
    // A forged session is refused.
    if(step.offset===0&&!step.done)assert.equal((await library('admin','?drive=move','POST',{id,session:'https://evil.test/x',sig:step.sig,offset:0})).status,409);
    if(step.done)step=null;
  }
  assert.equal(calls,4);
  const row=db.prepare('SELECT object_key FROM staff_library WHERE id=?').get(id);
  assert.match(row.object_key,/^gdrive:file/);
  assert.ok(!objects.has('staff-library-'+id));
  assert.deepEqual(drive.state.files.get(row.object_key.slice(7)).bytes,bytes);
  const part=await library('staff',id,'GET',undefined,{headers:{Range:'bytes=5-7'}});
  assert.deepEqual([...new Uint8Array(await part.arrayBuffer())],[35,42,49]);
  assert.equal((await expect(library('admin'))).drive.movable,0);
}));

test('administrators send large files to a folder in a shared drive', ()=>withDrive(async fixture=>{
  const {library,drive}=fixture;
  await connect(fixture);
  drive.state.folderInfo.set('0AbcSharedDriveRoot1',{id:'0AbcSharedDriveRoot1',name:'Drive',driveId:'0AbcSharedDriveRoot1'});
  drive.state.folderInfo.set('1TeamLibraryLargeFiles',{id:'1TeamLibraryLargeFiles',name:'Library large files',driveId:'0AbcSharedDriveRoot1'});
  drive.state.folderInfo.set('1ReadOnlyFolder000',{id:'1ReadOnlyFolder000',name:'Read only',driveId:'0AbcSharedDriveRoot1',canAdd:false});
  drive.state.drives.set('0AbcSharedDriveRoot1','ACS Staff');
  assert.equal((await library('staff','?drive=folder','POST',{link:'https://drive.google.com/drive/folders/1TeamLibraryLargeFiles'})).status,403);
  assert.equal((await library('admin','?drive=folder','POST',{link:'https://drive.google.com/drive/folders/1ReadOnlyFolder000'})).status,403);
  assert.equal((await library('admin','?drive=folder','POST',{link:'https://drive.google.com/drive/folders/1MissingFolder0000'})).status,404);
  assert.deepEqual(await expect(library('admin','?drive=folder','POST',{link:'https://drive.google.com/drive/folders/0AbcSharedDriveRoot1'})),{folder:{name:'ACS Staff',drive:'ACS Staff'}});
  assert.deepEqual(await expect(library('admin','?drive=folder','POST',{link:'https://drive.google.com/drive/folders/1TeamLibraryLargeFiles?usp=sharing'})),{folder:{name:'Library large files',drive:'ACS Staff'}});
  assert.deepEqual((await expect(library('admin'))).drive.folder,{name:'Library large files',drive:'ACS Staff'});
  // A new large upload starts in that folder, and every Drive request supports shared drives.
  const seen=[];
  const real=globalThis.fetch;
  globalThis.fetch=(input,init)=>{seen.push(String(input instanceof Request?input.url:input));return real(input,init);};
  try{
    const started=await library('staff','?upload=new','POST',{name:'Retreat.mp4',size:30_000_000,parent:null,drive:true});
    assert.equal(started.status,201);
    assert.ok((await started.json()).drive);
  }finally{globalThis.fetch=real;}
  const session=[...drive.state.sessions.values()].pop();
  assert.deepEqual(session.meta.parents,['1TeamLibraryLargeFiles']);
  assert.ok(seen.filter(url=>url.includes('/drive/v3/')).every(url=>url.includes('supportsAllDrives=true')),seen);
}));

test('a connection made before shared drives must be renewed to choose a folder', ()=>withDrive(async fixture=>{
  const {library,db}=fixture;
  await connect(fixture);
  db.prepare("UPDATE library_drive SET scope='https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.readonly'").run();
  assert.equal((await expect(library('admin'))).drive.full,false);
  assert.equal((await library('admin','?drive=folder','POST',{link:'https://drive.google.com/drive/folders/1TeamLibraryLargeFiles'})).status,409);
}));

test('files kept in Google Drive count neither in ACS storage nor against a person\'s limit', ()=>withDrive(async fixture=>{
  const {library,db,accounts}=fixture;
  await connect(fixture);
  const add=db.prepare('INSERT INTO staff_library(id,parent,name,bytes,creator,created_at,object_key) VALUES(?,NULL,?,?,?,1,?)');
  add.run('11111111-2222-4333-8444-000000000001','Uploaded.mp4',40e9,accounts.staff.id,'gdrive:file000000000001');
  add.run('11111111-2222-4333-8444-000000000002','Linked.mov',30e9,accounts.staff.id,'gdrive-ref:1YXZ2IEN5-2Ys7tfIXFQmckdEuI');
  await expect(library('admin','','PUT',{action:'policy',person_bytes:1000,trash_days:null,audit_views:true}));
  // A small upload still fits the 1,000 byte personal limit; a Drive upload of any size is not checked against it.
  const form=new FormData();
  form.set('file',new Blob(['x'.repeat(600)]),'Notes.txt');
  await expect(library('staff','','POST',form));
  await expect(library('staff','?upload=new','POST',{name:'Big.mp4',size:5e9,type:'video/mp4',parent:null,drive:true}),201);
  db.exec('DELETE FROM team_storage_snapshot');
  const {storage}=await expect(library('admin'));
  assert.equal(storage.drive,40e9);
  assert.equal(storage.driveLinked,30e9);
  assert.equal(storage.driveLimit,10e12);
  assert.equal(storage.uploads,600);
  assert.ok(storage.used<1e9);
}));

test('a file Google will not hand out publicly is read as the connected Drive account', ()=>withDrive(async fixture=>{
  const {googleImport}=await import('../worker/library-google.js');
  const id='1AbCdEfGhIjKlMnOpQrStUvWxYz0123456';
  const ask=fetcher=>googleImport(new Request('https://atlcs.app/api/staff/library?google='+encodeURIComponent('https://drive.google.com/file/d/'+id+'/view')+'&download=1'),{email:'staff@example.com'},fetcher,fixture.env);
  const viaDrive=(url,init)=>String(url).startsWith('https://google.test')?globalThis.fetch(url,init):new Response('<html>',{headers:{'content-type':'text/html'}});
  // Without a connection the import is refused as before.
  await assert.rejects(ask(viaDrive),/Anyone with the link/);
  await connect(fixture);
  await globalThis.fetch('https://google.test/test/files',{method:'POST',body:JSON.stringify({id,name:'Hosts.MP4',type:'video/mp4',size:3000})});
  let response=await ask(viaDrive);
  // 3 KB is small enough to copy: the bytes come through the account.
  assert.equal(response.headers.get('x-google-link'),null);
  assert.equal(decodeURIComponent(response.headers.get('x-file-name')),'Hosts.MP4');
  assert.equal((await response.arrayBuffer()).byteLength,3000);
  // Google refusing the public download outright falls back the same way.
  response=await ask((url,init)=>String(url).startsWith('https://google.test')?globalThis.fetch(url,init):new Response('no',{status:403}));
  assert.equal((await response.arrayBuffer()).byteLength,3000);
  // A file the account cannot open either is still refused.
  await assert.rejects(googleImport(new Request('https://atlcs.app/api/staff/library?google='+encodeURIComponent('https://drive.google.com/file/d/1ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ/view')+'&download=1'),{email:'staff@example.com'},viaDrive,fixture.env),/Anyone with the link/);
}));
