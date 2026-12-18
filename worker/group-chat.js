import {prayerCounts} from './group-prayers.js';
import {pollVoteRows,pollResults} from './group-polls.js';
import {RequestError} from './common.js';
import {json,payload} from './http.js';
import {communityUsersSQL} from './community-membership.js';
import {communityLimit} from './rate-limits.js';
import {mentionRanges,messageCursor,presentMessage,publicMentions,reactionFields,readChatMessage} from './chat-common.js';
import {matchMentions,mentionChoices} from '../public/chat-mentions.js';
import {chatPins,listChatPins} from './chat-pins.js';
import {serveMediaFile} from './media-files.js';
import {queuePush,sendTargetedNotice,chatInboxRead} from './notifications.js';
import {readingCelebrationSender} from './group-reading-stats.js';

const missing=()=>new RequestError('Message not found.',404);
const membership=()=>new RequestError('Join this group to open its messages.',403);
const displayName="COALESCE(NULLIF(p.name,''),'ACS member '||substr(m.user_id,1,4))";
const columns=`m.id,m.body,m.mentions,m.created,m.attachment_mime,m.attachment_duration,m.edited_at,m.deleted_at,m.revision,
  m.user_id='${readingCelebrationSender}' AS reading_celebration,
  prayer.id AS prayer_id,prayer.answered_at AS prayer_answered_at,CASE WHEN prayer.id IS NOT NULL THEN ${prayerCounts('prayer.id','?')} END AS prayer_counts,
  poll.id AS poll_id,poll.options AS poll_options,poll.question AS poll_question,poll.deadline AS poll_deadline,
  poll.blind AS poll_blind,poll.revealed_at AS poll_revealed_at,poll.multiple AS poll_multiple,poll.members_edit AS poll_members_edit,poll.revision AS poll_revision,
  CASE WHEN poll.id IS NOT NULL THEN (SELECT json_group_array(json_object('choice',choice,'count',total,'mine',mine))
    FROM (SELECT choice,COUNT(*) AS total,MAX(user_id=?) AS mine FROM (${pollVoteRows}) WHERE poll_id=poll.id GROUP BY choice)) END AS poll_votes,
  m.fellowship_id,
  ${displayName} AS name,m.user_id=? AS mine,r.id AS reply_id,r.body AS reply_body,r.deleted_at AS reply_deleted,r.user_id=? AS reply_mine,
  json_object('emoji',COALESCE(av.emoji,''),
    'photo',CASE WHEN av.photo<>'' THEN '/api/groups/'||m.group_id||'/member-avatar?member='||sender.rowid ELSE '' END,
    'frame',json(NULLIF(av.frame,''))) AS sender_avatar,
  (SELECT json_group_array(json_object('reaction',COALESCE(x.emoji,x.reaction),'name',COALESCE(NULLIF(xp.name,''),'ACS member'),'mine',x.user_id=?))
    FROM group_message_reactions x LEFT JOIN profiles xp ON xp.user_id=x.user_id WHERE x.message_id=m.id) AS reaction_data`;
const messageTable=`messages m LEFT JOIN profiles p ON p.user_id=m.user_id
  LEFT JOIN members sender ON sender.group_id=m.group_id AND sender.user_id=m.user_id
  LEFT JOIN profile_avatars av ON av.user_id=sender.user_id
  LEFT JOIN group_prayers prayer ON prayer.id=m.fellowship_id AND prayer.group_id=m.group_id AND m.deleted_at IS NULL
  LEFT JOIN group_polls poll ON poll.id=m.fellowship_id AND poll.group_id=m.group_id AND m.deleted_at IS NULL
  LEFT JOIN messages r ON r.id=m.reply_to AND r.group_id=m.group_id`;

