import {RequestError} from './common.js';
import {json} from './http.js';
import {canManage,managementPermissions} from './roles.js';

// Every card and activity stream is gated independently, including delegated
// managers. Do not fetch private inbox/feedback/audit fields for other roles.
export async function adminOverview(request,db,identity){
  if(request.method!=='GET')throw new RequestError('Method not allowed.',405);
  if(!identity.email)throw new RequestError('Sign in to manage ACS content.',401);
  if(!identity.admin&&!Object.values(managementPermissions(identity)).some(Boolean))throw new RequestError('Management access required.',403);
  const now=Date.now(),counts={},recent=[];
  const jobs=[];
  const count=(key,sql,args=[])=>jobs.push(db.prepare(sql).bind(...args).first().then(row=>{counts[key]=Number(row?.n??0);}));
  const activity=(type,sql,args=[])=>jobs.push(db.prepare(sql).bind(...args).all().then(({results})=>{
    recent.push(...results.map(row=>({type,...row})));
  }));
  if(canManage(identity,'community')){
    count('membership','SELECT COUNT(*) AS n FROM community_access_requests');
    if(identity.communityApproved||identity.admin)count('reports','SELECT COUNT(DISTINCT reel_id) AS n FROM glimmer_reports');
  }
  if(identity.admin){
    count('messages','SELECT COUNT(*) AS n FROM admin_messages m WHERE from_admin=0 AND id=(SELECT MAX(id) FROM admin_messages WHERE user_id=m.user_id)');
    count('unreadMessageAlerts',"SELECT COUNT(*) AS n FROM notification_inbox WHERE user_id=? AND read_at IS NULL AND path LIKE '#admin/messages/%'",[identity.userId]);
    count('feedback','SELECT COUNT(*) AS n FROM hub_feedback WHERE resolved_at IS NULL');
    activity('management',`SELECT a.action AS title,COALESCE(p.name,'Account') AS detail,a.created AS at,a.target_id AS id
      FROM management_audit a LEFT JOIN profiles p ON p.user_id=a.target_id ORDER BY a.id DESC LIMIT 8`);
  }
  if(canManage(identity,'events')){
    count('events','SELECT COUNT(*) AS n FROM hub_events WHERE published=1 AND archived_at IS NULL AND COALESCE(ends,starts)>=?',[now]);
    count('eventDrafts','SELECT COUNT(*) AS n FROM hub_events WHERE published=0 AND archived_at IS NULL');
  }
  if(canManage(identity,'media')){
    count('scheduledMedia','SELECT COUNT(*) AS n FROM media_items WHERE release_at>?',[now]);
    count('channelSync','SELECT COUNT(*) AS n FROM youtube_channel_imports WHERE attempted_at>checked_at');
    activity('media','SELECT title,id,updated AS at FROM media_items ORDER BY updated DESC,id LIMIT 8');
  }
  if(canManage(identity,'announcements')){
    count('scheduledAnnouncements','SELECT COUNT(*) AS n FROM announcements WHERE release_at>?',[now]);
    activity('announcement','SELECT title,id,created AS at FROM announcements ORDER BY created DESC,id LIMIT 8');
  }
  await Promise.all(jobs);
  recent.sort((a,b)=>b.at-a.at||String(a.id).localeCompare(String(b.id)));
  return json({counts,recent:recent.slice(0,12),asOf:now});
}
