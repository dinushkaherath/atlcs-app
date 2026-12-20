import assert from 'node:assert/strict';
import test from 'node:test';
import {libraryFixture,expect} from './helpers/library-fixture.mjs';
import {importFiles} from '../public/features/library-import.js';

const file='108RHF3bQb6dgOByv_KMGzHuktJOwU_jL';
const link='https://drive.google.com/file/d/'+file+'/view';
const reply=(bytes,type,name,length=bytes.byteLength)=>new Response(bytes,{headers:{'content-type':type,'content-length':String(length),'content-disposition':'attachment; filename="'+name+'"'}});
async function withFetch(fake,work){
  const real=globalThis.fetch;
  globalThis.fetch=fake;
  try{return await work();}finally{globalThis.fetch=real;}
}

test('the Worker copies a Google Drive file straight into the Library', async()=>{
  const {library,db,objects}=libraryFixture();
  const seen=[];
  const made=await withFetch(async url=>{seen.push(String(url));return reply(new Uint8Array([37,80,68,70]),'application/pdf','Map.pdf');},
    ()=>expect(library('staff','','POST',{google:link,name:'Map (2).pdf',parent:null})));
  assert.ok(seen[0].startsWith('https://drive.usercontent.google.com/download?id='+file));
  const row=db.prepare('SELECT name,bytes,kind,object_key FROM staff_library WHERE id=?').get(made.id);
  assert.deepEqual([row.name,row.bytes,row.kind],['Map (2).pdf',4,null]);
  assert.deepEqual(new Uint8Array(objects.get(row.object_key)),new Uint8Array([37,80,68,70]));
  // A large video stays in Google Drive and becomes a Library file that plays from there. A QuickTime name gains .mov.
  const kept=await withFetch(async()=>reply(new ReadableStream({pull(){}}),'video/quicktime','UR 8 25 26',900_000_000),
    ()=>expect(library('staff','','POST',{google:link,name:'UR 8 25 26',parent:null})));
  const video=db.prepare('SELECT name,bytes,kind,format,object_key FROM staff_library WHERE id=?').get(kept.id);
  assert.deepEqual({...video},{name:'UR 8 25 26.mov',bytes:900_000_000,kind:null,format:null,object_key:'gdrive-ref:'+file});
  // Without a connected Drive it streams from the public link, passing a byte range through for playback.
  let asked;
  const part=await withFetch(async(url,init)=>{asked=[String(url),init.headers.Range];return new Response(new Uint8Array([1,2,3]),{status:206,headers:{'content-type':'video/quicktime','content-range':'bytes 0-2/900000000','content-length':'3'}});},
    ()=>library('staff',kept.id,'GET',undefined,{headers:{Range:'bytes=0-2'}}));
  assert.equal(part.status,206);
  assert.equal(part.headers.get('content-type'),'video/quicktime');
  assert.equal(part.headers.get('content-range'),'bytes 0-2/900000000');
  assert.deepEqual(asked,['https://drive.usercontent.google.com/download?id='+file+'&export=download&confirm=t','bytes=0-2']);
  // When Google answers with its quota page instead, the person is sent to the file in Google Drive.
  const busy=await withFetch(async()=>new Response('<html>Quota exceeded</html>',{headers:{'content-type':'text/html; charset=utf-8'}}),()=>library('staff',kept.id));
  assert.equal(busy.status,302);
  assert.equal(busy.headers.get('location'),'https://drive.google.com/file/d/'+file+'/view');
  // It does not count toward ACS storage, and delete forever leaves the Drive file alone.
  assert.equal(db.prepare("SELECT count(*) AS n FROM staff_library WHERE object_key LIKE 'gdrive-ref:%'").get().n,1);
  const count=db.prepare('SELECT count(*) AS n FROM staff_library').get().n;
  // Other files too large for one request are left for the browser to upload in parts.
  assert.equal((await withFetch(async()=>reply(new ReadableStream({pull(){}}),'application/pdf','Book.pdf',30_000_000),
    ()=>library('staff','','POST',{google:link,name:'Book.pdf',parent:null}))).status,413);
  assert.equal(db.prepare('SELECT count(*) AS n FROM staff_library').get().n,count);
  // Only Google is fetched, and only for people who can add to the Library.
  assert.equal((await library('staff','','POST',{google:'https://example.com/file/d/'+file,parent:null})).status,400);
  assert.equal((await library('member','','POST',{google:link,parent:null})).status,403);
});

