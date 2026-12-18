import {RequestError} from './common.js';
import {isDriveKey,isRefKey,deleteDriveFile} from './library-drive.js';
import {json} from './http.js';
import {atLeast,requireRole} from './library-access.js';

export const colors=['red','orange','yellow','green','teal','blue','purple','pink','gray'];
const thumbKey=id=>'staff-library-thumb-'+id;
const MB=1_000_000;

// Ids of the items given and everything inside them.
const subtree=`WITH RECURSIVE tree(id) AS (SELECT value FROM json_each(?) UNION SELECT c.id FROM staff_library c JOIN tree t ON c.parent=t.id)`;
// True when an item, a folder above it or anything inside it is on hold.
export async function held(db,ids){
  const list=JSON.stringify(ids);
  return Boolean(await db.prepare(`WITH RECURSIVE up(id,parent) AS (SELECT id,parent FROM staff_library WHERE id IN (SELECT value FROM json_each(?))
      UNION SELECT p.id,p.parent FROM staff_library p JOIN up ON p.id=up.parent),
    down(id) AS (SELECT value FROM json_each(?) UNION SELECT c.id FROM staff_library c JOIN down d ON c.parent=d.id)
    SELECT 1 FROM staff_library WHERE held_at IS NOT NULL AND (id IN (SELECT id FROM up) OR id IN (SELECT id FROM down)) LIMIT 1`).bind(list,list).first());
}
export const policy=db=>db.prepare('SELECT person_bytes,trash_days,audit_views FROM library_policy WHERE id=1').first().then(row=>row??{person_bytes:null,trash_days:null,audit_views:1});

// What a person has added counts against their limit: uploads and Library files, in trash too, without earlier versions.
// Files kept in Google Drive (`gdrive:` uploads and `gdrive-ref:` imports) do not use ACS storage, so they never count.
export async function checkQuota(db,user,bytes){
  const [rules,own]=await Promise.all([policy(db),db.prepare('SELECT bytes FROM library_quotas WHERE user_id=?').bind(user).first()]);
  const limit=own?own.bytes:rules.person_bytes;
  if(!limit)return;
  const used=(await db.prepare(`SELECT coalesce(sum(coalesce(packed_bytes,bytes)),0) AS bytes FROM staff_library WHERE creator=? AND bytes IS NOT NULL AND coalesce(object_key,'') NOT LIKE 'gdrive%'`).bind(user).first()).bytes
    +(await db.prepare('SELECT coalesce(sum(size),0) AS bytes FROM library_uploads WHERE owner=? AND expires>? AND upload_id NOT LIKE \'gdrive:%\'').bind(user,Date.now()).first()).bytes;
  if(used+bytes>limit)throw new RequestError('This would go over your Library storage limit of '+(limit/1e9).toFixed(limit<1e10?1:0)+' GB. Delete files from trash or ask an administrator for more space.',409);
}

// Permanently deletes items in trash with everything inside them, and their stored files.
export async function purge(env,ids){
  const db=env.DB,list=JSON.stringify(ids);
  const {results:keys}=await db.prepare(`${subtree}
    SELECT l.id,l.object_key,l.thumbnail FROM staff_library l WHERE l.id IN (SELECT id FROM tree)`).bind(list).all();
  const {results:versions}=await db.prepare(`${subtree} SELECT object_key FROM library_versions WHERE file_id IN (SELECT id FROM tree) AND object_key IS NOT NULL`).bind(list).all();
  const removed=new Set(keys.map(row=>row.id));
  if(!removed.size)return 0;
  // All or nothing: nothing is deleted when anything in the tree is out of trash or on hold.
  // D1 counts rows removed by ON DELETE CASCADE in meta.changes, so check what is left instead of that count.
  await db.prepare(`${subtree} DELETE FROM staff_library WHERE id IN (SELECT id FROM tree)
    AND NOT EXISTS(SELECT 1 FROM staff_library WHERE id IN (SELECT id FROM tree) AND (trashed_at IS NULL OR held_at IS NOT NULL))`).bind(list).run();
  if(await db.prepare('SELECT 1 FROM staff_library WHERE id IN (SELECT value FROM json_each(?)) LIMIT 1').bind(JSON.stringify([...removed])).first())
    throw new RequestError('Something here was restored or is on hold. Refresh the Library.',409);
  // A stored file can belong to several items (identical uploads); keep it while any remains.
  for(const key of new Set([...keys.map(row=>row.object_key),...versions.map(row=>row.object_key)].filter(Boolean))){
    const still=await db.prepare('SELECT 1 FROM staff_library WHERE object_key=? UNION ALL SELECT 1 FROM library_versions WHERE object_key=? LIMIT 1').bind(key,key).first();
    // Files that stay in someone's Drive are not ACS's to delete.
    if(!still&&!isRefKey(key))await (isDriveKey(key)?deleteDriveFile(env,key):env.MEDIA_BUCKET.delete(key).catch(()=>{}));
  }
  for(const row of keys)if(row.thumbnail)await env.MEDIA_BUCKET.delete(thumbKey(row.id)).catch(()=>{});
  return removed.size;
}
// Trash older than the administrators' setting is deleted for good, except what is on hold.
export async function purgeTrash(env,now){
  const {trash_days}=await policy(env.DB);
  if(!trash_days)return 0;
  const {results}=await env.DB.prepare(`SELECT l.id FROM staff_library l WHERE l.trashed_at<? AND l.held_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM staff_library p WHERE p.id=l.parent AND p.trashed_at IS NOT NULL) LIMIT 25`).bind(now-trash_days*86400000).all();
  let count=0;
  for(const row of results){
    if(await held(env.DB,[row.id]))continue;
    try{count+=await purge(env,[row.id]);}catch{}
  }
  return count;
}

