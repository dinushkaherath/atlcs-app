import {json} from './http.js';
import {RequestError} from './common.js';

const minute=60_000,keep=100;
// Autosave commits several times a second. Group one person's edits to a file
// into a single entry per quarter hour.
const sessionLength=15*minute;

// Each statement runs directly after the write it describes, in the same batch.
export const logCreated=(db,user,id,name,action,now)=>db.prepare(`INSERT INTO library_activity(item_id,actor_id,action,item_name,created_at,updated_at)
  SELECT ?,?,?,?,?,? WHERE changes()>0`).bind(id,user,action,name,now,now);
export const logEdited=(db,user,id,now)=>db.prepare(`INSERT INTO library_activity(item_id,actor_id,action,item_name,created_at,updated_at,session)
  SELECT id,?,'edit',name,?,?,? FROM staff_library WHERE id=? AND changes()>0
  ON CONFLICT(item_id,actor_id,session) DO UPDATE SET updated_at=excluded.updated_at,item_name=excluded.item_name`)
  .bind(user,now,now,Math.floor(now/sessionLength),id);
export const logReverted=(db,user,id,editedAt,now)=>db.prepare(`INSERT INTO library_activity(item_id,actor_id,action,item_name,detail,created_at,updated_at)
  SELECT id,?,'revert',name,json_object('from',?),?,? FROM staff_library WHERE id=? AND changes()>0`).bind(user,editedAt,now,now,id);

export async function logChanged(db,user,ids,action,now){
  const {results}=await db.prepare(`SELECT l.id,l.name,p.name AS folder FROM json_each(?) chosen JOIN staff_library l ON l.id=chosen.value
    LEFT JOIN staff_library p ON p.id=l.parent`).bind(JSON.stringify(ids)).all();
  return db.prepare(`INSERT INTO library_activity(item_id,actor_id,action,item_name,detail,created_at,updated_at)
    SELECT l.id,?,?,l.name,CASE ? WHEN 'rename' THEN json_object('from',old.value->>'name')
      WHEN 'move' THEN json_object('from',old.value->>'folder','to',(SELECT name FROM staff_library WHERE id=l.parent)) END,?,?
    FROM json_each(?) old JOIN staff_library l ON l.id=old.value->>'id' WHERE changes()>0`)
    .bind(user,action,action,now,now,JSON.stringify(results));
}

// Keep the outgoing content when someone else wrote it, when the last version
// is getting old, or when a save removes most of a file.
export function needsVersion(file,user,bytes,now){
  if(!file.revision)return false;
  const age=now-(file.versioned_at??0);
  return age>=5*minute||age>=minute&&file.edited_by!==user||file.bytes>500&&bytes*2<file.bytes;
}
// The version takes over the stored object, so the caller must not delete it.
export const keepVersion=(db,file,now)=>db.prepare(`INSERT INTO library_versions(file_id,revision,content,object_key,bytes,packed_bytes,actor_id,edited_at,created_at)
  SELECT id,revision,CASE WHEN object_key IS NULL AND kind IS NOT NULL THEN content END,CASE WHEN kind IS NULL THEN ? ELSE object_key END,bytes,
    CASE WHEN kind IS NULL THEN bytes ELSE packed_bytes END,
    CASE WHEN edited_at IS NULL THEN creator ELSE edited_by END,coalesce(edited_at,modified_at,created_at),?
  FROM staff_library WHERE id=? AND revision=? AND trashed_at IS NULL`).bind(file.object_key,now,file.id,file.revision);
export async function pruneVersions(env,id){
  // Nothing on hold loses an earlier version.
  if(await env.DB.prepare(`WITH RECURSIVE up(id,parent,held) AS (SELECT id,parent,held_at FROM staff_library WHERE id=?
    UNION SELECT p.id,p.parent,p.held_at FROM staff_library p JOIN up ON p.id=up.parent) SELECT 1 FROM up WHERE held IS NOT NULL LIMIT 1`).bind(id).first())return;
  const {results}=await env.DB.prepare(`DELETE FROM library_versions WHERE file_id=? AND id<=
    (SELECT id FROM library_versions WHERE file_id=? ORDER BY id DESC LIMIT 1 OFFSET ${keep}) RETURNING object_key`).bind(id,id).all();
  // Other files can share an uploaded original, so it always stays.
  for(const row of results)if(row.object_key&&!row.object_key.startsWith('staff-library-'))await env.MEDIA_BUCKET.delete(row.object_key);
}
export async function versionRow(db,fileId,version){
  const row=Number.isSafeInteger(version)?await db.prepare('SELECT * FROM library_versions WHERE id=? AND file_id=?').bind(version,fileId).first():null;
  if(!row)throw new RequestError('That version is no longer available.',404);
  return row;
}

export async function libraryActivity(db,params,visible=null,hidden=null,only=null){
  const item=params.get('item'),before=Number(params.get('before'))||Number.MAX_SAFE_INTEGER;
  const {results}=await db.prepare(`SELECT a.id,a.item_id,a.action,a.item_name,a.detail,a.created_at,a.updated_at,a.actor_id,p.name AS actor
    FROM library_activity a LEFT JOIN profiles p ON p.user_id=a.actor_id
    WHERE (? IS NULL OR a.item_id=?) AND a.id<? AND (? IS NULL OR a.item_id IN (SELECT value FROM json_each(?)))
      AND (? IS NULL OR a.action NOT IN (SELECT value FROM json_each(?))) AND (? IS NULL OR a.action IN (SELECT value FROM json_each(?))) ORDER BY a.id DESC LIMIT 51`)
    .bind(item,item,before,visible&&1,visible&&JSON.stringify(visible),hidden&&1,hidden&&JSON.stringify(hidden),only&&1,only&&JSON.stringify(only)).all();
  const versions=item&&!params.has('before')?(await db.prepare(`SELECT v.id,v.edited_at,v.bytes,v.actor_id,p.name AS actor,
    CASE WHEN l.format='link' THEN v.content->>'url' END AS link
    FROM library_versions v JOIN staff_library l ON l.id=v.file_id LEFT JOIN profiles p ON p.user_id=v.actor_id WHERE v.file_id=? ORDER BY v.id DESC`).bind(item).all()).results:[];
  return json({rows:results.slice(0,50).map(row=>({...row,detail:JSON.parse(row.detail)})),more:results.length>50,versions});
}
