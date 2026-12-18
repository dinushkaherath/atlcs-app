import { RequestError } from './common.js';
import { groupId,json,payload } from './http.js';

function validPlayback(value){
  if(value===null)return true;
  if(typeof value!=='object'||Array.isArray(value))return false;
  const records=Object.entries(value);
  return records.length<=35&&records.every(([id,record])=>groupId.test(id)&&record?.public===true&&
    Number.isFinite(record.position)&&record.position>=0&&Number.isFinite(record.duration)&&record.duration>=0&&
    typeof record.complete==='boolean'&&Number.isSafeInteger(record.updated)&&record.updated>0&&
    ['audio','video'].includes(record.mode));
}

export async function preferenceRoute(request,env,ctx,identity,handle,id,action) {
  const user=identity.userId;
  const db=env.DB;
  const method=request.method;
  if(handle==='personal-preferences'&&!action){
    if(!identity.email)throw new RequestError('Sign in first.',401);
    const expected=request.headers.get('X-ACS-Account');
    if(expected!==null&&expected!==user)throw new RequestError('Account changed. Reload before synchronizing.',409);
    const keys=['theme','bible','bible-size','read-chapters','verse-tools','song-favorites','song-chords','media-favorites','media-bookmarks','playback','playback-rate'];
    if(method==='GET'&&!id){const {results}=await db.prepare('SELECT key,value,revision FROM personal_preferences WHERE user_id=?').bind(user).all();return json({preferences:Object.fromEntries(results.map(r=>[r.key,JSON.parse(r.value)])),revisions:Object.fromEntries(results.map(r=>[r.key,r.revision]))});}
    if(method==='POST'&&keys.includes(id)){
      const d=await payload(request);if(!Object.hasOwn(d,'value')||!Number.isSafeInteger(d.revision)||d.revision<0)throw new RequestError('A preference value and revision are required. Refresh the app and try again.');
      if(id==='playback'&&!validPlayback(d.value))throw new RequestError('Invalid recording progress.');
      if(id==='playback-rate'&&d.value!==null&&(!Number.isFinite(d.value)||d.value<0.25||d.value>4))throw new RequestError('Invalid playback speed.');
      const v=JSON.stringify(d.value);
      const q=d.revision===0?db.prepare('INSERT INTO personal_preferences (user_id,key,value,revision) VALUES (?,?,?,1) ON CONFLICT(user_id,key) DO NOTHING').bind(user,id,v):db.prepare('UPDATE personal_preferences SET value=?,revision=revision+1 WHERE user_id=? AND key=? AND revision=?').bind(v,user,id,d.revision);
      if(!(await q.run()).meta.changes)throw new RequestError('Settings changed on another device. Review the latest account settings before saving.',409);
      return json({ok:true,revision:d.revision+1});
    }
    throw new RequestError('Preference endpoint not found.',404);
  }
  throw new RequestError('This endpoint could not be found.',404);
}