// Opening or downloading a file is recorded once an hour per person, when administrators want it.
export async function recordView(env,identity,file,action){
  if(!identity.email||!(await policy(env.DB)).audit_views)return;
  const now=Date.now();
  await env.DB.prepare(`INSERT INTO library_activity(item_id,actor_id,action,item_name,created_at,updated_at)
    SELECT ?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM library_activity WHERE item_id=? AND actor_id=? AND action=? AND created_at>?)`)
    .bind(file.id,identity.userId,action,file.name,now,now,file.id,identity.userId,action,now-3600000).run();
}

export async function thumbnail(request,env,identity,id,access){
  const db=env.DB;
  if(request.method==='GET'){
    requireRole(access,'viewer');
    const object=await env.MEDIA_BUCKET.get(thumbKey(id));
    if(!object)throw new RequestError('No preview.',404);
    return new Response(object.body,{headers:{'Content-Type':'image/jpeg','Cache-Control':'private, max-age=86400','X-Content-Type-Options':'nosniff'}});
  }
  requireRole(access,'editor');
  if(request.method!=='PUT'||request.headers.get('content-type')!=='image/jpeg')throw new RequestError('Send a JPEG preview.',415);
  const bytes=await request.arrayBuffer();
  if(bytes.byteLength<4||bytes.byteLength>300000)throw new RequestError('Previews must be at most 300 KB.',413);
  const header=new Uint8Array(bytes,0,3);
  if(header[0]!==0xff||header[1]!==0xd8||header[2]!==0xff)throw new RequestError('Send a JPEG preview.',415);
  if(!await db.prepare('SELECT 1 FROM staff_library WHERE id=? AND kind IS NULL AND bytes IS NOT NULL').bind(id).first())throw new RequestError('Library item unavailable.',404);
  await env.MEDIA_BUCKET.put(thumbKey(id),bytes);
  await db.prepare('UPDATE staff_library SET thumbnail=1 WHERE id=?').bind(id).run();
  return json({ok:true});
}

