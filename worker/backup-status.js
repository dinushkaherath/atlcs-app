import {RequestError} from './common.js';
import {groupId,json,payload} from './http.js';
import {same} from './identity-crypto.js';

const day=86400000;
const runFields='finished_at AS finishedAt, outcome, bytes, checksum, objects';

export async function backupStatus(env,identity) {
  if(!identity.email||!identity.admin)throw new RequestError('Administrator access is required.',403);
  const [latest,recent]=await Promise.all([
    env.DB.prepare(`SELECT ${runFields} FROM backup_runs WHERE outcome='success' ORDER BY finished_at DESC,id LIMIT 1`).first(),
    env.DB.prepare(`SELECT ${runFields} FROM backup_runs ORDER BY finished_at DESC,id LIMIT 12`).all()
  ]);
  return json({latest,recent:recent.results});
}

export async function recordBackupStatus(request,env) {
  const url=new URL(request.url);
  const loopback=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  const token=env.ACS_BACKUP_REPORT_TOKEN;
  if((url.protocol!=='https:'&&!loopback)||!token||token.length<32||
      !same(request.headers.get('authorization')||'','Bearer '+token)){
    throw new RequestError('Backup reporting is unavailable.',403);
  }
  const {id,finishedAt,outcome,bytes,checksum,objects}=await payload(request,1024);
  const now=Date.now();
  const success=outcome==='success';
  if(typeof id!=='string'||!groupId.test(id)||!Number.isSafeInteger(finishedAt)||finishedAt<now-day||finishedAt>now+60000||
      (!success&&outcome!=='failure')||
      (success&&(!Number.isSafeInteger(bytes)||bytes<1||typeof checksum!=='string'||!/^[0-9a-f]{64}$/.test(checksum)||
        !Number.isSafeInteger(objects)||objects<0||objects>10000))){
    throw new RequestError('Invalid backup report.');
  }
  await env.DB.batch([
    env.DB.prepare('INSERT INTO backup_runs VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING')
      .bind(id,finishedAt,outcome,success?bytes:null,success?checksum:null,success?objects:null),
    env.DB.prepare('DELETE FROM backup_runs WHERE finished_at<?').bind(now-90*day)
  ]);
  return json({ok:true});
}
