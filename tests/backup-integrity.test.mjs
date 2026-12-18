import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sealBackup,verifyBackup} from '../scripts/backup-integrity.mjs';
test('backup manifest detects corruption and missing files',async()=>{const dir=await mkdtemp(join(tmpdir(),'acs-backup-'));try{const file=join(dir,'database.sql');await writeFile(file,'SELECT 1;');await sealBackup(dir);assert.equal((await verifyBackup(dir)).bytes,9);await writeFile(file,'SELECT 2;');await assert.rejects(verifyBackup(dir),/integrity/);await rm(file);await assert.rejects(verifyBackup(dir));}finally{await rm(dir,{recursive:true,force:true});}});