function presentGroupMessage({sender_avatar,prayer_id,prayer_answered_at,prayer_counts,poll_id,poll_options,poll_votes,poll_question,poll_deadline,poll_blind,poll_revealed_at,poll_multiple,poll_members_edit,poll_revision,fellowship_id,reading_celebration,...message}){
  return {...presentMessage(message),senderAvatar:JSON.parse(sender_avatar),
    ...(reading_celebration?{readingCelebration:true,name:'Reading plan'}:{}),
    ...(fellowship_id&&message.deleted_at===null?{fellowship:poll_id?'poll':'prayer'}:{}),
    ...(prayer_id?{prayer:{id:prayer_id,answeredAt:prayer_answered_at,canMarkAnswered:!!message.mine,...JSON.parse(prayer_counts)}}:{}),
    ...(poll_id?{poll:{id:poll_id,options:JSON.parse(poll_options),...pollResults(poll_blind,poll_deadline,JSON.parse(poll_votes),poll_revealed_at),question:poll_question,deadline:poll_deadline,multiple:!!poll_multiple,membersEdit:!!poll_members_edit,revision:poll_revision,mine:!!message.mine,canEdit:!!message.mine||!!poll_members_edit}}:{})};
}

async function chatPeople(db,id,user){
  const {results}=await db.prepare(`SELECT m.user_id AS id,${displayName} AS name
    FROM members m JOIN (${communityUsersSQL}) c USING(user_id) LEFT JOIN profiles p USING(user_id)
    WHERE m.group_id=? AND m.user_id<>? ORDER BY m.user_id`).bind(id,user).all();
  return results;
}

export async function groupChatRoute(request,env,ctx,identity,group,action) {
  if(!group.joined)throw membership();
  const {DB:db}=env;
  const {userId:user}=identity;
  const id=group.id;
  const method=request.method;
  const context={
    id,user,db,group,administrator:Boolean(identity.email&&identity.admin),
    guard(now=Date.now()){
      return {sql:`EXISTS(SELECT 1 FROM members WHERE group_id=? AND user_id=?)
        AND EXISTS(SELECT 1 FROM account_sessions WHERE token_hash=? AND user_id=? AND expires>?)
        AND EXISTS(SELECT 1 FROM (${communityUsersSQL}) WHERE user_id=?)`,
      params:[id,user,identity.tokenHash,user,now,user]};
    },
    messages(where){
      return db.prepare(`SELECT ${columns} FROM ${messageTable} WHERE m.group_id=? ${where}`);
    },
    messageParams:[user,user,user,user,user,id]
  };
  if(action==='pins'||action==='pin'){
    if(action==='pin'&&method==='POST'&&!group.leader)throw new RequestError('Group leader access required.',403);
    return chatPins(request,db,{type:'group',threadId:id,legacy:action==='pin',authorize:()=>{
      const {sql,params}=context.guard();
      return {sql:sql+' AND EXISTS(SELECT 1 FROM group_leaders WHERE group_id=? AND user_id=?)',params:[...params,id,user]};
    }});
  }
  if(action==='attachment'&&['GET','HEAD'].includes(method)){
    const messageId=messageCursor(request,'message');
    const {sql,params}=context.guard();
    const row=await db.prepare(`SELECT attachment_key AS key,attachment_mime AS mime,attachment_size AS size
      FROM messages WHERE group_id=? AND id=? AND attachment_key IS NOT NULL AND deleted_at IS NULL AND ${sql}`)
      .bind(id,messageId,...params).first();
    if(!row||!env.MEDIA_BUCKET)throw missing();
    return serveMediaFile(request,env.MEDIA_BUCKET,row.key,row,'Attachment unavailable.');
  }
  if(action==='read'&&method==='POST'){
    const {through,id:legacyId}=await payload(request);
    const messageId=through??Number(legacyId);
    if(!Number.isSafeInteger(messageId)||messageId<1)throw missing();
    const {sql,params}=context.guard();
    const [result]=await db.batch([db.prepare(`INSERT INTO group_reads(group_id,user_id,last_id)
      SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM messages WHERE group_id=? AND id=?) AND ${sql}
      ON CONFLICT(group_id,user_id) DO UPDATE SET last_id=MAX(last_id,excluded.last_id)`)
      .bind(id,user,messageId,id,messageId,...params),
      chatInboxRead(db,user,'#messages/'+id,messageId,'EXISTS(SELECT 1 FROM messages WHERE group_id=? AND id=?) AND '+sql,[id,messageId,...params])]);
    if(!result.meta.changes)throw missing();
    return json({ok:true});
  }
  if(action==='notifications'&&method==='PUT'){
    const {muted}=await payload(request);
    if(typeof muted!=='boolean')throw new RequestError('Choose whether to mute notifications.');
    const {sql,params}=context.guard();
    const save=db.prepare(`INSERT INTO group_notification_preferences(group_id,user_id,muted)
      SELECT ?,?,? WHERE ${sql} ON CONFLICT(group_id,user_id) DO UPDATE SET muted=excluded.muted`)
      .bind(id,user,Number(muted),...params);
    const [result]=muted?await db.batch([save,db.prepare(`DELETE FROM push_retries
      WHERE category='messages' AND scope_id=? AND user_id=? AND ${sql}`).bind(id,user,...params)]):[await save.run()];
    if(!result.meta.changes)throw membership();
    return json({muted});
  }
  if(action==='message')return mutate(request,env,ctx,context);
  if(action==='messages'&&method==='GET')return loadThread(request,context);
  if(action==='messages'&&method==='POST')return send(request,env,ctx,context);
  throw new RequestError('Invalid method.',405);
}

