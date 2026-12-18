import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdir,readFile} from 'node:fs/promises';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import worker from '../worker/index.js';

const roles={
  admin:'administrator',staff:'staff',intern:'intern',staffCoach:'staff_coach',events:'events_manager',news:'announcements_manager',media:'media_manager',community:'community_manager',reading:'reading_manager',resources:'resources_manager',finance:'finance_manager',shop:'shop_manager'
};
const bootstrapKey='local-test-admin-bootstrap-key';
const permissions=(events=false,announcements=false,media=false)=>({events,announcements,media,community:events&&announcements&&media,reading:events&&announcements&&media,resources:events&&announcements&&media,finance:events&&announcements&&media,shop:events&&announcements&&media});

async function fixture(t,beforeMigration) {
  const db=new DatabaseSync(':memory:');
  const tasks=[];
  t.after(async()=>{try {await Promise.all(tasks);} finally {db.close();}});
  db.exec('PRAGMA foreign_keys=ON');
  let membershipMigrated=false;
  function user(name,role,{verified=true}={}) {
    const id=randomUUID(),token=randomBytes(32).toString('base64url'),email=name+'@example.test';
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,email,'salt','hash');
    db.prepare('INSERT INTO account_sessions VALUES (?,?,?)')
      .run(createHash('sha256').update(token).digest('base64url'),id,Date.now()+600000);
    if (verified) db.prepare('INSERT INTO account_email_verification(user_id,verified_at) VALUES (?,?)').run(id,Date.now());
    if (verified&&membershipMigrated) db.prepare('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)').run(id,Date.now());
    if (role===roles.admin) db.prepare('INSERT INTO media_admins VALUES (?)').run(id);
    else if(role===roles.intern)db.prepare('INSERT INTO staff_intern_grants VALUES (?,?)').run(id,Date.now());
    else if (role) db.prepare('INSERT INTO account_roles VALUES (?,?)').run(id,role);
    return {id,token,email};
  }
  for (const file of (await readdir('drizzle')).filter(name=>name.endsWith('.sql')).sort()) {
    if (file.endsWith('_acs_granular_rbac.sql')) beforeMigration?.(db,user);
    db.exec(await readFile('drizzle/'+file,'utf8'));
    if (file==='0029_community_membership.sql') membershipMigrated=true;
  }
  const prepare=(sql,args=[])=>{
    const execute=()=>({meta:db.prepare(sql).run(...args)});
    return {bind:(...values)=>prepare(sql,values),execute,run:async()=>execute(),
      first:async()=>db.prepare(sql).get(...args)??null,all:async()=>({results:db.prepare(sql).all(...args)})};
  };
  const env={
    DB:{prepare,batch:async statements=>{
      db.exec('BEGIN');
      try {
        const result=statements.map(statement=>statement.execute());
        db.exec('COMMIT');
        return result;
      } catch(error) {db.exec('ROLLBACK');throw error;}
    }},
    ACS_SESSION_SECRET:'test-only',
    ACS_ADMIN_BOOTSTRAP_TOKEN:bootstrapKey,
    MEDIA_BUCKET:{
      createMultipartUpload:async()=>({uploadId:'test-upload'}),
      resumeMultipartUpload:()=>({abort:async()=>{}}),
      delete:async()=>{}
    }
  };
  const request=(who,path,method='GET',body,headers={})=>{
    if (who) headers.cookie='acs_account='+who.token;
    if (body!==undefined) headers['content-type']='application/json';
    return worker.fetch(new Request('https://example.test/api/'+path,{method,headers,body:JSON.stringify(body)}),
      env,{waitUntil:task=>tasks.push(task)});
  };
  const role=(actor,target,role,assign=true)=>request(actor,'admin/roles','PUT',{email:target.email,role,assign});
  let regular;
  const asReader=(...args)=>request(regular??=user('fixture-reader'),...args);
  return {db,env,user,request,role,asReader};
}

async function status(response,expected) {
  const result=await response;
  assert.equal(result.status,expected,await result.clone().text());
  return result.json();
}

test('administrators can browse and filter registered users across pages',async t=>{
  const {db,user,request}=await fixture(t);
  const admin=user('directory-admin',roles.admin),manager=user('directory-manager',roles.events);
  const applicant=user('directory-applicant',undefined,{verified:false});
  const regular=user('directory-unrequested',undefined,{verified:false});
  db.prepare('INSERT INTO profiles VALUES (?,?)').run(applicant.id,'Applicant Tést');
  const requestedAt=Date.now();
  db.prepare('INSERT INTO account_phones VALUES (?,?)').run(applicant.id,'+14045550123');
  db.prepare('INSERT INTO account_registration_dates VALUES (?,?)').run(applicant.id,requestedAt-1000);
  db.prepare('INSERT INTO community_access_requests VALUES (?,?)').run(applicant.id,requestedAt);
  const insert=db.prepare('INSERT INTO accounts VALUES (?,?,?,?)');
  for (let i=0;i<52;i++) insert.run(randomUUID(),'fixture-'+i.toString().padStart(2,'0')+'@example.test','salt','hash');
  await status(request(null,'admin/users'),401);
  for (const who of [manager,regular]) await status(request(who,'admin/users'),403);
  const exportPath='admin/users?export=csv&q=applicant&access=pending';
  await status(request(null,exportPath),401);
  for (const who of [regular,manager]) await status(request(who,exportPath),403);
  const exported=await request(admin,exportPath);
  assert.match(exported.headers.get('content-disposition'),/^attachment; filename="acs-people-.*\.csv"$/);
  assert.match(exported.headers.get('cache-control'),/no-store/);
  const lines=(await exported.text()).trimEnd().split('\r\n');
  assert.equal(lines.length,57);
  assert.equal(lines[0],'"Member code","Name","Email","Community access","Roles","Access requested at (UTC)","Phone number","Account created at (UTC)","Email verified at (UTC)","Access approved at (UTC)","Approved by (member code)"');
  assert.ok(lines.includes(`"${applicant.id}","Applicant Tést","${applicant.email}","Pending","No management roles","${new Date(requestedAt).toISOString()}","'+14045550123","${new Date(requestedAt-1000).toISOString()}","","",""`));
  assert.ok(lines.some(line=>line.startsWith(`"${admin.id}","","${admin.email}","Approved","Administrator","","","","`)));
  const first=await status(request(admin,'admin/users'),200);
  assert.equal(first.total,56);
  assert.equal(first.users.length,50);
  assert.ok(first.next);
  const next=await status(request(admin,'admin/users?after='+encodeURIComponent(first.next)),200);
  assert.equal(next.total,56);
  assert.equal(next.next,null);
  assert.equal(new Set([...first.users,...next.users].map(account=>account.id)).size,56);
  const pending=await status(request(admin,'admin/users?access=pending&q=applicant%20test'),200);
  assert.deepEqual(pending.users,[{id:applicant.id,email:applicant.email,name:'Applicant Tést',access:'pending',registeredAt:requestedAt-1000,approvedAt:null,roles:[]}]);
  const approved=await status(request(admin,'admin/users?access=approved'),200);
  assert.deepEqual(approved.users.map(({access,roles})=>({access,roles})),[
    {access:'approved',roles:[roles.admin]},{access:'approved',roles:[roles.events]}
  ]);
  const [legacy]=(await status(request(admin,'admin/users?q=unrequested'),200)).users;
  assert.equal(legacy.access,'not_requested');
  assert.equal(legacy.registeredAt,null);
  const fuzzy=await status(request(admin,'admin/users?q=test%20applciant&access=pending&role=none'),200);
  assert.deepEqual(fuzzy.users,pending.users);
  const emailMatch=await status(request(admin,'admin/users?q=directory%20manger&role=events_manager'),200);
  assert.deepEqual(emailMatch.users.map(account=>account.id),[manager.id]);
  const ranked=await status(request(admin,'admin/users?q=fixutre'),200);
  assert.equal(ranked.total,52);
  assert.equal(ranked.users.length,50);
  const rankedNext=await status(request(admin,'admin/users?q=fixutre&after='+encodeURIComponent(ranked.next)),200);
  assert.equal(rankedNext.total,52);
  assert.equal(rankedNext.next,null);
  assert.equal(new Set([...ranked.users,...rankedNext.users].map(account=>account.id)).size,52);
  const approvedAt=db.prepare('SELECT approved_at FROM community_memberships WHERE user_id=?').get(manager.id).approved_at;
  assert.equal(approved.users.find(account=>account.id===manager.id).approvedAt,approvedAt);
  assert.equal((await status(request(admin,'admin/users?id='+manager.id),200)).approvedAt,approvedAt);
  const direct=await status(request(admin,'admin/users?id='+applicant.id),200);
  assert.deepEqual(direct,{...pending.users[0],requestedAt});
  await status(request(manager,'admin/users?id='+applicant.id),403);
});

test('Small groups migration preserves existing resources including hidden entries',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE more_resources (id INTEGER PRIMARY KEY,revision TEXT,links TEXT)');
  const existing=[{title:'Hidden',href:'#ebooks',description:'',visible:false},{title:'Guide',href:'https://example.test',description:'Custom'}];
  db.prepare('INSERT INTO more_resources VALUES (1,?,?)').run('initial',JSON.stringify(existing));
  const migration=await readFile('drizzle/0085_more_small_groups.sql','utf8');
  const first={title:'Find Small Groups',href:'#groups',description:''};
  db.exec(migration);
  const saved=db.prepare('SELECT revision,links FROM more_resources').get();
  assert.notEqual(saved.revision,'initial');
  assert.deepEqual(JSON.parse(saved.links),[first,...existing]);
  db.exec("UPDATE more_resources SET links='[]'");
  db.exec(migration);
  assert.deepEqual(JSON.parse(db.prepare('SELECT links FROM more_resources').get().links),[first]);
});

test('feedback resource migration appends once and preserves custom order and visibility',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE more_resources (id INTEGER PRIMARY KEY,revision TEXT,links TEXT)');
  const existing=[{title:'Hidden',href:'#ebooks',description:'',visible:false},{title:'Guide',href:'https://example.test',description:'Custom'}];
  db.prepare('INSERT INTO more_resources VALUES (1,?,?)').run('initial',JSON.stringify(existing));
  const migration=await readFile('drizzle/0091_more_feedback.sql','utf8');
  const added={title:'Send feedback',href:'#feedback',description:'Report a bug or suggest an improvement'};
  db.exec(migration);
  const saved=db.prepare('SELECT revision,links FROM more_resources').get();
  assert.notEqual(saved.revision,'initial');
  assert.deepEqual(JSON.parse(saved.links),[...existing,added]);
  db.exec(migration);
  assert.deepEqual(db.prepare('SELECT revision,links FROM more_resources').get(),saved);
  const custom=[{...added,title:'Suggestions',visible:false},...existing];
  db.prepare('UPDATE more_resources SET links=?,revision=?').run(JSON.stringify(custom),'custom');
  db.exec(migration);
  assert.deepEqual({...db.prepare('SELECT revision,links FROM more_resources').get()},{revision:'custom',links:JSON.stringify(custom)});
});

test('Gallery resource migration preserves all saved positions and existing hidden Gallery links',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE more_resources (id INTEGER PRIMARY KEY,revision TEXT,links TEXT)');
  const migration=await readFile('drizzle/0118_more_gallery.sql','utf8');
  const gallery={title:'Gallery',href:'#gallery',description:'Photos and videos from ACS'};
  const existing=Array.from({length:34},(_,i)=>({title:'Resource '+i,href:'#ebooks',description:'',...(i===0?{visible:false}:{})}));
  db.prepare('INSERT INTO more_resources VALUES (1,?,?)').run('initial',JSON.stringify(existing));
  db.exec(migration);
  const saved=db.prepare('SELECT revision,links FROM more_resources').get();
  assert.notEqual(saved.revision,'initial');
  assert.deepEqual(JSON.parse(saved.links),[...existing,gallery]);
  db.exec(migration);
  assert.deepEqual(db.prepare('SELECT revision,links FROM more_resources').get(),saved);
  const custom=[{...gallery,title:'Our photos',visible:false},...existing];
  db.prepare('UPDATE more_resources SET links=?,revision=?').run(JSON.stringify(custom),'custom');
  db.exec(migration);
  assert.deepEqual({...db.prepare('SELECT revision,links FROM more_resources').get()},{revision:'custom',links:JSON.stringify(custom)});
});

test('social media migration appends missing links and preserves existing resources',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE more_resources (id INTEGER PRIMARY KEY,revision TEXT,links TEXT)');
  const existing=[{title:'Hidden',href:'#ebooks',description:'',visible:false},{title:'Our channel',href:'https://youtube.com/@AtlantaChristianStudents/',description:'Custom',visible:false}];
  db.prepare('INSERT INTO more_resources VALUES (1,?,?)').run('initial',JSON.stringify(existing));
  const migration=await readFile('drizzle/0120_more_social_media.sql','utf8');
  db.exec(migration);
  const saved=db.prepare('SELECT revision,links FROM more_resources').get();
  assert.notEqual(saved.revision,'initial');
  assert.deepEqual(JSON.parse(saved.links),[...existing,
    {title:'ACS Georgia Tech on Instagram',href:'https://www.instagram.com/acs_gt/',description:'@acs_gt'},
    {title:'ACS Georgia State on Instagram',href:'https://www.instagram.com/acs_gsu/',description:'@acs_gsu'}]);
  db.exec(migration);
  assert.deepEqual(db.prepare('SELECT revision,links FROM more_resources').get(),saved);
});

test('Free ebooks migration restores a hidden entry in place or adds a missing entry only once',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE more_resources (id INTEGER PRIMARY KEY,revision TEXT,links TEXT)');
  const migration=await readFile('drizzle/0121_restore_free_ebooks.sql','utf8');
  const other=[{title:'Groups',href:'#groups',description:'',visible:false},{title:'Guide',href:'https://example.test',description:'Custom'}];
  const ebook={title:'Study ebooks',href:'#ebooks',description:'Saved description',section:'Study'};
  db.prepare('INSERT INTO more_resources VALUES (1,?,?)').run('initial',JSON.stringify([other[0],{...ebook,visible:false},other[1]]));
  db.exec(migration);
  const get=()=>db.prepare('SELECT revision,links FROM more_resources').get();
  const saved=get();
  assert.notEqual(saved.revision,'initial');
  assert.deepEqual(JSON.parse(saved.links),[other[0],ebook,other[1]]);
  db.exec(migration);
  assert.deepEqual(get(),saved);
  db.prepare('UPDATE more_resources SET links=?,revision=?').run(JSON.stringify(other),'missing');
  db.exec(migration);
  const appended=get();
  assert.notEqual(appended.revision,'missing');
  assert.deepEqual(JSON.parse(appended.links),[...other,{title:'Free ebooks',href:'#ebooks',description:''}]);
  db.exec(migration);
  assert.deepEqual(get(),appended);
  db.prepare('UPDATE more_resources SET links=?,revision=?').run(JSON.stringify([{...ebook,visible:true},...other]),'visible');
  db.exec(migration);
  assert.deepEqual({...get()},{revision:'visible',links:JSON.stringify([{...ebook,visible:true},...other])});
});

