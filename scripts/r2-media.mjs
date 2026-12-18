import {execFileSync} from 'node:child_process';
import {createReadStream} from 'node:fs';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {backupMedia,verifyMedia,restoreMedia} from './media-backup.mjs';
process.umask(0o077);
const [mode,folder,confirm]=process.argv.slice(2),password=process.env.ATLCS_BACKUP_PASSPHRASE;
if(mode==='verify'){console.log('Verified objects:',await verifyMedia(folder,password));}else{
if(!['backup','restore'].includes(mode)||confirm!=='--confirm')throw Error('Usage: backup|restore /private/path --confirm (or verify /path)');
const deployedBucket=(await readFile('wrangler.toml','utf8')).match(/^bucket_name\s*=\s*"([^"\n]+)"/m)?.[1];
const account=process.env.ATLCS_R2_ACCOUNT_ID,source=process.env.ATLCS_R2_BUCKET||deployedBucket,bucket=mode==='restore'?process.env.ATLCS_R2_RESTORE_BUCKET:source;
if(!/^[a-f0-9]{32}$/.test(account||'')||!bucket||! /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)|| (mode==='restore'&&(!deployedBucket||bucket===source||bucket===deployedBucket)))throw Error('Configure R2 account and a separate recovery bucket.');
const endpoint=`https://${account}.r2.cloudflarestorage.com`;
const command=['--endpoint-url',endpoint,'--region','auto','--no-cli-pager','--output','json'];
const options={encoding:'utf8',maxBuffer:32*1024*1024,env:{...process.env,AWS_REQUEST_CHECKSUM_CALCULATION:'when_required',AWS_RESPONSE_CHECKSUM_VALIDATION:'when_required'}};
const run=(op,args)=>JSON.parse(execFileSync('aws',[...command,'s3api',op,'--bucket',bucket,...args],options)||'{}');
const stage=await mkdtemp(join(tmpdir(),'atlcs-r2-'));
const file=join(stage,'object');
const client={
  async list(){
    const all=[];
    let token;
    do {
      const page=run('list-objects-v2',['--no-paginate',...(token?['--continuation-token',token]:[])]);
      for (const object of page.Contents||[]) all.push({key:object.Key,size:object.Size,etag:object.ETag,modified:object.LastModified});
      if (all.length>10000) throw Error('Bucket exceeds 10,000 object limit.');
      token=page.IsTruncated?page.NextContinuationToken:null;
      if (page.IsTruncated&&!token) throw Error('Missing continuation token.');
    } while (token);
    return all;
  },
  async get(entry){
    const metadata=run('get-object',['--key='+entry.key,...(entry.etag?['--if-match='+entry.etag]:[]),file]);
    return {body:createReadStream(file),contentType:metadata.ContentType||'application/octet-stream',cleanup:()=>rm(file,{force:true})};
  },
  async putFile(entry,path){
    if (entry.size<=5*1024**3-5*1024**2) {
      run('put-object',['--key='+entry.key,'--body',path,'--content-type='+entry.contentType,'--if-none-match','*']);
    } else {
      execFileSync('aws',[...command,'s3','cp',path,'s3://'+bucket+'/'+entry.key,'--content-type='+entry.contentType,'--only-show-errors'],options);
    }
  }
};
try{console.log(mode==='backup'?await backupMedia(client,folder,password,{priorFolder:process.env.ATLCS_MEDIA_PREVIOUS_BACKUP_DIR}):`Restored and verified ${await restoreMedia(client,folder,password)} objects`);}finally{await rm(stage,{recursive:true,force:true});}
}
