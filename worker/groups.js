import {emailNotice} from './notification-email.js';
import { RequestError } from './common.js';
import { json,short,groupId,payload } from './http.js';
import { communityLimit } from './rate-limits.js';
import { groupChatRoute } from './group-chat.js';
import { profilePhotoResponse,viewProfilePhoto } from './profile.js';
import { validateMediaHeader } from './upload-validation.js';
import { accountEmail } from './accounts.js';
import { communityUsersSQL } from './community-membership.js';
import {sendTargetedNotice} from './notifications.js';
import {fellowshipHistory} from './group-fellowship-history.js';
import {prayerCounts,respondToPrayer,setPrayerAnswered} from './group-prayers.js';
import {createPoll,editPoll,votePoll,presentPoll,pollVoteRows} from './group-polls.js';
import {groupReadingStats} from './group-reading-stats.js';

const allowed={
  kind:['Bible reading','Prayer','Foundations','Life-study','Morning revival','Topical reading'],
  language:['English','中文','Español','Other'],
  venue:['In person','Phone','Zoom','Google Meet','WeChat','Other'],
  zone:['America/New_York','America/Chicago','America/Denver','America/Los_Angeles','UTC'],
  visibility:['listed','invite']
};
// Zero represents an unlimited group in the existing non-null capacity column.
function groupCapacity(value){
  if(value===null)return 0;
  const capacity=typeof value==='string'||typeof value==='number'?Number(value):NaN;
  if(!Number.isSafeInteger(capacity)||capacity<2)throw new RequestError('Enter a group size of at least 2 or choose No limit.');
  return capacity;
}
const pictureLimit=256*1024;
const groupPayloadLimit=Math.ceil(pictureLimit/3)*4+8192;

async function groupPicture(value) {
  if(value===undefined||value===null)return value;
  const image=typeof value==='string'&&/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if(!image)throw new RequestError('Choose a JPEG, PNG or WebP group picture.');
  const [,mime,photo]=image;
  let bytes;
  try{bytes=Uint8Array.from(atob(photo),character=>character.charCodeAt(0));}
  catch{throw new RequestError('This group picture could not be read.');}
  if(!bytes.length||bytes.length>pictureLimit)throw new RequestError('Group pictures must be 256 KB or smaller.',413);
  await validateMediaHeader(new Blob([bytes],{type:mime}));
  return {mime,photo};
}

function groupDetails(data) {
  const title=short(data.title,60);
  if (!title) throw new RequestError('Enter a group name.');
  return {title,intro:short(data.intro,350)};
}

function groupVisibility(value){
  if(!allowed.visibility.includes(value))throw new RequestError('Choose a valid discoverability setting.');
  return value;
}

function groupLock(value){
  if(typeof value!=='boolean')throw new RequestError('Choose whether the group requires approval.');
  return value;
}

function groupBody(data) {
  const g={...groupDetails(data),plan:short(data.plan,160),venueInfo:short(data.venueInfo,250),
    startDate:short(data.startDate,10),time:short(data.time,5),minutes:Number(data.minutes??0),
    capacity:groupCapacity(data.capacity===undefined?6:data.capacity),visibility:groupVisibility(data.visibility??'listed'),
    locked:groupLock(data.locked===undefined?false:data.locked),
    days:Array.isArray(data.days)?[...new Set(data.days)].sort():[]};
  if (data.days!=null&&!Array.isArray(data.days)) throw new RequestError('Choose valid meeting days.');
  for (const field of ['kind','language','venue','zone']) {
    g[field]=data[field]??'';
    if (g[field]!==''&&!allowed[field].includes(g[field])) throw new RequestError('Select a valid '+field+'.');
  }
  if (g.days.length||g.startDate||g.time||g.zone||g.minutes!==0) {
    if (!g.days.length||!g.days.every(n=>Number.isInteger(n)&&n>=0&&n<=6)||
        !/^\d{4}-\d{2}-\d{2}$/.test(g.startDate)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(g.time)||
        !g.zone||![15,20,30,45,60,90].includes(g.minutes)) {
      throw new RequestError('Choose valid meeting days, date, time, time zone, and duration.');
    }
    const date=new Date(g.startDate+'T00:00:00Z');
    if (!Number.isFinite(date.valueOf())||date.toISOString().slice(0,10)!==g.startDate) throw new RequestError('Enter a valid start date.');
  }
  return g;
}

const leaderCheck='EXISTS (SELECT 1 FROM group_leaders WHERE group_id=groups.id AND user_id=?)';
const hasGroupSpace='(capacity=0 OR (SELECT COUNT(*) FROM members WHERE group_id=groups.id)<capacity)';
const memberPermission=field=>`EXISTS (SELECT 1 FROM members actor WHERE actor.group_id=groups.id AND actor.user_id=?
  AND (EXISTS (SELECT 1 FROM group_leaders WHERE group_id=actor.group_id AND user_id=actor.user_id)
    OR EXISTS (SELECT 1 FROM group_member_permissions WHERE group_id=actor.group_id AND ${field}=1)))`;
