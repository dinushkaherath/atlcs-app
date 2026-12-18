import {publishedRecording} from './media-visibility.js';
import {communityUsersSQL} from './community-membership.js';
import {inQuietHours} from '../public/quiet-hours.js';
import {announcementPlainText} from '../public/announcement-links.js';
import {quietHoursColumns} from './quiet-hours.js';
import {pushChoice} from './notification-delivery.js';
import {pushDefaults} from './push-preferences.js';
export {inQuietHours};
// Retries carry only a generic notification, not the original private content.
export class PushProviderError extends Error {
  constructor(status,retryAfter,now=Date.now()) {
    super('Push provider returned HTTP '+status);
    this.status=status;
    const delay=retryAfter==null?NaN:/^\d+$/.test(retryAfter)?Number(retryAfter)*1000:Date.parse(retryAfter)-now;
    this.delay=Number.isFinite(delay)?Math.max(0,delay):0;
  }
}
export function retryable(error) {return error instanceof PushProviderError&&(error.status===429||error.status>=500&&error.status<=599);}
export async function enqueuePushRetry(env,recipient,category,scopeId,error,now=Date.now(),inboxId=null,deliveryCategory=null) {
  if(!retryable(error))return false;
  const due=now+Math.max(300000,error.delay),expires=now+3600000;
  if(due>=expires)return false;
  const message=category==='messages'&&scopeId;
  const direct=message&&scopeId.startsWith('direct:');
  const unmuted=message?` AND NOT EXISTS(SELECT 1 FROM ${direct?'direct_notification_preferences':'group_notification_preferences'} muted
    WHERE muted.${direct?'conversation_id':'group_id'}=? AND muted.user_id=push_subscriptions.user_id AND muted.muted=1)`:'';
  // Recheck the subscription before enqueuing; it may have been removed or reassigned.
  await env.DB.prepare(`INSERT INTO push_retries(id,endpoint,user_id,subscription_created,category,scope_id,due,expires,inbox_id,delivery_category)
    SELECT ?,endpoint,user_id,created,?,?,?,?,?,? FROM push_subscriptions WHERE endpoint=? AND user_id=? AND created=?${unmuted}`)
    .bind(crypto.randomUUID(),category,scopeId??null,due,expires,inboxId,deliveryCategory,recipient.endpoint,recipient.user_id,recipient.created,...(message?[direct?scopeId.slice(7):scopeId]:[])).run();
  return true;
}
export async function drainPushRetries(env,send,now=Date.now()) {
  const db=env.DB;
  await db.prepare('DELETE FROM push_retries WHERE expires<=?').bind(now).run();
  if(!send)return 0;
  // One bounded batch; lease claims prevent overlapping cron invocations from sending the same row.
  const {results}=await db.prepare('SELECT id FROM push_retries WHERE due<=? AND lease_until<=? AND expires>? ORDER BY due,id LIMIT 20').bind(now,now,now).all();
  let processed=0;
  for(const {id} of results) {
    const job=await db.prepare('UPDATE push_retries SET lease_until=?,attempts=attempts+1 WHERE id=? AND due<=? AND lease_until<=? AND expires>? AND attempts<2 RETURNING *').bind(now+300000,id,now,now,now).first();
    if(!job)continue;
    const drop=()=>db.prepare('DELETE FROM push_retries WHERE id=? AND attempts=?').bind(id,job.attempts).run();
    processed++;
    const recipient=await db.prepare(`SELECT s.*,${quietHoursColumns},f.messages,f.announcements,f.media,f.reels,f.events,
      (SELECT json_group_object(category,push) FROM notification_delivery WHERE user_id=s.user_id) AS delivery FROM push_subscriptions s
      LEFT JOIN quiet_hours q ON q.user_id=s.user_id LEFT JOIN morning_revival r ON r.user_id=s.user_id
      LEFT JOIN push_preferences f ON f.user_id=s.user_id
      WHERE s.endpoint=? AND s.user_id=? AND s.created=?`).bind(job.endpoint,job.user_id,job.subscription_created).first();
    const category=job.delivery_category??(job.category==='messages'?(job.scope_id?.startsWith('direct:')?'direct':'group'):job.category);
    if(!recipient||(Object.hasOwn(pushDefaults,job.category)&&!pushChoice(category,recipient,JSON.parse(recipient.delivery??'{}')))||inQuietHours(recipient,now)){await drop();continue;}
    if(['messages','reels'].includes(job.category)&&!await db.prepare(`SELECT 1 FROM (${communityUsersSQL}) WHERE user_id=?`).bind(job.user_id).first()){await drop();continue;}
    if(job.category==='messages') {
      if(job.inbox_id&&await db.prepare('SELECT 1 FROM notification_inbox WHERE id=? AND user_id=? AND read_at IS NOT NULL').bind(job.inbox_id,job.user_id).first()){await drop();continue;}
      const direct=job.scope_id?.startsWith('direct:');
      const allowed=direct?await db.prepare(`SELECT 1 FROM direct_conversations c JOIN direct_messages m ON m.conversation_id=c.id
        WHERE c.id=? AND (c.first_user=? OR c.second_user=?) AND m.sender_id<>? AND m.read_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM direct_notification_preferences muted WHERE muted.conversation_id=c.id AND muted.user_id=? AND muted.muted=1)
        AND NOT EXISTS (SELECT 1 FROM direct_message_blocks b WHERE (b.blocker=c.first_user AND b.blocked=c.second_user) OR (b.blocker=c.second_user AND b.blocked=c.first_user)) LIMIT 1`)
        .bind(job.scope_id.slice(7),job.user_id,job.user_id,job.user_id,job.user_id).first():await db.prepare(`SELECT 1 FROM members m WHERE group_id=? AND user_id=?
          AND NOT EXISTS(SELECT 1 FROM group_notification_preferences muted WHERE muted.group_id=m.group_id AND muted.user_id=m.user_id AND muted.muted=1)`)
          .bind(job.scope_id,job.user_id).first();
      if(!allowed){await drop();continue;}
    }
    if(job.category==='events'&&!await db.prepare("SELECT 1 FROM hub_event_rsvps r JOIN hub_events e ON e.id=r.event_id WHERE r.event_id=? AND r.user_id=? AND r.response IN ('going','ride') AND e.published=1 AND e.starts>?").bind(job.scope_id,job.user_id,now).first()){await drop();continue;}
    let path='#notifications';
    if (job.category==='messages'&&job.scope_id) path=job.scope_id.startsWith('direct:')?'#direct-message/'+job.scope_id.slice(7):'#messages/'+job.scope_id;
    if(job.category==='messages'&&job.inbox_id){
      const notice=await db.prepare('SELECT path FROM notification_inbox WHERE id=? AND user_id=?').bind(job.inbox_id,job.user_id).first();
      if(notice?.path.startsWith(path+'/'))path=notice.path;
    }
    if (job.category==='events'&&job.scope_id) path='#events/'+job.scope_id;
    if(job.category==='reels'&&category==='mentions'){
      const active=await db.prepare(`SELECT 1 FROM community_reels r JOIN glimmer_tag_sets t ON t.reel_id=r.id
        WHERE r.id=? AND r.archived=0 AND r.created>? AND (r.expires IS NULL OR r.expires>?)
        AND ? IN (SELECT value FROM json_each(t.members)) AND NOT EXISTS(
          SELECT 1 FROM direct_message_blocks b WHERE (b.blocker=r.user_id AND b.blocked=?)
          OR (b.blocked=r.user_id AND b.blocker=?))`)
        .bind(job.scope_id,now-86400000,now,job.user_id,job.user_id,job.user_id).first();
      if(!active){await drop();continue;}
      path='#glimmers/'+job.scope_id;
    }
    if (job.category==='media'&&job.scope_id) {
      const recording=await db.prepare(`SELECT 1 FROM media_items WHERE id=? AND ${publishedRecording()}`).bind(job.scope_id,now).first();
      if(!recording){await drop();continue;}
      path='#play/'+job.scope_id;
    }
    let message={title:'ACS',body:'You have a new update. Open the app to view it.',path,tag:'acs-retry-'+id};
    if(job.category==='announcements'&&job.scope_id) {
      const a=await db.prepare('SELECT title,body FROM announcements WHERE id=? AND (release_at IS NULL OR release_at<=?)').bind(job.scope_id,now).first();
      if(!a){await drop();continue;}
      message={title:a.title,body:announcementPlainText(a.body),path:'#announcements/'+job.scope_id,tag:'acs-announcement-'+job.scope_id};
    }
    if(job.category==='reels'&&category==='mentions')message={...message,title:'Tagged in a Glimmer',
      body:'You were tagged in a Glimmer.',tag:'acs-glimmer-tag-'+job.scope_id};
    if(job.inbox_id)message.inboxId=job.inbox_id;
    try {await send(recipient,message,Math.max(0,Math.floor((job.expires-now)/1000)));await drop();}
    catch(error) {
      const due=now+Math.max(600000,error.delay||0);
      if(retryable(error)&&job.attempts<2&&due<job.expires)await db.prepare('UPDATE push_retries SET due=?,lease_until=0 WHERE id=? AND attempts=?').bind(due,id,job.attempts).run();
      else await drop();
    }
  }
  // A crash during the final attempt leaves a leased row; remove it once the lease expires.
  await db.prepare('DELETE FROM push_retries WHERE attempts>=2 AND lease_until<=?').bind(now).run();
  return processed;
}
