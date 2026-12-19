import {profilePhotoResponse,viewProfilePhoto} from './profile.js';
import {normalizePhone} from './message-phone.js';
import {serveMediaFile} from './media-files.js';
import {mentionRanges,messageCursor,positiveId,presentMessage,publicMentions,readChatMessage,reactionFields} from './chat-common.js';
import {matchMentions,mentionChoices} from '../public/chat-mentions.js';
import {chatPins,listChatPins} from './chat-pins.js';
import {communityUsersSQL} from './community-membership.js';
import {RequestError} from './common.js';
import {accountEmail} from './accounts.js';
import {emailConfigured,sendEmail} from './email.js';
import {groupId,json,payload} from './http.js';
import {sendTargetedNotice,chatInboxRead} from './notifications.js';
import {communityLimit} from './rate-limits.js';
import {inMorningRevival} from '../public/quiet-hours.js';
import {quietHoursFor} from './quiet-hours.js';

const pageSize=40;
const unavailable=()=>new RequestError('This recipient is unavailable for direct messages.',404);
const missing=()=>new RequestError('Conversation not found.',404);
const noBlock=`NOT EXISTS (
  SELECT 1 FROM direct_message_blocks WHERE (blocker=? AND blocked=?) OR (blocker=? AND blocked=?)
)`;
const peerName="COALESCE(NULLIF(p.name,''),'ACS member')";
const peerAvatarColumns="COALESCE(av.photo<>'',0) AS has_photo,COALESCE(av.emoji,'') AS emoji,NULLIF(av.frame,'') AS frame";
function peerAvatar(id,{has_photo,emoji,frame}){
  return {photo:has_photo?'/api/direct-messages/'+id+'/avatar':'',emoji,frame:has_photo&&frame?JSON.parse(frame):null};
}
const forUser='(c.first_user=? OR c.second_user=?)';
const removed='Message deleted';
const messageColumns=`m.id,m.body,m.mentions,m.created,m.attachment_mime,m.attachment_duration,m.edited_at,m.deleted_at,m.revision,
  CASE WHEN m.sender_id=? THEN NULL ELSE m.read_at END AS read_at,m.sender_id=? AS mine,
  r.id AS reply_id,r.body AS reply_body,r.deleted_at AS reply_deleted,r.sender_id=? AS reply_mine,
  (SELECT json_group_array(json_object('reaction',COALESCE(x.emoji,x.reaction),'name',${peerName},'mine',x.user_id=?))
    FROM direct_message_reactions x LEFT JOIN profiles p ON p.user_id=x.user_id WHERE x.message_id=m.id) AS reaction_data`;
const messageTable=`direct_messages m LEFT JOIN direct_messages r ON r.id=m.reply_to AND r.conversation_id=m.conversation_id`;

async function directMentions(db,peer,body){
  if(!body.includes('@'))return [];
  const profile=await db.prepare('SELECT name FROM profiles WHERE user_id=?').bind(peer).first();
  return matchMentions(body,[{id:peer,name:profile?.name||'ACS member'}]);
}

function page(results,cursor) {
  const hasMore=results.length>pageSize;
  if (hasMore) results.pop();
  return hasMore?results.at(-1)[cursor]:null;
}
function conversation(db,user,id) {
  return db.prepare(`SELECT c.id,c.message_revision,CASE WHEN c.first_user=? THEN c.second_user ELSE c.first_user END AS peer,
    EXISTS(SELECT 1 FROM direct_notification_preferences p WHERE p.conversation_id=c.id AND p.user_id=? AND p.muted=1) AS notifications_muted
    FROM direct_conversations c WHERE c.id=? AND ${forUser}
    AND EXISTS (SELECT 1 FROM direct_messages WHERE conversation_id=c.id)`).bind(user,user,id,user,user).first();
}

