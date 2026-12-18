import {RequestError} from './common.js';
import {groupId} from './http.js';

// Only aggregate counts and the requesting member's own count and latest prayer time leave the Worker.
export const prayerCounts=(id,viewer)=>`(SELECT json_object('total',COALESCE(SUM(count),0),'mine',COALESCE(SUM(CASE WHEN own THEN count ELSE 0 END),0),
    'lastPrayed',MAX(CASE WHEN own THEN (SELECT prayed_at FROM group_prayer_times t
      WHERE t.prayer_id=r.prayer_id AND t.user_id=r.user_id ORDER BY t.id DESC LIMIT 1) END))
  FROM (SELECT *,user_id=${viewer} AS own FROM group_prayer_responses WHERE prayer_id=${id}) r)`;

export async function respondToPrayer(db,group,user,data){
  if(!groupId.test(data.id??'')||!['prayed','undo-prayed'].includes(data.kind))throw new RequestError('Invalid prayer response.');
  const prayer=await db.prepare('SELECT id FROM group_prayers WHERE id=? AND group_id=?').bind(data.id,group).first();
  if(!prayer)throw new RequestError('Prayer request not found.',404);
  const now=Date.now();
  const guard=`EXISTS(SELECT 1 FROM group_prayers WHERE id=? AND group_id=?)
    AND EXISTS(SELECT 1 FROM members WHERE group_id=? AND user_id=?)`;
  const params=[prayer.id,group,group,user];
  if(data.kind==='undo-prayed'){
    await db.prepare(`UPDATE group_prayer_responses SET count=count-1 WHERE prayer_id=? AND user_id=? AND count>0 AND ${guard}`)
      .bind(prayer.id,user,...params).run();
  }else{
    const result=await db.prepare(`INSERT INTO group_prayer_responses(prayer_id,user_id,count,last_prayed)
      SELECT ?,?,1,? WHERE ${guard}
      ON CONFLICT(prayer_id,user_id) DO UPDATE SET count=count+1,last_prayed=excluded.last_prayed
      WHERE last_prayed<=?`).bind(prayer.id,user,now,...params,now-2000).run();
    if(!result.meta.changes)throw new RequestError('A prayer was just recorded. Wait a moment before adding another.',429);
  }
  const result=await db.prepare(`SELECT ${prayerCounts('?', '?')} AS counts`).bind(user,prayer.id).first();
  return JSON.parse(result.counts);
}

// Only the original requester may change the answer status, while still a group member.
export async function setPrayerAnswered(db,group,user,data){
  if(!groupId.test(data.id??'')||typeof data.answered!=='boolean')throw new RequestError('Invalid prayer status.');
  const prayer=await db.prepare('SELECT user_id FROM group_prayers WHERE id=? AND group_id=?').bind(data.id,group).first();
  if(!prayer)throw new RequestError('Prayer request not found.',404);
  if(prayer.user_id!==user)throw new RequestError('Only the person who shared this request can mark it answered.',403);
  const result=await db.prepare(`UPDATE group_prayers SET answered_at=CASE WHEN ? THEN COALESCE(answered_at,?) ELSE NULL END
    WHERE id=? AND group_id=? AND user_id=? AND EXISTS(SELECT 1 FROM members WHERE group_id=? AND user_id=?)`)
    .bind(data.answered?1:0,Date.now(),data.id,group,user,group,user).run();
  if(!result.meta.changes)throw new RequestError('Prayer request unavailable.',409);
}