async function loadThread(request,{db,id,user,group,messages,messageParams}) {
  const before=messageCursor(request),after=messageCursor(request,'after'),since=messageCursor(request,'since',true);
  if(before!==null&&after!==null)throw new RequestError('Choose one page cursor.');
  // Read the revision first so edits concurrent with this response remain eligible for the next delta.
  const state=await db.prepare(`SELECT COALESCE((SELECT revision FROM group_chat_revisions WHERE group_id=?),0) AS revision,
    (SELECT MAX(m.id) FROM messages m WHERE m.group_id=? AND m.user_id<>? AND m.deleted_at IS NULL AND m.id>
      COALESCE((SELECT last_id FROM group_reads WHERE group_id=? AND user_id=?),0)) AS newest_unread`)
    .bind(id,id,user,id,user).first();
  const cursor=after??before;
  const comparator=after!==null?'>':'<';
  const order=after!==null?'ASC':'DESC';
  const [{results},{pins},changed,people]=await Promise.all([
    messages(`${cursor===null?'':'AND m.id'+comparator+'?'} ORDER BY m.id ${order} LIMIT 81`)
      .bind(...messageParams,...(cursor===null?[]:[cursor])).all(),
    listChatPins(db,'group',id,1),
    since!==null&&since<state.revision?messages('AND m.revision>? AND m.revision<=? ORDER BY m.revision LIMIT 81')
      .bind(...messageParams,since,state.revision).all():{results:[]},
    chatPeople(db,id,user)
  ]);
  const hasMore=results.length>80;
  if(hasMore)results.pop();
  const nextBefore=hasMore&&after===null?results.at(-1).id:null;
  if(after===null)results.reverse();
  const pending=changed.results.length>80;
  if(pending)changed.results.pop();
  return json({peer:{name:group.title,photo:group.has_picture?'/api/groups/'+id+'/picture':'',unread:state.newest_unread!==null,newestUnread:state.newest_unread,
    notificationsMuted:Boolean(group.notifications_muted),canAddMembers:group.canAddMembers,canEditSettings:group.canEditSettings},
    mentionChoices:publicMentions(mentionChoices(people)),messages:results.map(presentGroupMessage),
    pinned:pins[0]?{id:pins[0].id,body:pins[0].body}:null,canPin:Boolean(group.leader),nextBefore,
    hasMore:after!==null&&hasMore,updates:changed.results.map(presentGroupMessage),
    revision:pending?changed.results.at(-1).revision:state.revision,hasMoreUpdates:pending});
}

