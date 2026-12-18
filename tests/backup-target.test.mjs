import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {backupTarget} from '../scripts/backup-target.mjs';

const productionId='9876c435-5570-49bb-85fd-9341bf1ae52c';
const stagingId='767fc435-5570-49bb-85fd-9341bf1ae52c';

test('backup targets pin the environment and refuse staging configurations that point to production',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'acs-backup-target-'));
  try{
    const root=pathToFileURL(directory+'/');
    const write=(filename,name,id,bucket)=>writeFile(join(directory,filename),
      `name = "${name}"\ndatabase_name = "${name}"\ndatabase_id = "${id}"\nbucket_name = "${bucket}"\n`);
    await write('wrangler.toml','atlcs',productionId,'atlcs-media');
    await write('wrangler.staging.local.toml','atlcs-staging',stagingId,'atlcs-media-staging');
    assert.equal((await backupTarget(false,{root})).bucket,'atlcs-media');
    assert.equal((await backupTarget(true,{root})).id,stagingId);
    await write('wrangler.staging.local.toml','atlcs-staging',productionId,'atlcs-media-staging');
    await assert.rejects(backupTarget(true,{root}),/own D1/);
    await write('wrangler.staging.local.toml','atlcs-staging',stagingId,'atlcs-media');
    await assert.rejects(backupTarget(true,{root}),/unexpected/);
  }finally{await rm(directory,{recursive:true,force:true});}
});