async function alertRecipient(env,user,peer,conversationId) {
  const {DB:db}=env;
  let now=Date.now();
  if (inMorningRevival(await quietHoursFor(db,peer),now)) return;
  // Avoid email floods from multiple senders. Claim at most one attempt per recipient per five minutes.
  const claimed=await db.prepare(`INSERT INTO direct_message_email(user_id,next_attempt)
    SELECT user_id,? FROM accounts JOIN (${communityUsersSQL}) USING(user_id)
    WHERE user_id=? AND ${noBlock}
    AND NOT EXISTS(SELECT 1 FROM direct_notification_preferences p WHERE p.conversation_id=? AND p.user_id=accounts.user_id AND p.muted=1)
    ON CONFLICT(user_id) DO UPDATE SET next_attempt=excluded.next_attempt
    WHERE enabled=1 AND next_attempt<=?`).bind(now+300000,peer,user,peer,peer,user,conversationId,now).run();
  if (!claimed.meta.changes) return;
  const recipient=await db.prepare('SELECT email FROM accounts WHERE user_id=?').bind(peer).first();
  if (recipient) await sendEmail(env,recipient.email,'New direct message in ACS',
    'You have a new direct message. Sign in to ACS and open Messages to read it.\n\n'+
    'You can turn off direct message emails under Notifications.');
}

async function recipientId(db,data){
  if(data.memberCode!==undefined){if(typeof data.memberCode!=='string'||!groupId.test(data.memberCode))throw new RequestError('Enter a valid ACS member code.');return data.memberCode;}
  if(data.phone!==undefined){const {results}=await db.prepare('SELECT user_id FROM account_phones WHERE phone=? LIMIT 2').bind(normalizePhone(data.phone)).all();return results.length===1?results[0].user_id:null;}
  return (await db.prepare('SELECT user_id FROM accounts WHERE email=?').bind(accountEmail(data.email)).first())?.user_id;
}

async function send(request,env,ctx,identity,thread) {
  const {DB:db}=env;
  const user=identity.userId;
  await communityLimit(request,db,user,'direct-message-send',20,120);
  if (!thread) await communityLimit(request,db,user,'direct-message-address',8,50);
  const {data,clientToken,replyTo,file,attachment,duration,body}=await readChatMessage(request,env,
    {prefix:'dm-',allowReply:Boolean(thread),extraFields:['email','phone','memberCode']});
  const peer=thread?.peer??await recipientId(db,data);
  if (!peer||peer===user) throw unavailable();

  const [first,second]=[user,peer].sort();
  let now=Date.now();
  const canSend=`EXISTS (SELECT 1 FROM account_sessions WHERE token_hash=? AND user_id=? AND expires>?)
    AND EXISTS (SELECT 1 FROM (${communityUsersSQL}) WHERE user_id=?)
    AND EXISTS (SELECT 1 FROM (${communityUsersSQL}) WHERE user_id=?) AND ${noBlock}`;
  const authorization=()=>[identity.tokenHash,user,now,user,peer,user,peer,peer,user];
  const replay=()=>clientToken&&db.prepare(`SELECT c.id FROM direct_messages m JOIN direct_conversations c ON c.id=m.conversation_id
    WHERE m.sender_id=? AND m.client_token=? AND c.first_user=? AND c.second_user=?`).bind(user,clientToken,first,second).first();
  const retry=await replay();
  if(retry)return json({id:retry.id},201);
  if(replyTo!==null&&!await db.prepare('SELECT 1 FROM direct_messages WHERE conversation_id=? AND id=?').bind(thread.id,replyTo).first())throw missing();
  const mentions=await directMentions(db,peer,body);
  let staged=false;
  const discard=()=>db.prepare('DELETE FROM direct_message_uploads WHERE attachment_key=?').bind(attachment.key).run();
  let saved,messageId;
  try {
    if(attachment){
      const allowed=await db.prepare(`SELECT 1 WHERE ${canSend}`).bind(...authorization()).first();
      if(!allowed)throw unavailable();
      await db.prepare('INSERT INTO direct_message_uploads(attachment_key,purge_after) VALUES (?,?)').bind(attachment.key,now+3600000).run();
      staged=true;
      await env.MEDIA_BUCKET.put(attachment.key,await file.arrayBuffer(),{httpMetadata:{contentType:attachment.mime}});
      now=Date.now();
    }
    const key=attachment?.key??null,guard=authorization();
    const insert=db.prepare(`INSERT INTO direct_messages(conversation_id,sender_id,body,mentions,created,attachment_key,attachment_mime,attachment_size,attachment_duration,reply_to,client_token)
      SELECT c.id,?,?,?,?,?,?,?,?,?,? FROM direct_conversations c WHERE first_user=? AND second_user=? AND ${canSend}
      AND (? IS NULL OR EXISTS(SELECT 1 FROM direct_messages WHERE id=? AND conversation_id=c.id))
      AND (? IS NULL OR EXISTS(SELECT 1 FROM direct_message_uploads WHERE attachment_key=? AND purge_after>?))
      ON CONFLICT(sender_id,client_token) DO NOTHING`)
      .bind(user,body,mentionRanges(mentions),now,key,attachment?.mime??null,attachment?.size??null,duration,replyTo,clientToken,first,second,...guard,replyTo,replyTo,key,key,now);
    const results=thread?[await insert.run()]:await db.batch([
      db.prepare(`INSERT INTO direct_conversations(id,first_user,second_user) SELECT ?,?,? WHERE ${canSend}
        ON CONFLICT(first_user,second_user) DO NOTHING`).bind(crypto.randomUUID(),first,second,...guard),insert
    ]);
    if(!results.at(-1).meta.changes){
      const existing=await replay();
      if(!existing)throw unavailable();
      if(staged)await discard();
      return json({id:existing.id},201);
    }
    staged=false;
    const meta=results.at(-1).meta;
    messageId=Number(meta.last_row_id??meta.lastInsertRowid);
    saved=thread??await db.prepare('SELECT id FROM direct_conversations WHERE first_user=? AND second_user=?').bind(first,second).first();
  }catch(error){
    if(staged)await discard().catch(()=>console.error('Direct message upload cleanup could not be queued.'));
    throw error;
  }
  if (!saved) throw missing();
  if (emailConfigured(env)) ctx.waitUntil(alertRecipient(env,user,peer,saved.id).catch(()=>console.warn('Direct message email could not be confirmed.')));
  const sender=await db.prepare('SELECT name FROM profiles WHERE user_id=?').bind(user).first();
  const name=sender?.name?.trim()||'ACS member';
  const destination='#direct-message/'+saved.id+(positiveId(messageId)?'/'+messageId:'');
  const recipient=replyTo!==null&&await db.prepare('SELECT sender_id FROM direct_messages WHERE conversation_id=? AND id=? AND deleted_at IS NULL').bind(saved.id,replyTo).first();
  const reply=recipient?.sender_id===peer;
  const deliveryCategory=mentions.length?'mentions':reply?'replies':'direct';
  ctx.waitUntil(sendTargetedNotice(env,'messages',{user:peer,directId:saved.id,deliveryCategory},{
    title:mentions.length?'Mention from '+name:reply?'Reply from '+name:name,body:body||'Sent an attachment.',
    path:destination,tag:'acs-direct-'+saved.id
  },'direct-message:'+messageId+':'+peer).catch(()=>console.warn('Direct message notification failed.')));
  return json({id:saved.id},201);
}