async function mutate(request,env,ctx,{db,id,user,guard,messages,messageParams}) {
  const messageId=messageCursor(request,'message');
  if(messageId===null)throw missing();
  const item=()=>messages('AND m.id=?').bind(...messageParams,messageId).first();
  if(request.method==='GET'){
    const row=await item();
    if(!row)throw missing();
    return json({message:presentGroupMessage(row)});
  }
  if(!['PATCH','DELETE','PUT'].includes(request.method))throw new RequestError('Invalid method.',405);
  await communityLimit(request,db,user,'group-message-interaction',100,500);
  const now=Date.now();
  const {sql,params}=guard(now);
  const target=`group_id=? AND id=? AND ${sql}`;
  const targetParams=[id,messageId,...params];
  let result,notifyReaction=false;
  if(request.method==='PATCH'){
    const {body,expectedBody=null}=await payload(request);
    const text=typeof body==='string'?body:'';
    if(!text.trim()||text.length>1000)throw new RequestError('Enter a message of 1–1000 characters.');
    if(expectedBody!==null&&(typeof expectedBody!=='string'||expectedBody.length>1000))throw new RequestError('Invalid original message.');
    const mentions=mentionRanges(text.includes('@')?matchMentions(text,await chatPeople(db,id,user)):[]);
    result=await db.prepare(`UPDATE messages SET body=?,mentions=CASE WHEN body<>? THEN ? ELSE mentions END,edited_at=CASE WHEN body<>? THEN ? ELSE edited_at END
      WHERE ${target} AND user_id=? AND deleted_at IS NULL AND attachment_key IS NULL AND fellowship_id IS NULL AND (? IS NULL OR body=?)`)
      .bind(text,text,mentions,text,now,...targetParams,user,expectedBody,expectedBody).run();
    if(expectedBody!==null&&!result.meta.changes)throw new RequestError('This message changed or is unavailable. Open the latest message before editing it.',409);
  }else if(request.method==='DELETE'){
    result=await db.prepare(`UPDATE messages SET body='',mentions='[]',attachment_key=NULL,attachment_mime=NULL,attachment_size=NULL,
      attachment_duration=NULL,edited_at=NULL,reply_to=NULL,deleted_at=COALESCE(deleted_at,?)
      WHERE ${target} AND user_id=?`).bind(now,...targetParams,user).run();
  }else{
    const {reaction}=await payload(request);
    const exists=`SELECT 1 FROM messages WHERE ${target} AND deleted_at IS NULL AND user_id<>'${readingCelebrationSender}'`;
    if(reaction===null){
      if(!await db.prepare(exists).bind(...targetParams).first())throw missing();
      await db.prepare(`DELETE FROM group_message_reactions WHERE message_id=? AND user_id=? AND EXISTS(${exists})`)
        .bind(messageId,user,...targetParams).run();
    }else{
      const [preset,emoji]=reactionFields(reaction);
      notifyReaction=true;
      result=await db.prepare(`INSERT INTO group_message_reactions(message_id,user_id,reaction,emoji) SELECT ?,?,?,? WHERE EXISTS(${exists})
        ON CONFLICT(message_id,user_id) DO UPDATE SET reaction=excluded.reaction,emoji=excluded.emoji`)
        .bind(messageId,user,preset,emoji,...targetParams).run();
    }
  }
  if(result&&!result.meta.changes)throw missing();
  const row=await item();
  if(!row)throw missing();
  if(notifyReaction&&!row.mine){
    const sender=await db.prepare('SELECT user_id FROM messages WHERE group_id=? AND id=? AND deleted_at IS NULL').bind(id,messageId).first();
    if(sender)ctx.waitUntil(sendTargetedNotice(env,'messages',{user:sender.user_id,groupId:id,deliveryCategory:'reactions'},
      {title:'New group message reaction',body:'Someone reacted to your message.',path:'#messages/'+id+'/'+messageId,tag:'group-reaction-'+messageId},
      'group-reaction:'+messageId+':'+user).catch(()=>console.warn('Group reaction notification failed.')));
  }
  return json({message:presentGroupMessage(row)});
}