const unlocked='NOT EXISTS(SELECT 1 FROM group_locks WHERE group_id=groups.id)';
const listedPicture="g.visibility='listed' AND NOT EXISTS(SELECT 1 FROM group_locks WHERE group_id=g.id)";
const groupFields=`g.*,
  EXISTS(SELECT 1 FROM group_locks WHERE group_id=g.id) AS locked,
  (SELECT plan_id FROM reading_plan_groups WHERE group_id=g.id) AS reading_plan_id,
  (SELECT COUNT(*) FROM members WHERE group_id=g.id) AS count,
  EXISTS(SELECT 1 FROM group_pictures WHERE group_id=g.id) AS has_picture,
  EXISTS(SELECT 1 FROM members WHERE group_id=g.id AND user_id=?) AS joined,
  EXISTS(SELECT 1 FROM group_leaders WHERE group_id=g.id AND user_id=?) AS leader,
  EXISTS(SELECT 1 FROM group_member_permissions WHERE group_id=g.id AND add_members=1) AS members_can_add,
  EXISTS(SELECT 1 FROM group_member_permissions WHERE group_id=g.id AND edit_settings=1) AS members_can_edit,
  EXISTS(SELECT 1 FROM group_notification_preferences WHERE group_id=g.id AND user_id=? AND muted=1) AS notifications_muted`;
const avatars=(route,filter)=>`(
  SELECT json_group_array(json_object(
    'name',COALESCE(p.name,''),'emoji',COALESCE(a.emoji,''),
    'photo',CASE WHEN a.photo<>'' THEN '/api/groups/'||g.id||'/${route}?member='||m.rowid ELSE '' END,
    'frame',json(NULLIF(a.frame,''))
  ) ORDER BY m.joined,m.rowid) FROM members m LEFT JOIN profiles p USING(user_id) LEFT JOIN profile_avatars a USING(user_id)
  WHERE m.group_id=g.id AND ${filter}
)`;
const expose=g=>g.locked&&!g.joined?{id:g.id,title:g.title,visibility:g.visibility,locked:true,joined:false}:({
  locked:Boolean(g.locked),
  readingPlanId:g.reading_plan_id??null,id:g.id,title:g.title,kind:g.kind,language:g.language,plan:g.plan,intro:g.intro,
  days:JSON.parse(g.days),startDate:g.start_date,time:g.time,zone:g.zone,minutes:g.minutes,
  venue:g.venue,venueInfo:g.joined?g.venue_info:'',capacity:g.capacity||null,seats:g.capacity?g.capacity-g.count:null,
  visibility:g.visibility,joined:Boolean(g.joined),memberCount:Number(g.count??0),
  notificationsMuted:Boolean(g.notifications_muted),
  picture:g.has_picture&&(g.joined||g.visibility==='listed')?'/api/groups/'+g.id+'/picture':''
});
async function getGroup(db,id,user) {
  if (!groupId.test(id)) throw new RequestError('This group does not exist.',404);
  const g=await db.prepare('SELECT '+groupFields+' FROM groups g WHERE g.id=?').bind(user,user,user,id).first();
  if (!g||(g.visibility==='staff'&&!g.joined)) throw new RequestError('This group does not exist.',404);
  return {...g,canAddMembers:Boolean(g.joined&&(g.leader||!g.locked&&g.members_can_add)),
    canEditSettings:Boolean(g.joined&&(g.leader||g.members_can_edit))};
}
async function groupDetail(db,g,user) {
  const detail=expose(g);
  if(!g.joined){
    if(g.locked)detail.requested=Boolean(await db.prepare('SELECT 1 FROM group_join_requests WHERE group_id=? AND user_id=?').bind(g.id,user).first());
    return detail;
  }
  const [members,deletion]=await Promise.all([
    db.prepare(`SELECT m.user_id AS id,COALESCE(p.name,'ACS member') AS name,
      l.user_id IS NOT NULL AS leader, m.user_id=? AS mine,
      COALESCE(a.emoji,'') AS emoji, a.frame,
      CASE WHEN a.photo<>'' THEN '/api/groups/'||m.group_id||'/member-avatar?member='||m.rowid ELSE '' END AS photo
      FROM members m LEFT JOIN profiles p USING(user_id) LEFT JOIN group_leaders l USING(group_id,user_id)
      LEFT JOIN profile_avatars a USING(user_id)
      WHERE m.group_id=? ORDER BY leader DESC,m.joined,m.user_id`).bind(user,g.id).all(),
    db.prepare(`SELECT r.id,r.created,COALESCE(p.name,'ACS member') AS name,r.requested_by=? AS mine
      FROM group_deletion_requests r LEFT JOIN profiles p ON p.user_id=r.requested_by WHERE r.group_id=?`).bind(user,g.id).first()
  ]);
  if(g.locked&&g.leader){
    detail.requests=(await db.prepare(`SELECT r.id,COALESCE(NULLIF(p.name,''),'ACS member') AS name
      FROM group_join_requests r LEFT JOIN profiles p USING(user_id)
      WHERE r.group_id=? ORDER BY r.created,r.id`).bind(g.id).all()).results;
  }
  return {...detail,leader:Boolean(g.leader),canAddMembers:g.canAddMembers,canEditSettings:g.canEditSettings,
    membersCanAdd:Boolean(g.members_can_add),membersCanEdit:Boolean(g.members_can_edit),members:members.results.map(member=>({...member,frame:member.frame?JSON.parse(member.frame):null})),deletion};
}

