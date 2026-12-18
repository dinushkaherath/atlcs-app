import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,mkdir,writeFile,rm,readdir} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {sealBackup} from '../scripts/backup-integrity.mjs';import {backupMedia} from '../scripts/media-backup.mjs';import {createSet,verifySet} from '../scripts/recovery-set.mjs';
test('combined recovery set verifies both copies and rejects corruption and incomplete export',async()=>{const base=await mkdtemp(join(tmpdir(),'acs-set-'));try{const password='test-passphrase-at-least-sixteen';const options={root:join(base,'primary'),replica:join(base,'replica'),password,exportDatabase:async work=>{const dir=join(work,'sql');await mkdir(dir);await writeFile(join(dir,'database.sql'),'CREATE TABLE demo(id INTEGER PRIMARY KEY); INSERT INTO demo VALUES(1);');await sealBackup(dir);return dir;},exportMedia:work=>backupMedia({list:async()=>[{key:'photo',size:3,etag:'abc'}],get:async()=>({body:Buffer.from('abc'),contentType:'image/jpeg'})},work,password)};const out=await createSet(options);assert.deepEqual(await verifySet(out.primary,password),await verifySet(out.replica,password));assert.equal((await verifySet(out.primary,password)).objects,1);await assert.rejects(verifySet(out.primary,'wrong-password-long-enough'));await writeFile(join(out.primary,'media',(await readdir(join(out.primary,'media'))).find(name=>name!=='manifest.enc')),'corrupt');await assert.rejects(verifySet(out.primary,password),/integrity/);await assert.rejects(createSet({...options,exportMedia:async()=>{throw Error('simulated failure');}}),/simulated failure/);assert.equal((await readdir(options.root)).length,1);assert.equal((await readdir(options.replica)).length,1); }finally{await rm(base,{recursive:true,force:true});}});

import {drillRecoverySet} from '../scripts/recovery-drill.mjs';
import {DatabaseSync} from 'node:sqlite';

test('combined restore checks SQLite and its live object references in an isolated directory',async()=>{
  const base=await mkdtemp(join(tmpdir(),'acs-isolated-drill-'));
  const password='test-passphrase-at-least-sixteen';
  const media={list:async()=>[{key:'recording',size:5,etag:'abc'}],
    get:async()=>({body:Buffer.from('sound'),contentType:'audio/mpeg'})};
  let attachmentSize=5,homePhotoKey='recording',profilePhotoKey='recording';
  const options={root:join(base,'primary'),replica:join(base,'replica'),password,
    async exportDatabase(work){
      const folder=join(work,'sql');await mkdir(folder);
      await writeFile(join(folder,'database.sql'),`CREATE TABLE media_items(video TEXT,audio TEXT);
        INSERT INTO media_items VALUES ('','/api/media/content/recording');
        CREATE TABLE home_photos(object_key TEXT);
        INSERT INTO home_photos VALUES (NULL),('${homePhotoKey}');
        CREATE TABLE profile_photo_originals(object_key TEXT,size INTEGER);
        INSERT INTO profile_photo_originals VALUES ('${profilePhotoKey}',5);
        CREATE TABLE direct_messages(attachment_key TEXT,attachment_size INTEGER);
        INSERT INTO direct_messages VALUES ('recording',${attachmentSize});
        CREATE TABLE community_reels(id TEXT,size INTEGER,created INTEGER,expires INTEGER,archived INTEGER);
        INSERT INTO community_reels VALUES ('expired-legacy',1,${Date.now()-1000},${Date.now()-500},1);`);
      await sealBackup(folder);
      return folder;
    },
    exportMedia:work=>backupMedia(media,work,password)
  };
  try{
    const set=await createSet(options);
    const destination=join(base,'drill');
    const result=await drillRecoverySet(set.replica,destination,password);
    assert.equal(result.tables,5);
    assert.equal(result.references,4);
    assert.equal(result.objects,1);
    const db=new DatabaseSync(join(destination,'recovered.sqlite'),{readOnly:true});
    try{assert.equal(db.prepare('SELECT count(*) n FROM media_items').get().n,1);}finally{db.close();}
    await assert.rejects(drillRecoverySet(set.replica,destination,password),{code:'EEXIST'});
    const bad=await createSet({...options,exportMedia:work=>backupMedia({...media,list:async()=>[]},work,password)});
    await assert.rejects(drillRecoverySet(bad.replica,join(base,'missing-media'),password),/referenced media object/);
    assert.ok(!(await readdir(base)).includes('missing-media'));
    homePhotoKey='missing-home-photo';
    const missingPhoto=await createSet(options);
    await assert.rejects(drillRecoverySet(missingPhoto.replica,join(base,'missing-photo'),password),/referenced media object/);
    homePhotoKey='recording';
    profilePhotoKey='missing-profile-photo';
    const missingProfile=await createSet(options);
    await assert.rejects(drillRecoverySet(missingProfile.replica,join(base,'missing-profile'),password),/referenced media object/);
    profilePhotoKey='recording';
    attachmentSize=6;
    const wrongSize=await createSet(options);
    await assert.rejects(drillRecoverySet(wrongSize.replica,join(base,'wrong-size'),password),/wrong size/);
  }finally{await rm(base,{recursive:true,force:true});}
});

import {applyRecoveryRetention} from '../scripts/backup-run-status.mjs';
import {utimes} from 'node:fs/promises';

test('retention removes only old paired generations and keeps the current recovery set',async()=>{
  const base=await mkdtemp(join(tmpdir(),'acs-retention-'));
  const root=join(base,'primary'),replica=join(base,'replica');
  const old='recovery-00000000-0000-4000-8000-000000000001';
  const current='recovery-00000000-0000-4000-8000-000000000002';
  const onlyPrimary='recovery-00000000-0000-4000-8000-000000000003';
  async function mockSet(folder,name){
    const path=join(folder,name);
    await mkdir(path,{recursive:true});
    const manifest=join(path,'set.json');
    await writeFile(manifest,'{}');
    const oldDate=new Date(Date.now()-30*86400000);
    await utimes(manifest,oldDate,oldDate);
  }
  try{
    for(const folder of [root,replica]){
      for(const name of [old,current])await mockSet(folder,name);
      await mkdir(join(folder,'unrelated'));
    }
    await mockSet(root,onlyPrimary);
    assert.equal(await applyRecoveryRetention(root,replica,14,current),1);
    assert.deepEqual((await readdir(root)).sort(),[current,onlyPrimary,'unrelated']);
    assert.deepEqual((await readdir(replica)).sort(),[current,'unrelated']);
  }finally{await rm(base,{recursive:true,force:true});}
});