// A stand-in for the Library API that records what the import asks for.
function fakeLibrary(){
  const posts=[];let inFlight=0,most=0,next=0;
  const fetch=async(url,init={})=>{
    inFlight++;most=Math.max(most,inFlight);
    await new Promise(resolve=>setTimeout(resolve,5));
    inFlight--;
    const body=JSON.parse(init.body);
    posts.push(body);
    return new Response(JSON.stringify({id:body.google?'file-'+(++next):'folder-'+body.name}),{headers:{'content-type':'application/json'}});
  };
  return {fetch,posts,most:()=>most};
}
const drive=(path,name=path.split('/').pop())=>({name,relativePath:path,size:0,link:'https://drive.google.com/file/d/'+file+'/view',
  google:async()=>{throw new Error('should be copied by the Worker');}});

test('importing a Google folder again skips what the first import made and runs several files at once', async()=>{
  // The first import was cancelled: “Trip” holds a.pdf, the first b.jpg and the converted Plan document.
  const rows=[{id:'top',parent:null,name:'Trip',kind:null}];
  const held={'trip':{null:['a.pdf','b.jpg'],document:['Plan']}};
  const names=(folder,kind,asRows)=>{
    if(kind==='folder')return asRows?rows.filter(row=>row.parent===folder):rows.filter(row=>row.parent===folder).map(row=>row.name);
    return folder==='top'?held.trip[kind]??[]:[];
  };
  const files=[drive('Trip/a.pdf'),drive('Trip/b.jpg'),drive('Trip/b.jpg'),drive('Trip/c.pdf'),drive('Trip/Plan.docx'),
    drive('Trip/New/a.pdf'),drive('Trip/New/d.pdf'),drive('Trip/New/e.pdf')];
  const fake=fakeLibrary();
  const report=await withFetch(fake.fetch,()=>importFiles(files,{parent:null,convert:false,names,maxFile:25e6,skipExisting:true,parallel:4}));
  // The folder “New” is made once even though its files start together; everything in it is new.
  assert.deepEqual(fake.posts.filter(body=>!body.google).map(body=>[body.name,body.parent]),[['New','top']]);
  // a.pdf and the first b.jpg are there; the second b.jpg became “b (2).jpg”, which is not, nor is c.pdf.
  // Without converting, Plan.docx is an upload, which is not there either.
  const copied=fake.posts.filter(body=>body.google).map(body=>body.name+'@'+body.parent).sort();
  assert.deepEqual(copied,['Plan.docx@top','a.pdf@folder-New','b (2).jpg@top','c.pdf@top','d.pdf@folder-New','e.pdf@folder-New'].sort());
  assert.equal(report.existing,2);
  assert.equal(report.created.length,6);
  assert.ok(fake.most()>1,'files are imported at the same time');
});

test('without skipping, an import gives repeated names new ones, as before', async()=>{
  const names=(folder,kind)=>kind===null&&folder===null?['a.pdf']:[];
  const fake=fakeLibrary();
  const report=await withFetch(fake.fetch,()=>importFiles([drive('a.pdf'),drive('a.pdf')],{parent:null,convert:false,names,maxFile:25e6,parallel:2}));
  assert.deepEqual(fake.posts.map(body=>body.name).sort(),['a (2).pdf','a (3).pdf']);
  assert.equal(report.existing,0);
});

test('a Google folder import sends each folder’s Google link along with it', async()=>{
  const fake=fakeLibrary();
  const sources=new Map([['Trip','https://drive.google.com/drive/folders/1gjTjI2kakb_JRRw0GLUerp3p5Y9mirTl'],['Trip/New','https://drive.google.com/drive/folders/1aaaaaaaaaaaaaaaaaaaaaaaa']]);
  await withFetch(fake.fetch,()=>importFiles([drive('Trip/New/a.pdf')],{parent:null,convert:false,names:()=>[],maxFile:25e6,sources}));
  const folders=fake.posts.filter(body=>!body.google).map(body=>[body.name,body.source]);
  assert.deepEqual(folders,[['Trip',sources.get('Trip')],['New',sources.get('Trip/New')]]);
});
