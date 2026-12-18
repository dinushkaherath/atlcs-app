import {verifyBackup} from './backup-integrity.mjs';
if(!process.argv[2])throw Error('Usage: npm run backup:verify -- /path/to/backup-folder');
const result=await verifyBackup(process.argv[2]);console.log('Database backup checksum verified:',result.bytes,'bytes. This is not a restore test.');