test('More resources preserve admin order and require a current administrator to publish',async t=>{
  const {user,request,asReader}=await fixture(t);
  const admin=user('more-admin',roles.admin),manager=user('more-manager',roles.media);
  const path='admin/more-resources';
  const defaults=await status(asReader('more-resources'),200);
  assert.equal(defaults.links[0].href,'#groups');
  assert.equal(defaults.links[1].href,'#messages');
  assert.ok(defaults.links.some(link=>link.href==='#ebooks'));
  assert.ok(defaults.links.some(link=>link.href==='#glimmers'));
  assert.equal(defaults.links.at(-6).href,'#feedback');
  assert.deepEqual(defaults.links.at(-5),{title:'Gallery',href:'#gallery',description:'Photos and videos from ACS',savedIndex:defaults.links.length-5});
  assert.deepEqual(defaults.links.slice(-4).map(link=>link.href),[
    'https://www.youtube.com/@atlantachristianstudents',
    'https://www.instagram.com/acs_gt/',
    'https://www.instagram.com/acs_gsu/',
    '#albums'
  ]);
  const {revision}=await status(request(admin,path),200);
  const links=[{title:'Guide',href:'https://example.test/guide',description:'A resource'},
    {title:'Find a group',href:'#groups',description:'Join a small group'}];
  await status(request(null,path,'PUT',{revision,links}),401);
  await status(request(manager,path,'PUT',{revision,links}),403);
  for(const href of ['javascript:alert(1)','//example.test','https://user:password@example.test']){
    await status(request(admin,path,'PUT',{revision,links:[{...links[0],href}]}),400);
  }
  assert.deepEqual(await status(asReader('more-resources'),200),defaults);
  const saved=await status(request(admin,path,'PUT',{revision,links}),200);
  await status(request(admin,path,'PUT',{revision,links:[]}),409);
  const visible=links.map((link,savedIndex)=>({...link,savedIndex}));
  assert.deepEqual(await status(asReader('more-resources'),200),{links:visible,revision:saved.revision});
  const hidden=await status(request(admin,path,'PUT',{revision:saved.revision,links:[links[0],{...links[1],visible:false}]}),200);
  assert.deepEqual(await status(request(admin,path),200),hidden);
  assert.deepEqual((await status(asReader('more-resources'),200)).links,[visible[0]]);
  await status(request(admin,path,'PUT',{revision:hidden.revision,links}),409);
  const restored=await status(request(admin,path,'PUT',{revision:hidden.revision,links:links.map(link=>({...link,visible:true}))}),200);
  assert.deepEqual((await status(asReader('more-resources'),200)).links,visible);
  const cleared=await status(request(admin,path,'PUT',{revision:restored.revision,links:[]}),200);
  assert.deepEqual(await status(asReader('more-resources'),200),cleared);
});

test('a Resources Manager can rename, reorder and hide Gallery without affecting other saved links',async t=>{
  const {user,request,asReader}=await fixture(t);
  const manager=user('gallery-resources',roles.resources);
  const path='admin/more-resources';
  const defaults=await status(request(manager,path),200);
  const gallery=defaults.links.find(link=>link.href==='#gallery');
  const others=defaults.links.filter(link=>link.href!=='#gallery');
  const edited={...gallery,title:'Campus photos',description:'Shared memories',visible:false};
  const saved=await status(request(manager,path,'PUT',{revision:defaults.revision,links:[edited,...others]}),200);
  assert.deepEqual(saved.links,[edited,...others]);
  assert.equal((await status(asReader('more-resources'),200)).links.some(link=>link.href==='#gallery'),false);
  const visible=await status(request(manager,path,'PUT',{revision:saved.revision,links:[{...edited,visible:true},...others.map(link=>({...link,visible:link.visible!==false}))]}),200);
  assert.equal((await status(asReader('more-resources'),200)).links[0].title,'Campus photos');
  const maximum=Array.from({length:35},(_,i)=>({title:'Resource '+i,href:'#ebooks',description:''}));
  await status(request(manager,path,'PUT',{revision:visible.revision,links:[...maximum,gallery]}),400);
  assert.equal((await status(request(manager,path,'PUT',{revision:visible.revision,links:maximum}),200)).links.length,35);
});