// Stars, colors, labels, holds, permanent deletion and the administrators' rules.
export async function organize(env,identity,body,roles,ids){
  const db=env.DB,user=identity.userId,now=Date.now(),{action}=body;
  const need=role=>{for(const id of ids)requireRole(roles.get(id),role,role==='owner'?'Only owners can do that.':undefined);};
  if(action==='star'||action==='unstar'){
    need('viewer');
    await db.batch(ids.map(id=>action==='star'?db.prepare('INSERT OR IGNORE INTO library_stars(user_id,item_id,created_at) VALUES(?,?,?)').bind(user,id,now):
      db.prepare('DELETE FROM library_stars WHERE user_id=? AND item_id=?').bind(user,id)));
    return json({ok:true});
  }
  if(action==='color'){
    need('editor');
    if(body.color!==null&&!colors.includes(body.color))throw new RequestError('Choose a color from the list.');
    await db.prepare('UPDATE staff_library SET color=? WHERE id IN (SELECT value FROM json_each(?))').bind(body.color,JSON.stringify(ids)).run();
    return json({ok:true});
  }
  if(action==='labels'){
    need('editor');
    const labels=Array.isArray(body.labels)?[...new Set(body.labels.map(label=>typeof label==='string'?label.trim().replace(/\s+/g,' '):''))].filter(Boolean):null;
    if(!labels||labels.length>8||labels.some(label=>label.length>30||/[\x00-\x1f,]/.test(label)))throw new RequestError('Use up to 8 labels of 30 characters or fewer, without commas.');
    await db.prepare('UPDATE staff_library SET labels=? WHERE id IN (SELECT value FROM json_each(?))').bind(labels.length?JSON.stringify(labels):null,JSON.stringify(ids)).run();
    return json({ok:true});
  }
  if(action==='hold'||action==='release'){
    if(!identity.admin)throw new RequestError('Only administrators can place or release holds.',403);
    const note=action==='hold'&&typeof body.note==='string'?body.note.trim().slice(0,300)||null:null;
    await db.batch([
      db.prepare(`UPDATE staff_library SET held_at=?,held_by=?,hold_note=? WHERE id IN (SELECT value FROM json_each(?))`).bind(action==='hold'?now:null,action==='hold'?user:null,note,JSON.stringify(ids)),
      ...ids.map(id=>db.prepare(`INSERT INTO library_activity(item_id,actor_id,action,item_name,detail,created_at,updated_at) SELECT id,?,?,name,?,?,? FROM staff_library WHERE id=?`)
        .bind(user,action,note?JSON.stringify({note}):null,now,now,id))]);
    return json({ok:true});
  }
  // Anyone who can move an item to trash can delete it forever; items on hold stay.
  if(action==='delete'){
    need('editor');
    if(await held(db,ids))throw new RequestError('Something here is on hold, so it cannot be deleted.',403);
    return json({deleted:await purge(env,ids)});
  }
  throw new RequestError('Choose a valid Library action.');
}
export const organizeActions=new Set(['star','unstar','color','labels','hold','release','delete']);

// The administrators' Library rules, with each person's use.
export async function policyInfo(db,identity){
  if(!identity.admin)throw new RequestError('Only administrators can change Library rules.',403);
  const [rules,{results:people}]=await Promise.all([policy(db),db.prepare(`SELECT l.creator AS user_id,coalesce(p.name,'Former member') AS name,
      sum(coalesce(l.packed_bytes,l.bytes)) AS used,q.bytes AS limit_bytes,q.user_id IS NOT NULL AS custom
    FROM staff_library l LEFT JOIN profiles p ON p.user_id=l.creator LEFT JOIN library_quotas q ON q.user_id=l.creator
    WHERE l.bytes IS NOT NULL AND l.creator IS NOT NULL GROUP BY l.creator ORDER BY used DESC LIMIT 200`).all()]);
  const holds=(await db.prepare(`SELECT l.id,l.name,l.held_at,l.hold_note,p.name AS held_by FROM staff_library l LEFT JOIN profiles p ON p.user_id=l.held_by WHERE l.held_at IS NOT NULL ORDER BY l.held_at DESC`).all()).results;
  return json({...rules,people,holds});
}
export async function savePolicy(db,identity,body){
  if(!identity.admin)throw new RequestError('Only administrators can change Library rules.',403);
  const bytes=value=>value===null?null:Number.isFinite(value)&&value>0&&value<=1e14?Math.round(value):(()=>{throw new RequestError('Enter a storage limit above zero.');})();
  const days=body.trash_days===null?null:Number.isInteger(body.trash_days)&&body.trash_days>=7&&body.trash_days<=3650?body.trash_days:(()=>{throw new RequestError('Keep trash for 7 to 3,650 days, or turn automatic deletion off.');})();
  const statements=[db.prepare('UPDATE library_policy SET person_bytes=?,trash_days=?,audit_views=?,updated_at=?,updated_by=? WHERE id=1')
    .bind(bytes(body.person_bytes),days,body.audit_views?1:0,Date.now(),identity.userId)];
  for(const person of Array.isArray(body.people)?body.people.slice(0,200):[]){
    if(typeof person?.user_id!=='string')continue;
    statements.push(person.custom?db.prepare('INSERT INTO library_quotas(user_id,bytes) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET bytes=excluded.bytes').bind(person.user_id,bytes(person.limit_bytes)):
      db.prepare('DELETE FROM library_quotas WHERE user_id=?').bind(person.user_id));
  }
  await db.batch(statements);
  return policyInfo(db,identity);
}
export const auditActions=['view','download'];
export const canAudit=(identity,access)=>Boolean(identity.admin||access&&atLeast(access.role,'owner'));
