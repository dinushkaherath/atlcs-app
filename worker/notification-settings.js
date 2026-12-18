import { RequestError } from './common.js';
import { json,payload } from './http.js';
import { validatePushKeys } from './push.js';
import {validEndpoint} from './notifications.js';
import {pushDefaults,pushCategories,pushOptions,adminPushCategories} from './push-preferences.js';
import { maxRevivalLock } from '../public/quiet-hours.js';
import { canonicalTeamRoute } from '../public/team-routes.js';
import { quietHoursFor } from './quiet-hours.js';

const communityManager=identity=>identity.admin||identity.roles?.includes('community_manager');
export const communityInboxFilter=identity=>identity.admin?'':` AND path NOT GLOB '#admin/messages*' AND path NOT GLOB '#admin/feedback*' AND NOT (path='#admin' AND title='New feedback')`+
  (identity.roles?.includes('staff')||identity.roles?.includes('staff_coach')?'':" AND path NOT GLOB '#team' AND path NOT GLOB '#team/*' AND path NOT GLOB '#staff/*'")+
  (identity.roles?.includes('finance_manager')?'':" AND path NOT GLOB '#finance*'")+
  (communityManager(identity)?'':` AND path NOT GLOB '#admin/membership*' AND path NOT GLOB '#glimmer-reports*'
  AND NOT (path='#admin' AND title='Community access request')`)+
  (identity.communityApproved?'':" AND path NOT GLOB '#messages*' AND path NOT GLOB '#direct-message/*' AND path NOT GLOB '#reels*' AND path NOT GLOB '#glimmers*'");
export const visibleInboxFilter=identity=>communityInboxFilter(identity)+`
  AND (path NOT GLOB '#messages/*' OR EXISTS (
    SELECT 1 FROM members gm WHERE gm.group_id=substr(path,11,36) AND gm.user_id=notification_inbox.user_id))
  AND (path NOT GLOB '#direct-message/*' OR EXISTS (
    SELECT 1 FROM direct_conversations c WHERE c.id=substr(path,17,36)
      AND notification_inbox.user_id IN (c.first_user,c.second_user)))
  AND ((path NOT GLOB '#reels/*' AND path NOT GLOB '#glimmers/*') OR EXISTS (
    SELECT 1 FROM community_reels r WHERE r.id=substr(path,instr(path,'/')+1) AND r.archived=0
      AND r.created>?
      AND (r.expires IS NULL OR r.expires>?)
      AND (notification_inbox.id NOT GLOB 'glimmer-tag:*' OR EXISTS (
        SELECT 1 FROM glimmer_tag_sets t WHERE t.reel_id=r.id
          AND notification_inbox.user_id IN (SELECT value FROM json_each(t.members))
          AND NOT EXISTS(SELECT 1 FROM direct_message_blocks b
            WHERE (b.blocker=r.user_id AND b.blocked=notification_inbox.user_id)
               OR (b.blocked=r.user_id AND b.blocker=notification_inbox.user_id))))))
  AND (path NOT GLOB '#announcements/*' OR EXISTS (
    SELECT 1 FROM announcements a WHERE a.id=substr(path,16)
      AND (a.release_at IS NULL OR a.release_at<=?)))`;
export const inboxVisibilityTimes=(now=Date.now())=>[now-86400000,now,now];