async function manageGroup(db,g,user,action,data) {
  const {membersCanAdd,membersCanEdit}=data;
  const setPermissions=action==='details'&&(membersCanAdd!==undefined||membersCanEdit!==undefined);
  const leaderSettings=setPermissions||data.locked!==undefined;
  if (!g.leader&&(action!=='details'||leaderSettings)) throw new RequestError('Group leader access required.',403);
  let result;
  if (action==='details') {
    if (!g.canEditSettings) throw new RequestError('You do not have permission to edit this group.',403);
    if ([membersCanAdd,membersCanEdit].some(value=>value!==undefined&&typeof value!=='boolean')) {
      throw new RequestError('Choose valid group member permissions.');
    }
    const {title,intro}=groupDetails(data);
    const visibility=data.visibility===undefined?null:groupVisibility(data.visibility);
    const locked=data.locked===undefined?undefined:groupLock(data.locked);
    const capacity=data.capacity===undefined?null:groupCapacity(data.capacity);
    if (capacity&&capacity<g.count) throw new RequestError('Group size cannot be smaller than the current membership.',409);
    const picture=await groupPicture(data.picture);
    const editor=leaderSettings?leaderCheck:memberPermission('edit_settings');
    const details=db.prepare(`UPDATE groups SET title=?,intro=?,capacity=COALESCE(?,capacity),visibility=COALESCE(?,visibility) WHERE id=? AND ${editor}
      AND (COALESCE(?,0)=0 OR (SELECT COUNT(*) FROM members WHERE group_id=groups.id)<=?)`).bind(title,intro,capacity,visibility,g.id,user,capacity,capacity);
    const writes=[details];
    const authorized=`EXISTS(SELECT 1 FROM groups WHERE id=? AND title=? AND intro=? AND capacity=COALESCE(?,capacity) AND visibility=COALESCE(?,visibility) AND ${editor}
      AND (groups.capacity=0 OR (SELECT COUNT(*) FROM members WHERE group_id=groups.id)<=groups.capacity))`;
    const current=[g.id,title,intro,capacity,visibility,user];
    if(locked!==undefined){
      writes.push(locked
        ?db.prepare(`INSERT OR IGNORE INTO group_locks(group_id) SELECT ? WHERE ${authorized}`).bind(g.id,...current)
        :db.prepare(`DELETE FROM group_locks WHERE group_id=? AND ${authorized}`).bind(g.id,...current));
    }
    if(picture!==undefined){
      const updatePicture=picture
        ?db.prepare(`INSERT INTO group_pictures(group_id,mime,photo) SELECT ?,?,? WHERE ${authorized}
          ON CONFLICT(group_id) DO UPDATE SET mime=excluded.mime,photo=excluded.photo`).bind(g.id,picture.mime,picture.photo,...current)
        :db.prepare(`DELETE FROM group_pictures WHERE group_id=? AND ${authorized}`).bind(g.id,...current);
      writes.push(updatePicture);
    }
    if(setPermissions){
      const add=membersCanAdd===undefined?null:Number(membersCanAdd);
      const edit=membersCanEdit===undefined?null:Number(membersCanEdit);
      writes.push(db.prepare(`INSERT INTO group_member_permissions(group_id,add_members,edit_settings)
        SELECT ?,COALESCE(?,0),COALESCE(?,0) WHERE ${authorized}
        ON CONFLICT(group_id) DO UPDATE SET add_members=COALESCE(?,add_members),edit_settings=COALESCE(?,edit_settings)`)
        .bind(g.id,add,edit,...current,add,edit));
    }
    if(writes.length===1)result=await details.run();
    else [result]=await db.batch(writes);
  } else {
    const target=data.member;
    if (typeof target!=='string'||!groupId.test(target)||target===user) {
      throw new RequestError('Choose another current group member.');
    }
    if(action==='remove-member'){
      result=await db.prepare(`DELETE FROM members WHERE group_id=? AND user_id=?
        AND EXISTS (SELECT 1 FROM group_leaders WHERE group_id=? AND user_id=?)`).bind(g.id,target,g.id,user).run();
    }else if(typeof data.leader!=='boolean'){
      throw new RequestError('Choose another current member and a leadership role.');
    }else{
      result=data.leader
        ? await db.prepare(`INSERT OR IGNORE INTO group_leaders (group_id,user_id)
            SELECT group_id,user_id FROM members WHERE group_id=? AND user_id=?
            AND EXISTS (SELECT 1 FROM group_leaders WHERE group_id=? AND user_id=?)`).bind(g.id,target,g.id,user).run()
        : await db.prepare(`DELETE FROM group_leaders WHERE group_id=? AND user_id=?
            AND EXISTS (SELECT 1 FROM group_leaders WHERE group_id=? AND user_id=?)`).bind(g.id,target,g.id,user).run();
    }
  }
  if (!result.meta.changes) throw new RequestError('Group membership, size, or permissions changed. Refresh the group and try again.',409);
  return json({ok:true});
}

