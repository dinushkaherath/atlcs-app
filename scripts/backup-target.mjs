import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

export async function backupTarget(staging=false,{root=new URL('../',import.meta.url)}={}){
  const config=staging?'wrangler.staging.local.toml':'wrangler.toml';
  const read=async file=>{
    const text=await readFile(new URL(file,root),'utf8');
    const setting=key=>text.match(new RegExp('^'+key+'\\s*=\\s*"([^"\\n]+)"','m'))?.[1];
    return {worker:setting('name'),database:setting('database_name'),id:setting('database_id'),bucket:setting('bucket_name')};
  };
  const target=await read(config);
  const expected=staging?['atlcs-staging','atlcs-staging','atlcs-media-staging']:['atlcs','atlcs','atlcs-media'];
  if([target.worker,target.database,target.bucket].some((value,index)=>value!==expected[index])||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(target.id||'')||target.id==='00000000-0000-0000-0000-000000000000'){
    throw Error('The backup configuration has an unexpected Worker, D1 database or R2 bucket.');
  }
  if(staging&&target.id===(await read('wrangler.toml')).id)throw Error('Staging backup requires its own D1 database ID.');
  return {...target,config:fileURLToPath(new URL(config,root))};
}