async function messageAction(request,env,ctx,identity,thread) {
  const db=env.DB;
  const user=identity.userId;
  const id=messageCursor(request,'message');
  if(id===null)throw missing();
  const condition=`m.conversation_id=? AND m.id=?`;
  const item=()=>db.prepare(`SELECT ${messageColumns} FROM ${messageTable} WHERE ${condition}`)
    .bind(user,user,user,user,thread.id,id).first();
  if(request.method==='GET') {
    const row=await item();
    if(!row)throw missing();
    return json({message:presentMessage(row)});
  }
  if(!['PATCH','DELETE','PUT'].includes(request.method))throw missing();
  await communityLimit(request,db,user,'direct-message-interaction',100,500);
  const now=Date.now();
  const actorGuard=`EXISTS(SELECT 1 FROM account_sessions WHERE token_hash=? AND user_id=? AND expires>?)
    AND EXISTS(SELECT 1 FROM (${communityUsersSQL}) WHERE user_id=?)`;
  const actor=[identity.tokenHash,user,now,user];
  const peerGuard=`EXISTS(SELECT 1 FROM (${communityUsersSQL}) WHERE user_id=?) AND ${noBlock}`;
  const peer=[thread.peer,user,thread.peer,thread.peer,user];
  let result,notifyReaction=false;
  if(request.method==='PATCH') {
    const {body,expectedBody=null}=await payload(request);
    const value=typeof body==='string'?body:'';
    if(!value.trim()||value.length>1000)throw new RequestError('Enter a message of 1–1000 characters.');
    if(expectedBody!==null&&(typeof expectedBody!=='string'||expectedBody.length>1000))throw new RequestError('Invalid original message.');
    const mentions=mentionRanges(await directMentions(db,thread.peer,value));
    result=await db.prepare(`UPDATE direct_messages SET body=?,mentions=CASE WHEN body<>? THEN ? ELSE mentions END,edited_at=CASE WHEN body<>? THEN ? ELSE edited_at END
      WHERE conversation_id=? AND id=? AND sender_id=? AND deleted_at IS NULL AND attachment_key IS NULL AND ${actorGuard} AND ${peerGuard}
      AND (? IS NULL OR body=?)`)
      .bind(value,value,mentions,value,now,thread.id,id,user,...actor,...peer,expectedBody,expectedBody).run();
    if(expectedBody!==null&&!result.meta.changes)throw new RequestError('This message changed or is unavailable. Open the latest message before editing it.',409);
  } else if(request.method==='DELETE') {
    result=await db.prepare(`UPDATE direct_messages SET body='',mentions='[]',attachment_key=NULL,attachment_mime=NULL,attachment_size=NULL,attachment_duration=NULL,edited_at=NULL,reply_to=NULL,
      deleted_at=COALESCE(deleted_at,?),read_at=COALESCE(read_at,?) WHERE conversation_id=? AND id=? AND sender_id=? AND ${actorGuard}`)
      .bind(now,now,thread.id,id,user,...actor).run();
  } else {
    const {reaction}=await payload(request);
    const exists=`SELECT 1 FROM direct_messages WHERE conversation_id=? AND id=? AND deleted_at IS NULL AND ${actorGuard} AND ${peerGuard}`;
    const matches=[thread.id,id,...actor,...peer];
    if(reaction===null) {
      if(!await db.prepare(exists).bind(...matches).first())throw missing();
      await db.prepare(`DELETE FROM direct_message_reactions WHERE message_id=? AND user_id=? AND EXISTS(${exists})`).bind(id,user,...matches).run();
    } else {
      const [preset,emoji]=reactionFields(reaction);
      notifyReaction=true;
      result=await db.prepare(`INSERT INTO direct_message_reactions(message_id,user_id,reaction,emoji) SELECT ?,?,?,? WHERE EXISTS(${exists})
        ON CONFLICT(message_id,user_id) DO UPDATE SET reaction=excluded.reaction,emoji=excluded.emoji`).bind(id,user,preset,emoji,...matches).run();
    }
  }
  if(result&&!result.meta.changes)throw missing();
  const row=await item();
  if(!row)throw missing();
  if(notifyReaction&&!row.mine){
    const path='#direct-message/'+thread.id+'/'+id;
    ctx.waitUntil(sendTargetedNotice(env,'messages',{user:thread.peer,directId:thread.id,deliveryCategory:'reactions'},
      {title:'New message reaction',body:'Someone reacted to your message.',path,tag:'direct-reaction-'+id},
      'direct-reaction:'+id+':'+user).catch(()=>console.warn('Direct reaction notification failed.')));
  }
  return json({message:presentMessage(row)});
}

