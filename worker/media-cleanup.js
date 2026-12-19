import { groupId } from './http.js';

const day=86400000;
const batchSize=25;
const pendingBatchSize=10;
const unattachedObject=`
  AND NOT EXISTS (SELECT 1 FROM direct_messages WHERE attachment_key=candidate.id)
  AND NOT EXISTS (SELECT 1 FROM messages WHERE attachment_key=candidate.id)
  AND NOT EXISTS (SELECT 1 FROM group_message_uploads WHERE attachment_key=candidate.id)
  AND NOT EXISTS (SELECT 1 FROM media_documents WHERE 'media-document-'||id=candidate.id)
  AND NOT EXISTS (SELECT 1 FROM recording_uploads WHERE key=candidate.id)
  AND NOT EXISTS (SELECT 1 FROM direct_message_uploads WHERE attachment_key=candidate.id)
  AND NOT EXISTS (SELECT 1 FROM media_items WHERE video<>''
    AND video='/api/media/content/'||candidate.id)
  AND NOT EXISTS (SELECT 1 FROM media_items WHERE companion_video='/api/media/content/'||candidate.id)
  AND NOT EXISTS (SELECT 1 FROM media_items WHERE audio<>''
    AND audio='/api/media/content/'||candidate.id)
  AND NOT EXISTS (SELECT 1 FROM media_items WHERE
    (video LIKE 'https://%' AND instr(video,candidate.id)>0)
    OR (audio LIKE 'https://%' AND instr(audio,candidate.id)>0)
    OR (artwork NOT LIKE 'data:%' AND instr(artwork,candidate.id)>0))
  AND NOT EXISTS (SELECT 1 FROM media_collection_artwork WHERE
    image_id=candidate.id OR instr(artwork,candidate.id)>0)`;
const pendingObjectSafe=`NOT EXISTS (SELECT 1 FROM asset_library WHERE object_key=candidate.id)
AND NOT EXISTS (SELECT 1 FROM shared_album_items WHERE object_key=candidate.id OR thumb_key=candidate.id OR display_key=candidate.id) AND NOT EXISTS (
  SELECT 1 FROM community_reels WHERE id=candidate.id
)
AND NOT EXISTS (
  SELECT 1 FROM profile_photo_originals WHERE object_key=candidate.id
)
AND NOT EXISTS (
  SELECT 1 FROM home_photos WHERE object_key=candidate.id
)${unattachedObject}`;

export async function pruneChatUploads(db,now) {
  for(const table of ['direct_message_uploads','group_message_uploads']){
    await db.prepare(`DELETE FROM ${table} WHERE attachment_key IN (
      SELECT attachment_key FROM ${table} WHERE purge_after<=?
      ORDER BY purge_after,attachment_key LIMIT ${batchSize}
    )`).bind(now).run();
  }
}

export async function drainMediaDeletions(env) {
  if(!env.MEDIA_BUCKET)return;
  try {
    const {results}=await env.DB.prepare(`SELECT id FROM pending_media_deletions AS candidate
      WHERE ${pendingObjectSafe} ORDER BY id LIMIT ${pendingBatchSize}`).all();
    const removed=[];
    for(const {id} of results) {
      try {
        const available=await env.DB.prepare(`SELECT 1 FROM pending_media_deletions AS candidate
          WHERE id=? AND ${pendingObjectSafe}`).bind(id).first();
        if(!available)continue;
        await env.MEDIA_BUCKET.delete(id);
        removed.push(id);
      }catch{console.error('Pending media deletion failed');}
    }
    if(removed.length){
      await env.DB.prepare('DELETE FROM pending_media_deletions WHERE id IN ('+removed.map(()=>'?').join(',')+')').bind(...removed).run();
    }
  }catch{console.error('Media cleanup unavailable');}
}

export async function pruneExpiredGlimmerMedia(env,now=Date.now()) {
  const dryRun=env.GLIMMER_CLEANUP_MODE!=='delete';
  const days=Number(env.GLIMMER_CLEANUP_GRACE_DAYS);
  const graceDays=Number.isInteger(days)&&days>=1&&days<=365?days:7;
  const stats={dryRun,graceDays,eligible:0,deleted:0,skipped:0,failed:0};
  if(!env.MEDIA_BUCKET)return stats;
  const cutoff=now-(graceDays+1)*day;
  // Each upload has a unique, app-generated key. Skip older records with an
  // unknown key or a key still referenced by any other R2 consumer.
  const eligible=`media_pruned_at IS NULL AND created<=? AND length(id)=36
    AND substr(id,15,1)='4' AND substr(id,20,1) GLOB '[89ab]'
    AND substr(id,9,1)='-' AND substr(id,14,1)='-'
    AND substr(id,19,1)='-' AND substr(id,24,1)='-'
    AND id NOT GLOB '*[^0-9a-f-]*' AND length(replace(id,'-',''))=32${unattachedObject}`;
  const {results}=await env.DB.prepare(`SELECT id FROM community_reels AS candidate
    WHERE ${eligible} ORDER BY created,id LIMIT ?`).bind(cutoff,batchSize).all();
  stats.eligible=results.length;
  if(dryRun)return stats;
  for(const {id} of results) {
    if(!groupId.test(id)){stats.skipped++;continue;}
    try {
      const safe=await env.DB.prepare(`SELECT 1 FROM community_reels AS candidate
        WHERE id=? AND ${eligible}`).bind(id,cutoff).first();
      if(!safe){stats.skipped++;continue;}
      await env.MEDIA_BUCKET.delete(id);
      await env.DB.prepare('UPDATE community_reels SET media_pruned_at=? WHERE id=?').bind(now,id).run();
      stats.deleted++;
    }catch{stats.failed++;}
  }
  return stats;
}
