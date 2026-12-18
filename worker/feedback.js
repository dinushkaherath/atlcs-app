import {RequestError} from './common.js';
import {json,payload,groupId} from './http.js';
import {communityLimit} from './rate-limits.js';
import {emailConfigured,sendEmail} from './email.js';
import {queuePush} from './notifications.js';
import {inMorningRevival} from '../public/quiet-hours.js';
import {quietHoursFor} from './quiet-hours.js';

const recipient='feedback@example.org';
const subjects=new Map([
  ['bug','ACS bug report'],
  ['suggestion','ACS improvement suggestion']
]);

export async function submitFeedback(request,env,ctx,identity) {
  if (request.method!=='POST') throw new RequestError('Submit feedback with POST.',405);
  const {category,message,notifyOnResolution=true}=await payload(request);
  const subject=subjects.get(category);
  const text=typeof message==='string'?message.trim():'';
  if (!subject||!text||text.length>1000) throw new RequestError('Choose a feedback type and enter a message of up to 1,000 characters.');
  if (typeof notifyOnResolution!=='boolean') throw new RequestError('Choose whether to receive a resolution notification.');

  await communityLimit(request,env.DB,identity.userId,'feedback',3,20);
  const configured=emailConfigured(env);
  const emailPreference=configured&&await env.DB.prepare(`SELECT a.user_id,p.feedback FROM accounts a
    LEFT JOIN push_preferences p ON p.user_id=a.user_id WHERE a.email=?`).bind(recipient).first();
  const quiet=configured&&emailPreference&&inMorningRevival(await quietHoursFor(env.DB,emailPreference.user_id));
  const sendNotificationEmail=configured&&Boolean(emailPreference?.feedback??1)&&!quiet;
  const id=crypto.randomUUID();
  await env.DB.prepare(`INSERT INTO hub_feedback(id,category,message,created_at,email_status,resolution_recipient)
    VALUES (?,?,?,?,?,(SELECT user_id FROM accounts WHERE user_id=?))`)
    .bind(id,category,text,Date.now(),sendNotificationEmail?'pending':'not_configured',
      notifyOnResolution&&identity.email?identity.userId:null).run();
  queuePush(ctx,env,'feedback',{sender:''},'New feedback',category==='bug'?'A bug report was submitted.':'An improvement suggestion was submitted.','#admin/feedback/'+id,'acs-feedback-'+id);
  if (sendNotificationEmail) {
    let status='failed';
    try {
      await sendEmail(env,recipient,subject,text);
      status='accepted';
    } catch {
      console.warn('Profile feedback email could not be confirmed; feedback was saved.');
    }
    try {
      await env.DB.prepare('UPDATE hub_feedback SET email_status=? WHERE id=?').bind(status,id).run();
    } catch {
      console.warn('Could not update feedback email status.');
    }
  }
  return json({ok:true});
}

export async function feedbackStatus(request,db,identity,id) {
  if (request.method!=='GET') throw new RequestError('Use GET to view feedback status.',405);
  if (!identity.email) throw new RequestError('Sign in to view your feedback.',401);
  const item=groupId.test(id)&&await db.prepare(`SELECT category,message,created_at,resolved_at,resolution_reply FROM hub_feedback
    WHERE id=? AND resolution_recipient=?`).bind(id,identity.userId).first();
  if (!item) throw new RequestError('Feedback not found.',404);
  return json(item);
}

// Called only after the existing administrator authorization check.
export async function listFeedback(request,db) {
  if (request.method!=='GET') throw new RequestError('Use GET to view feedback.',405);
  const url=new URL(request.url);
  const focus=url.searchParams.get('focus');
  if (focus!==null) {
    if (!groupId.test(focus)) throw new RequestError('Invalid feedback ID.');
    const item=await db.prepare('SELECT id,category,message,created_at,email_status,resolved_at,resolution_reply,(resolution_recipient IS NOT NULL) AS can_reply FROM hub_feedback WHERE id=?').bind(focus).first();
    return json({items:item?[item]:[],nextOffset:null});
  }
  const raw=url.searchParams.get('offset')??'0';
  if (!/^\d{1,9}$/.test(raw)) throw new RequestError('Invalid feedback offset.');
  const offset=Number(raw);
  const filter=url.searchParams.get('status')??'all';
  const sort=url.searchParams.get('sort')??'open_first';
  const filters={all:'',open:'WHERE resolved_at IS NULL',resolved:'WHERE resolved_at IS NOT NULL'};
  const sorts={open_first:'(resolved_at IS NOT NULL),created_at DESC,id DESC',resolved_first:'(resolved_at IS NULL),created_at DESC,id DESC',newest:'created_at DESC,id DESC',oldest:'created_at ASC,id ASC'};
  if (!Object.hasOwn(filters,filter)||!Object.hasOwn(sorts,sort)) throw new RequestError('Invalid feedback filter or sort.');
  const {results}=await db.prepare(`SELECT id,category,message,created_at,email_status,resolved_at,resolution_reply,(resolution_recipient IS NOT NULL) AS can_reply FROM hub_feedback ${filters[filter]} ORDER BY ${sorts[sort]} LIMIT 51 OFFSET ?`).bind(offset).all();
  return json({items:results.slice(0,50),nextOffset:results.length>50?offset+50:null});
}

// Called only after administrator authorization.
export async function updateFeedback(request,env,ctx,id) {
  if (request.method!=='PUT') throw new RequestError('Use PUT to update feedback.',405);
  if (!groupId.test(id)) throw new RequestError('Invalid feedback ID.');
  const {resolved,reply=''}=await payload(request);
  if(typeof reply!=='string'||reply.length>1000||(!resolved&&reply.trim()))throw new RequestError('Enter a resolution reply of up to 1,000 characters.');
  if (typeof resolved!=='boolean') throw new RequestError('Choose whether feedback is resolved.');
  const db=env.DB;
  const noticeId=resolved?crypto.randomUUID():null;
  const changed=await db.prepare(`UPDATE hub_feedback SET resolved_at=?,resolution_notice_id=?,resolution_reply=CASE WHEN resolution_recipient IS NOT NULL THEN ? END WHERE id=? AND resolved_at IS ${resolved?'':'NOT '}NULL
    RETURNING id,resolved_at,resolution_recipient`).bind(resolved?Date.now():null,noticeId,reply.trim()||null,id).first();
  const item=changed??await db.prepare('SELECT id,resolved_at FROM hub_feedback WHERE id=?').bind(id).first();
  if (!item) throw new RequestError('Feedback not found.',404);
  if (resolved&&changed?.resolution_recipient) {
    queuePush(ctx,env,'feedback_resolution',{user:changed.resolution_recipient,inboxId:noticeId},'Feedback resolved',
      'ACS marked your feedback as resolved.','#feedback/'+id,'acs-feedback-resolved-'+id);
  }
  return json({id:item.id,resolved_at:item.resolved_at});
}