async function send(request,env,ctx,{db,id,user,guard,group,administrator}) {
  await communityLimit(request,db,user,'group-message-send',20,120);
  const {body,replyTo,clientToken,attachment,file,duration}=await readChatMessage(request,env,{prefix:'group-message-'});
  const retry=()=>clientToken&&db.prepare('SELECT id FROM messages WHERE group_id=? AND user_id=? AND client_token=?')
    .bind(id,user,clientToken).first();
  const previous=await retry();
  if(previous)return json({ok:true,id:previous.id},201);
  const validReply=()=>replyTo===null||db.prepare('SELECT 1 FROM messages WHERE group_id=? AND id=?').bind(id,replyTo).first();
  if(!await validReply())throw new RequestError('Reply target not found.',404);
  const mentions=body.includes('@')?matchMentions(body,await chatPeople(db,id,user)):[];
  let staged=false;
  const discard=()=>db.prepare('DELETE FROM group_message_uploads WHERE attachment_key=?').bind(attachment.key).run();
  try{
    if(attachment){
      const {sql,params}=guard();
      if(!await db.prepare(`SELECT 1 WHERE ${sql}`).bind(...params).first())throw membership();
      await db.prepare('INSERT INTO group_message_uploads(attachment_key,purge_after) VALUES (?,?)')
        .bind(attachment.key,Date.now()+3600000).run();
      staged=true;
      await env.MEDIA_BUCKET.put(attachment.key,await file.arrayBuffer(),{httpMetadata:{contentType:attachment.mime}});
    }
    const now=Date.now();
    const {sql,params}=guard(now);
    const key=attachment?.key??null;
    const result=await db.prepare(`INSERT INTO messages(group_id,user_id,body,mentions,created,reply_to,client_token,
      attachment_key,attachment_mime,attachment_size,attachment_duration)
      SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE ${sql}
      AND (? IS NULL OR EXISTS(SELECT 1 FROM messages WHERE group_id=? AND id=?))
      AND (? IS NULL OR EXISTS(SELECT 1 FROM group_message_uploads WHERE attachment_key=? AND purge_after>?))
      AND (SELECT COUNT(*) FROM messages WHERE group_id=? AND user_id=? AND created>?)<?
      ON CONFLICT(user_id,client_token) DO NOTHING RETURNING id`).bind(
      id,user,body,mentionRanges(mentions),now,replyTo,clientToken,key,attachment?.mime??null,attachment?.size??null,duration,...params,
      replyTo,id,replyTo,key,key,now,id,user,now-60000,administrator?60:10).first();
    if(!result){
      const existing=await retry();
      if(!existing){
        if(!await db.prepare(`SELECT 1 WHERE ${sql}`).bind(...params).first())throw membership();
        if(!await validReply())throw new RequestError('Reply target not found.',404);
        throw new RequestError('Please wait a moment before sending another message.',429);
      }
      if(staged)await discard();
      return json({ok:true,id:existing.id},201);
    }
    staged=false;
    const profile=await db.prepare('SELECT name FROM profiles WHERE user_id=?').bind(user).first();
    const mentionAll=mentions.some(match=>match.all);
    const mentioned=[...new Set(mentions.map(match=>match.id).filter(Boolean))];
    const reply=replyTo!==null&&await db.prepare('SELECT user_id FROM messages WHERE group_id=? AND id=? AND deleted_at IS NULL').bind(id,replyTo).first();
    queuePush(ctx,env,'messages',{groupId:id,sender:user,mentionAll,mentioned,replyUser:reply?.user_id},group.title,(profile?.name??'ACS member')+': '+body,
      '#messages/'+id+'/'+result.id,'acs-message-'+id);
    return json({ok:true,id:result.id},201);
  }catch(error){
    if(staged)await discard().catch(()=>console.error('Group message upload cleanup could not be queued.'));
    throw error;
  }
}
