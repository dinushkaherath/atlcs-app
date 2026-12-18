// Stop the preview before running. Copy the complete private preview directory.
import {cp,mkdir,stat} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
const action=process.argv[2], source=process.argv[3];
if(process.env.ATLCS_PREVIEW_DB)throw new Error('Custom database path: back up that database, its media folder, and .preview/keys.json separately.');
if(!['backup','restore'].includes(action))throw new Error('Usage: npm run backup -- <destination> or npm run restore -- <backup folder>');
const from=action==='backup'?resolve('.preview'):resolve(source||'');
const to=action==='backup'?resolve(source||('../atlcs-backup-'+new Date().toISOString().replaceAll(':','-'))):resolve('.preview');
if(action==='restore'&&!source)throw new Error('Provide the backup folder; move existing .preview aside first.');
if(to===from||to.startsWith(from+'/')||from.startsWith(to+'/'))throw new Error('Source and destination must be separate.');
try{await stat(to);throw new Error('Destination already exists; refusing to overwrite.');}catch(e){if(e.code!=='ENOENT')throw e;}
await stat(from+'/hub.sqlite');await stat(from+'/keys.json');await mkdir(dirname(to),{recursive:true});await cp(from,to,{recursive:true,errorOnExist:true,force:false});console.log('Private preview data copied to '+to+' — keep this folder secure.');
