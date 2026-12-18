import {encryptBackup,restoreEncrypted,drillBackup} from './encrypted-backup.mjs';
import {dirname,join,basename,resolve} from 'node:path';
import {privateDirectory} from './backup-publish.mjs';
process.umask(0o077);
const [action,source,dest]=process.argv.slice(2);
if(!source||(!dest&&action!=='drill'))throw Error('Usage: encrypt <backup folder> <encrypted file> | decrypt <encrypted file> <new folder> | drill <trusted backup folder>');
const password=process.env.ATLCS_BACKUP_PASSPHRASE;
if(action==='encrypt'){await encryptBackup(resolve(source),resolve(dest),password);console.log('Encrypted backup written. Store the passphrase separately.');}
else if(action==='decrypt'){const target=resolve(dest),parent=await privateDirectory(dirname(target));await restoreEncrypted(resolve(source),join(parent,basename(target)),password);console.log('Authenticated backup recovered into new folder. Contains private plaintext data.');}
else if(action==='drill'){console.log('Local SQLite restore drill passed:',await drillBackup(resolve(source)),'tables. Not a live D1 restoration.');}
else throw Error('Unknown action.');