export async function notificationSettingsRoute(request,env,ctx,identity,handle,id,action) {
  const user=identity.userId;
  const db=env.DB;
  const method=request.method;
  if(handle==='inbox'&&(id==='announcement'||id==='feedback')&&action&&method==='POST') {
    if(!identity.email)throw new RequestError('Sign in to mark notifications read.',401);
    const path=(id==='feedback'?'#feedback/':'#announcements/')+action;
    await db.prepare('UPDATE notification_inbox SET read_at=? WHERE user_id=? AND path=? AND read_at IS NULL').bind(Date.now(),user,path).run();
    return json({ok:true});
  }
  if (handle==='inbox'&&!action) {
    if(!identity.email)throw new RequestError('Sign in to view notifications.',401);
    const visible=visibleInboxFilter(identity);
    if (method==='GET'&&!id) {
      const params=new URL(request.url).searchParams;
      const query=(params.get('q')??'').trim(),offset=params.get('offset')??'0';
      if(query.length>120||!/^\d{1,8}$/.test(offset))throw new RequestError('Enter a search of up to 120 characters.');
      const search=query?` AND (instr(lower(notification_inbox.title),term)>0 OR
        instr(lower(CASE WHEN (path GLOB '#reels/*' OR path GLOB '#glimmers/*') AND notification_inbox.id NOT GLOB 'glimmer-tag:*' THEN 'A photo or video was shared.' ELSE notification_inbox.body END),term)>0 OR
        instr(lower(COALESCE(p.name,'')),term)>0 OR instr(lower(path),term)>0 OR
        instr(date(notification_inbox.created/1000,'unixepoch'),term)>0)`:'';
      const {results}=await db.prepare(`SELECT notification_inbox.*,p.name AS sender FROM notification_inbox
        CROSS JOIN (SELECT lower(?) AS term)
        LEFT JOIN messages m ON path GLOB '#messages/*/*' AND m.group_id=substr(path,11,36) AND m.id=CAST(substr(path,48) AS INTEGER)
        LEFT JOIN direct_messages d ON path GLOB '#direct-message/*/*' AND d.conversation_id=substr(path,17,36) AND d.id=CAST(substr(path,54) AS INTEGER)
        LEFT JOIN profiles p ON p.user_id=COALESCE(d.sender_id,m.user_id)
        WHERE notification_inbox.user_id=?`+visible+search+' ORDER BY notification_inbox.created DESC,notification_inbox.id DESC LIMIT 101 OFFSET ?')
        .bind(query,user,...inboxVisibilityTimes(),Number(offset)).all();
      const hasMore=results.length>100;
      return json({items:results.slice(0,100).map(item=>(item.path.startsWith('#reels/')||item.path.startsWith('#glimmers/'))?
        {...item,path:item.path.replace(/^#reels\//,'#glimmers/'),body:item.id.startsWith('glimmer-tag:')?item.body:'A photo or video was shared.'}:item),
        nextOffset:hasMore?Number(offset)+100:null});
    }
    if (method==='POST'&&id==='opened') {
      let {path}=await payload(request,4096);
      if(typeof path!=='string'||!/^#[^\s#]{1,1024}$/.test(path))throw new RequestError('Invalid notification destination.');
      // Older app versions report #staff addresses; stored rows use the #team form.
      path=canonicalTeamRoute(path);
      const now=Date.now();
      const result=await db.prepare(`UPDATE notification_inbox SET read_at=? WHERE user_id=? AND read_at IS NULL AND
        (CASE WHEN path='#admin' AND title='New feedback' THEN '#admin/feedback'
              WHEN path='#admin' AND title='Community access request' THEN '#admin/membership'
              ELSE path END)=?`+visible)
        .bind(now,user,path,...inboxVisibilityTimes(now)).run();
      return json({changed:result.meta.changes});
    }
    if (method==='POST'&&id==='read') {
      const now=Date.now();
      await db.prepare('UPDATE notification_inbox SET read_at=? WHERE user_id=? AND read_at IS NULL'+visible).bind(now,user,...inboxVisibilityTimes(now)).run();
      return json({ok:true});
    }
    if (method==='POST'&&id==='status') {
      const {ids,read}=await payload(request,20000);
      if (typeof read!=='boolean'||!Array.isArray(ids)||!ids.length||ids.length>100||
          ids.some(id=>typeof id!=='string'||!/^[a-z0-9:-]{1,180}$/i.test(id))) {
        throw new RequestError('Select up to 100 notifications and choose a read status.');
      }
      const now=Date.now();
      await db.prepare('UPDATE notification_inbox SET read_at=CASE WHEN ? THEN COALESCE(read_at,?) ELSE NULL END'+
        ' WHERE user_id=? AND id IN (SELECT value FROM json_each(?))'+visible)
        .bind(read?1:0,now,user,JSON.stringify(ids),...inboxVisibilityTimes(now)).run();
      return json({ok:true});
    }
  }
  if(handle==='quiet-hours'&&!id){
    if(method==='GET')return json(await quietHoursFor(db,user));
    if(method==='POST'){
      const d=await payload(request);
      const validMinute=v=>Number.isInteger(v)&&v>=0&&v<1440;
      if(![d.start_min,d.end_min].every(validMinute))throw new RequestError('Invalid quiet hours.');
      if(typeof d.zone!=='string'||!d.zone||d.zone.length>80)throw new RequestError('Invalid time zone.');
      try{new Intl.DateTimeFormat('en-US',{timeZone:d.zone});}catch{throw new RequestError('Invalid time zone.');}
      const fields=[d.revival_mode,d.revival_start_min,d.revival_end_min,d.revival_lock_min];
      const updateRevival=fields.some(value=>value!==undefined);
      if(d.revival_content!==undefined&&(!updateRevival||!['scripture','seven_minutes'].includes(d.revival_content))){
        throw new RequestError('Choose valid Morning Revival content.');
      }
      if (updateRevival&&(!['last_hour','custom','off'].includes(d.revival_mode)||
        !Number.isInteger(d.revival_lock_min)||d.revival_lock_min<0||d.revival_lock_min>maxRevivalLock||
        (d.revival_mode==='custom'&&(![d.revival_start_min,d.revival_end_min].every(validMinute)||
          d.revival_start_min===d.revival_end_min)))) {
        throw new RequestError('Choose valid Morning Revival hours and a lock duration of zero minutes or longer.');
      }
      const mode=d.revival_mode??'last_hour',custom=mode==='custom';
      const quiet=db.prepare(`INSERT INTO quiet_hours VALUES (?,?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET start_min=excluded.start_min,end_min=excluded.end_min,zone=excluded.zone`)
        .bind(user,d.start_min,d.end_min,d.zone);
      if (updateRevival) {
        const schedule=db.prepare(`INSERT INTO morning_revival
          (user_id,revival_mode,revival_start_min,revival_end_min,revival_lock_min) VALUES (?,?,?,?,?)
          ON CONFLICT(user_id) DO UPDATE SET revival_mode=excluded.revival_mode,revival_start_min=excluded.revival_start_min,
          revival_end_min=excluded.revival_end_min,revival_lock_min=excluded.revival_lock_min`)
          .bind(user,mode,custom?d.revival_start_min:null,custom?d.revival_end_min:null,d.revival_lock_min);
        const writes=[quiet,schedule];
        if (d.revival_content!==undefined) writes.push(db.prepare(`INSERT INTO morning_revival_content (user_id,revival_content) VALUES (?,?)
          ON CONFLICT(user_id) DO UPDATE SET revival_content=excluded.revival_content`).bind(user,d.revival_content));
        await db.batch(writes);
      } else await quiet.run();
      return json({ok:true,...await quietHoursFor(db,user)});
    }
  }
  if (handle==='push'&&id==='key'&&!action&&method==='GET') return json({key:env.ACS_PUSH_PUBLIC??null});
  if (handle==='push'&&id==='subscription'&&!action&&(method==='POST'||method==='DELETE')) {
    const body=await payload(request);
    const endpoint=validEndpoint(body.endpoint);
    if (method==='DELETE') {
      await db.prepare('DELETE FROM push_subscriptions WHERE endpoint=? AND user_id=?').bind(endpoint,user).run();
    } else {
      if (!env.ACS_PUSH_PRIVATE||!env.ACS_PUSH_PUBLIC) throw new RequestError('Push is unavailable.',503);
      const n=await db.prepare('SELECT COUNT(*) AS count FROM push_subscriptions WHERE user_id=? AND endpoint<>?').bind(user,endpoint).first();
      if (n.count>=10) throw new RequestError('This profile has too many notification devices.',429);
      if (body.keys&&!validatePushKeys(body.keys.p256dh,body.keys.auth)) throw new RequestError('This browser supplied invalid notification keys.');
      await db.prepare("INSERT INTO push_subscriptions(endpoint,user_id,created,p256dh,auth_secret) VALUES (?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id,created=excluded.created,p256dh=COALESCE(NULLIF(excluded.p256dh,''),push_subscriptions.p256dh),auth_secret=COALESCE(NULLIF(excluded.auth_secret,''),push_subscriptions.auth_secret) WHERE excluded.p256dh<>'' OR push_subscriptions.user_id=excluded.user_id")
        .bind(endpoint,user,Date.now(),body.keys?.p256dh??'',body.keys?.auth??'').run();
    }
    return json({ok:true});
  }
  if (handle==='push'&&id==='community-requests'&&!action) {
    if(!identity.email||!communityManager(identity))throw new RequestError('Community management access required.',403);
    if(method==='GET')return json({enabled:Boolean((await db.prepare('SELECT community_requests FROM push_preferences WHERE user_id=?').bind(user).first())?.community_requests??1)});
    if(method==='POST'){
      const {enabled}=await payload(request);
      if(typeof enabled!=='boolean')throw new RequestError('Choose a notification preference.');
      await db.prepare(`INSERT INTO push_preferences(user_id,announcements,community_requests) VALUES (?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET community_requests=excluded.community_requests`)
        .bind(user,Number(pushDefaults.announcements),Number(enabled)).run();
      return json({enabled});
    }
  }
  if (handle==='push'&&id==='administrator'&&!action) {
    if (!identity.email||!communityManager(identity)) throw new RequestError('Management access required.',403);
    const categories=identity.admin?adminPushCategories:adminPushCategories.filter(key=>key!=='feedback');
    if (method==='GET') {
      const row=await db.prepare('SELECT community_requests,feedback,glimmer_reports FROM push_preferences WHERE user_id=?').bind(user).first();
      return json(Object.fromEntries(categories.map(key=>[key,Boolean(row?.[key]??1)])));
    }
    if (method==='POST') {
      const body=await payload(request);
      if (!categories.every(key=>typeof body[key]==='boolean')) throw new RequestError('Select your administrator notification preferences.');
      await db.prepare(`INSERT INTO push_preferences(user_id,announcements,community_requests,feedback,glimmer_reports)
        VALUES (?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET community_requests=excluded.community_requests,
        feedback=CASE WHEN ? THEN excluded.feedback ELSE push_preferences.feedback END,glimmer_reports=excluded.glimmer_reports`)
        .bind(user,Number(pushDefaults.announcements),...adminPushCategories.map(key=>Number(categories.includes(key)?body[key]:true)),Number(identity.admin)).run();
      return json({ok:true});
    }
  }
  if (handle==='push'&&id==='preferences'&&!action) {
    if (method==='GET') {
      const row=await db.prepare('SELECT messages,announcements,media,reels,events FROM push_preferences WHERE user_id=?').bind(user).first();
      return json(pushOptions(row));
    }
    if (method==='POST') {
      const body=await payload(request);
      if (body.events===undefined) body.events=Boolean((await db.prepare('SELECT events FROM push_preferences WHERE user_id=?').bind(user).first())?.events);
      if (!pushCategories.every(key=>typeof body[key]==='boolean')) throw new RequestError('Select your notification preferences.');
      await db.prepare('INSERT INTO push_preferences (user_id,messages,announcements,media,reels,events) VALUES (?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET messages=excluded.messages,announcements=excluded.announcements,media=excluded.media,reels=excluded.reels,events=excluded.events')
        .bind(user,...pushCategories.map(key=>body[key]?1:0)).run();
      return json(pushOptions(body));
    }
  }
  throw new RequestError('This endpoint could not be found.',404);
}