async function addGroupMember(request,db,identity,g) {
  if(!g.canAddMembers)throw new RequestError('You do not have permission to add group members.',403);
  const user=identity.userId;
  await communityLimit(request,db,user,'group-add-member',10,50);
  const data=await payload(request);
  let peer=data.memberCode;
  if(peer===undefined){
    const target=await db.prepare(`SELECT user_id FROM accounts JOIN (${communityUsersSQL}) USING(user_id)
      WHERE email=?`).bind(accountEmail(data.email)).first();
    peer=target?.user_id;
  }else if(typeof peer!=='string'||!groupId.test(peer)){
    throw new RequestError('Choose a valid ACS member.');
  }
  const unavailable=()=>new RequestError('This ACS member is unavailable to add.',404);
  if(!peer||peer===user)throw unavailable();
  const add=db.prepare(`INSERT OR IGNORE INTO members(group_id,user_id,joined)
    SELECT id,?,? FROM groups WHERE id=? AND ${memberPermission('add_members')} AND (${unlocked} OR ${leaderCheck})
      AND EXISTS (SELECT 1 FROM account_sessions WHERE token_hash=? AND user_id=? AND expires>?)
      AND EXISTS (SELECT 1 FROM (${communityUsersSQL}) WHERE user_id=?)
      AND EXISTS (SELECT 1 FROM (${communityUsersSQL}) WHERE user_id=?)
      AND NOT EXISTS (SELECT 1 FROM direct_message_blocks
        WHERE (blocker=? AND blocked=?) OR (blocker=? AND blocked=?))
      AND ${hasGroupSpace}`)
    .bind(peer,Date.now(),g.id,user,user,identity.tokenHash,user,Date.now(),user,peer,user,peer,peer,user);
  const [result]=await db.batch([add,emailNotice(db,peer,'invitations',{title:'You were added to an ACS group',body:g.title,path:'#messages/'+g.id},crypto.randomUUID(),'changes()>0')]);
  if(result.meta.changes)return json({ok:true},201);
  const current=await getGroup(db,g.id,user);
  if(!current.canAddMembers)throw new RequestError('You do not have permission to add group members.',403);
  if(await db.prepare('SELECT 1 FROM members WHERE group_id=? AND user_id=?').bind(g.id,peer).first())return json({ok:true});
  if(current.capacity&&current.count>=current.capacity)throw new RequestError('This group is full.',409);
  throw unavailable();
}

async function deleteGroup(db,g,user,data) {
  const {operation,requestId,confirmed}=data;
  const id=g.id;
  if (!g.joined) throw new RequestError('Group membership is required.',403);
  if (operation!=='approve'&&!g.leader) throw new RequestError('Group leader access required.',403);
  if (['approve','delete-alone'].includes(operation)&&confirmed!==true) {
    throw new RequestError('Confirm that you want to permanently delete this group.');
  }
  if (['approve','cancel'].includes(operation)&&(typeof requestId!=='string'||!groupId.test(requestId))) {
    throw new RequestError('Select the current deletion request.');
  }

  let result;
  if (operation==='request') {
    result=await db.prepare(`INSERT OR IGNORE INTO group_deletion_requests (group_id,id,requested_by,created)
      SELECT group_id,?,user_id,? FROM group_leaders l WHERE group_id=? AND user_id=?
      AND EXISTS (SELECT 1 FROM members WHERE group_id=l.group_id AND user_id<>l.user_id)`)
      .bind(crypto.randomUUID(),Date.now(),id,user).run();
  } else if (operation==='cancel') {
    result=await db.prepare(`DELETE FROM group_deletion_requests WHERE group_id=? AND id=?
      AND EXISTS (SELECT 1 FROM group_leaders WHERE group_id=? AND user_id=?)`).bind(id,requestId,id,user).run();
  } else if (operation==='approve') {
    if (await db.prepare('SELECT 1 FROM group_deletion_requests WHERE group_id=? AND id=? AND requested_by=?').bind(id,requestId,user).first()) {
      throw new RequestError('Another current group member must approve this request.',403);
    }
    result=await db.prepare(`DELETE FROM groups WHERE id=?
      AND EXISTS (SELECT 1 FROM group_deletion_requests WHERE group_id=? AND id=? AND requested_by<>?)
      AND EXISTS (SELECT 1 FROM members WHERE group_id=? AND user_id=?)`).bind(id,id,requestId,user,id,user).run();
  } else if (operation==='delete-alone') {
    result=await db.prepare(`DELETE FROM groups WHERE id=?
      AND EXISTS (SELECT 1 FROM group_leaders WHERE group_id=? AND user_id=?)
      AND NOT EXISTS (SELECT 1 FROM members WHERE group_id=? AND user_id<>?)`).bind(id,id,user,id,user).run();
  } else {
    throw new RequestError('Choose a valid deletion action.');
  }
  if (!result.meta.changes) throw new RequestError('The deletion request or group membership changed. Refresh the group and try again.',409);
  return json({ok:true,deleted:operation==='approve'||operation==='delete-alone'});
}