export async function directMessageRoute(request,env,ctx,identity,id,action) {
  const db=env.DB;
  const user=identity.userId;
  const method=request.method;
  if(id==='lookup'&&!action&&method==='POST'){
    const data=await payload(request);
    const live=data.live===true&&data.name!==undefined;
    // Live name suggestions are a bounded, approved-member-only search.
    // Exact contact lookups retain the stricter independent throttle.
    await communityLimit(request,db,user,live?'direct-message-live-name':'direct-message-lookup',live?80:20,live?480:120);
    if(data.name!==undefined){
      const name=typeof data.name==='string'?data.name.trim():'';
      if(!name||name.length>60)throw new RequestError('Enter a valid display name.');
      const {results}=await db.prepare(`SELECT a.user_id AS memberCode,p.name,a.email,ph.phone,${peerAvatarColumns},
        p.name=? COLLATE NOCASE AS exact_match,instr(lower(p.name),lower(?)) AS match_position
        FROM accounts a JOIN (${communityUsersSQL}) c USING(user_id) JOIN profiles p USING(user_id)
        LEFT JOIN profile_avatars av USING(user_id) LEFT JOIN account_phones ph USING(user_id)
        WHERE instr(lower(p.name),lower(?))>0 AND a.user_id<>? AND NOT EXISTS(SELECT 1 FROM direct_message_blocks b
          WHERE (b.blocker=? AND b.blocked=a.user_id) OR (b.blocker=a.user_id AND b.blocked=?))
        ORDER BY exact_match DESC,match_position<>1,p.name COLLATE NOCASE,a.email LIMIT ?`).bind(name,name,name,user,user,user,live?16:51).all();
      if(!results.length){if(live)return json({matches:[],more:false});throw unavailable();}
      const exact=results.filter(row=>row.exact_match);
      const more=live&&results.length>15;
      const matches=live?results.slice(0,15):results.length>50?exact:results;
      if(!matches.length||matches.length>50)throw new RequestError('Too many matching members. Enter more of the name, or use an email or phone number.');
      return json({...(live?{more}:{}),matches:matches.map(row=>({memberCode:row.memberCode,name:row.name,
        ...(row.exact_match&&exact.length>1?{email:row.email,phone:row.phone??''}:{}),
        ...peerAvatar(row.memberCode,row),photo:row.has_photo?'/api/direct-messages/lookup/avatar?member='+encodeURIComponent(row.memberCode):'',
        mentionChoices:publicMentions(mentionChoices([{id:row.memberCode,name:row.name}]))}))});
    }
    const peer=await recipientId(db,data);
    if(!peer||peer===user)throw unavailable();
    const match=await db.prepare(`SELECT ${peerName} AS name,${peerAvatarColumns} FROM (${communityUsersSQL}) c LEFT JOIN profiles p USING(user_id) LEFT JOIN profile_avatars av USING(user_id) WHERE c.user_id=? AND ${noBlock}`).bind(peer,user,peer,peer,user).first();
    if(!match)throw unavailable();
    if(data.selectMember===true)return json({matches:[{name:match.name,memberCode:peer,...peerAvatar(peer,match),photo:match.has_photo?'/api/direct-messages/lookup/avatar?member='+encodeURIComponent(peer):''}]});
    return json({name:match.name,...(data.mentions===true?{mentionChoices:publicMentions(mentionChoices([{id:peer,name:match.name}]))}:{})});
  }
  if(id==='lookup'&&action==='avatar'&&['GET','HEAD'].includes(method)){
    const peer=new URL(request.url).searchParams.get('member');
    if(!peer||!groupId.test(peer)||peer===user)throw unavailable();
    const row=await db.prepare(`SELECT av.photo,av.mime FROM profile_avatars av JOIN (${communityUsersSQL}) c USING(user_id)
      WHERE av.user_id=? AND av.photo<>'' AND ${noBlock}`).bind(peer,user,peer,peer,user).first();
    return profilePhotoResponse(row,method);
  }
  if (!id) {
    if (method==='POST') return send(request,env,ctx,identity);
    if (method==='GET') {
      const before=messageCursor(request);
      const sharing=new URL(request.url).searchParams.get('share')==='1';
      const canShare=`AND (CASE WHEN c.first_user=? THEN c.second_user ELSE c.first_user END) IN (${communityUsersSQL})
        AND NOT EXISTS (SELECT 1 FROM direct_message_blocks b
          WHERE (b.blocker=c.first_user AND b.blocked=c.second_user) OR (b.blocker=c.second_user AND b.blocked=c.first_user))`;
      const {results}=await db.prepare(`SELECT c.id,${peerName} AS name,${peerAvatarColumns},m.id AS latest,m.created,
        CASE WHEN m.deleted_at IS NULL THEN SUBSTR(m.body,1,160) ELSE '${removed}' END AS preview,m.sender_id=? AS mine,
        (SELECT COUNT(*) FROM direct_messages WHERE conversation_id=c.id AND sender_id<>? AND read_at IS NULL AND deleted_at IS NULL) AS unread,
        EXISTS(SELECT 1 FROM direct_notification_preferences p WHERE p.conversation_id=c.id AND p.user_id=? AND p.muted=1) AS notifications_muted
        FROM direct_conversations c JOIN direct_messages m ON m.id=(
          SELECT id FROM direct_messages WHERE conversation_id=c.id ORDER BY id DESC LIMIT 1)
        LEFT JOIN profiles p ON p.user_id=CASE WHEN c.first_user=? THEN c.second_user ELSE c.first_user END
        LEFT JOIN profile_avatars av ON av.user_id=p.user_id
        WHERE ${forUser} ${sharing?canShare:''} AND (? IS NULL OR m.id<?) ORDER BY m.id DESC LIMIT ?`)
        .bind(user,user,user,user,user,user,...(sharing?[user]:[]),before,before,pageSize+1).all();
      const nextBefore=page(results,'latest');
      return json({conversations:results.map(({has_photo,emoji,frame,notifications_muted,...item})=>({
        ...item,...peerAvatar(item.id,{has_photo,emoji,frame}),notificationsMuted:Boolean(notifications_muted)
      })),nextBefore});
    }
  }
  if (!groupId.test(id)) throw missing();
  const thread=await conversation(db,user,id);
  if (!thread) throw missing();
  const pinGuard=()=>({sql:`EXISTS (SELECT 1 FROM account_sessions WHERE token_hash=? AND user_id=? AND expires>?)
    AND EXISTS (SELECT 1 FROM (${communityUsersSQL}) WHERE user_id=?)
    AND EXISTS (SELECT 1 FROM (${communityUsersSQL}) WHERE user_id=?) AND ${noBlock}`,
    params:[identity.tokenHash,user,Date.now(),user,thread.peer,user,thread.peer,thread.peer,user]});
  if(action==='pins')return chatPins(request,db,{type:'direct',threadId:id,authorize:pinGuard});
  if(action==='message')return messageAction(request,env,ctx,identity,thread);
  if(action==='notifications'&&method==='PUT'){
    const {muted}=await payload(request);
    if(typeof muted!=='boolean')throw new RequestError('Choose whether to mute notifications.');
    const guard=`EXISTS(SELECT 1 FROM direct_conversations c WHERE c.id=? AND ${forUser})
      AND EXISTS(SELECT 1 FROM account_sessions WHERE token_hash=? AND user_id=? AND expires>?)
      AND EXISTS(SELECT 1 FROM (${communityUsersSQL}) WHERE user_id=?)`;
    const params=[id,user,user,identity.tokenHash,user,Date.now(),user];
    const save=db.prepare(`INSERT INTO direct_notification_preferences(conversation_id,user_id,muted)
      SELECT ?,?,? WHERE ${guard} ON CONFLICT(conversation_id,user_id) DO UPDATE SET muted=excluded.muted`)
      .bind(id,user,Number(muted),...params);
    const [result]=muted?await db.batch([save,db.prepare(`DELETE FROM push_retries
      WHERE category='messages' AND scope_id=? AND user_id=? AND ${guard}`).bind('direct:'+id,user,...params)]):[await save.run()];
    if(!result.meta.changes)throw missing();
    return json({muted});
  }
  if (!action&&method==='GET') {
    const before=messageCursor(request),after=messageCursor(request,'after'),since=messageCursor(request,'since',true);
    if(before!==null&&after!==null)throw new RequestError('Choose one page cursor.');
    const window=after!==null?'AND m.id>?':before!==null?'AND m.id<?':'';
    const direction=after!==null?'ASC':'DESC';
    let updates=[],revision=thread.message_revision;
    const {sql,params}=pinGuard();
    // The page, the other person, changed messages and the pin are independent reads: one round trip.
    const [{results},peer,changed,{pins},canPin]=await Promise.all([
      db.prepare(`SELECT ${messageColumns} FROM ${messageTable}
      WHERE m.conversation_id=? ${window} ORDER BY m.id ${direction} LIMIT ?`)
      .bind(user,user,user,user,id,...(window?[after??before]:[]),pageSize+1).all(),
      db.prepare(`SELECT ${peerName} AS name,${peerAvatarColumns},
      EXISTS(SELECT 1 FROM direct_message_blocks WHERE blocker=? AND blocked=?) AS blocked,
      (SELECT MAX(m.id) FROM direct_messages m WHERE m.conversation_id=? AND m.sender_id=? AND m.read_at IS NULL AND m.deleted_at IS NULL) AS newest_unread
      FROM accounts a LEFT JOIN profiles p USING(user_id) LEFT JOIN profile_avatars av USING(user_id)
      WHERE a.user_id=?`).bind(user,thread.peer,id,thread.peer,thread.peer).first(),
      since!==null&&since<revision?db.prepare(`SELECT ${messageColumns} FROM ${messageTable}
        WHERE m.conversation_id=? AND m.revision>0 AND m.revision>? AND m.revision<=? ORDER BY m.revision LIMIT ?`)
        .bind(user,user,user,user,id,since,revision,pageSize+1).all():null,
      listChatPins(db,'direct',id,1),
      db.prepare(`SELECT 1 WHERE ${sql}`).bind(...params).first()
    ]);
    const nextBefore=page(results,'id');
    if (!peer) throw missing();
    if(after===null)results.reverse();
    if(changed){
      if(page(changed.results,'revision')!==null)revision=changed.results.at(-1).revision;
      updates=changed.results.map(presentMessage);
    }
    return json({peer:{name:peer.name,...peerAvatar(id,peer),blocked:Boolean(peer.blocked),unread:peer.newest_unread!==null,newestUnread:peer.newest_unread,
      notificationsMuted:Boolean(thread.notifications_muted)},
      mentionChoices:publicMentions(mentionChoices([{id:thread.peer,name:peer.name}])),
      pinned:pins[0]??null,canPin:Boolean(canPin),
      messages:results.map(presentMessage),nextBefore:after===null?nextBefore:null,hasMore:after!==null&&nextBefore!==null,
      revision,updates,hasMoreUpdates:revision<thread.message_revision});
  }
  if(action==='avatar'&&['GET','HEAD'].includes(method)){
    const row=await db.prepare(`SELECT a.photo,a.mime,o.object_key,o.mime AS original_mime,o.size FROM profile_avatars a
      LEFT JOIN profile_photo_originals o USING(user_id) WHERE a.user_id=? AND a.photo<>''`).bind(thread.peer).first();
    return viewProfilePhoto(request,env,row);
  }
  if(action==='attachment'&&['GET','HEAD'].includes(method)){
    const messageId=Number(new URL(request.url).searchParams.get('message'));
    if(!positiveId(messageId))throw missing();
    const row=await db.prepare('SELECT attachment_key AS key,attachment_mime AS mime,attachment_size AS size FROM direct_messages WHERE conversation_id=? AND id=? AND attachment_key IS NOT NULL').bind(id,messageId).first();
    if(!row||!env.MEDIA_BUCKET)throw missing();
    return serveMediaFile(request,env.MEDIA_BUCKET,row.key,row,'Attachment unavailable.');
  }
  if (!action&&method==='POST') return send(request,env,ctx,identity,thread);
  if (action==='read'&&method==='POST') {
    const {through}=await payload(request);
    if (!positiveId(through)||!await db.prepare('SELECT 1 FROM direct_messages WHERE conversation_id=? AND id=?').bind(id,through).first()) {
      throw new RequestError('Invalid message cursor.');
    }
    await db.batch([db.prepare('UPDATE direct_messages SET read_at=? WHERE conversation_id=? AND sender_id<>? AND read_at IS NULL AND id<=?')
      .bind(Date.now(),id,user,through),chatInboxRead(db,user,'#direct-message/'+id,through)]);
    return json({ok:true});
  }
  if (action==='block'&&method==='POST') {
    const {blocked}=await payload(request);
    if (typeof blocked!=='boolean') throw new RequestError('Choose whether to block this sender.');
    await communityLimit(request,db,user,'direct-message-block',30,120);
    if (blocked) await db.prepare('INSERT OR IGNORE INTO direct_message_blocks VALUES (?,?)').bind(user,thread.peer).run();
    else await db.prepare('DELETE FROM direct_message_blocks WHERE blocker=? AND blocked=?').bind(user,thread.peer).run();
    return json({ok:true});
  }
  throw missing();
}

export async function directMessageEmailRoute(request,db,user) {
  if (request.method==='GET') {
    const row=await db.prepare('SELECT enabled FROM direct_message_email WHERE user_id=?').bind(user).first();
    return json({enabled:row?.enabled!==0});
  }
  if (request.method==='POST') {
    const {enabled}=await payload(request);
    if (typeof enabled!=='boolean') throw new RequestError('Choose whether to receive direct message emails.');
    await db.prepare('INSERT INTO direct_message_email(user_id,enabled) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET enabled=excluded.enabled')
      .bind(user,Number(enabled)).run();
    return json({enabled});
  }
  throw new RequestError('This endpoint could not be found.',404);
}
