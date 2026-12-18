import {emailNotice} from './notification-email.js';
import {communityUsersSQL} from './community-membership.js';
import { encryptPush,validatePushKeys } from './push.js';
import { encoder,encode64,RequestError } from './common.js';
import {PushProviderError,enqueuePushRetry,drainPushRetries,inQuietHours} from './push-retries.js';
import {quietHoursColumns} from './quiet-hours.js';
import {deliveryCategory,inboxChoice,pushChoice} from './notification-delivery.js';
import {pushCategories,adminPushCategories} from './push-preferences.js';

// Use the same message cursor as chat read receipts, never the notification timestamp.
export function chatInboxRead(db,user,path,through,guard='1',params=[]){
  const prefix=path+'/';
  return db.prepare(`UPDATE notification_inbox SET read_at=? WHERE user_id=? AND read_at IS NULL
    AND path GLOB ? AND substr(path,?) NOT GLOB '*[^0-9]*'
    AND CAST(substr(path,?) AS INTEGER)<=? AND (${guard})`)
    .bind(Date.now(),user,prefix+'[1-9]*',prefix.length+1,prefix.length+1,through,...params);
}

export function validEndpoint(value) {
  try {
    const url=new URL(value);
    const host=url.hostname;
    const trusted=host==='fcm.googleapis.com'||host.endsWith('.push.apple.com')||
      host==='push.apple.com'||host.endsWith('.push.services.mozilla.com')||
      host==='push.services.mozilla.com'||host.endsWith('.notify.windows.com');
    if (trusted&&url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&!url.hash&&value.length<2500) return url.href;
  } catch {}
  throw new RequestError('This browser’s push endpoint is unsupported.');
}
export function pushPreview(text) {
  const codepoints=[...String(text)];
  return codepoints.length>600?codepoints.slice(0,599).join('')+'…':codepoints.join('');
}
function announcementBannerText(body) {
  const text=body.replace(/\s+/g,' ').trim();
  const characters=[...text];
  if(characters.length<=180)return text;
  const excerpt=characters.slice(0,179).join('');
  const boundary=excerpt.lastIndexOf(' ');
  return (boundary>=140?excerpt.slice(0,boundary):excerpt)+'…';
}
export async function deliverPushRequest(env,recipient,headers,body,fetcher=fetch,timeout=8000) {
  const response=await fetcher(validEndpoint(recipient.endpoint),{method:'POST',redirect:'manual',headers,body,signal:AbortSignal.timeout(timeout)});
  try {
    if(response.status===404||response.status===410) {
      await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint=? AND user_id=? AND created=? AND p256dh IS ? AND auth_secret IS ?').bind(recipient.endpoint,recipient.user_id,recipient.created,recipient.p256dh,recipient.auth_secret).run();
      return 'expired';
    }
    if(!response.ok) throw new PushProviderError(response.status,response.headers.get('Retry-After'));
    return 'accepted';
  } finally { await response.body?.cancel().catch(()=>{}); }
}
// Keep stored Glimmer inbox paths readable by earlier Workers during rollback.
const storedNoticePath=path=>path?.replace(/^#glimmers(?=\/|$)/,'#reels');
export async function sendPush(env,category,recipientScope,message) {
  const administrator=adminPushCategories.includes(category);
  const managers=category==='feedback'?'media_admins':"(SELECT DISTINCT user_id FROM application_roles WHERE role IN ('administrator','community_manager'))";
  const accountNotice=['feedback_resolution','community_approval','staff_appointment'].includes(category)&&Boolean(recipientScope.user);
  if(!administrator&&!accountNotice&&!pushCategories.includes(category)&&category!=='reading'&&category!=='revival'&&category!=='youtube_live') return;
  const direct=Boolean(recipientScope.directId);
  const group=category==='messages'&&!direct;
  const channel=deliveryCategory(category,recipientScope);
  const excluded=new Set(recipientScope.exclude??[]);
  const community=category==='messages'||category==='reels';
  const mentioned=new Set(group?recipientScope.mentioned:[]);
  const mentionsAll=group&&recipientScope.mentionAll;
  const replyUser=group?recipientScope.replyUser:null;
  const mentionTitle='Mention in '+message.title;
  const adminInboxPreference=administrator&&category!=='community_requests';
  const audience='SELECT user_id FROM '+(administrator?managers:group?'members':'accounts')+(community?' JOIN ('+communityUsersSQL+') USING(user_id)':'')+
    (adminInboxPreference?' LEFT JOIN push_preferences USING(user_id)':'')+
    ' WHERE '+(group?`group_id=? AND NOT EXISTS(SELECT 1 FROM group_notification_preferences muted
      WHERE muted.group_id=members.group_id AND muted.user_id=members.user_id AND muted.muted=1) AND `:'')+'user_id<>?'+
    (adminInboxPreference?' AND COALESCE('+category+',1)=1':'')+
    (excluded.size?' AND user_id NOT IN (SELECT value FROM json_each(?))':'');
  const groupCursor=group&&!recipientScope.user&&/^#messages\/[a-f0-9-]+\/([1-9]\d*)$/.exec(message.path)?.[1];
  const unreadGroup=groupCursor?' AND NOT EXISTS(SELECT 1 FROM group_reads r WHERE r.group_id=members.group_id AND r.user_id=members.user_id AND r.last_id>=?)':'';
  const writesInbox=!recipientScope.user&&!recipientScope.skipInbox;
  const inboxPrefix=writesInbox?'push:'+crypto.randomUUID()+':':recipientScope.inboxPrefix;
  if (writesInbox) {
    const audienceParams=group?[recipientScope.groupId,recipientScope.sender]:[recipientScope.sender];
    if(excluded.size)audienceParams.push(JSON.stringify([...excluded]));
    if(groupCursor)audienceParams.push(Number(groupCursor));
    if(mentionsAll||mentioned.size||replyUser){
      await env.DB.prepare(`INSERT INTO notification_inbox SELECT ?||user_id,user_id,
        CASE WHEN is_mentioned THEN ? WHEN is_reply THEN 'Reply in '||? ELSE ? END,
        CASE WHEN is_mentioned THEN ? WHEN is_reply THEN 'Someone replied to your message.' ELSE 'New group message' END,?,?,NULL
        FROM (SELECT user_id, (? OR user_id IN (SELECT value FROM json_each(?))) AS is_mentioned,user_id=? AS is_reply FROM (${audience+unreadGroup})) AS eligible WHERE (is_mentioned AND ${inboxChoice('mentions','eligible.user_id')})
        OR (NOT is_mentioned AND is_reply AND ${inboxChoice('replies','eligible.user_id')})
        OR (NOT is_mentioned AND NOT is_reply AND ${inboxChoice('group','eligible.user_id')})`)
        .bind(inboxPrefix,mentionTitle,message.title,message.title,mentionsAll?'Everyone was mentioned':'You were mentioned',storedNoticePath(message.path),Date.now(),
          Number(Boolean(mentionsAll)),JSON.stringify([...mentioned]),replyUser??'',...audienceParams).run();
    }else{
      await env.DB.prepare('INSERT INTO notification_inbox SELECT ?||user_id,user_id,?,?,?,?,NULL FROM ('+audience+unreadGroup+') AS eligible'+(administrator?'':' WHERE '+inboxChoice(channel,'eligible.user_id')))
        .bind(inboxPrefix,message.title,group?'New group message':pushPreview(message.body),storedNoticePath(message.path),Date.now(),...audienceParams).run();
    }
  }
  if (!env.ACS_PUSH_PRIVATE||!env.ACS_PUSH_PUBLIC) return;
  const unmuted=direct?` AND NOT EXISTS(SELECT 1 FROM direct_notification_preferences muted
    WHERE muted.conversation_id=? AND muted.user_id=s.user_id AND muted.muted=1)`:'';
  const membership=group?`JOIN members m ON m.user_id=s.user_id AND m.group_id=?
    AND NOT EXISTS(SELECT 1 FROM group_notification_preferences muted WHERE muted.group_id=m.group_id AND muted.user_id=m.user_id AND muted.muted=1) `:'';
  const settings=administrator?'f.'+category+' AS admin_enabled':`f.messages,f.announcements,f.media,f.reels,f.events,
    (SELECT json_group_object(category,push) FROM notification_delivery WHERE user_id=s.user_id) AS delivery`;
  const inboxCheck=inboxPrefix?'EXISTS(SELECT 1 FROM notification_inbox WHERE id=?||s.user_id AND user_id=s.user_id) AS has_inbox,':'';
  const query='SELECT s.endpoint,s.p256dh,s.auth_secret,s.user_id,s.created,'+inboxCheck+quietHoursColumns+','+settings+' FROM push_subscriptions s '+membership+(administrator?'JOIN '+managers+' a ON a.user_id=s.user_id ':'')+
    (community?'JOIN ('+communityUsersSQL+') c ON c.user_id=s.user_id ':'')+
    'LEFT JOIN quiet_hours q ON q.user_id=s.user_id LEFT JOIN morning_revival r ON r.user_id=s.user_id LEFT JOIN push_preferences f ON f.user_id=s.user_id WHERE s.user_id'+
    (recipientScope.user?'=?':'<>?')+unmuted;
  const bindings=group?[recipientScope.groupId,recipientScope.user??recipientScope.sender]:[recipientScope.user??recipientScope.sender,...(direct?[recipientScope.directId]:[])];
  const {results}=await env.DB.prepare(query).bind(...(inboxPrefix?[inboxPrefix]:[]),...bindings).all();
  if (!results.length) return;
  const deliver=await pushSender(env);
  async function send(recipient) {
    const special=mentionsAll||mentioned.has(recipient.user_id);
    const reply=replyUser===recipient.user_id;
    const delivery=special?'mentions':reply?'replies':channel;
    if(excluded.has(recipient.user_id)||(category!=='revival'&&inQuietHours(recipient))||
      (!accountNotice&&(administrator?!Boolean(recipient.admin_enabled??1):!pushChoice(delivery,recipient,JSON.parse(recipient.delivery??'{}')))))return;
    if(category==='staff_appointment'&&!pushChoice(channel,recipient,JSON.parse(recipient.delivery??'{}')))return;
    if(groupCursor&&await env.DB.prepare('SELECT 1 FROM group_reads WHERE group_id=? AND user_id=? AND last_id>=?').bind(recipientScope.groupId,recipient.user_id,Number(groupCursor)).first())return;
    const inboxId=recipientScope.inboxId??(recipient.has_inbox?inboxPrefix+recipient.user_id:undefined);
    const alert={...message,inboxId,title:special?mentionTitle:reply?'Reply in '+message.title:message.title};
    try {await deliver(recipient,alert,category==='youtube_live'?120:undefined);}
    catch(error) {
      if(!administrator&&!accountNotice&&delivery!=='revival'&&delivery!=='reading'&&category!=='youtube_live'){
        const scope=direct?'direct:'+recipientScope.directId:
          recipientScope.groupId??recipientScope.eventId??recipientScope.releaseId??recipientScope.glimmerId;
        await enqueuePushRetry(env,recipient,category,scope,error,Date.now(),inboxId,delivery);
      }
      throw error;
    }
  }
  for (let start=0;start<results.length;start+=6) {
    const outcomes=await Promise.allSettled(results.slice(start,start+6).map(send));
    const failures=outcomes.filter(outcome=>outcome.status==='rejected').length;
    if (failures) console.error('Push delivery failed for '+failures+' subscriptions');
  }
}
async function pushSender(env) {
  const stored=env.ACS_PUSH_PRIVATE.trim();
  // Older bindings contain the escaped contents of a JSON string.
  const json=stored.startsWith('{\\"')?JSON.parse('"'+stored+'"'):stored;
  const key=await crypto.subtle.importKey('jwk',JSON.parse(json),{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
  const tokens=new Map();
  function token(origin) {
    if (!tokens.has(origin)) tokens.set(origin,(async()=>{
      const header=encode64(encoder.encode(JSON.stringify({typ:'JWT',alg:'ES256'})));
      const content=encode64(encoder.encode(JSON.stringify({aud:origin,exp:Math.floor(Date.now()/1000)+3600,sub:'mailto:christianstudentsga@gmail.com'})));
      const unsigned=header+'.'+content;
      return unsigned+'.'+encode64(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,encoder.encode(unsigned)));
    })());
    return tokens.get(origin);
  }
  return async function send(recipient,message,ttl=3600) {
    const endpoint=validEndpoint(recipient.endpoint);
    const jwt=await token(new URL(endpoint).origin);
    const headers=new Headers({Authorization:'vapid t='+jwt+', k='+env.ACS_PUSH_PUBLIC,TTL:String(ttl),Urgency:message.tag?.startsWith('acs-youtube-live-')?'high':'normal'});
    let body;
    if (validatePushKeys(recipient.p256dh,recipient.auth_secret)) {
      const preview=message.path.startsWith('#announcements/')?announcementBannerText(message.body):pushPreview(message.body);
      body=await encryptPush({...message,body:preview},recipient);
      headers.set('Content-Encoding','aes128gcm');
      headers.set('Content-Type','application/octet-stream');
    }
    return deliverPushRequest(env,recipient,headers,body);
  }
}
export async function runPushRetries(env,now=Date.now()) {
  const send=env.ACS_PUSH_PRIVATE&&env.ACS_PUSH_PUBLIC?await pushSender(env):null;
  return drainPushRetries(env,send,now);
}
// One reminder per RSVP, starting 60 minutes before the event. The inbox row
// is the durable claim; overlapping cron invocations cannot send it twice.
export async function runEventReminders(env,now=Date.now()) {
  const {results}=await env.DB.prepare(`SELECT e.id,e.title,e.starts,r.user_id FROM hub_events e
    JOIN hub_event_rsvps r ON r.event_id=e.id JOIN accounts a ON a.user_id=r.user_id
    WHERE e.published=1 AND r.response IN ('going','ride') AND e.starts>? AND e.starts<=? AND NOT EXISTS (
      SELECT 1 FROM notification_claims c WHERE c.id='event-reminder:'||e.id||':'||r.user_id) AND NOT EXISTS (
      SELECT 1 FROM notification_inbox n WHERE n.id='event-reminder:'||e.id||':'||r.user_id)
    ORDER BY e.starts,e.id,r.user_id LIMIT 50`).bind(now,now+3600000).all();
  let count=0;
  for(const event of results) {
    const id='event-reminder:'+event.id+':'+event.user_id;
    const message={title:'Upcoming event',body:event.title+' starts within an hour.',path:'#events/'+event.id,tag:'event-'+event.id};
    const valid=await env.DB.prepare(`SELECT 1 FROM hub_event_rsvps r JOIN accounts a ON a.user_id=r.user_id
      JOIN hub_events e ON e.id=r.event_id WHERE r.event_id=? AND r.user_id=?
      AND r.response IN ('going','ride') AND e.published=1 AND e.starts>?`).bind(event.id,event.user_id,now).first();
    if(valid&&await sendTargetedNotice(env,'events',{user:event.user_id,eventId:event.id},message,id,now))count++;

  }
  return count;
}
export async function sendTargetedNotice(env,category,scope,message,id,now=Date.now()){
  const channel=deliveryCategory(category,scope);
  const muted=scope.directId?await env.DB.prepare('SELECT muted FROM direct_notification_preferences WHERE conversation_id=? AND user_id=?')
    .bind(scope.directId,scope.user).first():scope.groupId?await env.DB.prepare(`SELECT COALESCE(n.muted,0) AS muted FROM members m
      JOIN (${communityUsersSQL}) approved ON approved.user_id=m.user_id
      LEFT JOIN group_notification_preferences n ON n.group_id=m.group_id AND n.user_id=m.user_id
      WHERE m.group_id=? AND m.user_id=?`).bind(scope.groupId,scope.user).first():null;
  if(muted?.muted||scope.groupId&&!muted)return false;
  const directCursor=scope.directId&&id.startsWith('direct-message:')&&/^#direct-message\/[a-f0-9-]+\/([1-9]\d*)$/.exec(message.path)?.[1];
  const directUnread=directCursor?' AND EXISTS(SELECT 1 FROM direct_messages WHERE conversation_id=? AND id=? AND read_at IS NULL AND deleted_at IS NULL)':'';
  const directParams=directCursor?[scope.directId,Number(directCursor)]:[];
  const nonce=crypto.randomUUID();
  const emailCategory=category==='reading'?'reading':id.startsWith('group-request:')?'requests':id.startsWith('group-approved:')?'invitations':null;
  const [claim,inbox]=await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO notification_claims VALUES (?,?,?,?) RETURNING id').bind(id,now,scope.user,nonce),
    env.DB.prepare(`INSERT OR IGNORE INTO notification_inbox
      SELECT ?,eligible.user_id,?,?,?,?,NULL FROM (SELECT ? AS user_id) eligible WHERE ${inboxChoice(channel,'eligible.user_id')}
      AND EXISTS(SELECT 1 FROM notification_claims WHERE id=? AND nonce=?)${directUnread} RETURNING id`)
      .bind(id,message.title,message.body,storedNoticePath(message.path),now,scope.user,id,nonce,...directParams),
    ...(emailCategory?[emailNotice(env.DB,scope.user,emailCategory,message,id,'EXISTS(SELECT 1 FROM notification_claims WHERE id=? AND nonce=?)',[id,nonce])]:[])
  ]);
  if(!claim.results.length)return false;
  if(directCursor&&!await env.DB.prepare('SELECT 1 FROM direct_messages WHERE conversation_id=? AND id=? AND read_at IS NULL AND deleted_at IS NULL').bind(...directParams).first())return false;
  await sendPush(env,category,{...scope,inboxId:inbox.results[0]?.id},message);
  return true;
}

export function queuePush(ctx,env,category,recipientScope,title,body,path,tag) {
  ctx.waitUntil(sendPush(env,category,recipientScope,{title,body,path,tag}).catch(error=>
    console.error('Push delivery failed',error.name)
  ));
}