export async function groupRoute(...args){
  try{return await handleGroupRoute(...args);}
  catch(error){
    if([error,error.cause].some(e=>e?.message?.includes('reading_plan_membership_conflict'))){
      throw new RequestError('A member can belong to only one group for this reading plan. Leave the current group before joining another.',409);
    }
    throw error;
  }
}
async function handleGroupRoute(request,env,ctx,identity,handle,id,action,bibleAsset) {
  const user=identity.userId;
  const db=env.DB;
  const method=request.method;
  if (handle==='groups') {
    if (!id&&method==='GET') {
      const params=new URL(request.url).searchParams;
      const chat=params.get('chat')==='1',planId=params.get('plan');
      const images=chat?avatars('member-avatar','m.user_id<>?'):avatars('photo',listedPicture);
      const activity=chat?`, COALESCE((SELECT m.created FROM messages m WHERE m.group_id=g.id ORDER BY m.id DESC LIMIT 1),g.created) AS chat_activity`:'';
      const {results}=await db.prepare(`SELECT ${groupFields}, ${images} AS avatars${activity} FROM groups g
        WHERE (${chat?'joined':"g.visibility='listed' OR joined"}) ${planId?'AND g.id IN (SELECT group_id FROM reading_plan_groups WHERE plan_id=?)':''} ORDER BY joined DESC,g.created DESC LIMIT 250`)
        .bind(...(chat?[user,user,user,user]:[user,user,user]),...(planId?[planId]:[])).all();
      const joined=results.filter(g=>g.joined).map(g=>g.id);
      const unread=new Map();
      // Batch the counts rather than issuing a separate D1 query for every group.
      for(let i=0;i<joined.length;i+=80){
        const ids=joined.slice(i,i+80);
        const {results:counts}=await db.prepare('SELECT m.group_id,COUNT(*) AS n FROM messages m LEFT JOIN group_reads r ON r.group_id=m.group_id AND r.user_id=? WHERE m.user_id<>? AND m.deleted_at IS NULL AND m.id>COALESCE(r.last_id,0) AND m.group_id IN ('+ids.map(()=>'?').join(',')+') GROUP BY m.group_id').bind(user,user,...ids).all();
        for(const row of counts)unread.set(row.group_id,row.n);
      }
      return json({groups:results.map(g=>({...expose(g),avatars:g.avatars?JSON.parse(g.avatars):[],unread:unread.get(g.id)??0,
        ...(chat?{chatActivity:g.chat_activity}:{})}))});
    }
    if (!id&&method==='POST') {
      const data=await payload(request,groupPayloadLimit);
      const g=groupBody(data);
      await communityLimit(request,db,user,'group-create',5,40);
      const count=await db.prepare('SELECT COUNT(*) AS count FROM groups WHERE owner=?').bind(user).first();
      if (count.count>=25) throw new RequestError('This profile has reached its group limit.',429);
      const selected=data.memberCodes??[];
      if(!Array.isArray(selected)||selected.some(id=>typeof id!=='string'||!groupId.test(id)||id===user)||new Set(selected).size!==selected.length||(g.capacity&&selected.length>=g.capacity))throw new RequestError('Choose valid members within the group capacity.');
      const eligible=`SELECT user_id FROM (${communityUsersSQL}) WHERE user_id=? AND NOT EXISTS(SELECT 1 FROM direct_message_blocks WHERE (blocker=? AND blocked=?) OR (blocker=? AND blocked=?))`;
      for(const peer of selected){
        if(!await db.prepare(eligible).bind(peer,user,peer,peer,user).first())throw new RequestError('A selected member is unavailable to add.',404);
      }
      const newId=crypto.randomUUID();
      const now=Date.now();
      const picture=await groupPicture(data.picture);
      const writes=[
        db.prepare('INSERT INTO groups VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(newId,g.title,g.kind,g.language,g.plan,g.intro,JSON.stringify(g.days),g.startDate,g.time,g.zone,g.minutes,g.venue,g.venueInfo,g.visibility,g.capacity,user,now),
        db.prepare('INSERT INTO members VALUES (?,?,?)').bind(newId,user,now)
      ];
      if(g.locked)writes.push(db.prepare('INSERT INTO group_locks(group_id) VALUES(?)').bind(newId));
      if(data.readingPlanId!==undefined){
        const plan=data.readingPlanId;
        const exists=typeof plan==='string'&&(plan==='get-rooted'||
          plan.startsWith('preset:')&&await db.prepare('SELECT 1 FROM reading_plans WHERE id=?').bind(plan.slice(7)).first()||
          plan.startsWith('custom:')&&await db.prepare("SELECT 1 FROM account_content WHERE user_id=? AND kind='reading-plan' AND item=?").bind(user,plan).first());
        if(!exists)throw new RequestError('This reading plan is unavailable. Sync your plan before starting a group.');
        writes.splice(1,0,db.prepare('INSERT INTO reading_plan_groups(group_id,plan_id) VALUES(?,?)').bind(newId,plan));
      }
      for(const peer of selected)writes.push(db.prepare(`INSERT INTO members(group_id,user_id,joined) VALUES (?,(${eligible}),?)`).bind(newId,peer,user,peer,peer,user,now));
      for(const peer of selected)writes.push(emailNotice(db,peer,'invitations',{title:'You were added to an ACS group',body:g.title,path:'#messages/'+newId},crypto.randomUUID()));
      if(picture)writes.push(db.prepare('INSERT INTO group_pictures VALUES (?,?,?)').bind(newId,picture.mime,picture.photo));
      await db.batch(writes);
      return json({id:newId},201);
    }
    if (id) {
      if(action==='picture'&&['GET','HEAD'].includes(method)){
        if(!groupId.test(id))throw new RequestError('Group picture unavailable.',404);
        const row=await db.prepare(`SELECT p.mime,p.photo FROM group_pictures p JOIN groups g ON g.id=p.group_id
          WHERE g.id=? AND ((${listedPicture}) OR EXISTS(SELECT 1 FROM members m WHERE m.group_id=g.id AND m.user_id=?))`)
          .bind(id,user).first();
        return profilePhotoResponse(row,method);
      }
      if (['photo','member-avatar'].includes(action)&&['GET','HEAD'].includes(method)) {
        const member=Number(new URL(request.url).searchParams.get('member'));
        if (!groupId.test(id)||!Number.isSafeInteger(member)||member<1) throw new RequestError('Profile photo unavailable.',404);
        const visibility=action==='photo'?listedPicture
          :'EXISTS (SELECT 1 FROM members WHERE group_id=g.id AND user_id=?)';
        const row=await db.prepare(`SELECT a.photo,a.mime,o.object_key,o.mime AS original_mime,o.size FROM members m JOIN groups g ON g.id=m.group_id
          JOIN profile_avatars a ON a.user_id=m.user_id LEFT JOIN profile_photo_originals o ON o.user_id=a.user_id
          WHERE m.group_id=? AND m.rowid=? AND ${visibility} AND a.photo<>''`)
          .bind(...(action==='photo'?[id,member]:[id,member,user])).first();
        return action==='member-avatar'?viewProfilePhoto(request,env,row):profilePhotoResponse(row,method);
      }
      const g=await getGroup(db,id,user);
      if (!action&&method==='GET') return json(await groupDetail(db,g,user));
      if(action==='email-invite'&&method==='POST'){
        if(!g.canAddMembers)throw new RequestError('You do not have permission to invite members.',403);
        await communityLimit(request,db,user,'group-email-invite',10,50);
        const address=accountEmail((await payload(request)).email);
        const peer=await db.prepare(`SELECT a.user_id FROM accounts a JOIN (${communityUsersSQL}) USING(user_id)
          WHERE a.email=? AND NOT EXISTS(SELECT 1 FROM members m WHERE m.group_id=? AND m.user_id=a.user_id)
          AND NOT EXISTS(SELECT 1 FROM direct_message_blocks WHERE (blocker=? AND blocked=a.user_id) OR (blocker=a.user_id AND blocked=?))`).bind(address,id,user,user).first();
        if(peer){
          const day=Math.floor(Date.now()/86400000),key=['invite',user,id,peer.user_id,day].join(':');
          const nonce=crypto.randomUUID();
          await db.batch([
            db.prepare('INSERT OR IGNORE INTO notification_claims VALUES(?,?,?,?)').bind(key,Date.now(),peer.user_id,nonce),
            emailNotice(db,peer.user_id,'invitations',{title:'ACS small group invitation',body:g.title,path:'#invite/'+id},key,
              'EXISTS(SELECT 1 FROM notification_claims WHERE id=? AND nonce=?)',[key,nonce])
          ]);
        }
        return json({ok:true});
      }
      if(action==='reading-stats'&&method==='GET')return groupReadingStats(db,g,user,bibleAsset);
      if(action==='join-request'&&method==='POST'){
        await payload(request);
        if(g.joined)return json({joined:true});
        await communityLimit(request,db,user,'group-join-request',20,100);
        const requestId=crypto.randomUUID();
        const created=await db.prepare(`INSERT OR IGNORE INTO group_join_requests(id,group_id,user_id,created)
          SELECT ?,group_id,?,? FROM group_locks WHERE group_id=?
          AND NOT EXISTS(SELECT 1 FROM members WHERE group_id=? AND user_id=?)`).bind(requestId,user,Date.now(),id,id,user).run();
        if(created.meta.changes)ctx.waitUntil((async()=>{
          const {results}=await db.prepare('SELECT user_id FROM group_leaders WHERE group_id=?').bind(id).all();
          await Promise.all(results.map(leader=>sendTargetedNotice(env,'messages',{user:leader.user_id,groupId:id},
            {title:'Group join request',body:'Someone requested to join '+g.title+'.',path:'#messages/'+id,tag:'group-request-'+requestId},
            'group-request:'+requestId+':'+leader.user_id)));
        })().catch(()=>console.warn('Group join request notification failed.')));
        const detail=await groupDetail(db,await getGroup(db,id,user),user);
        if(!detail.joined&&!detail.requested)throw new RequestError('Group access changed. Reopen the invitation.',409);
        return json({joined:detail.joined,requested:!detail.joined});
      }
      if(action==='review-request'&&method==='POST'){
        if(!g.leader)throw new RequestError('Group leader access required.',403);
        const {requestId,approve}=await payload(request);
        if(typeof requestId!=='string'||!groupId.test(requestId)||typeof approve!=='boolean')throw new RequestError('Choose a current join request.');
        const requester=approve?await db.prepare('SELECT user_id FROM group_join_requests WHERE group_id=? AND id=?').bind(id,requestId).first():null;
        const result=approve
          ?await db.prepare(`INSERT INTO members(group_id,user_id,joined)
            SELECT g.id,r.user_id,? FROM groups g JOIN group_join_requests r ON r.group_id=g.id
            JOIN (${communityUsersSQL}) eligible ON eligible.user_id=r.user_id
            WHERE g.id=? AND r.id=? AND EXISTS(SELECT 1 FROM group_leaders WHERE group_id=g.id AND user_id=?)
            AND (g.capacity=0 OR (SELECT COUNT(*) FROM members WHERE group_id=g.id)<g.capacity)`).bind(Date.now(),id,requestId,user).run()
          :await db.prepare(`DELETE FROM group_join_requests WHERE group_id=? AND id=?
            AND EXISTS(SELECT 1 FROM group_leaders WHERE group_id=? AND user_id=?)`).bind(id,requestId,id,user).run();
        if(!result.meta.changes)throw new RequestError('The request is unavailable or the group is full. Refresh the group and try again.',409);
        if(approve&&requester)ctx.waitUntil(sendTargetedNotice(env,'messages',{user:requester.user_id,groupId:id},
          {title:'Group join request approved',body:'You can now join the conversation in '+g.title+'.',path:'#messages/'+id,tag:'group-approved-'+requestId},
          'group-approved:'+requestId+':'+requester.user_id).catch(()=>console.warn('Group approval notification failed.')));
        return json({ok:true});
      }
      if (action==='add-member'&&method==='POST') return addGroupMember(request,db,identity,g);
      if (method==='POST'&&['details','leadership','remove-member','deletion'].includes(action)) {
        const data=await payload(request,action==='details'?groupPayloadLimit:undefined);
        if(action==='details'&&data.picture!==undefined&&g.canEditSettings)await communityLimit(request,db,user,'group-picture',12,60);
        return action==='deletion'?deleteGroup(db,g,user,data):manageGroup(db,g,user,action,data);
      }
      if(action==='leave'&&method==='POST'&&g.reading_plan_id){
        await payload(request);
        const left=await db.prepare(`DELETE FROM members WHERE group_id=? AND user_id=?
          AND (NOT EXISTS(SELECT 1 FROM group_leaders WHERE group_id=? AND user_id=?)
            OR EXISTS(SELECT 1 FROM group_leaders WHERE group_id=? AND user_id<>?))`)
          .bind(id,user,id,user,id,user).run();
        if(!left.meta.changes&&g.joined)throw new RequestError('Make another member a leader before leaving, or delete the group if you are its only member.',409);
        return json({ok:true});
      }
      if (action==='join'&&method==='POST') {
        await payload(request);
        if (g.joined) return json({ok:true});
        const result=await db.prepare(`INSERT OR IGNORE INTO members(group_id,user_id,joined)
          SELECT id,?,? FROM groups WHERE id=? AND ${unlocked} AND ${hasGroupSpace}`)
          .bind(user,Date.now(),id).run();
        if (!result.meta.changes) {
          const member=await db.prepare('SELECT user_id FROM members WHERE group_id=? AND user_id=?').bind(id,user).first();
          if (!member) {
            if((await getGroup(db,id,user)).locked)throw new RequestError('A group leader must approve your request to join.',403);
            throw new RequestError('This group is full.',409);
          }
        }
        return json({ok:true});
      }
      if (action==='fellowship') {
        if(!g.joined) throw new RequestError('Join this group to access fellowship tools.',403);
        if(method==='GET') {
          if(new URL(request.url).searchParams.has('history'))return fellowshipHistory(request,db,id,user);
          const {results:prayers}=await db.prepare(`SELECT p.id,p.body,p.created,p.answered_at AS answeredAt,COALESCE(f.name,'Member') author,p.user_id=? mine,${prayerCounts("p.id","?")} AS counts FROM group_prayers p LEFT JOIN profiles f ON f.user_id=p.user_id WHERE p.group_id=? ORDER BY p.created DESC LIMIT 50`).bind(user,user,id).all();
          const {results:polls}=await db.prepare('SELECT * FROM group_polls WHERE group_id=? ORDER BY created DESC LIMIT 25').bind(id).all();
          const {results:votes}=await db.prepare(`SELECT v.poll_id,v.choice,COUNT(*) count,MAX(v.user_id=?) mine FROM (${pollVoteRows}) v JOIN group_polls p ON p.id=v.poll_id WHERE p.group_id=? GROUP BY v.poll_id,v.choice`).bind(user,id).all();
          const {results:lists}=await db.prepare('SELECT id,title,songs,created,user_id=? mine FROM group_song_lists WHERE group_id=? ORDER BY created DESC LIMIT 100').bind(user,id).all();
          return json({lists:lists.map(l=>({...l,songs:JSON.parse(l.songs),canRemove:!!l.mine||Boolean(g.leader)})),prayers:prayers.map(({counts,...p})=>({...p,response:JSON.parse(counts)})),polls:polls.map(p=>presentPoll(p,votes.filter(v=>v.poll_id===p.id).map(({choice,count,mine})=>({choice,count,mine})),user))});
        }
        if(method==='POST') {
          const d=await payload(request);
          if(['prayer','poll','song-list'].includes(d.kind))await communityLimit(request,db,user,'fellowship-create',20,150);
          if(d.kind==='prayer'){const body=short(d.body,800);if(!body)throw new RequestError('Enter a prayer request.');await db.prepare('INSERT INTO group_prayers(id,group_id,user_id,body,created) VALUES (?,?,?,?,?)').bind(crypto.randomUUID(),id,user,body,Date.now()).run();}
          else if(d.kind==='prayed'||d.kind==='undo-prayed'){await communityLimit(request,db,user,'group-message-interaction',100,500);return json({ok:true,response:await respondToPrayer(db,id,user,d)});}
          else if(d.kind==='prayer-answered'){await communityLimit(request,db,user,'group-message-interaction',100,500);await setPrayerAnswered(db,id,user,d);}
          else if(d.kind==='remove-prayer'){await db.prepare('DELETE FROM group_prayers WHERE id=? AND group_id=? AND user_id=?').bind(short(d.id,36),id,user).run();}
          else if(d.kind==='song-list'){const title=short(d.title,100),songs=d.songs;if(!title||!Array.isArray(songs)||songs.length<1||songs.length>50||songs.some(x=>typeof x!=='string'||! /^[1-9][0-9]{0,7}$/.test(x)))throw new RequestError('Enter a title and 1–50 song IDs.');await db.prepare('INSERT INTO group_song_lists VALUES (?,?,?,?,?,?)').bind(crypto.randomUUID(),id,user,title,JSON.stringify(songs),Date.now()).run();}
          else if(d.kind==='remove-song-list'){const list=await db.prepare('SELECT user_id FROM group_song_lists WHERE id=? AND group_id=?').bind(short(d.id,36),id).first();if(!list)throw new RequestError('Song list not found.',404);if(list.user_id!==user&&!g.leader)throw new RequestError('Not allowed.',403);await db.prepare('DELETE FROM group_song_lists WHERE id=? AND group_id=?').bind(d.id,id).run();}
          else if(d.kind==='poll')await createPoll(db,id,user,d);
          else if(d.kind==='edit-poll'){await communityLimit(request,db,user,'group-message-interaction',100,500);await editPoll(db,id,user,d);}
          else if(d.kind==='vote'){await communityLimit(request,db,user,'group-message-interaction',100,500);return json({ok:true,...await votePoll(db,id,user,d)});}
          else throw new RequestError('Invalid action.');return json({ok:true});
        }
      }
      if (['messages','message','attachment','read','pin','pins','notifications'].includes(action)) {
        return groupChatRoute(request,env,ctx,identity,g,action);
      }
    }
  }
  throw new RequestError('This endpoint could not be found.',404);
}