test('Home photos are readable by signed-in users and can only be saved by media managers or administrators',async t=>{
  const {db,user,asReader,request,role}=await fixture(t);
  const manager=user('home-media',roles.media,{verified:false});
  const admin=user('home-admin',roles.admin);
  const editor=user('home-news',roles.news);
  const path='admin/home-photos';
  const original={id:'original',src:'/assets/acs-intro.jpg'};
  const defaults=await status(asReader('home-photos'),200);
  assert.deepEqual(defaults,{mode:'single',photos:[original]});
  const settings=await status(request(manager,path),200);
  const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';
  const displayHours={start:'18:30',end:'06:00'};
  const carousel={mode:'carousel',revision:settings.revision,photos:[{image,centerLine:25,displayHours},{id:'original'}]};
  await status(request(null,path,'PUT',carousel),401);
  await status(request(editor,path,'PUT',carousel),403);
  await status(request(manager,path,'PUT',{...carousel,photos:[{image:'data:image/png;base64,AAAA'},{id:'original'}]}),400);
  assert.deepEqual(await status(request(manager,path),200),settings);
  await status(request(manager,path,'PUT',{...carousel,photos:[{image,centerLine:101}]}),400);
  for(const invalid of [{start:'18:30'}, {start:'24:00',end:'06:00'}, {start:'06:00',end:'06:00'}]){
    await status(request(manager,path,'PUT',{...carousel,photos:[{id:'original',displayHours:invalid}]}),400);
  }
  const saved=await status(request(manager,path,'PUT',carousel),200);
  const [uploaded]=saved.photos;
  assert.equal(uploaded.centerLine,25);
  assert.deepEqual(uploaded.displayHours,displayHours);
  assert.deepEqual(saved.photos,[uploaded,original]);
  assert.match(uploaded.src,/^\/api\/home-photos\//);
  const served=await asReader(uploaded.src.replace('/api/',''));
  assert.equal(served.status,200);
  assert.equal(served.headers.get('content-type'),'image/png');
  assert.deepEqual(Buffer.from(await served.arrayBuffer()),Buffer.from(image.split(',')[1],'base64'));
  assert.equal((await asReader(uploaded.src.replace('/api/',''),'HEAD')).headers.get('content-type'),'image/png');
  await status(request(manager,path,'PUT',carousel),409);
  const reordered=await status(request(admin,path,'PUT',{mode:'single',revision:saved.revision,photos:[{id:'original',centerLine:80},{id:uploaded.id}]}),200);
  assert.deepEqual(await status(asReader('home-photos'),200),{mode:'single',photos:[{...original,centerLine:80},uploaded]});
  const cleared=await status(request(admin,path,'PUT',{mode:'single',revision:reordered.revision,photos:[{id:'original'},{id:uploaded.id,displayHours:null}]}),200);
  assert.equal(cleared.photos[1].displayHours,undefined);
  await status(role(admin,manager,roles.media,false),200);
  const reset={mode:'single',revision:cleared.revision,photos:[{id:'original'}]};
  await status(request(manager,path,'PUT',reset),403);
  await status(request(admin,path,'PUT',reset),200);
  assert.equal((await asReader(uploaded.src.replace('/api/',''))).status,404);
  assert.equal(db.prepare('SELECT count(*) AS n FROM home_photos').get().n,1);
});

test('Home carousel accepts 24 photos including high-index uploads and rejects additional photos',async t=>{
  const {env,user,request,asReader}=await fixture(t);
  const manager=user('home-carousel-capacity',roles.media);
  const path='admin/home-photos';
  const {revision}=await status(request(manager,path),200);
  const bytes=await readFile('public/assets/acs-intro-preview.jpg');
  const objects=new Map();
  env.MEDIA_BUCKET.put=async(key,body)=>objects.set(key,Buffer.from(body));
  const photos=[{id:'original'},...Array.from({length:23},(_,i)=>({file:'photo-'+(i+1),centerLine:i}))];
  const form=new FormData();
  form.set('settings',JSON.stringify({mode:'carousel',revision,photos}));
  for(const photo of photos.slice(1))form.set(photo.file,new Blob([bytes],{type:'image/jpeg'}),photo.file+'.jpg');
  const saved=await status(worker.fetch(new Request('https://example.test/api/'+path,{
    method:'PUT',headers:{cookie:'acs_account='+manager.token},body:form
  }),env,{waitUntil:()=>{}}),200);
  assert.equal(saved.photos.length,24);
  assert.equal(objects.size,23);
  assert.equal(saved.photos.at(-1).centerLine,22);
  assert.deepEqual(await status(asReader('home-photos'),200),{mode:'carousel',photos:saved.photos});
  const ids=saved.photos.map(({id})=>({id})).reverse();
  const reordered=await status(request(manager,path,'PUT',{mode:'carousel',revision:saved.revision,photos:ids}),200);
  assert.deepEqual(reordered.photos.map(({id})=>({id})),ids);
  const oversized=await status(request(manager,path,'PUT',{mode:'carousel',revision:reordered.revision,photos:[...ids,{id:'original'}]}),400);
  assert.match(oversized.error,/24 photos/);
  assert.deepEqual(await status(request(manager,path),200),reordered);
});

test('Home photo uploads preserve originals in the asset library and clean up conflicting saves',async t=>{
  const {db,env,user,request,asReader}=await fixture(t);
  const manager=user('home-originals-media',roles.media);
  const path='admin/home-photos';
  const objects=new Map();
  let releaseUploads;
  const bothUploaded=new Promise(resolve=>{releaseUploads=resolve;});
  let uploads=0;
  Object.assign(env.MEDIA_BUCKET,{
    async put(key,body){
      objects.set(key,Buffer.from(body));
      if(++uploads===2)releaseUploads();
      await bothUploaded;
    },
    head:async key=>objects.has(key)?{size:objects.get(key).length}:null,
    get:async key=>objects.has(key)?{size:objects.get(key).length,body:objects.get(key)}:null,
    delete:async key=>objects.delete(key)
  });
  const tasks=[];
  const originalBytes=await readFile('public/assets/acs-intro.jpg');
  assert.ok(originalBytes.length>256*1024);
  const {revision}=await status(request(manager,path),200);
  const preview='data:image/jpeg;base64,'+(await readFile('public/assets/acs-intro-preview.jpg')).toString('base64');
  function upload(){
    const form=new FormData();
    form.set('settings',JSON.stringify({mode:'single',revision,photos:[{file:'photo-0',preview}]}));
    form.set('photo-0',new Blob([originalBytes],{type:'image/jpeg'}),'welcome.jpg');
    return worker.fetch(new Request('https://example.test/api/'+path,{
      method:'PUT',headers:{cookie:'acs_account='+manager.token},body:form
    }),env,{waitUntil:task=>tasks.push(task)});
  }
  const responses=await Promise.all([upload(),upload()]);
  assert.deepEqual(responses.map(response=>response.status).sort(),[200,409]);
  await Promise.all(tasks);
  const saved=await responses.find(response=>response.ok).json();
  const [{id,src}]=saved.photos;
  assert.equal(saved.photos[0].preview,preview);
  assert.deepEqual((await status(asReader('home-photos'),200)).photos,saved.photos);
  assert.deepEqual([...objects.keys()],['home-photo-'+id]);
  assert.deepEqual({...db.prepare('SELECT image_base64,object_key FROM home_photos').get()},
    {image_base64:null,object_key:'home-photo-'+id});
  const served=await asReader(src.slice(5));
  assert.equal(served.headers.get('Content-Length'),String(originalBytes.length));
  assert.ok(Buffer.from(await served.arrayBuffer()).equals(originalBytes));
  const head=await asReader(src.slice(5),'HEAD');
  assert.equal(head.headers.get('Content-Type'),'image/jpeg');
  assert.equal((await head.arrayBuffer()).byteLength,0);
  const reset=worker.fetch(new Request('https://example.test/api/'+path,{
    method:'PUT',headers:{cookie:'acs_account='+manager.token,'content-type':'application/json'},
    body:JSON.stringify({mode:'single',revision:saved.revision,photos:[{id:'original'}]})
  }),env,{waitUntil:task=>tasks.push(task)});
  await status(reset,200);
  await Promise.all(tasks);
  assert.equal(objects.size,1);
  const library=await status(request(manager,'admin/assets?q=welcome'),200);
  assert.equal(library.assets.length,1);
  assert.ok(Buffer.from(await (await request(manager,'admin/assets/'+library.assets[0].id)).arrayBuffer()).equals(originalBytes));
  assert.equal(db.prepare('SELECT count(*) AS n FROM home_photos WHERE object_key IS NOT NULL').get().n,0);
  assert.equal((await asReader(src.slice(5))).status,404);
});

test('Home photos reuse authorized library originals and legacy photos without duplicating assets',async t=>{
  const {db,env,user,request,asReader}=await fixture(t);
  const admin=user('home-assets-admin',roles.admin),manager=user('home-assets-manager',roles.media),events=user('home-assets-events',roles.events);
  const bytes=await readFile('public/assets/acs-intro-preview.jpg');
  const objects=new Map([['asset-photo',bytes]]);
  Object.assign(env.MEDIA_BUCKET,{
    head:async key=>objects.has(key)?{size:objects.get(key).length}:null,
    get:async key=>objects.has(key)?{size:objects.get(key).length,body:objects.get(key)}:null,
    put:async()=>assert.fail('Selecting an asset must not upload a copy'),
    delete:async key=>objects.delete(key)
  });
  const insert=db.prepare('INSERT INTO asset_library(id,category,title,mime,object_key,image_base64) VALUES (?,?,?,?,?,?)');
  insert.run('art','artwork','Artwork photo','image/jpeg','asset-photo',null);
  insert.run('member','member','Member photo','image/jpeg',null,bytes.toString('base64'));
  insert.run('video','artwork','Video','video/mp4','asset-video',null);
  insert.run('gif','artwork','GIF','image/gif','asset-gif',null);
  const path='admin/home-photos',pick='admin/assets?purpose=home&type=image';
  await status(request(events,pick),403);
  assert.deepEqual((await status(request(manager,pick),200)).assets.map(a=>a.id),['art']);
  const initial=await status(request(manager,path),200);
  const save=(who,revision,photos)=>status(request(who,path,'PUT',{mode:'carousel',revision,photos}),200);
  await status(request(manager,path,'PUT',{mode:'carousel',revision:initial.revision,photos:[{assetId:'member'}]}),404);
  await status(request(manager,path,'PUT',{mode:'carousel',revision:initial.revision,photos:[{assetId:'gif'}]}),404);
  await status(request(manager,path,'PUT',{mode:'carousel',revision:initial.revision,photos:[{assetId:'art'},{assetId:'art'}]}),400);
  const saved=await save(admin,initial.revision,[{id:'original'},{assetId:'art',centerLine:23},{assetId:'member'}]);
  assert.equal(saved.photos[1].centerLine,23);
  assert.equal(saved.photos.length,3);
  for(const photo of saved.photos.slice(1)){
    const response=await asReader(photo.src.slice(5));assert.equal(response.status,200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM asset_library').get().n,4);
  const selected=(await status(request(admin,pick),200)).assets;
  assert.equal(selected.find(a=>a.id==='art').homePhotoId,saved.photos[1].id);
  assert.equal(selected.find(a=>a.id==='member').homePhotoId,saved.photos[2].id);
  await status(request(admin,path,'PUT',{mode:'carousel',revision:saved.revision,photos:[{id:saved.photos[1].id},{assetId:'art'}]}),400);
  const reset=await save(admin,saved.revision,[{id:'original'}]);
  assert.equal(objects.size,1);
  const restored=await save(manager,reset.revision,[{assetId:'art'}]);
  assert.equal(restored.photos.length,1);
  assert.equal(objects.size,1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM asset_library').get().n,4);
});

test('reading managers can set and clear Home scripture for a particular date',async t=>{
  const {env,user,request,asReader}=await fixture(t);
  env.ASSETS={fetch:async req=>{
    const pathname=new URL(req.url).pathname;
    return new Response(await readFile('public'+pathname),{headers:{'Content-Type':'application/json'}});
  }};
  const manager=user('scripture-reading',roles.reading),editor=user('scripture-news',roles.news);
  const data={date:'2026-12-03',reference:'Jn 3:16–17'};
  const path='admin/home-scripture';
  await status(request(editor,path,'PUT',data),403);
  await status(request(manager,path,'PUT',{...data,date:'2026-02-31'}),400);
  await status(request(manager,path,'PUT',{...data,reference:'John 3:999'}),400);
  const saved=await status(request(manager,path,'PUT',data),200);
  assert.equal(saved.scripture.reference,'John 3:16–17');
  assert.ok(saved.scripture.text.length>50);
  assert.deepEqual(await status(asReader('home-scripture?date='+data.date),200),saved);
  assert.deepEqual(await status(asReader('home-scripture?date=2026-12-04'),200),{date:'2026-12-04',scripture:null});
  await status(request(manager,path,'PUT',{...data,reference:''}),200);
  assert.equal((await status(asReader('home-scripture?date='+data.date),200)).scripture,null);
});

test('custom Scripture keeps each reference paired with its text and guards text-only edits',async t=>{
  const {env,user,request,asReader}=await fixture(t);
  env.ASSETS={fetch:async req=>new Response(await readFile('public'+new URL(req.url).pathname))};
  const manager=user('custom-scripture',roles.reading),path='admin/home-scripture';
  const date='2028-02-28',reference='John 3:16; Romans 8:28';
  const custom=['First paragraph.\n\nSecond paragraph.',''];
  const put=data=>request(manager,path,'PUT',{date,reference,...data});
  const {scripture:original}=await status(put({expected:null}),200);
  const {entries:[{date:savedDate,...scripture}]}=await status(put({entries:[{date,reference,expected:reference,custom}]}),200);
  assert.equal(savedDate,date);
  assert.deepEqual(scripture.custom,custom);
  assert.equal(scripture.text,custom[0]+'\n\n'+original.text.split('\n\n')[1]);
  assert.deepEqual((await status(asReader('home-scripture?month=2028-02'),200)).entries,[{date,...scripture}]);
  await status(put({expected:reference,reference:''}),409);
  await status(put({entries:[{date,reference,expected:reference}]}),409);
  await status(put({custom:['missing second entry']}),400);
  assert.deepEqual((await status(put({expected:reference,expectedCustom:custom}),200)).scripture,original);
});

test('shared Scripture bulk schedules validate all dates and preserve changes made after review',async t=>{
  const {env,user,request,asReader}=await fixture(t);
  env.ASSETS={fetch:async req=>new Response(await readFile('public'+new URL(req.url).pathname))};
  const manager=user('schedule-manager',roles.reading),other=user('schedule-admin',roles.admin);
  const path='admin/home-scripture';
  const first={date:'2028-02-29',reference:'Jn3:16–17; Rom 8:28',expected:null};
  const second={date:'2028-03-01',reference:'Psalms 119:105',expected:null};
  const batch={entries:[first,second]};
  await status(request(null,path+'?month=2028-02'),401);
  await status(asReader('home-scripture?month=2028-13'),400);
  await status(request(manager,path,'PUT',{entries:[first,first]}),400);
  await status(request(manager,path,'PUT',{entries:[first,{...second,reference:'John 3:999'}]}),400);
  assert.deepEqual((await status(asReader('home-scripture?month=2028-02'),200)).entries,[]);
  await status(request(other,path,'PUT',{...second,reference:'John 1:1'}),200);
  await status(request(manager,path,'PUT',batch),409);
  assert.deepEqual((await status(asReader('home-scripture?month=2028-02'),200)).entries,[]);
  const {entries}=await status(request(manager,path,'PUT',{entries:[first,{...second,expected:'John 1:1'}]}),200);
  assert.equal(entries[0].reference,'John 3:16–17; Romans 8:28');
  assert.equal(entries[0].text.split('\n\n').length,2);
  assert.deepEqual((await status(asReader('home-scripture?month=2028-02'),200)).entries,[entries[0]]);
  assert.deepEqual((await status(request(manager,path+'?month=2028-03'),200)).entries,[entries[1]]);
  await status(request(manager,path,'PUT',{...first,reference:'',expected:'John 1:1'}),409);
  await status(request(manager,path,'PUT',{...first,reference:'',expected:entries[0].reference}),200);
  assert.deepEqual((await status(asReader('home-scripture?month=2028-02'),200)).entries,[]);
});

test('a YouTube-linked item accepts a separately hosted companion video',async t=>{
  const {user,request,asReader}=await fixture(t);
  const manager=user('video-media',roles.media);
  const body={title:'YouTube and local video',video:'https://youtu.be/4J-Dxb586Ck',companionVideo:'https://files.example/recording.mp4'};
  const created=await status(request(manager,'admin/media','POST',body),201);
  assert.equal((await status(asReader('media'),200)).items.find(item=>item.id===created.id).companionVideo,body.companionVideo);
  await status(request(manager,'admin/media/'+created.id,'PUT',{...body,companionVideo:'https://r1.googlevideo.com/file'}),400);
  await status(request(manager,'admin/media/'+created.id,'PUT',{...body,companionVideo:''}),200);
  assert.equal((await status(asReader('media'),200)).items.find(item=>item.id===created.id).companionVideo,undefined);
});

test('RBAC migration preserves existing accounts, administrators, sessions and published events',async t=>{
  let admin,member,eventId;
  const {request,asReader}=await fixture(t,(db,user)=>{
    admin=user('legacy-admin',roles.admin,{verified:false});
    member=user('legacy-member',undefined,{verified:false});
    eventId=randomUUID();
    db.prepare('INSERT INTO hub_events (id,title,starts,location,details) VALUES (?,?,?,?,?)')
      .run(eventId,'Existing event',Date.now()+3600000,'','');
  });
  assert.deepEqual((await status(request(admin,'profile'),200)).permissions,permissions(true,true,true));
  assert.deepEqual((await status(request(member,'profile'),200)).permissions,permissions());
  assert.equal((await status(request(admin,'admin/access'),200)).setup,false);
  const {events}=await status(asReader('events'),200);
  assert.equal(events[0].id,eventId);
  assert.equal(events[0].published,1);
});

test('only live administrators can assign or revoke roles, and active sessions reflect each change',async t=>{
  const {user,request,role,db}=await fixture(t);
  const admin=user('admin',roles.admin),member=user('member'),manager=user('manager',roles.events);
  const lookup='admin/roles?email='+encodeURIComponent(member.email.toUpperCase());
  await status(request(null,lookup),401);
  await status(request(member,lookup),403);
  await status(request(manager,'admin/roles'),403);
  await status(role(manager,manager,roles.admin),403);
  await status(request(member,'admin/roles','PUT',{email:member.email,role:roles.admin,assign:true},{'X-ACS-Admin':'true'}),403);
  await status(request(admin,'admin/roles','PUT',{email:member.email,role:roles.admin,assign:true},{origin:'https://other.test'}),403);
  await status(request(admin,'admin/roles?email=missing%40example.test'),404);
  await status(role(admin,{email:'missing@example.test'},roles.events),404);
  await status(role(admin,member,'__proto__'),400);
  await status(role(admin,member,roles.events,1),400);
  assert.deepEqual(await status(request(admin,lookup),200),{email:member.email,roles:[]});
  const {roleLabels}=await status(request(admin,'admin/roles'),200);
  assert.deepEqual(Object.keys(roleLabels),Object.values(roles));

  for (const grant of [roles.events,roles.media]) assert.equal((await status(role(admin,member,grant),200)).changed,true);
  assert.equal((await status(role(admin,member,roles.media),200)).changed,false);
  assert.deepEqual(new Set((await status(request(admin,lookup),200)).roles),new Set([roles.events,roles.media]));
  assert.deepEqual((await status(request(member,'admin/access'),200)).permissions,permissions(true,false,true));
  assert.equal((await status(request(member,'profile'),200)).admin,false);
  await status(role(admin,member,roles.media,false),200);
  assert.deepEqual((await status(request(member,'profile'),200)).permissions,permissions(true,false,false));
  await status(role(admin,member,roles.events,false),200);
  assert.deepEqual((await status(request(member,'profile'),200)).permissions,permissions());
  await status(request(member,'admin/media'),403);
  await status(role(admin,member,'regular_user',false),400);
  assert.deepEqual((await status(request(admin,lookup),200)).roles,[]);
  db.prepare('UPDATE account_sessions SET expires=0 WHERE user_id=?').run(admin.id);
  await status(role(admin,member,roles.news),401);
});

test('bootstrap is single-use and concurrent demotions leave an administrator',async t=>{
  const {db,user,request,role}=await fixture(t);
  const first=user('first'),second=user('second'),third=user('third');
  assert.equal((await status(request(first,'admin/access'),200)).setup,true);
  await status(request(first,'admin/setup','POST',{key:'invalid'}),403);
  await status(request(first,'admin/setup','POST',{key:bootstrapKey}),200);
  assert.equal((await status(request(second,'admin/access'),200)).setup,false);
  await status(request(second,'admin/setup','POST',{key:bootstrapKey}),409);
  await status(role(first,first,roles.admin,false),409);
  assert.throws(()=>db.prepare('DELETE FROM media_admins WHERE user_id=?').run(first.id),/last administrator/);
  assert.throws(()=>db.prepare('DELETE FROM accounts WHERE user_id=?').run(first.id),/demoted before deletion/);
  await status(role(first,first,roles.events),200);
  await status(role(first,second,roles.admin),200);
  assert.throws(()=>db.prepare('DELETE FROM accounts WHERE user_id=?').run(second.id),/demoted before deletion/);
  await status(role(first,first,roles.admin,false),409);
  assert.equal((await status(request(first,'profile'),200)).admin,true);
  await status(role(second,first,roles.admin,false),200);
  assert.deepEqual((await status(request(first,'profile'),200)).permissions,permissions(true,false,false));
  await status(role(first,third,roles.admin),403);
  await status(role(second,first,roles.admin),200);
  const outcomes=await Promise.all([role(first,second,roles.admin,false),role(second,first,roles.admin,false)]);
  assert.deepEqual(outcomes.map(response=>response.status).sort(),[200,403]);
  const remaining=db.prepare('SELECT user_id FROM media_admins').all();
  assert.equal(remaining.length,1);
  const survivor=remaining[0].user_id===first.id?first:second;
  await status(role(survivor,survivor,roles.admin,false),409);
  assert.deepEqual((await status(request(survivor,'profile'),200)).permissions,permissions(true,true,true));
});

test('account deletion removes manager grants and requires administrator demotion first',async t=>{
  const {db,user,request,role}=await fixture(t);
  const owner=user('owner',roles.admin);
  const email='deletion@example.test',password='local-test-password-with-length';
  const registration=await request(null,'auth/register','POST',{email,password,name:'Deletion test'});
  await status(registration,201);
  const token=registration.headers.get('set-cookie').match(/acs_account=([\w-]{43})/)[1];
  const {user_id:id}=db.prepare('SELECT user_id FROM accounts WHERE email=?').get(email);
  const member={id,email,token};
  const remove=()=>request(member,'auth/delete-account','POST',{password,confirmation:'DELETE'});
  await status(role(owner,member,roles.media),200);
  await status(role(owner,member,roles.admin),200);
  await status(remove(),409);
  await status(role(owner,member,roles.admin,false),200);
  await status(remove(),200);
  assert.equal(db.prepare('SELECT 1 FROM accounts WHERE user_id=?').get(id),undefined);
  assert.equal(db.prepare('SELECT 1 FROM application_roles WHERE user_id=?').get(id),undefined);
});

test('the worker rejects forged management requests and cross-role access',async t=>{
  const {user,request}=await fixture(t);
  const admin=user('admin',roles.admin),member=user('member');
  const events=user('events',roles.events),news=user('news',roles.news),media=user('media',roles.media);
  const id=randomUUID(),part='admin/media-uploads/'+id+'.mp4?part=1';
  const endpoints=[
    [events,'events','POST'],[events,'events/'+id,'PUT'],[events,'events/'+id+'/publish','POST'],[events,'events/'+id,'DELETE'],
    [news,'admin/announcements','GET'],[news,'admin/announcements','POST'],[news,'admin/announcements/'+id,'PUT'],
    [news,'admin/announcements/'+id,'DELETE'],
    [media,'admin/media','GET'],[media,'admin/media','POST'],[media,'admin/media/'+id,'PUT'],[media,'admin/media/'+id,'DELETE'],
    [media,'admin/media-uploads','POST'],[media,part,'PUT'],[media,part,'DELETE'],[media,'transcripts/'+id,'PUT'],
    [admin,'admin/feedback','GET'],[admin,'admin/admins','GET'],[admin,'admin/admins','POST'],[admin,'reels/reports','GET']
  ];
  for (const [allowed,path,method] of endpoints) {
    const body=['POST','PUT'].includes(method)?{}:undefined;
    await status(request(null,path,method,body),401);
    for (const actor of [member,events,news,media].filter(actor=>actor!==allowed)) {
      await status(request(actor,path,method,body),403);
    }
  }
  await status(request(admin,'admin/feedback'),200);
  await status(request(admin,'reels/reports'),200);
  const pendingAdmin=user('pending-admin',roles.admin,{verified:false});
  await status(request(pendingAdmin,'admin/feedback'),200);
  // Administrator grants confer community access even without a separate approval.
  await status(request(pendingAdmin,'reels/reports'),200);
  assert.deepEqual((await status(request(admin,'admin/access'),200)).permissions,permissions(true,true,true));
});

test('event managers can create drafts, edit, publish and archive while public RSVP remains available',async t=>{
  const {db,user,request}=await fixture(t);
  const manager=user('events',roles.events),member=user('member');
  const event={title:'Draft event',starts:Date.now()+3600000,location:'Campus',details:'Gather here'};
  const {id}=await status(request(manager,'events','POST',{...event,published:false}),200);
  const path='events/'+id;
  for (const who of [null,member]) {
    if(!who){await status(request(who,'events'),401);continue;}
    const list=await status(request(who,'events'),200);
    assert.deepEqual(list.events,[]);
    assert.equal(list.canManage,false);
    await status(request(who,path,'POST',{response:'going'}),404);
    await status(request(who,path+'/edit'),who?403:401);
  }
  assert.deepEqual((await status(request(manager,'events?view=published'),200)).events,[]);
  const drafts=await status(request(manager,'events'),200);
  assert.equal(drafts.canManage,true);
  assert.equal(drafts.admin,false);
  assert.equal(drafts.events[0].published,0);
  const {event:editable}=await status(request(manager,path+'/edit'),200);
  assert.equal(editable.revision,drafts.events[0].revision);
  assert.deepEqual(editable.rsvpQuestions,[]);
  await status(request(manager,path,'PUT',{...event,revision:drafts.events[0].revision,title:'Edited event'}),200);
  const stale=await status(request(manager,path,'PUT',{...event,revision:drafts.events[0].revision}),409);
  assert.equal(stale.current.title,'Edited event');
  await status(request(manager,path,'PUT',event),409);
  await status(request(manager,path+'/publish','POST'),200);
  await status(request(member,path,'POST',{response:'ride'}),200);
  const {events:[published]}=await status(request(member,'events'),200);
  assert.equal(published.title,'Edited event');
  assert.equal(published.response,'going');
  assert.equal(published.notGoing,undefined);
  assert.equal((await status(request(manager,'events'),200)).events[0].going,1);
  assert.equal((await status(request(manager,path+'/rsvps'),200)).respondents[0].requestedRide,true);
  await status(request(manager,path,'PUT',{...event,revision:published.revision,title:'Published edit'}),200);
  await status(request(manager,path,'DELETE'),200);
  assert.deepEqual((await status(request(member,'events'),200)).events,[]);

  await status(request(manager,path+'/edit'),404);
  const past=db.prepare('INSERT INTO hub_events (id,title,starts,location,details) VALUES (?,?,?,?,?)');
  for (let i=0;i<101;i++) past.run(randomUUID(),'Past '+i,Date.now()-172800000-i,'','');
  assert.deepEqual((await status(request(member,'events?view=history&page=2'),200)).events,[]);
  assert.equal((await status(request(manager,'events?view=history'),200)).hasMore,true);
  const archive=await status(request(manager,'events?view=history&page=2'),200);
  assert.equal(archive.events.length,1);
  assert.equal(archive.hasMore,false);
});

test('Home shows one occurrence per series and honors only a current, published manager feature',async t=>{
  const {db,user,request}=await fixture(t);
  const manager=user('home-events-manager',roles.events),member=user('home-events-member');
  const now=Date.now(),hour=3600000;
  const create=async event=>(await status(request(manager,'events','POST',event),200)).id;
  const weekly=await create({title:'Weekly Bible study',starts:now+hour,schedule:'explicit',dates:[now+hour,now+2*hour]});
  const supper=await create({title:'Campus supper',starts:now+3*hour,location:'Campus',details:'Menu at https://example.org/menu'});
  const retreat=await create({title:'Retreat',starts:now+4*hour,ends:now+5*hour});
  const draft=await create({title:'Draft',starts:now+hour,published:false});
  const home=async who=>(await status(request(who,'events?view=home'),200)).events;
  const feature=(who,id,method='PUT')=>request(who,'events/'+id+'/home-feature',method);
  const shown=async()=>(await home(member)).map(event=>event.id);
  assert.deepEqual(await shown(),[weekly,supper,retreat]);
  assert.equal((await home(member))[1].details,'Menu at https://example.org/menu');
  await status(feature(null,retreat),401);
  await status(feature(member,retreat),403);
  await status(feature(manager,draft),409);
  await status(feature(manager,retreat),200);
  assert.deepEqual(await shown(),[retreat,weekly,supper]);
  assert.equal((await home(member))[0].homeFeatured,1);
  await status(request(member,'events/'+retreat,'POST',{response:'going'}),200);
  assert.equal((await home(member))[0].response,'going');
  assert.equal((await home(user('other-reader')))[0].response,'');
  await status(feature(manager,supper),200);
  await status(feature(manager,retreat,'DELETE'),200);
  assert.equal((await home(member))[0].id,supper);
  await status(feature(manager,supper,'DELETE'),200);
  assert.equal((await home(member))[0].id,weekly);
  await status(feature(manager,retreat),200);
  db.prepare('UPDATE hub_events SET starts=?,ends=? WHERE id=?').run(now-hour,now+hour,retreat);
  assert.equal((await home(member))[0].id,retreat);
  db.prepare('UPDATE hub_events SET ends=? WHERE id=?').run(now-1,retreat);
  assert.deepEqual(await shown(),[weekly,supper]);
  await status(feature(manager,retreat),409);
  await status(feature(manager,supper),200);
  await status(request(manager,'events/'+supper,'DELETE'),200);
  assert.deepEqual(await shown(),[weekly]);
  await status(request(manager,'events/'+supper+'/restore','POST'),200);
  await status(request(manager,'events/'+supper+'/publish','POST'),200);
  assert.deepEqual(await shown(),[weekly,supper]);
  assert.ok((await home(member)).every(event=>!event.homeFeatured));
});

test('attendance edits use per-attendee revisions and archived events retain RSVPs and attendance',async t=>{
  const {db,user,request,asReader}=await fixture(t);
  const admin=user('attend-admin',roles.admin),manager=user('attend-manager',roles.events);
  const alice=user('attend-alice'),bob=user('attend-bob');
  const event={title:'Winter supper',starts:Date.now()+3600000};
  const {id}=await status(request(manager,'events','POST',event),200);
  const path='events/'+id,attendance=path+'/attendance';
  await status(request(alice,path,'POST',{response:'going'}),200);
  await status(request(bob,path,'POST',{response:'not_going'}),200);
  await status(request(null,attendance),401);
  await status(request(alice,attendance),403);
  await status(request(alice,attendance,'PUT',{id:alice.id,status:'present',revision:0}),403);
  let roster=(await status(request(manager,attendance),200)).attendees;
  assert.deepEqual(roster.map(row=>[row.rsvp,row.status,row.revision]),[['going','unmarked',0],['not_going','unmarked',0]]);
  const mark=(actor,id,status,revision)=>request(actor,attendance,'PUT',{id,status,revision});
  await Promise.all([status(mark(admin,alice.id,'present',0),200), status(mark(manager,bob.id,'absent',0),200)]);
  const conflicts=await Promise.all([mark(admin,bob.id,'present',1),mark(manager,bob.id,'unmarked',1)]);
  assert.deepEqual(conflicts.map(response=>response.status).sort(),[200,409]);
  await status(mark(admin,alice.id,'unmarked',0),409);
  const walkIn={id:randomUUID(),status:'present',revision:0,walkInName:'New guest'};
  await status(request(manager,attendance,'PUT',walkIn),200);
  await status(request(manager,attendance,'PUT',walkIn),200);
  roster=(await status(request(admin,attendance),200)).attendees;
  assert.equal(roster.find(row=>row.id===alice.id).status,'present');
  assert.equal(roster.find(row=>row.id===bob.id).revision,2);
  assert.equal(roster.filter(row=>row.walkIn).length,1);
  await status(request(manager,path,'DELETE'),200);
  await status(request(manager,path,'DELETE'),200);
  for (const route of [path,path+'/rsvp']) await status(request(alice,route),404);
  await status(request(alice,path,'POST',{response:'none'}),404);
  await status(request(manager,path,'PUT',event),404);
  await status(request(manager,path+'/publish','POST'),404);
  assert.deepEqual((await status(asReader('events?view=search&q=supper'),200)).events,[]);
  await status(request(alice,'events?view=archived'),403);
  assert.deepEqual((await status(request(manager,'events'),200)).events,[]);
  const archived=(await status(request(admin,'events?view=archived&q=supper'),200)).events[0];
  assert.ok(archived.archivedAt>0);
  assert.equal(archived.going,1);
  assert.equal(archived.notGoing,1);
  assert.throws(()=>db.prepare('DELETE FROM hub_events WHERE id=?').run(id),/Events must be archived/);
  await status(mark(admin,alice.id,'absent',1),409);
  assert.deepEqual((await status(request(admin,attendance),200)).attendees,roster);
  assert.equal((await status(request(admin,path+'/rsvps'),200)).respondents.length,2);
  await status(request(admin,path+'/restore','POST'),200);
  assert.equal((await status(request(admin,'events'),200)).events[0].published,0);
  await status(asReader(path),404);
  await status(request(admin,path+'/publish','POST'),200);
  assert.equal((await status(request(alice,path),200)).event.response,'going');
  assert.deepEqual((await status(request(admin,attendance),200)).attendees,roster);
});

test('roll call finds active students by name and email and records each attendee once',async t=>{
  const {db,user,request}=await fixture(t);
  const manager=user('roster-manager',roles.events),linked=user('roster-member');
  const {id}=await status(request(manager,'events','POST',{title:'Dinner',starts:Date.now()+3600000}),200);
  const path='events/'+id+'/attendance';
  const unlinked='bc50ea84-034b-5dec-86ea-1514ce3b523d',student=randomUUID();
  const insert=db.prepare('INSERT INTO staff_students(id,name,email,account_id,archived_at,created_at,revision) VALUES (?,?,?,?,?,1,1)');
  insert.run(unlinked,'Sam Green','sam@campus.test',null,null);
  insert.run(student,'Alex Blue',null,linked.id,null);
  insert.run(randomUUID(),'Sam Archived',null,null,1);
  const search=async term=>(await status(request(manager,path+'?students='+term),200)).students;
  await status(request(linked,path+'?students=Sam'),403);
  assert.deepEqual((await search('SAM')).map(s=>s.id),[unlinked]);
  assert.equal((await search('campus.test'))[0].studentId,unlinked);
  assert.equal((await search('roster-member'))[0].id,linked.id);
  assert.deepEqual((await status(request(manager,path),200)).attendees,[]);
  const mark=(id,studentId)=>request(manager,path,'PUT',{id,studentId,status:'present',revision:0});
  await status(mark(unlinked,unlinked),200);
  await status(mark(unlinked,unlinked),409);
  await status(request(manager,path,'PUT',{id:unlinked,status:'absent',revision:1}),200);
  await status(mark(linked.id,student),200);
  await status(request(linked,'events/'+id,'POST',{response:'going'}),200);
  const {attendees}=await status(request(manager,path),200);
  assert.equal(attendees.length,2);
  assert.equal(attendees.find(row=>row.id===unlinked).name,'Sam Green');
  assert.equal(attendees.find(row=>row.id===linked.id).rsvp,'going');
});

test('event managers can import multiple rosters without copying marks or changing existing attendees',async t=>{
  const {db,user,request}=await fixture(t);
  const manager=user('import-manager',roles.events),alice=user('import-alice'),bob=user('import-bob'),carol=user('import-carol');
  const starts=Date.now()+3600000;
  const create=async event=>(await status(request(manager,'events','POST',{starts,...event}),200)).id;
  const target=await create({title:'Weekly supper',schedule:'explicit',dates:[starts,starts+86400000]});
  const seriesSource=db.prepare('SELECT id FROM hub_events WHERE starts=?').get(starts+86400000).id;
  const other=await create({title:'Retreat',starts:starts-86400000});
  await create({title:'Empty event'});
  const walkIn=randomUUID();
  for (const [id,person,response] of [[target,alice,'going'],[seriesSource,alice,'going'],[seriesSource,bob,'going'],
    [other,bob,'going'],[other,carol,'not_going']]) {
    await status(request(person,'events/'+id,'POST',{response}),200);
  }
  const attendance=id=>'events/'+id+'/attendance';
  const mark=(id,person,status,revision)=>request(manager,attendance(id),'PUT',{id:person.id,status,revision});
  await status(mark(target,alice,'absent',0),200);
  await status(mark(seriesSource,bob,'present',0),200);
  await status(request(manager,attendance(other),'PUT',{id:walkIn,status:'present',revision:0,walkInName:'Guest'}),200);
  await status(request(manager,'events/'+other,'DELETE'),200);
  const path=attendance(target)+'-import';
  const submit=sourceIds=>request(manager,path,'POST',{sourceIds});
  await status(request(null,path),401);
  await status(request(alice,path),403);
  await status(request(alice,path,'POST',{sourceIds:[seriesSource]}),403);
  assert.deepEqual((await status(request(manager,path),200)).events.map(({id,sameSeries})=>[id,sameSeries]),[[seriesSource,1],[other,0]]);
  await status(submit([target]),400);
  await status(submit([seriesSource,randomUUID()]),409);
  const read=async()=>(await status(request(manager,attendance(target)),200)).attendees;
  const original=(await read())[0];
  assert.equal((await read()).length,1);
  assert.deepEqual(await status(submit([seriesSource,other,seriesSource]),200),{added:3});
  const roster=await read();
  assert.deepEqual(roster.find(entry=>entry.id===alice.id),original);
  for (const id of [bob.id,carol.id,walkIn]) {
    const entry=roster.find(entry=>entry.id===id);
    assert.equal(entry.status,'unmarked');
    assert.equal(entry.rsvp,null);
    assert.equal(entry.checkedInAt,null);
  }
  assert.equal(roster.find(entry=>entry.id===walkIn).name,'Guest');
  assert.deepEqual(await status(submit([other,seriesSource]),200),{added:0});
  assert.deepEqual(await read(),roster);
  await status(mark(target,bob,'present',1),200);
  await status(request(manager,'events/'+other+'/trash','DELETE'),200);
  assert.deepEqual((await status(request(manager,path),200)).events.map(event=>event.id),[seriesSource]);
  await status(submit([other]),409);
  await status(request(manager,'events/'+target,'DELETE'),200);
  await status(request(manager,path),409);
  await status(submit([seriesSource]),409);
});

test('managers can create historical events and find them in the past events list',async t=>{
  const {user,request,asReader}=await fixture(t);
  const manager=user('historical-manager',roles.events);
  const starts=Date.now()-3*86400000;
  const {id}=await status(request(manager,'events','POST',{
    title:'Historical fellowship',starts,ends:starts+3600000,category:'Fellowship'
  }),200);
  assert.deepEqual((await status(request(manager,'events?view=history'),200)).events.map(item=>item.id),[id]);
  assert.deepEqual((await status(request(manager,'events'),200)).events,[]);
  assert.deepEqual((await status(asReader('events?view=upcoming'),200)).events,[]);
  assert.deepEqual((await status(request(manager,'events/'+id+'/attendance'),200)).attendees,[]);
});

test('event managers can schedule multi-day events and privately review validated RSVP forms',async t=>{
  const {db,user,request}=await fixture(t);
  const manager=user('form-manager',roles.events),attendee=user('attendee'),other=user('other');
  db.prepare('INSERT INTO profiles VALUES (?,?)').run(attendee.id,'Student Name');
  const starts=Date.now()+3600000,ends=starts+93600000,week=7*86400000;
  const question={id:randomUUID(),label:'Where should we pick you up?',type:'text',required:true};
  const optional={id:randomUUID(),label:'Anything else?',type:'paragraph',required:false};
  const event={title:'Overnight retreat',starts,ends,rsvpQuestions:[question,optional]};
  await status(request(manager,'events','POST',{...event,ends:starts}),400);
  await status(request(manager,'events','POST',{...event,rsvpQuestions:[question,question]}),400);
  const {id}=await status(request(manager,'events','POST',{...event,dates:[starts,starts+week]}),200);
  const path='events/'+id;
  const published=(await status(request(attendee,'events?view=upcoming'),200)).events;
  assert.deepEqual(published.map(event=>event.ends),[ends,ends+week]);
  assert.equal(published[0].hasRsvpForm,true);
  assert.equal(published[0].rsvpQuestions,undefined);
  const overlapping=await status(request(attendee,'events?view=published&from='+(ends-60000)+'&until='+ends),200);
  assert.deepEqual(overlapping.events.map(event=>event.id),[id]);
  assert.deepEqual((await status(request(attendee,'events?view=published&from='+ends+'&until='+(ends+60000)),200)).events,[]);

  await status(request(null,path,'POST',{response:'ride'}),401);
  await status(request(attendee,path,'POST',{response:'ride'}),409);
  const form=await status(request(attendee,path+'/rsvp'),200);
  assert.deepEqual(form.questions,[question,optional]);
  assert.deepEqual(form.answers,[]);
  const response={response:'ride',formVersion:form.formVersion};
  await status(request(attendee,path,'POST',{...response,answers:{[question.id]:' '}}),400);
  await status(request(attendee,path,'POST',{...response,answers:{[question.id]:'x'.repeat(251)}}),400);
  await status(request(attendee,path,'POST',{...response,answers:{[question.id]:' Student center '}}),200);
  const own=await status(request(attendee,path+'/rsvp'),200);
  assert.equal(own.answers[0].answer,'Student center');
  assert.deepEqual((await status(request(other,path+'/rsvp'),200)).answers,[]);
  await status(request(other,path+'/rsvps'),403);
  await status(request(null,path+'/rsvps'),401);
  const [respondent]=(await status(request(manager,path+'/rsvps'),200)).respondents;
  assert.equal(respondent.name,'Student Name');
  assert.equal(respondent.email,attendee.email);
  assert.equal(respondent.response,'going');
  assert.deepEqual(respondent.answers,own.answers);

  await status(request(manager,path,'PUT',{...event,revision:1,ends:null,rsvpQuestions:[{...question,label:'New question'}]}),200);
  assert.equal((await status(request(attendee,'events?view=upcoming'),200)).events[0].ends,null);
  await status(request(attendee,path,'POST',{...response,answers:{[question.id]:'Old answer'}}),409);
  assert.equal((await status(request(manager,path+'/rsvps'),200)).respondents[0].answers[0].label,question.label);
  await status(request(attendee,path,'POST',{response:'none'}),200);
  assert.deepEqual((await status(request(manager,path+'/rsvps'),200)).respondents,[]);
});

test('event managers set and reopen RSVP deadlines while closed occurrences retain prior responses',async t=>{
  const {db,env,user,request,asReader}=await fixture(t);
  const manager=user('deadline-manager',roles.events),attendee=user('deadline-attendee'),other=user('deadline-reader');
  const now=Date.now();
  const event={title:'Registration cutoff',starts:now+3600000};
  const deadline=now+1800000,repeatDeadline=deadline+86400000;
  const series={...event,schedule:'explicit',dates:[event.starts,event.starts+86400000],rsvpDeadline:deadline};
  await status(request(other,'events','POST',series),403);
  await status(request(manager,'events','POST',{...event,rsvpDeadline:'tomorrow'}),400);
  await status(request(manager,'events','POST',{...series,rsvpDeadlines:[deadline,null]}),400);
  const {id}=await status(request(manager,'events','POST',{...series,rsvpDeadlines:[deadline,repeatDeadline]}),200);
  const path='events/'+id;
  assert.deepEqual((await status(asReader('events?view=upcoming'),200)).events.map(row=>row.rsvpDeadline),[deadline,repeatDeadline]);
  assert.equal((await status(asReader('events?view=home'),200)).events[0].rsvpDeadline,deadline);
  assert.equal((await status(asReader(path+'/rsvp'),200)).rsvpDeadline,deadline);
  await status(request(attendee,path,'POST',{response:'going'}),200);
  await status(request(other,path,'PUT',{...event,rsvpDeadline:null}),403);

  const prepare=env.DB.prepare;
  for(const [response,write] of [['not_going','INSERT INTO hub_event_rsvps'],['none','DELETE FROM hub_event_rsvps']]){
    env.DB.prepare=(sql,...args)=>{
      const statement=prepare(sql,...args);
      if(sql.startsWith(write)){
        const bind=statement.bind;
        statement.bind=(...values)=>{
          const bound=bind(...values),run=bound.run;
          bound.run=()=>{
            db.prepare('UPDATE hub_events SET rsvp_deadline=? WHERE id=?').run(now-1,id);
            return run();
          };
          return bound;
        };
      }
      return statement;
    };
    assert.match((await status(request(attendee,path,'POST',{response}),409)).error,/deadline has passed/);
    env.DB.prepare=prepare;
    assert.equal((await status(request(attendee,path),200)).event.response,'going');
    await status(request(manager,path,'PUT',{...event,revision:(await status(request(manager,path),200)).event.revision,rsvpDeadline:deadline}),200);
  }

  await status(request(manager,path,'PUT',{...event,revision:(await status(request(manager,path),200)).event.revision,rsvpDeadline:now-1}),200);
  await status(request(other,path,'POST',{response:'going'}),409);
  await status(request(manager,path,'PUT',{...event,revision:(await status(request(manager,path),200)).event.revision,title:'Updated title'}),200);
  assert.equal((await status(asReader(path),200)).event.rsvpDeadline,now-1);
  assert.equal((await status(request(manager,path+'/rsvps'),200)).respondents.length,1);
  await status(request(manager,path,'PUT',{...event,revision:(await status(request(manager,path),200)).event.revision,rsvpDeadline:null}),200);
  assert.equal((await status(asReader(path),200)).event.rsvpDeadline,null);
  await status(request(attendee,path,'POST',{response:'none'}),200);
});

test('repeat events share classification and retain independent RSVPs, filtering, and edits',async t=>{
  const {user,request,asReader}=await fixture(t);
  const manager=user('repeat-manager',roles.events),member=user('repeat-reader');
  const starts=Date.now()+3600000,day=86400000;
  const event={title:'Evening gathering',starts,ends:starts+3600000,category:'Fellowship',audience:'New students',schedule:'explicit'};
  const dates=[starts,starts+day,starts+5*day];
  const endDates=dates.map(date=>date+3600000);
  await status(request(manager,'events','POST',{...event,dates:[starts,starts]}),400);
  await status(request(manager,'events','POST',{...event,dates,endDates:[endDates[0],dates[1],endDates[2]]}),400);
  await status(request(manager,'events','POST',{...event,title:'Hidden event',category:'Internal',audience:'Staff',published:false}),200);
  const {id,count}=await status(request(manager,'events','POST',{...event,dates,endDates}),200);
  assert.equal(count,3);
  assert.deepEqual(await status(asReader('events?view=filters'),200),{categories:['Fellowship'],audiences:['New students']});
  const {events}=await status(asReader('events?view=upcoming&category=fellowship&audience=New%20students'),200);
  assert.deepEqual(events.map(item=>item.starts),dates);
  assert.deepEqual(events.map(item=>item.ends),endDates);
  assert.equal(new Set(events.map(item=>item.series_id)).size,1);
  assert.ok(events.every(item=>item.category==='Fellowship'&&item.audience==='New students'));
  assert.deepEqual((await status(asReader('events?view=upcoming&category=Training'),200)).events,[]);
  assert.equal((await status(asReader('events?view=search&q=new%20students'),200)).events.length,3);
  await status(request(member,'events/'+id,'POST',{response:'going'}),200);
  assert.equal((await status(request(member,'events/'+events[1].id),200)).event.response,'');
  await status(request(manager,'events/'+id,'PUT',{revision:events[0].revision,title:'Renamed occurrence',starts}),200);
  const edited=(await status(asReader('events/'+id),200)).event;
  assert.equal(edited.title,'Renamed occurrence');
  assert.equal(edited.category,'Fellowship');
  assert.equal(edited.audience,'New students');
  assert.equal((await status(asReader('events/'+events[1].id),200)).event.title,event.title);
});

test('RSVP field types validate answers and a decline bypasses attendance questions',async t=>{
  const {user,request}=await fixture(t);
  const manager=user('typed-manager',roles.events),member=user('typed-member');
  const fields=[
    ['phone','+1 (404) 555-0134'],
    ['email','student@example.test'],
    ['number','007'],
    ['multiple_select',['Evening','Morning'],['Morning','Afternoon','Evening']],
    ['multiple_choice','Bus',['Bus','Train']],
    ['yes_no','Yes'],
    ['date','2028-02-29']
  ];
  const rsvpQuestions=fields.map(([type,,options])=>({id:randomUUID(),label:type,type,required:true,...(options?{options}:{})}));
  const writeIn={id:randomUUID(),label:'Preferred pickup location',type:'multiple_choice',required:false,options:['Campus'],allowOther:true};
  rsvpQuestions.push(writeIn);
  const starts=Date.now()+3600000;
  const event={title:'Typed form',starts,rsvpQuestions};
  await status(request(manager,'events','POST',{...event,rsvpQuestions:[{...rsvpQuestions[4],options:['Bus','Bus']}]}),400);
  await status(request(manager,'events','POST',{...event,rsvpQuestions:[{...rsvpQuestions[3],allowOther:true}]}),400);
  const {id}=await status(request(manager,'events','POST',event),200);
  const path='events/'+id;
  const form=await status(request(member,path+'/rsvp'),200);
  assert.deepEqual(form.questions,rsvpQuestions);
  const answers=Object.fromEntries(fields.map(([,answer],i)=>[rsvpQuestions[i].id,answer]));
  const response={response:'going',formVersion:form.formVersion,answers};
  for (const [i,invalid] of [[0,'no phone'],[1,'no email'],[2,'7.5'],[3,[]],[3,['Morning','Morning']],
    [3,['Midnight']],[4,'Car'],[4,{other:'Car'}],[5,'Maybe'],[6,'2027-02-29'],
    [7,'Library'],[7,{other:'  '}],[7,{other:'x'.repeat(251)}]]) {
    await status(request(member,path,'POST',{...response,answers:{...answers,[rsvpQuestions[i].id]:invalid}}),400);
  }
  await status(request(member,path,'POST',response),200);
  await status(request(member,path,'POST',{...response,answers:{...answers,[writeIn.id]:{other:'  Library  '}}}),200);
  const saved=await status(request(member,path+'/rsvp'),200);
  assert.deepEqual(saved.answers.find(answer=>answer.id===writeIn.id).answer,{other:'Library'});
  await status(request(member,path,'POST',{response:'not_going'}),200);
  const [declined]=(await status(request(manager,path+'/rsvps'),200)).respondents;
  assert.equal(declined.response,'not_going');
  assert.equal(declined.answers[2].answer,'007');
  assert.deepEqual(declined.answers[3].answer,['Morning','Evening']);
  assert.deepEqual(declined.answers.find(answer=>answer.id===writeIn.id).answer,{other:'Library'});
  const managed=(await status(request(manager,'events'),200)).events[0];
  assert.deepEqual([managed.going,managed.notGoing],[0,1]);
  assert.equal((await status(request(member,path),200)).event.response,'not_going');
});

test('event graphics follow draft and publication permissions and stay available for the series',async t=>{
  const {db,user,request,asReader}=await fixture(t);
  const manager=user('event-graphics',roles.events),member=user('graphics-reader');
  const starts=Date.now()+3600000;
  const graphic='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';
  const event={title:'Weekly event',starts,graphic,graphicAlt:'Meet at the main entrance',hideListTitle:true};
  await status(request(member,'events','POST',event),403);
  await status(request(manager,'events','POST',{...event,graphic:'data:image/png;base64,SGVsbG8='}),400);
  await status(request(manager,'events','POST',{...event,hideListTitle:'true'}),400);
  const {id}=await status(request(manager,'events','POST',{...event,published:false,dates:[starts,starts+604800000]}),200);
  const {events:[first,second]}=await status(request(manager,'events'),200);
  assert.equal(first.id,id);
  assert.equal(first.graphic,second.graphic);
  assert.equal(first.graphicAlt,event.graphicAlt);
  assert.equal(first.hideListTitle,true);
  assert.equal(second.hideListTitle,true);
  assert.equal(db.prepare('SELECT count(*) n FROM event_graphics').get().n,1);
  const path=first.graphic.slice('/api/'.length);
  await status(request(member,path),404);
  const preview=await request(manager,path,'HEAD');
  assert.equal(preview.status,200);
  assert.equal(preview.headers.get('Cache-Control'),'private, no-store');
  await status(request(manager,'events/'+id,'PUT',{revision:first.revision,title:'Updated event',starts}),200);
  await status(request(manager,'events/'+id+'/publish','POST'),200);
  const {events:[published]}=await status(asReader('events'),200);
  assert.equal(published.graphic,first.graphic);
  assert.equal(published.graphicAlt,event.graphicAlt);
  for (const view of ['home','upcoming']) {
    const {events:[listed]}=await status(asReader('events?view='+view),200);
    assert.equal(listed.graphic,first.graphic);
    assert.equal(listed.graphicAlt,event.graphicAlt);
    assert.equal(listed.hideListTitle,true);
    assert.equal(listed.title,'Updated event');
  }
  const image=await asReader(path);
  assert.equal(image.status,200);
  assert.equal(image.headers.get('Content-Type'),'image/png');
  assert.equal(Buffer.from(await image.arrayBuffer()).toString('base64'),graphic.split(',')[1]);
  await status(request(member,'events/'+id,'PUT',{...event,hideListTitle:false}),403);
  await status(request(manager,'events/'+id,'PUT',{...event,hideListTitle:null}),400);
  await status(request(manager,'events/'+id,'PUT',{...event,revision:published.revision,graphicAlt:'Replacement graphic',hideListTitle:false}),200);
  const {events:[replacement]}=await status(asReader('events'),200);
  assert.notEqual(replacement.graphic,first.graphic);
  assert.equal(replacement.graphicAlt,'Replacement graphic');
  assert.equal(replacement.hideListTitle,false);
  await status(asReader(path),404);
  assert.equal((await request(manager,path)).status,200);
  await status(request(manager,'events/'+second.id,'PUT',{revision:second.revision,title:'Second event',starts:second.starts,graphic:null}),200);
  await status(request(manager,path),404);
  assert.equal(db.prepare('SELECT count(*) n FROM event_graphics').get().n,1);
  await status(request(manager,'events/'+id,'DELETE'),200);
  assert.equal(db.prepare('SELECT count(*) n FROM event_graphics').get().n,1);
  const archivedGraphic=replacement.graphic.slice('/api/'.length);
  await status(asReader(archivedGraphic),404);
  assert.equal((await request(manager,archivedGraphic)).status,200);
});

test('the published calendar includes past dates and paginates without exposing drafts',async t=>{
  const {db,user,request,asReader}=await fixture(t);
  const manager=user('calendar-manager',roles.events);
  const from=Date.UTC(2024,0,1),until=Date.UTC(2025,0,1);
  const insert=db.prepare('INSERT INTO hub_events (id,title,starts,location,details,published) VALUES (?,?,?,?,?,?)');
  insert.run(randomUUID(),'Before the year',from-1,'','',1);
  for(let i=0;i<101;i++)insert.run(randomUUID(),'Event '+i,from+i,'','',1);
  insert.run(randomUUID(),'Draft',from+102,'','',0);
  insert.run(randomUUID(),'Next year',until,'','',1);
  const path='events?view=published&from='+from+'&until='+until;
  const first=await status(asReader(path),200);
  assert.equal(first.events[0].title,'Event 0');
  assert.equal(first.events.length,100);
    assert.equal(first.events[0].hideListTitle,false);
  assert.equal(first.hasMore,true);
  for(const who of [user('participant'),manager]){
    const second=await status(request(who,path+'&page=2'),200);
    assert.deepEqual(second.events.map(event=>event.title),['Event 100']);
    assert.equal(second.hasMore,false);
  }
  await status(asReader('events?view=published&from='+from),400);
  await status(asReader('events?view=published&from='+from+'&until='+Date.UTC(2026,0,1)),400);
});

test('upcoming events exclude past events and drafts and paginate for signed-in readers',async t=>{
  const {db,user,request}=await fixture(t);
  const manager=user('upcoming-manager',roles.events);
  const start=Date.now()+3600000;
  const insert=db.prepare('INSERT INTO hub_events (id,title,starts,location,details,published) VALUES (?,?,?,?,?,?)');
  insert.run(randomUUID(),'Earlier today',start-7200000,'','',1);
  insert.run(randomUUID(),'Future draft',start-1,'','',0);
  for(let i=0;i<101;i++) insert.run(randomUUID(),'Upcoming '+i,start+i,'','',1);
  for(const visitor of [user('participant'),manager]){
    const first=await status(request(visitor,'events?view=upcoming'),200);
    assert.deepEqual(first.events.map(event=>event.title),Array.from({length:100},(_,i)=>'Upcoming '+i));
    assert.equal(first.hasMore,true);
    const second=await status(request(visitor,'events?view=upcoming&page=2'),200);
    assert.deepEqual(second.events.map(event=>event.title),['Upcoming 100']);
    assert.equal(second.hasMore,false);
  }
});

test('event search matches titles and details across dates without exposing drafts',async t=>{
  const {db,user,request,asReader}=await fixture(t);
  const manager=user('search-manager',roles.events);
  const insert=db.prepare('INSERT INTO hub_events (id,title,starts,location,details,published) VALUES (?,?,?,?,?,?)');
  const future=randomUUID(),past=randomUUID(),draft=randomUUID(),now=Date.now();
  insert.run(future,'Upcoming Study',now+3600000,'','On campus',1);
  insert.run(past,'Earlier gathering',now-172800000,'','Bible study and fellowship',1);
  insert.run(draft,'Draft study',now+7200000,'','',0);
  for (const visitor of [user('participant'),manager]) {
    const {events}=await status(request(visitor,'events?view=search&q=STUDY'),200);
    assert.deepEqual(events.map(event=>event.id),[future,past]);
    await status(request(visitor,'events/'+draft),404);
    assert.equal((await status(request(visitor,'events/'+past),200)).event.title,'Earlier gathering');
  }
  assert.deepEqual((await status(asReader('events?view=search&q=missing'),200)).events,[]);
});

test('announcement and media managers can release, edit and delete their own content types',async t=>{
  const {user,request,asReader}=await fixture(t);
  const news=user('news',roles.news),media=user('media',roles.media),member=user('member');
  const releaseAt=Date.now()+3600000;
  const announcement={title:'Notice',body:'A scheduled notice'};
  const {id:post}=await status(request(news,'admin/announcements','POST',{...announcement,releaseAt}),201);
  await status(request(member,'announcements/'+post),404);
  assert.equal((await status(request(news,'admin/announcements'),200)).announcements[0].id,post);
  await status(request(news,'admin/announcements/'+post,'PUT',{...announcement,releaseAt:null}),200);
  await status(request(news,'admin/announcements/'+post,'PUT',{...announcement,title:'Edited notice'}),200);
  assert.equal((await status(request(member,'announcements/'+post),200)).announcement.title,'Edited notice');
  assert.equal((await status(request(news,'admin/announcements?view=all'),200)).announcements[0].id,post);
  await status(request(news,'admin/announcements/'+post,'DELETE'),200);
  await status(asReader('announcements/'+post),404);

  const upload=await status(request(media,'admin/media-uploads','POST',{name:'video.mp4',kind:'video',size:16}),201);
  await status(request(news,'admin/media-uploads/'+upload.key,'DELETE'),403);
  await status(request(media,'admin/media-uploads/'+upload.key,'DELETE'),200);
  const recording={title:'Video',video:'https://example.test/media.mp4'};
  const {id}=await status(request(media,'admin/media','POST',{...recording,releaseAt}),201);
  await status(request(media,'transcripts/'+id,'PUT',{body:'A transcript'}),200);
  await status(request(member,'transcripts/'+id),404);
  assert.deepEqual((await status(asReader('media'),200)).items,[]);
  const entry=(await status(request(media,'admin/media'),200)).items[0];
  assert.equal(entry.id,id);
  assert.deepEqual((await status(request(media,'admin/media/'+id),200)).item,entry);
  await status(request(member,'admin/media/'+id),403);
  await status(request(media,'admin/media/'+id,'PUT',{...recording,releaseAt:null}),200);
  await status(request(media,'admin/media/'+id,'PUT',{...recording,title:'Edited video'}),200);
  assert.equal((await status(asReader('media'),200)).items[0].title,'Edited video');
  assert.equal((await status(request(member,'transcripts/'+id),200)).body,'A transcript');
  await status(request(media,'admin/media/'+id,'DELETE'),200);
  assert.deepEqual((await status(asReader('media'),200)).items,[]);
});

test('small group leadership follows group ownership independently of application roles',async t=>{
  const {db,user,request,role}=await fixture(t);
  const leader=user('leader'),admin=user('admin',roles.admin),manager=user('events',roles.events);
  const {id}=await status(request(leader,'groups','POST',{
    title:'Bible reading',kind:'Bible reading',language:'English',plan:'John',venue:'In person',
    visibility:'listed',zone:'America/New_York',startDate:'2026-12-07',time:'18:00',days:[1],
    capacity:4,minutes:30,commitment:'on'
  }),201);
  const group='groups/'+id;
  for (const who of [admin,manager]) await status(request(who,group+'/join','POST',{}),200);
  const message=db.prepare('INSERT INTO messages(group_id,user_id,body,created) VALUES (?,?,?,?)')
    .run(id,leader.id,'Hello',Date.now()).lastInsertRowid;
  for (const who of [admin,manager]) {
    assert.equal((await status(request(who,group+'/messages'),200)).canPin,false);
    await status(request(who,group+'/pin','POST',{id:message}),403);
  }
  assert.equal((await status(request(leader,group+'/messages'),200)).canPin,true);
  await status(request(leader,group+'/pin','POST',{id:message}),200);
  await status(request(leader,'events','POST',{}),403);
  await status(request(manager,group+'/fellowship','POST',{kind:'song-list',title:'Songs',songs:['12']}),200);
  const {lists:[list]}=await status(request(admin,group+'/fellowship'),200);
  assert.equal(list.canRemove,false);
  await status(request(admin,group+'/fellowship','POST',{kind:'remove-song-list',id:list.id}),403);
  await status(role(admin,leader,roles.news),200);
  await status(role(admin,leader,roles.news,false),200);
  assert.equal((await status(request(leader,group+'/fellowship'),200)).lists[0].canRemove,true);
  await status(request(leader,group+'/fellowship','POST',{kind:'remove-song-list',id:list.id}),200);
});

test('delegated management roles enforce independent permissions and record successful changes only',async t=>{
  const {db,user,request,role}=await fixture(t);
  const admin=user('new-role-admin',roles.admin);
  const community=user('new-role-community',roles.community);
  const reading=user('new-role-reading',roles.reading);
  const resources=user('new-role-resources',roles.resources);
  const media=user('new-role-media',roles.media);
  const applicant=user('new-role-applicant',undefined,{verified:false});
  await status(request(community,'admin/users'),200);
  await status(request(community,'admin/users?export=csv'),403);
  await status(role(community,applicant,roles.admin),403);
  await status(request(community,'admin/audit?target='+applicant.id),403);
  await status(request(community,'reels/reports'),200);
  await status(request(reading,'reels/reports'),403);
  await status(request(reading,'admin/home-scripture?month=2028-02'),200);
  await status(request(media,'admin/home-scripture?month=2028-02'),403);
  await status(request(reading,'admin/media'),403);
  const {revision,links}=await status(request(resources,'admin/more-resources'),200);
  await status(request(resources,'admin/more-resources','PUT',{revision,links}),200);
  await status(request(media,'admin/more-resources'),403);
  await status(request(resources,'admin/users'),403);
  const access={code:applicant.id,approved:true};
  await status(request(community,'admin/community-membership','PUT',{...access,code:community.id}),403);
  await status(request(community,'admin/community-membership','PUT',access),200);
  await status(request(community,'admin/community-membership','PUT',access),200);
  await status(request(community,'admin/community-membership','PUT',{...access,approved:false}),200);
  await status(role(admin,applicant,roles.reading),200);
  await status(role(admin,applicant,roles.reading,false),200);
  await status(role(admin,applicant,'regular_user'),400);
  const {entries}=await status(request(admin,'admin/audit?target='+applicant.id),200);
  assert.deepEqual(entries.map(entry=>[entry.actor_id,entry.action,entry.detail]),[
    [admin.id,'role_revoked',roles.reading],
    [admin.id,'role_granted',roles.reading],
    [community.id,'community','revoked'],
    [community.id,'community','approved']
  ]);
  assert.deepEqual((await status(request(community,'push/administrator'),200)),{community_requests:true,glimmer_reports:true});
  await status(request(community,'push/administrator','POST',{community_requests:false,glimmer_reports:false,feedback:false}),200);
  assert.equal(db.prepare('SELECT feedback FROM push_preferences WHERE user_id=?').get(community.id).feedback,1);
});

test('role migration removes explicit regular users and preserves existing media Scripture responsibility',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('PRAGMA foreign_keys=ON');
  for(const file of (await readdir('drizzle')).filter(name=>name.endsWith('.sql')&&name<'0095').sort()){
    db.exec(await readFile('drizzle/'+file,'utf8'));
  }
  const admin=randomUUID(),media=randomUUID(),regular=randomUUID();
  for(const id of [admin,media,regular])db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,id+'@example.test','salt','hash');
  db.prepare('INSERT INTO media_admins VALUES (?)').run(admin);
  db.prepare('INSERT INTO account_roles VALUES (?,?)').run(media,'media_manager');
  db.prepare('INSERT INTO account_roles VALUES (?,?)').run(media,'regular_user');
  db.prepare('INSERT INTO account_roles VALUES (?,?)').run(regular,'regular_user');
  db.exec(await readFile('drizzle/0095_management_roles.sql','utf8'));
  const grants=id=>db.prepare('SELECT role FROM application_roles WHERE user_id=? ORDER BY role').all(id).map(row=>row.role);
  assert.deepEqual(grants(admin),['administrator']);
  assert.deepEqual(grants(media),['media_manager','reading_manager']);
  assert.deepEqual(grants(regular),[]);
  assert.throws(()=>db.prepare('INSERT INTO account_roles VALUES (?,?)').run(regular,'regular_user'));
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('series statistics are manager-only, keep archived attendance and exclude unrelated events',async t=>{
  const {user,request,asReader}=await fixture(t);
  const manager=user('stats-manager',roles.events),member=user('stats-member'),news=user('stats-news',roles.news);
  const starts=Date.now()+3600000;
  const {id}=await status(request(manager,'events','POST',{title:'Weekly gathering',starts,schedule:'explicit',dates:[starts,starts+86400000]}),200);
  const {events}=await status(asReader('events?view=upcoming'),200);
  const second=events.find(e=>e.id!==id).id;
  const unrelated=(await status(request(manager,'events','POST',{title:'Weekly gathering',starts}),200)).id;
  await status(request(member,'events/'+id,'POST',{response:'going'}),200);
  await status(request(manager,'events/'+id+'/attendance','PUT',{id:member.id,status:'present',revision:0}),200);
  await status(request(member,'events/'+second,'POST',{response:'not_going'}),200);
  await status(request(manager,'events/'+second+'/attendance','PUT',{id:randomUUID(),status:'present',revision:0,walkInName:'Guest'}),200);
  await status(request(manager,'events/'+id,'DELETE'),200);
  const path='events/'+second+'/series-stats';
  await status(request(null,path),401);
  await status(request(member,path),403);
  await status(request(news,path),403);
  const single=await status(request(manager,'events/'+unrelated+'/series-stats'),200);
  assert.equal(single.single,true);
  assert.deepEqual(single.occurrences.map(e=>e.id),[unrelated]);
  await status(request(manager,'events/'+randomUUID()+'/series-stats'),404);
  const roll=await status(request(manager,'events/'+second+'/attendance'),200);
  assert.deepEqual({id:roll.event.id,title:roll.event.title,series:Boolean(roll.event.series_id),published:roll.event.published},{id:second,title:'Weekly gathering',series:true,published:true});
  const stats=await status(request(manager,path),200);
  assert.deepEqual(stats.occurrences.map(e=>e.id),[id,second]);
  assert.ok(stats.occurrences[0].archivedAt);
  assert.equal(stats.attendees.length,3);
  assert.equal(stats.single,false);
  assert.ok(stats.attendees.some(p=>p.eventId===id&&p.id===member.id&&p.status==='present'));
  assert.ok(stats.attendees.some(p=>p.eventId===second&&p.id===member.id&&p.status==='unmarked'));
  assert.ok(stats.attendees.some(p=>p.eventId===second&&p.walkIn&&p.status==='present'));
  assert.deepEqual(await status(request(manager,'events/'+id+'/series-stats'),200),stats);
  const allPath='events?view=stats';
  await status(request(null,allPath),401);
  await status(request(member,allPath),403);
  await status(request(news,allPath),403);
  const all=await status(request(manager,allPath),200);
  assert.deepEqual(new Set(all.occurrences.map(e=>e.id)),new Set([id,second,unrelated]));
  assert.equal(all.attendees.length,3);
  assert.ok(all.occurrences.find(e=>e.id===id).archivedAt);

});

test('event duplication creates an independent editable draft without participation data',async t=>{
  const {db,user,request,asReader}=await fixture(t);
  const manager=user('duplicate-manager',roles.events),member=user('duplicate-member');
  const starts=Date.now()+86400000;
  const event={title:'Retreat',starts,ends:starts+3600000,location:'Campus',details:'Bring lunch',
    category:'Fellowship',audience:'Students',rsvpDeadline:starts-3600000,
    rsvpQuestions:[{id:randomUUID(),label:'Notes',type:'text',required:false}],
    graphic:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=',
    graphicAlt:'Retreat poster',hideListTitle:true,dates:[starts,starts+604800000]};
  const {id}=await status(request(manager,'events','POST',event),200);
  const path='events/'+id;
  const {formVersion}=await status(request(member,path+'/rsvp'),200);
  await status(request(member,path,'POST',{response:'going',formVersion}),200);
  await status(request(manager,path+'/attendance','PUT',{id:member.id,status:'present',revision:0}),200);
  await status(request(manager,path+'/home-feature','PUT'),200);
  await status(request(member,path+'/duplicate','POST'),403);
  await status(request(manager,'events/'+randomUUID()+'/duplicate','POST'),404);
  const {id:copy}=await status(request(manager,path+'/duplicate','POST'),200);
  assert.notEqual(copy,id);
  const original=(await status(request(manager,path+'/edit'),200)).event;
  const draft=(await status(request(manager,'events/'+copy+'/edit'),200)).event;
  for(const key of ['title','starts','ends','location','details','category','audience','rsvpDeadline','rsvpQuestions','graphic','graphicAlt','hideListTitle']){
    assert.deepEqual(draft[key],original[key],key);
  }
  assert.equal(draft.published,0);
  assert.equal(draft.series_id,null);
  assert.equal(draft.revision,1);
  await status(asReader('events/'+copy),404);
  assert.deepEqual((await status(request(manager,'events/'+copy+'/rsvps'),200)).respondents,[]);
  assert.deepEqual((await status(request(manager,'events/'+copy+'/attendance'),200)).attendees,[]);
  assert.equal(db.prepare('SELECT event_id FROM home_featured_event').get().event_id,id);
  await status(request(manager,'events/'+copy,'PUT',{...event,graphic:null,title:'New retreat',revision:draft.revision}),200);
  const unchanged=(await status(request(manager,path+'/edit'),200)).event;
  assert.equal(unchanged.title,original.title);
  assert.equal(unchanged.graphic,original.graphic);
  await status(request(manager,path,'DELETE'),200);
  const archivedCopy=await status(request(manager,path+'/duplicate','POST'),200);
  assert.equal((await status(request(manager,'events/'+archivedCopy.id+'/edit'),200)).event.published,0);
});

test('asset contributions are private until curated, scoped by management role, and preserve bytes',async t=>{
  const {db,env,user,request,asReader}=await fixture(t);
  const admin=user('assets-admin',roles.admin),member=user('assets-member'),media=user('assets-media',roles.media),events=user('assets-events',roles.events),pending=user('assets-pending',undefined,{verified:false});
  const objects=new Map();
  Object.assign(env.MEDIA_BUCKET,{
    put:async (key,body)=>objects.set(key,Buffer.from(body)),
    head:async key=>objects.has(key)?{size:objects.get(key).length}:null,
    get:async (key,options)=>objects.has(key)?{body:options?.range?objects.get(key).subarray(options.range.offset,options.range.offset+options.range.length):objects.get(key)}:null,
    delete:async key=>objects.delete(key)
  });
  const bytes=await readFile('public/assets/acs-intro-preview.jpg');
  function upload(who,path,title){
    const form=new FormData();form.set('file',new Blob([bytes],{type:'image/jpeg'}),'photo.jpg');form.set('title',title);
    return worker.fetch(new Request('https://example.test/api/'+path,{method:'POST',headers:{cookie:'acs_account='+who.token},body:form}),env,{waitUntil(){}});
  }
  await status(upload(pending,'asset-contributions','Pending'),403);
  await status(upload(member,'asset-contributions/event','Forged'),403);
  await status(upload(member,'asset-contributions','Spring picnic'),201);
  await status(upload(events,'asset-contributions/event','Retreat original'),201);
  await status(request(member,'admin/assets'),403);
  await status(request(null,'admin/assets'),401);
  const {assets}=await status(request(admin,'admin/assets?q=picnic&category=member'),200);
  assert.equal(assets.length,1);
  const id=assets[0].id;
  assert.equal((await status(request(media,'admin/assets'),200)).assets.length,0);
  assert.equal((await status(request(events,'admin/assets'),200)).assets.length,1);
  await status(request(media,'admin/assets/'+id),404);
  await status(asReader('gallery/'+id),404);
  assert.equal((await status(asReader('gallery'),200)).assets.length,0);
  await status(request(events,'admin/assets/'+id,'PUT',{gallery:true}),403);
  await status(request(admin,'admin/assets/'+id,'PUT',{gallery:true}),200);
  assert.equal((await status(asReader('gallery'),200)).assets[0].id,id);
  const original=await asReader('gallery/'+id);
  assert.equal(original.status,200);
  assert.ok(Buffer.from(await original.arrayBuffer()).equals(bytes));
  const partial=await asReader('gallery/'+id,'GET',undefined,{range:'bytes=0-9'});
  assert.equal(partial.status,206);
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()),bytes.subarray(0,10));
  await status(request(admin,'admin/assets/'+id,'PUT',{gallery:false}),200);
  await status(asReader('gallery/'+id),404);
  assert.equal(db.prepare('SELECT count(*) n FROM asset_library').get().n,2);
});

test('asset categories can be edited independently of provenance and restored without deleting assets',async t=>{
  const {db,user,request}=await fixture(t);
  const admin=user('asset-category-admin',roles.admin),media=user('asset-category-media',roles.media),events=user('asset-category-events',roles.events);
  db.prepare("INSERT INTO asset_library(id,category,title,mime,image_base64) VALUES (?,?,?,?,?)").run('asset-one','home','Photo','image/jpeg','YQ==');
  db.prepare("INSERT INTO asset_library(id,category,title,mime,image_base64) VALUES (?,?,?,?,?)").run('asset-two','member','Contribution','image/jpeg','Yg==');
  const catalog=()=>status(request(admin,'admin/assets'),200);
  assert.deepEqual((await catalog()).assets.find(a=>a.id==='asset-one').categoryIds,['home']);
  await status(request(media,'admin/assets/categories','POST',{action:'add',name:'Retreat'}),403);
  await status(request(admin,'admin/assets/categories','POST',{action:'add',name:'Retreat'}),200);
  await status(request(admin,'admin/assets/categories','POST',{action:'add',name:'retreat'}),409);
  const id=(await catalog()).categoryCatalog.find(c=>c.name==='Retreat').id;
  await status(request(media,'admin/assets/asset-one','PUT',{categoryIds:['home',id]}),200);
  await status(request(events,'admin/assets/asset-one','PUT',{categoryIds:[id]}),404);
  await status(request(admin,'admin/assets/asset-two','PUT',{categoryIds:['home',id]}),200);
  assert.deepEqual((await status(request(media,'admin/assets?category='+id),200)).assets.map(a=>a.id),['asset-one']);
  assert.equal((await status(request(admin,'admin/assets?q=Retreat'),200)).assets.length,2);
  assert.equal((await request(media,'admin/assets/asset-two')).status,404);
  await status(request(admin,'admin/assets/categories','POST',{action:'remove',categoryId:'home'}),200);
  assert.equal((await catalog()).assets.find(a=>a.id==='asset-one').categoryIds.length,1);
  await status(request(admin,'admin/assets/categories','POST',{action:'restore'}),200);
  assert.ok((await catalog()).categoryCatalog.some(c=>c.id==='home'));
  assert.ok((await catalog()).categoryCatalog.some(c=>c.id===id));
  await status(request(media,'admin/assets/asset-one','PUT',{categoryIds:[]}),200);
  assert.deepEqual((await status(request(media,'admin/assets?category=uncategorized'),200)).assets.map(a=>a.id),['asset-one']);
  assert.equal(db.prepare("SELECT category FROM asset_library WHERE id='asset-one'").get().category,'home');
});

test('asset trash hides originals, preserves scoped restore and queues expired bytes',async t=>{
  const {db,env,user,request,asReader}=await fixture(t);
  const admin=user('trash-admin',roles.admin),media=user('trash-media',roles.media),events=user('trash-events',roles.events);
  db.prepare("INSERT INTO asset_library(id,category,title,mime,object_key,gallery) VALUES ('trash-photo','home','Photo','image/jpeg','asset-trash-photo',1)").run();
  const path='admin/assets/trash-photo';
  assert.equal((await request(media,path,'DELETE')).status,404);
  await status(request(admin,path,'DELETE'),200);
  assert.equal((await status(request(admin,'admin/assets'),200)).assets.length,0);
  assert.equal((await status(request(admin,'admin/assets?purpose=home&view=trash'),200)).assets.length,0);
  assert.equal((await status(asReader('gallery?view=trash'),200)).assets.length,0);
  assert.equal((await asReader('gallery/trash-photo?view=trash')).status,404);
  assert.equal((await status(request(events,'admin/assets?view=trash'),200)).assets.length,0);
  assert.equal((await status(request(admin,'admin/assets?view=trash'),200)).assets[0].id,'trash-photo');
  assert.equal((await request(media,path,'PUT',{restore:true})).status,404);
  await status(request(admin,path,'PUT',{restore:true}),200);
  assert.equal((await status(asReader('gallery'),200)).assets[0].id,'trash-photo');
  await status(request(admin,path,'DELETE'),200);
  const {pruneAssetTrash}=await import('../worker/asset-library.js');
  const now=Date.now();
  db.prepare('UPDATE asset_library SET trashed_at=? WHERE id=?').run(now-30*86400000,'trash-photo');
  assert.equal((await request(admin,path,'PUT',{restore:true})).status,404);
  await pruneAssetTrash(env.DB,now);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM asset_library').get().n,0);
  assert.ok(db.prepare('SELECT id FROM pending_media_deletions WHERE id=?').get('asset-trash-photo'));
});

test('event trash is separate from archive and expires after 30 days',async t=>{
  const {db,env,user,request}=await fixture(t);
  const manager=user('trash-event-manager',roles.events),member=user('trash-event-member');
  const {id}=await status(request(manager,'events','POST',{title:'Trash test',starts:Date.now()+86400000,location:'Campus',details:'Test'}),200);
  const path='events/'+id;
  assert.equal((await request(member,path+'/trash','DELETE')).status,403);
  await status(request(manager,path+'/trash','DELETE'),200);
  assert.equal((await status(request(manager,'events?view=archived'),200)).events.length,0);
  assert.equal((await status(request(manager,'events?view=trash'),200)).events[0].id,id);
  assert.equal((await request(member,'events?view=trash')).status,403);
  await status(request(manager,path+'/restore','POST'),200);
  assert.equal((await status(request(manager,'events'),200)).events[0].published,0);
  const paymentId=randomUUID();
  const paidAt=Date.now();
  db.prepare("INSERT INTO payment_orders(id,owner_id,purpose,reference_id,amount_cents,currency,status,created_at,updated_at) VALUES (?,?,'event',?,100,'usd','expired',?,?)").run(paymentId,member.id,id,paidAt,paidAt);
  await status(request(manager,path+'/trash','DELETE'),409);
  db.prepare('DELETE FROM payment_orders WHERE id=?').run(paymentId);
  await status(request(manager,path+'/trash','DELETE'),200);
  assert.throws(()=>db.prepare('DELETE FROM hub_events WHERE id=?').run(id),/30 days/);
  const now=Date.now();
  db.prepare('UPDATE hub_events SET trashed_at=? WHERE id=?').run(now-30*86400000-1000,id);
  assert.equal((await request(manager,path+'/restore','POST')).status,409);
  const {pruneEventTrash}=await import('../worker/events.js');
  await pruneEventTrash(env.DB,now);
  assert.equal(db.prepare('SELECT count(*) n FROM hub_events WHERE id=?').get(id).n,0);
});

test('admin overview returns only counters and activity allowed by each management role',async t=>{
  const {db,user,request}=await fixture(t);
  const admin=user('overview-admin',roles.admin),events=user('overview-events',roles.events);
  const news=user('overview-news',roles.news),community=user('overview-community',roles.community);
  const member=user('overview-member',undefined,{verified:false});
  const now=Date.now(),eventId=randomUUID(),announcementId=randomUUID();
  db.prepare('INSERT INTO community_access_requests(user_id,requested_at) VALUES (?,?)').run(member.id,now);
  db.prepare("INSERT INTO hub_feedback(id,category,message,created_at) VALUES (?,'bug','Private report',?)").run(randomUUID(),now);
  db.prepare("INSERT INTO admin_messages(user_id,from_admin,body,created) VALUES (?,0,'Private message',?)").run(member.id,now);
  db.prepare("INSERT INTO hub_events(id,title,starts,location,details,published) VALUES (?, 'Future event', ?, '', '', 1)").run(eventId,now+3600000);
  db.prepare("INSERT INTO announcements(id,title,body,created,release_at) VALUES (?,'Fixture announcement','Body',?,?)").run(announcementId,now,now+7200000);
  await status(request(null,'admin/overview'),401);
  await status(request(member,'admin/overview'),403);
  const all=await status(request(admin,'admin/overview'),200);
  assert.equal(all.counts.membership,1);assert.equal(all.counts.feedback,1);assert.equal(all.counts.messages,1);
  assert.equal(all.counts.events,1);assert.equal(all.counts.scheduledAnnouncements,1);
  assert.ok(all.recent.some(row=>row.id===announcementId));
  assert.ok(!JSON.stringify(all).includes('Private report')&&!JSON.stringify(all).includes('Private message'));
  const eventOnly=await status(request(events,'admin/overview'),200);
  assert.deepEqual(eventOnly.counts,{events:1,eventDrafts:0});assert.deepEqual(eventOnly.recent,[]);
  const newsOnly=await status(request(news,'admin/overview'),200);
  assert.deepEqual(newsOnly.counts,{scheduledAnnouncements:1});assert.deepEqual(newsOnly.recent.map(row=>row.type),['announcement']);
  const communityOnly=await status(request(community,'admin/overview'),200);
  assert.equal(communityOnly.counts.membership,1);assert.ok(!('feedback' in communityOnly.counts));assert.deepEqual(communityOnly.recent,[]);
});

test('More resource sections preserve custom names and reject older editors that would drop them',async t=>{
  const {user,request,asReader}=await fixture(t);
  const manager=user('categorized-resources',roles.resources),other=user('categorized-media',roles.media);
  const path='admin/more-resources';
  const {revision}=await status(request(manager,path),200);
  const links=[{title:'Gallery',href:'#gallery',description:'',section:' Campus ',visible:true},
    {title:'Private navigation',href:'#groups',description:'',section:'Community',visible:false}];
  await status(request(other,path,'PUT',{revision,links}),403);
  for(const section of [42,'a'.repeat(61)])await status(request(manager,path,'PUT',{revision,links:[{...links[0],section}]}),400);
  const saved=await status(request(manager,path,'PUT',{revision,links}),200);
  assert.equal(saved.links[0].section,'Campus');
  assert.deepEqual((await status(asReader('more-resources'),200)).links,[{title:'Gallery',href:'#gallery',description:'',section:'Campus',savedIndex:0}]);
  const legacy=saved.links.map(({section,...link})=>({...link,visible:link.visible!==false}));
  await status(request(manager,path,'PUT',{revision:saved.revision,links:legacy}),409);
  const cleared=await status(request(manager,path,'PUT',{revision:saved.revision,links:legacy.map(link=>({...link,section:''}))}),200);
  assert.equal(cleared.links[0].section,undefined);
});

test('My upcoming events only lists the current account’s Going RSVPs',async t=>{
  const {user,request,asReader}=await fixture(t);
  const manager=user('event-pick-manager',roles.events),first=user('event-pick-first'),second=user('event-pick-other');
  const starts=Date.now()+86400000;
  const {id}=await status(request(manager,'events','POST',{title:'Saved upcoming event',starts}),200);
  const {id:other}=await status(request(manager,'events','POST',{title:'Other upcoming event',starts:starts+86400000}),200);
  await status(request(first,'events/'+id,'POST',{response:'going'}),200);
  await status(request(second,'events/'+other,'POST',{response:'going'}),200);
  const path='events?view=upcoming&mine=1';
  assert.deepEqual((await status(request(first,path),200)).events.map(event=>event.id),[id]);
  assert.deepEqual((await status(request(second,path),200)).events.map(event=>event.id),[other]);
  assert.deepEqual((await status(asReader(path),200)).events,[]);
});

test('only player-coaches inherit finance and shop while explicit manager grants remain independent',async t=>{
  const {db,user,request,role}=await fixture(t);
  const admin=user('role-owner',roles.admin);
  for(const staffRole of [roles.staff,roles.intern,roles.staffCoach]){
    const member=user(staffRole,staffRole);
    const applicant=user(staffRole+'-applicant',undefined,{verified:false});
    db.prepare('INSERT INTO community_access_requests VALUES (?,?)').run(applicant.id,Date.now());
    await status(request(member,'admin/community-membership','PUT',{code:applicant.id,approved:true}),200);
    const account=await status(request(member,'admin/users?id='+applicant.id),200);
    assert.equal(account.access,'approved');
    assert.ok(account.approvedAt>0);
    await status(request(member,'admin/community-membership','PUT',{code:member.id,approved:true}),403);
    const access=()=>request(member,'admin/access');
    const coach=staffRole===roles.staffCoach;
    const expected={...permissions(true,true,true),finance:coach,shop:coach};
    assert.deepEqual((await status(access(),200)).permissions,expected);
    for(const managerRole of [roles.finance,roles.shop]){
      await status(role(member,member,managerRole),403);
      await status(role(admin,member,managerRole),200);
      const area=managerRole.split('_')[0];
      assert.equal((await status(access(),200)).permissions[area],true);
      await status(role(admin,member,managerRole,false),200);
      assert.deepEqual((await status(access(),200)).permissions,expected);
    }
    await status(request(member,'admin/users?export=csv'),403);
    await status(role(member,member,roles.admin),403);
    assert.deepEqual((await status(request(admin,'admin/users?id='+member.id),200)).roles,[staffRole]);
    const resources=await status(request(member,'admin/more-resources'),200);
    await status(request(member,'admin/more-resources','PUT',resources),200);
    await status(role(admin,member,roles.events),200);
    await status(role(admin,member,staffRole,false),200);
    assert.deepEqual((await status(access(),200)).permissions,permissions(true,false,false));
  }
});

test('staff and player-coaches can grant only their delegated roles to other accounts',async t=>{
  const {user,request,role,env,db}=await fixture(t);
  const six=[roles.events,roles.news,roles.media,roles.community,roles.reading,roles.resources];
  for(const [actorRole,allowed] of [[roles.staff,six],[roles.intern,six],[roles.staffCoach,[...six,roles.finance,roles.shop,roles.staff,'intern']]]){
    const actor=user('grantor-'+actorRole,actorRole),target=user('recipient-'+actorRole);
    const settings=await status(request(actor,'admin/roles'),200);
    assert.deepEqual(settings.assignableRoles.toSorted(),allowed.toSorted());
    for(const grant of Object.values(roles)){
      await status(role(actor,target,grant),allowed.includes(grant)?200:403);
    }
    await status(role(actor,target,roles.events,false),403);
    await status(role(actor,actor,roles.events),403);
    assert.deepEqual(db.prepare('SELECT role FROM assigned_application_roles WHERE user_id=?').all(target.id)
      .map(row=>row.role).sort(),allowed.toSorted());
    env.ACS_PAYMENT_STEP_UP='required';
    const fresh=user('protected-'+actorRole);
    await status(role(actor,fresh,roles.events),428);
    db.prepare('INSERT INTO payment_step_up(token_hash,user_id,expires) SELECT token_hash,user_id,expires FROM account_sessions WHERE user_id=?').run(actor.id);
    await status(role(actor,fresh,roles.events),200);
    delete env.ACS_PAYMENT_STEP_UP;
  }
});

test('headcount student lookup adds a selected directory record without renaming or duplicating it',async t=>{
  const {db,user,request}=await fixture(t);
  const manager=user('headcount-lookup-manager',roles.events),reader=user('headcount-lookup-reader');
  const {id}=await status(request(manager,'events','POST',{title:'Student lookup',starts:Date.UTC(2026,8,1,22)}),200);
  const path='events/'+id+'/headcount';
  await status(request(manager,path,'PATCH',{enabled:true}),200);
  const first=randomUUID(),second=randomUUID(),archived=randomUUID();
  const insert=db.prepare('INSERT INTO staff_students(id,name,created_at,revision,archived_at) VALUES(?,?,1,1,?)');
  insert.run(first,'Alex Jordan',null);
  insert.run(second,'Alex Jordan',null);
  insert.run(archived,'Alex Jordan',1);
  await status(request(reader,path+'?students=alex'),403);
  const {students}=await status(request(manager,path+'?students=lex%20jor'),200);
  assert.deepEqual(students.map(student=>student.id).sort(),[first,second].sort());
  const fields={name:'Alex Jordan',group:'gt',gender:'brother'};
  await status(request(manager,path,'POST',fields),409);
  await status(request(manager,path,'POST',{...fields,studentId:archived}),409);
  const {people}=await status(request(manager,path,'POST',{...fields,name:'Different name',studentId:second}),200);
  assert.deepEqual(people.map(person=>[person.studentId,person.name]),[[second,'Alex Jordan']]);
  await status(request(manager,path,'POST',{...fields,studentId:second}),409);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM staff_students').get().count,3);
});

test('Upper Room headcount lists groups, checks people in and feeds series statistics',async t=>{
  const {db,user,request}=await fixture(t);
  const manager=user('headcount-manager',roles.events),staff=user('headcount-staff',roles.staff),reader=user('headcount-reader');
  const starts=Date.UTC(2026,8,1,22);
  const created=await status(request(manager,'events','POST',{title:'Upper Room',starts,schedule:'explicit',dates:[starts,starts+7*86400000]}),200);
  const id=created.id;
  const second=db.prepare('SELECT id FROM hub_events WHERE series_id=(SELECT series_id FROM hub_events WHERE id=?) AND id<>?').get(id,id).id;
  await status(request(reader,'events/'+id+'/headcount'),403);
  assert.equal((await status(request(manager,'events/'+id+'/headcount'),200)).enabled,false);
  await status(request(manager,'events/'+id+'/headcount','PUT',{key:'s:'+randomUUID(),status:'present',revision:0}),409);

  let view=await status(request(manager,'events/'+id+'/headcount','PATCH',{enabled:true}),200);
  assert.equal(view.schoolYear,2026);
  assert.deepEqual(view.people.map(p=>[p.key,p.group]),[['u:'+staff.id,'team']]);
  // The whole series uses it.
  assert.equal((await status(request(manager,'events/'+second+'/headcount'),200)).enabled,true);

  view=await status(request(manager,'events/'+id+'/headcount','POST',{name:'Aaron',group:'gt',gender:'brother',newYear:2026}),200);
  const adriel=view.people.find(p=>p.name==='Aaron');
  assert.deepEqual([adriel.group,adriel.gender,adriel.newYear,adriel.status,adriel.revision],['gt','brother',2026,'unmarked',0]);
  await status(request(manager,'events/'+id+'/headcount','POST',{name:' aaron ',group:'college',gender:'brother'}),409);
  await status(request(manager,'events/'+id+'/headcount','POST',{name:'X',group:'band',gender:'brother'}),400);
  // Team gender is kept per staff account.
  view=await status(request(manager,'events/'+id+'/headcount','POST',{key:'u:'+staff.id,gender:'sister'}),200);
  assert.equal(view.people.find(p=>p.key==='u:'+staff.id).gender,'sister');

  const checked=await status(request(manager,'events/'+id+'/headcount','PUT',{key:adriel.key,status:'present',revision:0}),200);
  assert.deepEqual([checked.status,checked.revision],['present',1]);
  const stale=await status(request(manager,'events/'+id+'/headcount','PUT',{key:adriel.key,status:'unmarked',revision:0}),409);
  assert.deepEqual([stale.current.status,stale.current.revision],['present',1]);
  await status(request(manager,'events/'+id+'/headcount','PUT',{key:'u:'+staff.id,status:'present',revision:0}),200);

  // A staff member whose directory record puts them in GT is counted there, not on Team.
  db.prepare("INSERT INTO staff_students(id,name,account_id,created_at,revision,headcount_group,gender) VALUES(?,?,?,1,1,'gt','sister')").run(randomUUID(),'Staff student',staff.id);
  // A week already counted keeps what it was counted as; later weeks use the new group.
  view=await status(request(manager,'events/'+id+'/headcount'),200);
  assert.deepEqual(view.people.filter(p=>p.attendeeId===staff.id).map(p=>[p.group,p.listGroup,p.status]),[['team','gt','present']]);
  const later=await status(request(manager,'events/'+second+'/headcount'),200);
  assert.deepEqual(later.people.filter(p=>p.attendeeId===staff.id).map(p=>[p.group,p.gender,p.status]),[['gt','sister','unmarked']]);
  assert.deepEqual({...db.prepare('SELECT headcount_group,headcount_gender,headcount_new FROM hub_event_attendance WHERE event_id=? AND attendee_id=?').get(id,adriel.attendeeId)},{headcount_group:'gt',headcount_gender:'brother',headcount_new:1});

  // Removing someone from the list keeps the weeks they were counted.
  view=await status(request(manager,'events/'+id+'/headcount','POST',{key:adriel.key,group:'gt',gender:'brother',remove:true}),200);
  assert.ok(view.people.some(p=>p.key===adriel.key));
  assert.ok(!(await status(request(manager,'events/'+second+'/headcount'),200)).people.some(p=>p.key===adriel.key));
  // Adding the same name again brings the record back rather than making a duplicate.
  view=await status(request(manager,'events/'+second+'/headcount','POST',{name:'Aaron',group:'gt',gender:'brother',newYear:2026}),200);
  assert.deepEqual(view.people.filter(p=>p.name==='Aaron').map(p=>p.key),[adriel.key]);

  const stats=await status(request(manager,'events/'+id+'/series-stats'),200);
  assert.equal(stats.headcount,true);
  assert.deepEqual(stats.attendees.filter(p=>p.status==='present').map(p=>[p.id,p.group,p.gender,p.newYear]).sort(),
    [[adriel.attendeeId,'gt','brother',2026],[staff.id,'team','sister',null]].sort());
  assert.ok(stats.attendees.every(p=>!('hcGroup' in p)));
  await status(request(manager,'events/'+id+'/headcount','PATCH',{enabled:false}),200);
  assert.equal((await status(request(manager,'events/'+id+'/series-stats'),200)).headcount,false);
});

test('annual budget imports source rows once and preserves restricted project links during revisions',async t=>{
  const {db,user,request}=await fixture(t);
  const admin=user('budget-admin',roles.admin),manager=user('budget-manager',roles.finance),staff=user('budget-staff',roles.staff);
  const base='finance/budget',year=randomUUID(),project=randomUUID(),event=randomUUID();
  db.prepare('INSERT INTO staff_coord_years (id,name,start_date,end_date,created_at) VALUES (?,?,?,?,0)')
    .run(year,'Planning year','2026-01-01','2026-12-31');
  db.prepare('INSERT INTO staff_coord_projects (id,year_id,title,created_at,updated_at) VALUES (?,?,?,0,0)')
    .run(project,year,'Spring trip');
  db.prepare("INSERT INTO hub_events (id,title,starts,location,details) VALUES (?,?,0,'','')")
    .run(event,'Trip meetup');

  await status(request(null,base),401);
  await status(request(staff,base),403);
  const line={kind:'expense',area:'Campus work',category:'Trips',title:'Transportation',amount_cents:0,unit_cents:0,
    quantity:9,quarter:1,source_url:'https://example.test/budget#row-1',project_ids:[project],event_ids:[event]};
  await status(request(admin,base+'/import','POST',{rows:[line,{...line,source_url:'https://example.test/budget#row-2',quarter:5}]}),400);
  assert.equal((await status(request(admin,base),200)).rows.length,0);

  const imported=await status(request(admin,base+'/import','POST',{rows:[line]}),201);
  assert.deepEqual(imported,{added:1,skipped:0,unresolvedLinks:0});
  const adminResponse=await request(admin,base);
  assert.match(adminResponse.headers.get('Cache-Control'),/no-store/);
  const {rows:[saved]}=await adminResponse.json();
  assert.deepEqual(saved.project_ids,[project]);
  assert.deepEqual(saved.event_ids,[event]);

  const {rows:[restricted],projects}=await status(request(manager,base),200);
  assert.equal(projects,null);
  assert.deepEqual(restricted.project_ids,[]);
  const path=base+'/'+saved.id;
  const updated=await status(request(manager,path,'PUT',{...restricted,amount_cents:12500}),200);
  assert.equal(updated.revision,saved.revision+1);
  const conflict=await status(request(admin,path,'PUT',{...saved,amount_cents:20000}),409);
  assert.equal(conflict.current.amount_cents,12500);
  assert.deepEqual(conflict.current.project_ids,[project]);

  const archived=await status(request(admin,path,'PUT',{revision:updated.revision,archived:true}),200);
  assert.ok(archived.archived_at);
  const repeated=await status(request(admin,base+'/import','POST',{rows:[line]}),201);
  assert.equal(repeated.skipped,1);
  const restored=await status(request(admin,path,'PUT',{revision:archived.revision,archived:false}),200);
  assert.equal(restored.archived_at,null);
  assert.equal(restored.amount_cents,12500);
});

test('annual budget recalculates full-team lines and preserves custom headcounts and imported amounts',async t=>{
  const {db,user,request}=await fixture(t);
  const manager=user('budget-sizing-manager',roles.finance),staff=user('budget-sizing-staff',roles.staff);
  const base='finance/budget';
  const intern=user('budget-sizing-intern',roles.intern);
  const coach=user('budget-sizing-coach',roles.staffCoach);
  db.prepare('INSERT INTO account_roles VALUES (?,?)').run(coach.id,roles.staff);
  const line={kind:'expense',area:'Campus work',category:'Trips',title:'Registration',unit_cents:1250,quantity:6,amount_cents:22500};
  const legacy=await status(request(manager,base,'POST',line),201);
  const full=await status(request(manager,base,'POST',{...line,calculation:'team'}),201);
  const partial=await status(request(manager,base,'POST',{...line,calculation:'custom'}),201);
  assert.equal(full.amount_cents,3750);
  assert.equal(full.quantity,null);
  assert.equal(partial.amount_cents,7500);
  await status(request(manager,base,'POST',{...line,calculation:'custom',quantity:null}),400);
  await status(request(manager,base,'POST',{...line,calculation:'team',unit_cents:null}),400);
  await status(request(staff,base+'/settings','PUT',{team_size:12,revision:1}),403);
  await status(request(manager,base+'/settings','PUT',{team_size:0,revision:1}),400);
  const added=user('budget-sizing-added',roles.staff);
  const roster=await status(request(manager,base),200);
  assert.deepEqual(roster.settings,{team_size:4,revision:1,use_roster:true,roster_size:4});
  assert.equal(roster.rows.find(row=>row.id===full.id).amount_cents,5000);
  const settings=await status(request(manager,base+'/settings','PUT',{team_size:12,revision:1}),200);
  assert.deepEqual(settings,{team_size:12,revision:2,use_roster:false,roster_size:4});
  const stale=await status(request(manager,base+'/settings','PUT',{team_size:10,revision:1}),409);
  assert.deepEqual(stale.current,settings);
  db.prepare('DELETE FROM account_roles WHERE user_id=?').run(added.id);
  const budget=await status(request(manager,base),200);
  assert.deepEqual(budget.settings,{team_size:12,revision:2,use_roster:false,roster_size:3});
  assert.deepEqual(budget.rows.map(row=>[row.id,row.amount_cents,row.revision]),[
    [legacy.id,22500,1],[full.id,15000,1],[partial.id,7500,1]
  ]);
  db.prepare('DELETE FROM staff_intern_grants WHERE user_id=?').run(intern.id);
  const synced=await status(request(manager,base+'/settings','PUT',{use_roster:true,revision:2}),200);
  assert.deepEqual(synced,{team_size:2,revision:3,use_roster:true,roster_size:2});
  assert.equal((await status(request(manager,base),200)).rows.find(row=>row.id===full.id).amount_cents,2500);
  const zero=await status(request(manager,base+'/'+full.id,'PUT',{...full,calculation:'custom',quantity:0}),200);
  assert.equal(zero.amount_cents,0);
  assert.equal(zero.quantity,0);
});

test('budget student and mixed rates use the saved participant counts independently',async t=>{
  const {user,request}=await fixture(t);
  const manager=user('budget-student-manager',roles.finance);
  user('budget-student-staff',roles.staff);
  const base='finance/budget';
  const details={kind:'expense',area:'Campus work',category:'Trips',title:'Student support'};
  const student=await status(request(manager,base,'POST',{
    ...details,calculation:'students',student_count:15,student_unit_cents:15500
  }),201);
  assert.equal(student.amount_cents,232500);
  const mixed=await status(request(manager,base,'POST',{
    ...details,calculation:'mixed',quantity:2,unit_cents:70000,student_count:5,student_unit_cents:70000
  }),201);
  assert.equal(mixed.amount_cents,490000);
  const full=await status(request(manager,base,'POST',{
    ...details,calculation:'mixed',unit_cents:5000,student_count:12,student_unit_cents:2500
  }),201);
  assert.equal(full.amount_cents,35000);
  await status(request(manager,base,'POST',{...details,calculation:'students',student_count:-1,student_unit_cents:15500}),400);
  await status(request(manager,base,'POST',{...details,calculation:'mixed',unit_cents:5000,student_count:4}),400);
  await status(request(manager,base+'/settings','PUT',{team_size:10,revision:1}),200);
  const {rows}=await status(request(manager,base),200);
  assert.deepEqual(rows.map(row=>row.amount_cents),[232500,490000,80000]);
  const edited=await status(request(manager,base+'/'+mixed.id,'PUT',{...mixed,student_count:0}),200);
  assert.equal(edited.amount_cents,140000);
});

test('bulk budget edits apply chosen fields atomically and retain line-specific values',async t=>{
  const {user,request}=await fixture(t);
  const manager=user('bulk-budget-manager',roles.finance),reader=user('bulk-budget-reader',roles.staff);
  const base='finance/budget',bulk=base+'/bulk';
  const example={kind:'expense',area:'Campus work',category:'Trips',title:'Airfare',amount_cents:10000,notes:'Flight only',quarter:2};
  const first=await status(request(manager,base,'POST',example),201);
  const second=await status(request(manager,base,'POST',{...example,title:'Lodging',amount_cents:5000,notes:'Two nights'}),201);
  const version=({id,revision})=>({id,revision});
  const lines=[first,second].map(version);
  await status(request(reader,bulk,'PUT',{lines,changes:{quarter:3}}),403);
  await status(request(manager,bulk,'PUT',{lines,changes:{category:'Travel',calculation:'students',student_count:5}}),400);
  assert.deepEqual((await status(request(manager,base),200)).rows.map(row=>row.category),['Trips','Trips']);
  const {rows}=await status(request(manager,bulk,'PUT',{lines,changes:{category:'Travel',quarter:3}}),200);
  assert.deepEqual(rows.map(({title,category,quarter,notes,amount_cents})=>[title,category,quarter,notes,amount_cents]),[
    ['Airfare','Travel',3,'Flight only',10000],['Lodging','Travel',3,'Two nights',5000]
  ]);
  await status(request(manager,bulk,'PUT',{lines:[version(rows[0]),lines[1]],changes:{notes:'Changed'}}),409);
  assert.deepEqual((await status(request(manager,base),200)).rows.map(row=>row.notes),['Flight only','Two nights']);
  const changed=await status(request(manager,bulk,'PUT',{lines:rows.map(version),
    changes:{calculation:'students',student_count:5,student_unit_cents:1234}}),200);
  assert.deepEqual(changed.rows.map(row=>row.amount_cents),[6170,6170]);
  await status(request(manager,bulk,'PUT',{lines:changed.rows.map(version),changes:{amount_cents:5000}}),400);
  const fixed=await status(request(manager,bulk,'PUT',{lines:changed.rows.map(version),changes:{calculation:'fixed'}}),200);
  assert.deepEqual(fixed.rows.map(row=>row.amount_cents),[6170,6170]);
});
