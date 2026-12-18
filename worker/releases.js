import { RequestError } from './common.js';
import { groupId,json,payload,short } from './http.js';
import { pushPreview,queuePush,sendPush } from './notifications.js';
import {inboxChoice} from './notification-delivery.js';
import {announcementPlainText} from '../public/announcement-links.js';

export function releasePlan(value,current,now) {
  const previous=current?.release_at??null;
  if (value===undefined&&current) return {at:previous,scheduled:previous>now,change:false,publishNow:false};
  let requested=null;
  if (value!==undefined&&value!==null&&value!=='') {
    requested=typeof value==='string'&&/^\d+$/.test(value)?Number(value):value;
    if (!Number.isSafeInteger(requested)||requested<=now||requested>8640000000000000) {
      throw new RequestError('Choose a release date and time in the future.');
    }
  }
  if (!current) return {at:requested,scheduled:requested!==null,change:false,publishNow:requested===null};
  if (!(previous>now)) {
    if (requested!==null) throw new RequestError('This item has already been released.',409);
    return {at:previous,scheduled:false,change:false,publishNow:false};
  }
  return {at:requested??now,scheduled:requested!==null,change:requested!==previous,publishNow:requested===null};
}
function releaseMessage(category,id,title,body) {
  if (category==='media') {
    return {title:'New ACS media',body:title,path:'#play/'+id,tag:'acs-media-'+id};
  }
  return {title,body:announcementPlainText(body),path:'#announcements/'+id,tag:'acs-announcement-'+id};
}
export function notifyRelease(ctx,env,category,sender,id,title,body) {
  const message=releaseMessage(category,id,title,body);
  queuePush(ctx,env,category,{sender,releaseId:id},message.title,message.body,message.path,message.tag);
}
export async function runScheduledReleases(env,now=Date.now()) {
  const db=env.DB;
  const categories=[['media_items','media','title AS body'],['announcements','announcements','body']];
  for (const [table,category,body] of categories) {
    const {results}=await db.prepare(`SELECT id,title,${body},release_at,release_sender FROM ${table}
      WHERE release_sender IS NOT NULL AND release_at<=? ORDER BY release_at,id LIMIT 30`).bind(now).all();
    for (const row of results) {
      const message=releaseMessage(category,row.id,row.title,row.body);
      const claim='id=? AND release_at=? AND release_sender=?';
      const bindings=[row.id,row.release_at,row.release_sender];
      const inboxPrefix='release:'+category+':'+row.id+':';
      // Inbox creation and the release claim commit together, including on overlapping cron runs.
      const [,updated]=await db.batch([
        db.prepare(`INSERT OR IGNORE INTO notification_inbox (id,user_id,title,body,path,created,read_at)
          SELECT ?||user_id,user_id,?,?,?,?,NULL FROM accounts WHERE user_id<>? AND ${inboxChoice(category,'accounts.user_id')}
          AND EXISTS (SELECT 1 FROM ${table} WHERE ${claim})`)
          .bind(inboxPrefix,message.title,pushPreview(message.body),message.path,now,row.release_sender,...bindings),
        db.prepare(`UPDATE ${table} SET release_sender=NULL WHERE ${claim}`).bind(...bindings)
      ]);
      if (updated.meta.changes) {
        await sendPush(env,category,{sender:row.release_sender,skipInbox:true,releaseId:row.id,inboxPrefix},message)
          .catch(error=>console.error('Scheduled release push failed',error.name));
      }
    }
  }
}

export async function publicAnnouncements(db,id,{popups=false}={}) {
  const now=Date.now();
  if (id===undefined) {
    const {results}=await db.prepare(`SELECT id,title,body,COALESCE(release_at,created) AS created,show_popup AS showPopup FROM announcements
      WHERE (release_at IS NULL OR release_at<=?) ${popups?"AND show_popup=1":""} ORDER BY created DESC,id LIMIT 75`).bind(now).all();
    return json({announcements:results});
  }
  const announcement=groupId.test(id)&&await db.prepare(`SELECT id,title,body,COALESCE(release_at,created) AS created,show_popup AS showPopup FROM announcements
    WHERE id=? AND (release_at IS NULL OR release_at<=?)`).bind(id,now).first();
  if (!announcement) throw new RequestError('This announcement could not be found.',404);
  return json({announcement});
}

export async function adminAnnouncements(request,env,ctx,identity,id) {
  const db=env.DB;
  const now=Date.now();
  const method=request.method;
  if (!id&&method==='GET') {
    const all=new URL(request.url).searchParams.get('view')==='all';
    const query=all?db.prepare(`SELECT id,title,body,release_at AS releaseAt,COALESCE(release_at,created) AS created,show_popup AS showPopup
      FROM announcements ORDER BY COALESCE(release_at>?,0) DESC,CASE WHEN release_at>? THEN release_at END,created DESC,id`).bind(now,now)
      :db.prepare('SELECT id,title,body,release_at AS releaseAt,show_popup AS showPopup FROM announcements WHERE release_at>? ORDER BY release_at,id').bind(now);
    const {results}=await query.all();
    return json({announcements:results});
  }
  if (id&&!groupId.test(id)) throw new RequestError('This announcement could not be found.',404);
  if (id&&method==='DELETE') {
    const result=await db.prepare('DELETE FROM announcements WHERE id=?').bind(id).run();
    if (!result.meta.changes) throw new RequestError('This announcement could not be found.',404);
    return json({ok:true});
  }
  if ((!id&&method!=='POST')||(id&&method!=='PUT')) throw new RequestError('This endpoint could not be found.',404);
  const input=await payload(request);
  const title=short(input.title,110),body=short(input.body,1200);
  if (!title||!body) throw new RequestError('Add a title and message for the announcement.');
  const current=id&&await db.prepare('SELECT release_at,show_popup FROM announcements WHERE id=?').bind(id).first();
  if (id&&!current) throw new RequestError('This announcement could not be found.',404);
  if(input.showPopup!==undefined&&typeof input.showPopup!=='boolean') throw new RequestError('Choose whether to show a pop-up.');
  const showPopup=Number(input.showPopup??Boolean(current?.show_popup));
  const release=releasePlan(input.releaseAt,current,now);
  const itemId=id||crypto.randomUUID();
  const sender=release.scheduled?identity.userId:null;
  if (id) {
    const result=await db.prepare(`UPDATE announcements SET title=?,body=?,release_at=?,show_popup=?,
      release_sender=CASE WHEN ? THEN ? ELSE release_sender END WHERE id=? AND release_at IS ? AND (?=0 OR release_at>?)`)
      .bind(title,body,release.at,showPopup,Number(release.change),sender,id,current.release_at,Number(release.change),Date.now()).run();
    if (!result.meta.changes) throw new RequestError('This announcement changed or has already been released. Refresh and try again.',409);
  } else {
    await db.prepare('INSERT INTO announcements (id,title,body,created,release_at,release_sender,show_popup) VALUES (?,?,?,?,?,?,?)')
      .bind(itemId,title,body,now,release.at,sender,showPopup).run();
  }
  if (release.publishNow) notifyRelease(ctx,env,'announcements',identity.userId,itemId,title,body);
  return json({id:itemId,releaseAt:release.at,scheduled:release.scheduled},id?200:201);
}
