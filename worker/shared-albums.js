import {RequestError} from './common.js';
import {json,payload,short,groupId} from './http.js';
import {isStaff} from './roles.js';
import {serveMediaFile} from './media-files.js';
import {validateMediaHeader} from './upload-validation.js';
import {communityLimit} from './rate-limits.js';
import {teamStorage} from './team-storage.js';
import {inboxChoice} from './notification-delivery.js';
import {sendPush} from './notifications.js';
import {drainMediaDeletions} from './media-cleanup.js';
import {archiveState,deleteAlbumFolder,fileNameFor,movedAlbumItem,serveAlbumOriginal,setArchived} from './album-drive.js';

// Shared albums. A staff member creates an album and adds people as viewers, contributors or managers.
// Only contributors, managers, the owner and administrators can upload. With audience 'community',
// every approved community member can also view. Albums a person cannot open answer 404.
const MiB=1048576;
export const maxSimple=90*MiB;
export const maxLarge=2*1024*MiB;
const minPart=16*MiB,day=86400000,pageSize=60,maxThumb=600*1024,maxDisplay=6*MiB,maxMembers=500;
const rank={viewer:1,contributor:2,manager:3,owner:4};
const roles=['viewer','contributor','manager'];
export const albumTypes=['image/jpeg','image/png','image/webp','image/gif','video/mp4','video/quicktime','video/webm'];
const uuid=/^[a-f0-9-]{36}$/;
const missing=()=>{throw new RequestError('Album not found.',404);};
const objectKey=id=>'album-'+id;
const thumbKey=id=>'album-thumb-'+id+'-'+crypto.randomUUID().slice(0,8);
const displayKey=id=>'album-display-'+id+'-'+crypto.randomUUID().slice(0,8);

function requireRole(access,role,message){
  if(rank[access.role]<rank[role])throw new RequestError(message,403);
  return access;
}

async function albumAccess(db,identity,id){
  if(!identity.email)throw new RequestError('Sign in to open shared albums.',401);
  if(!uuid.test(id??''))missing();
  const album=await db.prepare(`SELECT a.*,m.role AS member_role FROM shared_albums a
    LEFT JOIN shared_album_members m ON m.album_id=a.id AND m.user_id=? WHERE a.id=?`).bind(identity.userId,id).first();
  if(!album)missing();
  const role=identity.admin||album.owner_id===identity.userId?'owner':album.member_role??
    (album.audience==='community'&&identity.communityApproved?'viewer':null);
  if(!role)missing();
  return {album,role};
}

function meta(album,role,identity){
  return {id:album.id,title:album.title,description:album.description,audience:album.audience,revision:album.revision,
    cover:album.cover_item_id,createdAt:album.created_at,updatedAt:album.updated_at,role,
    owner:album.owner_id===identity.userId,canUpload:rank[role]>=rank.contributor,canManage:rank[role]>=rank.manager,
    canDelete:role==='owner',archived:Boolean(album.archived_at)};
}

const nameOf=value=>{
  const name=short(String(value??''),160).replace(/[\u0000-\u001f\\/]/g,' ').trim();
  return name||'Photo';
};
const dimension=value=>{const n=Number(value);return Number.isInteger(n)&&n>0&&n<=40000?n:null;};
const moment=value=>{const n=Number(value);return Number.isSafeInteger(n)&&n>0&&n<4102444800000?n:null;};

async function listAlbums(db,identity){
  if(!identity.email)throw new RequestError('Sign in to open shared albums.',401);
  const user=identity.userId;
  const {results}=await db.prepare(`SELECT a.id,a.title,a.description,a.audience,a.owner_id,a.updated_at,a.created_at,m.role AS member_role,
      p.name AS owner_name,
      (SELECT count(*) FROM shared_album_items i WHERE i.album_id=a.id) AS items,
      (SELECT max(created_at) FROM shared_album_items i WHERE i.album_id=a.id) AS last_added,
      c.id AS cover_id,c.mime AS cover_mime,c.thumb_key IS NOT NULL AS cover_thumb
    FROM shared_albums a
    LEFT JOIN shared_album_members m ON m.album_id=a.id AND m.user_id=?
    LEFT JOIN profiles p ON p.user_id=a.owner_id
    LEFT JOIN shared_album_items c ON c.id=coalesce(
      (SELECT id FROM shared_album_items WHERE id=a.cover_item_id AND album_id=a.id),
      (SELECT id FROM shared_album_items i WHERE i.album_id=a.id AND (i.thumb_key IS NOT NULL OR i.mime LIKE 'image/%') ORDER BY created_at DESC,id DESC LIMIT 1))
    WHERE ?=1 OR a.owner_id=? OR m.user_id IS NOT NULL OR (a.audience='community' AND ?=1)
    ORDER BY coalesce((SELECT max(created_at) FROM shared_album_items i WHERE i.album_id=a.id),a.created_at) DESC,a.id LIMIT 300`)
    .bind(user,Number(Boolean(identity.admin)),user,Number(Boolean(identity.communityApproved))).all();
  return json({canCreate:isStaff(identity),albums:results.map(row=>{
    const role=identity.admin||row.owner_id===user?'owner':row.member_role??'viewer';
    return {id:row.id,title:row.title,description:row.description,audience:row.audience,ownerName:row.owner_name||'',
      items:row.items,lastAdded:row.last_added,createdAt:row.created_at,role,canUpload:rank[role]>=rank.contributor,
      member:Boolean(row.member_role)||row.owner_id===user,
      cover:row.cover_id?{id:row.cover_id,mime:row.cover_mime,thumb:Boolean(row.cover_thumb)}:null};
  })});
}

async function people(db,id,includeViewers){
  const {results}=await db.prepare(`SELECT m.user_id,m.role,coalesce(p.name,'') AS name FROM shared_album_members m
    LEFT JOIN profiles p ON p.user_id=m.user_id WHERE m.album_id=?${includeViewers?'':" AND m.role<>'viewer'"}
    ORDER BY CASE m.role WHEN 'manager' THEN 0 WHEN 'contributor' THEN 1 ELSE 2 END,coalesce(p.name,'') COLLATE NOCASE`).bind(id).all();
  return results.map(row=>({userId:row.user_id,role:row.role,name:row.name||'ACS member'}));
}

const itemColumns=`i.id,i.name,i.caption,i.mime,i.size,i.width,i.height,i.taken_at,i.created_at,i.uploader_id,i.duration,i.camera,
  i.thumb_key IS NOT NULL AS thumb,substr(i.thumb_key,-8) AS thumb_v,i.display_key IS NOT NULL AS display,coalesce(p.name,'') AS uploader,
  (SELECT count(*) FROM shared_album_reactions r WHERE r.item_id=i.id) AS reactions,(SELECT count(*) FROM shared_album_comments c WHERE c.item_id=i.id) AS comments,
  (SELECT count(*) FROM shared_album_tags t WHERE t.item_id=i.id) AS tags,
  i.original_name,i.original_taken_at,i.original_camera,i.metadata_edited_at,(SELECT name FROM profiles e WHERE e.user_id=i.metadata_edited_by) AS edited_by`;
const itemShape=(row,identity,manager)=>({id:row.id,name:row.name,caption:row.caption,mime:row.mime,size:row.size,
  width:row.width,height:row.height,takenAt:row.taken_at,createdAt:row.created_at,duration:row.duration,camera:row.camera,
  uploader:row.uploader||'ACS member',thumb:Boolean(row.thumb),thumbVersion:row.thumb_v??null,display:Boolean(row.display),mine:row.uploader_id===identity.userId,canRemove:manager||row.uploader_id===identity.userId,
  reactions:row.reactions??0,comments:row.comments??0,tags:row.tags??0,
  // The details as first recorded, kept as a backup; edited says who last changed the name, date taken or camera.
  original:{name:row.original_name??row.name,takenAt:row.original_name==null?row.taken_at:row.original_taken_at,camera:row.original_name==null?row.camera:row.original_camera},
  edited:row.metadata_edited_at?{at:row.metadata_edited_at,by:row.edited_by||'ACS member'}:null});

// Items by when they were added, or by when they were taken (the photo's own date, or when it was added if it has none).
const sortOrders={
  added:'i.created_at DESC,i.id DESC','added-asc':'i.created_at ASC,i.id ASC',
  taken:'coalesce(i.taken_at,i.created_at) DESC,i.id DESC','taken-asc':'coalesce(i.taken_at,i.created_at) ASC,i.id ASC'
};
async function albumDetail(request,env,identity,access){
  const db=env.DB,{album,role}=access,params=new URL(request.url).searchParams;
  const offset=Number(params.get('offset')||0),type=params.get('type')||'all',sort=params.get('sort')||'added',person=params.get('person')||'';
  if(!Number.isSafeInteger(offset)||offset<0||!['all','image','video','mine'].includes(type)||!sortOrders[sort]||(person&&!/^[\w-]{1,80}$/.test(person)))throw new RequestError('Invalid page.');
  const manager=rank[role]>=rank.manager;
  const [{results},count,owner,list,tagged,requests]=await Promise.all([
    db.prepare(`SELECT ${itemColumns} FROM shared_album_items i LEFT JOIN profiles p ON p.user_id=i.uploader_id
      WHERE i.album_id=? AND (?='all' OR (?='mine' AND i.uploader_id=?) OR i.mime LIKE ?||'/%')
        AND (?='' OR EXISTS(SELECT 1 FROM shared_album_tags t WHERE t.item_id=i.id AND t.user_id=?))
      ORDER BY ${sortOrders[sort]} LIMIT ? OFFSET ?`).bind(album.id,type,type,identity.userId,type,person,person,pageSize+1,offset).all(),
    offset?null:db.prepare(`SELECT count(*) AS total,count(*) FILTER(WHERE mime LIKE 'image/%') AS photos,
      count(*) FILTER(WHERE mime LIKE 'video/%') AS videos,count(DISTINCT uploader_id) AS contributors FROM shared_album_items WHERE album_id=?`).bind(album.id).first(),
    offset?null:db.prepare("SELECT coalesce(name,'') AS name FROM profiles WHERE user_id=?").bind(album.owner_id??'').first(),
    offset?null:people(db,album.id,manager),
    // Everyone tagged in the album, for the People filter.
    offset?null:db.prepare(`SELECT t.user_id,coalesce(p.name,'') AS name,count(*) AS items FROM shared_album_tags t
      JOIN shared_album_items i ON i.id=t.item_id LEFT JOIN profiles p ON p.user_id=t.user_id
      WHERE i.album_id=? GROUP BY t.user_id ORDER BY coalesce(p.name,'') COLLATE NOCASE LIMIT 300`).bind(album.id).all(),
    offset||!manager?null:pendingRequests(db,album.id)
  ]);
  const items=results.slice(0,pageSize).map(row=>itemShape(row,identity,manager));
  return json({album:offset?undefined:{...meta(album,role,identity),ownerName:owner?.name||'',counts:count,people:list,
    tagged:tagged.results.map(row=>({userId:row.user_id,name:row.name||'ACS member',items:row.items,me:row.user_id===identity.userId})),
    requests:requests??undefined,limits:{simple:maxSimple,large:maxLarge},
    // Managers see where the album's Drive archive stands; the owner and administrators can start or stop it.
    ...(rank[role]>=rank.manager?{archive:await archiveState(env,album)}:{})},items,next:results.length>pageSize?offset+pageSize:null});
}

async function createAlbum(request,db,identity){
  if(!identity.email)throw new RequestError('Sign in to create an album.',401);
  if(!isStaff(identity))throw new RequestError('Only staff can create shared albums.',403);
  const body=await payload(request);
  const title=short(body.title,120),description=short(body.description,1000),audience=body.audience??'members';
  if(!title)throw new RequestError('Enter an album name.');
  if(!['members','community'].includes(audience))throw new RequestError('Choose who can view the album.');
  const id=crypto.randomUUID(),now=Date.now();
  await db.prepare('INSERT INTO shared_albums(id,title,description,audience,owner_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
    .bind(id,title,description,audience,identity.userId,now,now).run();
  return json({id},201);
}

async function updateAlbum(request,db,identity,access){
  requireRole(access,'manager','Only album managers can change the album.');
  const body=await payload(request),{album}=access;
  if(!Number.isSafeInteger(body.revision))throw new RequestError('Reload the album before saving.');
  const title=body.title===undefined?album.title:short(body.title,120);
  const description=body.description===undefined?album.description:short(body.description,1000);
  const audience=body.audience??album.audience;
  if(!title)throw new RequestError('Enter an album name.');
  if(!['members','community'].includes(audience))throw new RequestError('Choose who can view the album.');
  let cover=album.cover_item_id;
  if(body.cover!==undefined){
    cover=body.cover===null?null:String(body.cover);
    if(cover&&!await db.prepare('SELECT 1 FROM shared_album_items WHERE id=? AND album_id=?').bind(cover,album.id).first())throw new RequestError('That photo is no longer in the album.',404);
  }
  const result=await db.prepare(`UPDATE shared_albums SET title=?,description=?,audience=?,cover_item_id=?,updated_at=?,revision=revision+1
    WHERE id=? AND revision=?`).bind(title,description,audience,cover,Date.now(),album.id,body.revision).run();
  if(!result.meta.changes)throw new RequestError('Someone else changed this album. Reload it and try again.',409);
  const next=await db.prepare('SELECT * FROM shared_albums WHERE id=?').bind(album.id).first();
  return json({album:meta(next,access.role,identity)});
}

async function findPeople(db,identity,query){
  const text=String(query??'').trim().slice(0,120);
  if(!text)return [];
  const email=/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text),pattern=text.replace(/[\\%_]/g,c=>'\\'+c);
  const {results}=await db.prepare(`SELECT a.user_id,coalesce(p.name,'') AS name,CASE WHEN lower(a.email)=lower(?) THEN a.email END AS email
    FROM accounts a LEFT JOIN profiles p ON p.user_id=a.user_id
    WHERE a.user_id<>? AND (${email?'lower(a.email)=lower(?)':"p.name LIKE ?||'%' ESCAPE '\\' OR p.name LIKE '% '||?||'%' ESCAPE '\\'"})
    ORDER BY p.name COLLATE NOCASE LIMIT 12`).bind(text,identity.userId,...(email?[text]:[pattern,pattern])).all();
  return results.filter(row=>row.name||row.email).map(row=>({userId:row.user_id,name:row.name,email:row.email??undefined}));
}

async function notify(env,ctx,users,{title,body,path,key}){
  const recipients=[...new Set(users.filter(Boolean))];
  if(!recipients.length)return;
  const now=Date.now(),prefix='albums:'+key+':';
  const {results}=await env.DB.prepare(`INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
    SELECT ?||a.user_id,a.user_id,?,?,?,? FROM accounts a WHERE a.user_id IN (SELECT value FROM json_each(?)) AND ${inboxChoice('albums','a.user_id')}
    RETURNING id,user_id`).bind(prefix,title,body,path,now,JSON.stringify(recipients)).all();
  const visible=new Set(results.map(row=>row.user_id));
  const work=Promise.all(recipients.map(user=>sendPush(env,'staff_appointment',
    {user,deliveryCategory:'albums',inboxId:visible.has(user)?prefix+user:undefined},{title,body,path,tag:prefix+user})
    .catch(error=>console.error('Album push failed',error.name))));
  if(ctx?.waitUntil)ctx.waitUntil(work);else await work;
}
// Of these accounts, the ones that can open the album (its owner, people added to it, administrators,
// and approved community members when the album is open to the community).
async function canOpen(db,album,users){
  if(!users.length)return [];
  const {results}=await db.prepare(`SELECT a.user_id FROM accounts a LEFT JOIN shared_album_members m ON m.album_id=? AND m.user_id=a.user_id
    LEFT JOIN community_memberships c ON c.user_id=a.user_id
    WHERE a.user_id IN (SELECT value FROM json_each(?)) AND (m.user_id IS NOT NULL OR a.user_id=? OR (?='community' AND c.approved_at IS NOT NULL)
      OR EXISTS(SELECT 1 FROM media_admins x WHERE x.user_id=a.user_id))`)
    .bind(album.id,JSON.stringify(users),album.owner_id??'',album.audience).all();
  return results.map(row=>row.user_id);
}
// People who can be tagged: anyone who can open the album, found by name (or exact email), the searcher included.
async function taggable(db,identity,album,query){
  const text=String(query??'').trim().slice(0,120);
  if(!text)return [];
  const email=/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text),pattern=text.replace(/[\\%_]/g,c=>'\\'+c);
  const {results}=await db.prepare(`SELECT a.user_id,coalesce(p.name,'') AS name FROM accounts a
    LEFT JOIN profiles p ON p.user_id=a.user_id LEFT JOIN shared_album_members m ON m.album_id=? AND m.user_id=a.user_id
    LEFT JOIN community_memberships c ON c.user_id=a.user_id
    WHERE (${email?'lower(a.email)=lower(?)':"p.name LIKE ?||'%' ESCAPE '\\' OR p.name LIKE '% '||?||'%' ESCAPE '\\'"})
      AND (m.user_id IS NOT NULL OR a.user_id=? OR (?='community' AND c.approved_at IS NOT NULL) OR EXISTS(SELECT 1 FROM media_admins x WHERE x.user_id=a.user_id))
    ORDER BY a.user_id=? DESC,p.name COLLATE NOCASE LIMIT 12`)
    .bind(album.id,...(email?[text]:[pattern,pattern]),album.owner_id??'',album.audience,identity.userId).all();
  return results.filter(row=>row.name).map(row=>({userId:row.user_id,name:row.name,me:row.user_id===identity.userId}));
}
const actorName=async(db,user)=>(await db.prepare('SELECT name FROM profiles WHERE user_id=?').bind(user).first())?.name||'Someone';

// Requests to see an album, from someone who opened its link without access. The album's existence is revealed only
// to signed-in accounts that have its (unguessable) address; its title stays hidden until they are let in.
async function pendingRequests(db,id){
  const {results}=await db.prepare(`SELECT r.user_id,r.message,r.created_at,coalesce(p.name,'') AS name,a.email FROM shared_album_access_requests r
    JOIN accounts a ON a.user_id=r.user_id LEFT JOIN profiles p ON p.user_id=r.user_id
    WHERE r.album_id=? AND r.declined_at IS NULL ORDER BY r.created_at LIMIT 100`).bind(id).all();
  return results.map(row=>({userId:row.user_id,name:row.name||'ACS member',email:row.email,message:row.message??'',createdAt:row.created_at}));
}
const retryAfterDecline=day;
async function accessRoute(request,env,ctx,identity,id){
  const db=env.DB,method=request.method;
  if(!identity.email)throw new RequestError('Sign in to ask for access.',401);
  if(!uuid.test(id??''))missing();
  // Someone who can open the album already has nothing to ask for.
  const open=await albumAccess(db,identity,id).catch(error=>{if(error.status===404)return null;throw error;});
  if(open){
    if(method==='GET')return json({status:'member'});
    if(method==='PUT'&&rank[open.role]>=rank.manager)return declineRequest(request,db,identity,open);
    throw new RequestError('You can already open this album.',409);
  }
  const album=await db.prepare('SELECT id,title,owner_id FROM shared_albums WHERE id=?').bind(id).first();
  if(!album)missing();
  const mine=await db.prepare('SELECT created_at,declined_at FROM shared_album_access_requests WHERE album_id=? AND user_id=?').bind(id,identity.userId).first();
  const state=()=>mine?(mine.declined_at?'declined':'pending'):'none';
  if(method==='GET')return json({status:state(),requestedAt:mine?.created_at??null,
    retryAt:mine?.declined_at?mine.declined_at+retryAfterDecline:null});
  if(method==='DELETE'){
    await db.prepare('DELETE FROM shared_album_access_requests WHERE album_id=? AND user_id=? AND declined_at IS NULL').bind(id,identity.userId).run();
    return json({status:mine?.declined_at?'declined':'none'});
  }
  if(method!=='POST')throw new RequestError('Invalid method.',405);
  if(mine&&!mine.declined_at)return json({status:'pending',requestedAt:mine.created_at});
  const now=Date.now();
  if(mine?.declined_at&&now<mine.declined_at+retryAfterDecline)throw new RequestError('Your request was declined. You can ask again tomorrow.',409);
  await communityLimit(request,db,identity.userId,'album-access',20,60);
  const body=await payload(request,4000).catch(()=>({}));
  const message=short(String(body?.message??''),300).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g,'').trim()||null;
  await db.prepare(`INSERT INTO shared_album_access_requests(album_id,user_id,message,created_at) VALUES(?,?,?,?)
    ON CONFLICT(album_id,user_id) DO UPDATE SET message=excluded.message,created_at=excluded.created_at,declined_at=NULL,declined_by=NULL`)
    .bind(id,identity.userId,message,now).run();
  // The owner and managers hear about it, at most once a day per person asking.
  const {results:managers}=await db.prepare("SELECT user_id FROM shared_album_members WHERE album_id=? AND role='manager'").bind(id).all();
  const claim=await db.prepare('INSERT OR IGNORE INTO notification_claims VALUES (?,?,?,?) RETURNING id')
    .bind('album-access:'+id+':'+identity.userId+':'+Math.floor(now/day),now,identity.userId,crypto.randomUUID()).first();
  if(claim){
    const actor=await actorName(db,identity.userId);
    await notify(env,ctx,[album.owner_id,...managers.map(row=>row.user_id)].filter(user=>user!==identity.userId),
      {title:actor+' asked to see an album',body:'“'+album.title+'”'+(message?': '+message:'. Open it to let them in or decline.'),
        path:'#albums/'+id,key:'access:'+id+':'+identity.userId+':'+now});
  }
  return json({status:'pending',requestedAt:now},201);
}
async function declineRequest(request,db,identity,access){
  const body=await payload(request);
  if(!uuid.test(body.userId??'')||body.decline!==true)throw new RequestError('Choose a request to decline.');
  await db.prepare('UPDATE shared_album_access_requests SET declined_at=?,declined_by=? WHERE album_id=? AND user_id=? AND declined_at IS NULL')
    .bind(Date.now(),identity.userId,access.album.id,body.userId).run();
  return json({requests:await pendingRequests(db,access.album.id)});
}

async function changePeople(request,env,ctx,identity,access){
  const db=env.DB,{album}=access;
  requireRole(access,'manager','Only album managers can choose who has access.');
  const body=await payload(request,40000);
  let changes=body.people;
  if(body.group!==undefined){
    if(!groupId.test(body.group??'')||!roles.includes(body.role))throw new RequestError('Choose a group and an access level.');
    if(!identity.admin&&!await db.prepare('SELECT 1 FROM members WHERE group_id=? AND user_id=?').bind(body.group,identity.userId).first())
      throw new RequestError('You can add the members of groups you belong to.',403);
    const {results}=await db.prepare(`SELECT m.user_id FROM members m JOIN accounts a ON a.user_id=m.user_id
      WHERE m.group_id=? AND m.user_id<>? AND NOT EXISTS(SELECT 1 FROM shared_album_members s WHERE s.album_id=? AND s.user_id=m.user_id)`)
      .bind(body.group,album.owner_id??'',album.id).all();
    changes=results.map(row=>({userId:row.user_id,role:body.role}));
  }
  if(!Array.isArray(changes)||changes.length>maxMembers||changes.some(p=>!uuid.test(p?.userId??'')||(p.role!==null&&!roles.includes(p.role))))
    throw new RequestError('Choose people, each as a viewer, contributor or manager.');
  const ids=changes.map(p=>p.userId);
  const [{results:known},{results:current}]=await Promise.all([
    db.prepare('SELECT user_id FROM accounts WHERE user_id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids)).all(),
    db.prepare('SELECT user_id,role FROM shared_album_members WHERE album_id=?').bind(album.id).all()]);
  const exists=new Set(known.map(row=>row.user_id)),before=new Map(current.map(row=>[row.user_id,row.role])),after=new Map(before);
  const owner=access.role==='owner',statements=[],added=[],now=Date.now();
  for(const person of changes){
    if(!exists.has(person.userId))throw new RequestError('One of those accounts no longer exists.',404);
    if(person.userId===album.owner_id)continue;
    const was=before.get(person.userId);
    // Managers choose viewers and contributors; the owner and administrators also choose managers.
    if(!owner&&(person.role==='manager'||was==='manager'))throw new RequestError('Only the album owner can add or change managers.',403);
    if(person.role===null){
      if(!was)continue;
      after.delete(person.userId);
      statements.push(db.prepare('DELETE FROM shared_album_members WHERE album_id=? AND user_id=?').bind(album.id,person.userId));
    }else{
      if(was===person.role)continue;
      if(!was||rank[person.role]>rank[was])added.push(person);
      after.set(person.userId,person.role);
      statements.push(db.prepare(`INSERT INTO shared_album_members(album_id,user_id,role,added_by,added_at) VALUES(?,?,?,?,?)
        ON CONFLICT(album_id,user_id) DO UPDATE SET role=excluded.role`).bind(album.id,person.userId,person.role,identity.userId,now));
    }
  }
  if(after.size>maxMembers)throw new RequestError('An album can have up to '+maxMembers+' people. Let the whole community view it instead.');
  if(statements.length){
    // Anyone now added no longer has a request waiting.
    const granted=[...after.keys()].filter(user=>!before.has(user));
    if(granted.length)statements.push(db.prepare('DELETE FROM shared_album_access_requests WHERE album_id=? AND user_id IN (SELECT value FROM json_each(?))').bind(album.id,JSON.stringify(granted)));
    statements.push(db.prepare('UPDATE shared_albums SET updated_at=? WHERE id=?').bind(now,album.id));
    await db.batch(statements);
  }
  if(added.length&&body.notify!==false){
    const actor=await actorName(db,identity.userId);
    for(const role of roles){
      const users=added.filter(p=>p.role===role&&p.userId!==identity.userId).map(p=>p.userId);
      if(users.length)await notify(env,ctx,users,{title:actor+' shared an album with you',
        body:(role==='viewer'?'You can view “':'You can add photos and videos to “')+album.title+'”.',
        path:'#albums/'+album.id,key:album.id+':'+role+':'+now});
    }
  }
  return json({people:await people(db,album.id,true),requests:await pendingRequests(db,album.id),added:added.length});
}

async function checkSpace(env,ctx,size){
  const storage=await teamStorage(env,false,ctx).catch(()=>null);
  if(storage&&size>storage.available)throw new RequestError('This file would exceed the ACS storage budget. Ask an administrator to free space.',409);
}

// The header check reads the first bytes back from storage, so a large upload is never held in memory.
async function storedHeader(bucket,key,mime,size){
  const object=await bucket.get(key,{range:{offset:0,length:Math.min(4096,size)}});
  if(!object)throw new RequestError('The upload could not be stored. Try again.',503);
  const bytes=new Uint8Array(await new Response(object.body).arrayBuffer()).slice(0,4096);
  return validateMediaHeader({type:mime,size,slice:(start=0,end=bytes.length)=>new Blob([bytes.slice(start,end)])});
}

async function addItem(env,ctx,identity,access,item){
  const db=env.DB,bucket=env.MEDIA_BUCKET,now=Date.now();
  try{await storedHeader(bucket,item.key,item.mime,item.size);}
  catch(error){await bucket.delete(item.key).catch(()=>{});throw error;}
  try{
    await db.prepare(`INSERT INTO shared_album_items(id,album_id,uploader_id,object_key,name,mime,size,width,height,taken_at,duration,camera,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(item.id,access.album.id,identity.userId,item.key,item.name,item.mime,item.size,
      item.width,item.height,item.takenAt,item.duration??null,item.camera??null,now).run();
  }catch(error){
    await bucket.delete(item.key).catch(()=>{});
    if(/FOREIGN KEY/i.test(error.message))missing();
    throw error;
  }
  // At most one "new photos" alert per uploader, album and hour.
  const claim=await db.prepare('INSERT OR IGNORE INTO notification_claims VALUES (?,?,?,?) RETURNING id')
    .bind('album-upload:'+access.album.id+':'+identity.userId+':'+Math.floor(now/3600000),now,identity.userId,crypto.randomUUID()).first();
  if(claim){
    const {results}=await db.prepare(`SELECT user_id FROM shared_album_members WHERE album_id=? AND user_id<>?
      UNION SELECT owner_id FROM shared_albums WHERE id=? AND owner_id IS NOT NULL AND owner_id<>?`)
      .bind(access.album.id,identity.userId,access.album.id,identity.userId).all();
    const actor=await actorName(db,identity.userId);
    await notify(env,ctx,results.map(row=>row.user_id),{title:actor+' added to “'+access.album.title+'”',
      body:'New '+(item.mime.startsWith('video/')?'videos and photos':'photos')+' in the shared album.',path:'#albums/'+access.album.id,key:claim.id});
  }
  return {id:item.id,name:item.name,mime:item.mime,size:item.size,width:item.width,height:item.height,takenAt:item.takenAt,createdAt:now,
    duration:item.duration??null,camera:item.camera??null,caption:'',uploader:await actorName(db,identity.userId),thumb:false,mine:true,canRemove:true,
    reactions:0,comments:0};
}

function uploadFields(params,body){
  const get=key=>body?body[key]:params.get(key);
  const mime=String(get('type')??'').toLowerCase();
  if(!albumTypes.includes(mime))throw new RequestError('Choose JPEG, PNG, WebP or GIF photos, or MP4, MOV or WebM videos.');
  const duration=Number(get('duration'));
  return {mime,name:nameOf(get('name')),width:dimension(get('width')),height:dimension(get('height')),takenAt:moment(get('taken')),
    duration:mime.startsWith('video/')&&Number.isSafeInteger(duration)&&duration>0&&duration<86400000?duration:null,
    camera:short(String(get('camera')??''),80).replace(/[\u0000-\u001f]/g,' ').trim()||null};
}

async function simpleUpload(request,env,ctx,identity,access){
  requireRole(access,'contributor','You can view this album but not add to it. Ask a manager for upload access.');
  const bucket=env.MEDIA_BUCKET;
  if(!bucket)throw new RequestError('Uploads unavailable.',503);
  if(request.headers.get('sec-fetch-site')==='cross-site')throw new RequestError('Choose a photo or video.');
  const fields=uploadFields(new URL(request.url).searchParams);
  const size=Number(request.headers.get('content-length'));
  if(!request.body||!Number.isSafeInteger(size)||size<1)throw new RequestError('Choose a nonempty photo or video.');
  if(size>maxSimple)throw new RequestError('Files over 90 MB upload in parts. Update ACS and try again.',413);
  await communityLimit(request,env.DB,identity.userId,'album-upload',400,800);
  await checkSpace(env,ctx,size);
  const id=crypto.randomUUID(),key=objectKey(id);
  await bucket.put(key,request.body,{httpMetadata:{contentType:fields.mime}});
  const stored=await bucket.head(key);
  if(!stored||stored.size!==size){await bucket.delete(key).catch(()=>{});throw new RequestError('The upload was incomplete. Try again.');}
  return json({item:await addItem(env,ctx,identity,access,{...fields,id,key,size})},201);
}

async function largeUpload(request,env,ctx,identity,access,uploadId,action){
  requireRole(access,'contributor','You can view this album but not add to it. Ask a manager for upload access.');
  const {DB:db,MEDIA_BUCKET:bucket}=env,url=new URL(request.url);
  if(!bucket?.createMultipartUpload)throw new RequestError('Large uploads are unavailable on this deployment.',503);
  if(!uploadId&&request.method==='POST'){
    const body=await payload(request);
    const fields=uploadFields(null,body),size=body.size;
    if(!Number.isSafeInteger(size)||size<1||size>maxLarge)throw new RequestError('Videos can be up to 2 GB.');
    await communityLimit(request,db,identity.userId,'album-upload',400,800);
    const pending=(await db.prepare('SELECT coalesce(sum(size),0) AS bytes FROM shared_album_uploads WHERE expires>?').bind(Date.now()).first()).bytes;
    await checkSpace(env,ctx,size+pending);
    const id=crypto.randomUUID(),partSize=Math.max(minPart,Math.ceil(size/10000/MiB)*MiB);
    const multipart=await bucket.createMultipartUpload(objectKey(id),{httpMetadata:{contentType:fields.mime}});
    const now=Date.now();
    try{
      await db.prepare(`INSERT INTO shared_album_uploads(id,album_id,owner_id,name,mime,size,part_size,upload_id,width,height,taken_at,duration,camera,created_at,expires)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id,access.album.id,identity.userId,fields.name,fields.mime,size,partSize,multipart.uploadId,
        fields.width,fields.height,fields.takenAt,fields.duration,fields.camera,now,now+day).run();
    }catch(error){await multipart.abort().catch(()=>{});throw error;}
    return json({id,partSize,size,done:[]},201);
  }
  if(!uuid.test(uploadId??''))throw new RequestError('This upload expired or was cancelled. Start it again.',404);
  const row=await db.prepare('SELECT * FROM shared_album_uploads WHERE id=? AND album_id=? AND owner_id=? AND expires>?')
    .bind(uploadId,access.album.id,identity.userId,Date.now()).first();
  if(!row)throw new RequestError('This upload expired or was cancelled. Start it again.',404);
  const multipart=bucket.resumeMultipartUpload(objectKey(row.id),row.upload_id),total=Math.ceil(row.size/row.part_size);
  const parts=async()=>(await db.prepare('SELECT part,etag FROM shared_album_upload_parts WHERE upload=? ORDER BY part').bind(row.id).all()).results;
  if(request.method==='GET'&&!action)return json({id:row.id,size:row.size,partSize:row.part_size,done:(await parts()).map(p=>p.part)});
  if(request.method==='DELETE'&&!action){
    await multipart.abort().catch(()=>{});
    await db.prepare('DELETE FROM shared_album_uploads WHERE id=?').bind(row.id).run();
    return json({ok:true});
  }
  if(request.method==='PUT'&&!action){
    const part=Number(url.searchParams.get('part'));
    if(!Number.isInteger(part)||part<1||part>total)throw new RequestError('This upload part could not be found.',404);
    const size=Math.min(row.part_size,row.size-(part-1)*row.part_size);
    if(!request.body||request.headers.get('content-length')!==String(size))throw new RequestError('This upload part has the wrong length.');
    const uploaded=await multipart.uploadPart(part,request.body);
    await db.batch([
      db.prepare('INSERT INTO shared_album_upload_parts(upload,part,etag) VALUES(?,?,?) ON CONFLICT(upload,part) DO UPDATE SET etag=excluded.etag').bind(row.id,part,uploaded.etag),
      db.prepare('UPDATE shared_album_uploads SET expires=? WHERE id=?').bind(Date.now()+day,row.id)]);
    return json({part});
  }
  if(request.method==='POST'&&action==='complete'){
    const done=await parts();
    if(done.length!==total||done.some((p,i)=>p.part!==i+1))throw new RequestError('Some parts of this upload are missing. Resume it to send them.',409);
    await multipart.complete(done.map(p=>({partNumber:p.part,etag:p.etag})));
    await db.prepare('DELETE FROM shared_album_uploads WHERE id=?').bind(row.id).run();
    const item=await addItem(env,ctx,identity,access,{id:row.id,key:objectKey(row.id),name:row.name,mime:row.mime,size:row.size,
      width:row.width,height:row.height,takenAt:row.taken_at,duration:row.duration,camera:row.camera});
    return json({item},201);
  }
  throw new RequestError('Unsupported upload action.',405);
}

export async function pruneAlbumUploads(env,now=Date.now()){
  if(!env.MEDIA_BUCKET?.resumeMultipartUpload)return;
  const {results}=await env.DB.prepare('SELECT id,upload_id FROM shared_album_uploads WHERE expires<=? LIMIT 50').bind(now).all();
  for(const row of results){
    await env.MEDIA_BUCKET.resumeMultipartUpload(objectKey(row.id),row.upload_id).abort().catch(()=>{});
    await env.DB.prepare('DELETE FROM shared_album_uploads WHERE id=? AND expires<=?').bind(row.id,now).run();
  }
}

const contentDisposition=(name,mime)=>{
  const file=fileNameFor(name,mime);
  return 'attachment; filename="'+file.replace(/[^\x20-\x7e]|["\\]/g,'_')+'"; filename*=UTF-8\'\''+encodeURIComponent(file);
};

// Reactions (one per person) and comments. Anyone who can open the album can react and comment;
// the person who wrote a comment and album managers can delete it.
export const albumReactions=['heart','laugh','wow','pray','like','fire'];
const maxComment=1000,commentPage=200,maxTags=50;
async function socialState(db,identity,item,manager){
  const [{results:reactions},{results:comments},{results:tags}]=await Promise.all([
    db.prepare(`SELECT r.user_id,r.reaction,coalesce(p.name,'') AS name FROM shared_album_reactions r LEFT JOIN profiles p ON p.user_id=r.user_id
      WHERE r.item_id=? ORDER BY r.created_at DESC LIMIT 500`).bind(item.id).all(),
    db.prepare(`SELECT * FROM (SELECT c.id,c.body,c.created_at,c.user_id,coalesce(p.name,'') AS name FROM shared_album_comments c
      LEFT JOIN profiles p ON p.user_id=c.user_id WHERE c.item_id=? ORDER BY c.created_at DESC,c.id DESC LIMIT ?) ORDER BY created_at,id`)
      .bind(item.id,commentPage+1).all(),
    db.prepare(`SELECT t.user_id,t.tagged_by,t.x,t.y,t.w,t.h,coalesce(p.name,'') AS name FROM shared_album_tags t LEFT JOIN profiles p ON p.user_id=t.user_id
      WHERE t.item_id=? ORDER BY t.x IS NULL,t.x,t.created_at`).bind(item.id).all()]);
  const counts=Object.fromEntries(albumReactions.map(key=>[key,0]));
  for(const row of reactions)counts[row.reaction]++;
  const total=(await db.prepare('SELECT count(*) AS n FROM shared_album_comments WHERE item_id=?').bind(item.id).first()).n;
  return {counts,total:reactions.length,mine:reactions.find(row=>row.user_id===identity.userId)?.reaction??null,
    people:reactions.slice(0,100).map(row=>({name:row.name||'ACS member',reaction:row.reaction,mine:row.user_id===identity.userId})),
    comments:comments.slice(-commentPage).map(row=>({id:row.id,body:row.body,createdAt:row.created_at,author:row.name||'ACS member',
      mine:row.user_id===identity.userId,canDelete:manager||row.user_id===identity.userId})),commentCount:total,earlier:Math.max(0,total-commentPage),
    // The person tagged, whoever tagged them, the uploader and album managers can remove a tag.
    tags:tags.map(row=>({userId:row.user_id,name:row.name||'ACS member',me:row.user_id===identity.userId,
      box:row.x===null?null:{x:row.x,y:row.y,w:row.w,h:row.h},
      canRemove:manager||[row.user_id,row.tagged_by,item.uploader_id].includes(identity.userId)}))};
}
async function socialRoute(request,env,ctx,identity,access,item,action){
  const db=env.DB,manager=rank[access.role]>=rank.manager,method=request.method;
  const path='#albums/'+access.album.id+'/'+item.id,label=item.mime.startsWith('video/')?'video':'photo';
  if(action==='social'&&method==='GET')return json(await socialState(db,identity,item,manager));
  if(action==='reaction'&&method==='PUT'){
    const body=await payload(request),reaction=body.reaction??null;
    if(reaction!==null&&!albumReactions.includes(reaction))throw new RequestError('Choose a reaction.');
    await communityLimit(request,db,identity.userId,'album-react',120,400);
    const now=Date.now();
    if(reaction===null)await db.prepare('DELETE FROM shared_album_reactions WHERE item_id=? AND user_id=?').bind(item.id,identity.userId).run();
    else{
      try{
        await db.prepare(`INSERT INTO shared_album_reactions(item_id,user_id,reaction,created_at) VALUES(?,?,?,?)
          ON CONFLICT(item_id,user_id) DO UPDATE SET reaction=excluded.reaction`).bind(item.id,identity.userId,reaction,now).run();
      }catch(error){if(/FOREIGN KEY/i.test(error.message))throw new RequestError('Photo not found.',404);throw error;}
      // The person who added it hears about the first reaction from each person, once a day at most.
      if(item.uploader_id!==identity.userId){
        const claim=await db.prepare('INSERT OR IGNORE INTO notification_claims VALUES (?,?,?,?) RETURNING id')
          .bind('album-react:'+item.id+':'+identity.userId+':'+Math.floor(now/day),now,identity.userId,crypto.randomUUID()).first();
        if(claim)await notify(env,ctx,[item.uploader_id],{title:await actorName(db,identity.userId)+' reacted to your '+label,
          body:'In “'+access.album.title+'”.',path,key:claim.id});
      }
    }
    return json(await socialState(db,identity,item,manager));
  }
  if(action==='comments'&&method==='POST'){
    const body=await payload(request,8000);
    const text=String(body.body??'').replace(/\r\n?/g,'\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g,'').trim();
    if(!text)throw new RequestError('Write a comment first.');
    if(text.length>maxComment)throw new RequestError('Comments can be up to '+maxComment+' characters.');
    await communityLimit(request,db,identity.userId,'album-comment',60,200);
    const id=crypto.randomUUID(),now=Date.now();
    try{
      await db.prepare('INSERT INTO shared_album_comments(id,item_id,user_id,body,created_at) VALUES(?,?,?,?,?)').bind(id,item.id,identity.userId,text,now).run();
    }catch(error){if(/FOREIGN KEY/i.test(error.message))throw new RequestError('Photo not found.',404);throw error;}
    // The person who added it and everyone who commented before are told, except the writer.
    const {results}=await db.prepare(`SELECT ? AS user_id UNION SELECT DISTINCT user_id FROM shared_album_comments WHERE item_id=?`)
      .bind(item.uploader_id,item.id).all();
    const others=results.map(row=>row.user_id).filter(user=>user!==identity.userId);
    if(others.length){
      // People who can no longer open the album are not told.
      const allowed=await canOpen(db,access.album,others);
      const actor=await actorName(db,identity.userId),excerpt=text.length>120?text.slice(0,119)+'…':text;
      await notify(env,ctx,allowed,{title:actor+' commented on '+(item.uploader_id===identity.userId?'their':'a')+' '+label,
        body:excerpt,path,key:'comment:'+id});
    }
    return json(await socialState(db,identity,item,manager),201);
  }
  if(action==='tags'&&method==='POST'){
    const body=await payload(request);
    const user=String(body.userId??'');
    if(!/^[\w-]{1,80}$/.test(user))throw new RequestError('Choose someone to tag.');
    let box=null;
    if(body.box!=null){
      if(!item.mime.startsWith('image/'))throw new RequestError('Faces can be tagged in photos only.');
      const values=['x','y','w','h'].map(key=>Number(body.box[key]));
      if(values.some(value=>!Number.isFinite(value)))throw new RequestError('Mark a face on the photo.');
      let [x,y,w,h]=values.map(value=>Math.round(Math.min(1,Math.max(0,value))*1e4)/1e4);
      w=Math.round(Math.min(w,1-x)*1e4)/1e4;h=Math.round(Math.min(h,1-y)*1e4)/1e4;
      if(w<.01||h<.01)throw new RequestError('Mark a face on the photo.');
      box={x,y,w,h};
    }
    await communityLimit(request,db,identity.userId,'album-tag',120,400);
    if(!(await canOpen(db,access.album,[user])).length)throw new RequestError('Only people who can open this album can be tagged.',403);
    const {n}=await db.prepare('SELECT count(*) AS n FROM shared_album_tags WHERE item_id=? AND user_id<>?').bind(item.id,user).first();
    if(n>=maxTags)throw new RequestError('Up to '+maxTags+' people can be tagged in one '+label+'.');
    const now=Date.now();
    try{
      await db.prepare(`INSERT INTO shared_album_tags(item_id,user_id,tagged_by,x,y,w,h,created_at) VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(item_id,user_id) DO UPDATE SET x=excluded.x,y=excluded.y,w=excluded.w,h=excluded.h`)
        .bind(item.id,user,identity.userId,box?.x??null,box?.y??null,box?.w??null,box?.h??null,now).run();
    }catch(error){if(/FOREIGN KEY/i.test(error.message))throw new RequestError('Photo not found.',404);throw error;}
    // The person tagged hears about it once per item, not when the box moves or they tagged themselves.
    if(user!==identity.userId){
      const claim=await db.prepare('INSERT OR IGNORE INTO notification_claims VALUES (?,?,?,?) RETURNING id')
        .bind('album-tag:'+item.id+':'+user,now,identity.userId,crypto.randomUUID()).first();
      if(claim)await notify(env,ctx,[user],{title:await actorName(db,identity.userId)+' tagged you in a '+label,
        body:'In “'+access.album.title+'”.',path,key:claim.id});
    }
    return json(await socialState(db,identity,item,manager),201);
  }
  if(action==='tags'&&method==='DELETE'){
    const user=new URL(request.url).searchParams.get('user')??'';
    const tag=await db.prepare('SELECT user_id,tagged_by FROM shared_album_tags WHERE item_id=? AND user_id=?').bind(item.id,user).first();
    if(!tag)throw new RequestError('That tag is already gone.',404);
    if(!manager&&![tag.user_id,tag.tagged_by,item.uploader_id].includes(identity.userId))
      throw new RequestError('Only the person tagged, whoever tagged them, the uploader or an album manager can remove this tag.',403);
    await db.prepare('DELETE FROM shared_album_tags WHERE item_id=? AND user_id=?').bind(item.id,user).run();
    return json(await socialState(db,identity,item,manager));
  }
  if(action==='comments'&&method==='DELETE'){
    const commentId=new URL(request.url).searchParams.get('comment')??'';
    if(!uuid.test(commentId))throw new RequestError('Comment not found.',404);
    const comment=await db.prepare('SELECT user_id FROM shared_album_comments WHERE id=? AND item_id=?').bind(commentId,item.id).first();
    if(!comment)throw new RequestError('Comment not found.',404);
    if(comment.user_id!==identity.userId&&!manager)throw new RequestError('Only the person who wrote this comment or an album manager can delete it.',403);
    await db.prepare('DELETE FROM shared_album_comments WHERE id=?').bind(commentId).run();
    return json(await socialState(db,identity,item,manager));
  }
  throw new RequestError('Invalid method.',405);
}

async function itemRoute(request,env,ctx,identity,access,itemId,action){
  const {DB:db,MEDIA_BUCKET:bucket}=env;
  if(!uuid.test(itemId??''))throw new RequestError('Photo not found.',404);
  const item=await db.prepare('SELECT * FROM shared_album_items WHERE id=? AND album_id=?').bind(itemId,access.album.id).first();
  if(!item)throw new RequestError('Photo not found.',404);
  const mine=item.uploader_id===identity.userId,manager=rank[access.role]>=rank.manager;
  if(['social','reaction','comments','tags'].includes(action))return socialRoute(request,env,ctx,identity,access,item,action);
  if(['GET','HEAD'].includes(request.method)&&!action){
    const params=new URL(request.url).searchParams;
    if(params.get('info')==='1'){
      const row=await db.prepare(`SELECT ${itemColumns} FROM shared_album_items i LEFT JOIN profiles p ON p.user_id=i.uploader_id WHERE i.id=?`).bind(item.id).first();
      return json({item:itemShape(row,identity,manager)});
    }
    // The display copy, when there is one; otherwise the original below.
    if(params.get('size')==='display'&&item.display_key){
      const object=await bucket?.get(item.display_key);
      if(object)return new Response(request.method==='HEAD'?null:object.body,{headers:{'Content-Type':'image/jpeg','ETag':object.httpEtag,
        'Cache-Control':'private, max-age=604800','Content-Security-Policy':"default-src 'none'",'X-Content-Type-Options':'nosniff'}});
    }
    if(params.get('size')==='thumb'){
      const key=item.thumb_key??(item.mime.startsWith('image/')?item.object_key:null);
      const object=key&&await bucket?.get(key);
      // A photo without a preview whose original is in the album's Drive archive.
      const moved=!object&&key===item.object_key&&key&&await movedAlbumItem(db,key);
      if(moved)return serveAlbumOriginal(request,env,moved);
      if(!object)throw new RequestError('No preview.',404);
      return new Response(request.method==='HEAD'?null:object.body,{headers:{'Content-Type':item.thumb_key?'image/jpeg':item.mime,
        'Cache-Control':'private, max-age=604800','Content-Security-Policy':"default-src 'none'",'X-Content-Type-Options':'nosniff'}});
    }
    const object=await bucket?.head(item.object_key);
    if(!object){
      // Originals of archived albums are kept in Google Drive.
      const moved=await movedAlbumItem(db,item.object_key);
      if(!moved)throw new RequestError('Photo not found.',404);
      const response=await serveAlbumOriginal(request,env,moved);
      if(params.get('download')==='1')response.headers.set('Content-Disposition',contentDisposition(item.name,item.mime));
      return response;
    }
    const response=await serveMediaFile(request,bucket,item.object_key,{mime:item.mime,size:object.size,etag:object.httpEtag},'Photo not found.');
    if(params.get('download')==='1')response.headers.set('Content-Disposition',contentDisposition(item.name,item.mime));
    return response;
  }
  // The small preview and the display copy are both JPEGs made on the uploader's (or a manager's) device.
  if(request.method==='PUT'&&(action==='thumb'||action==='display')){
    const display=action==='display',limit=display?maxDisplay:maxThumb,label=display?'display copy':'preview';
    if(!mine&&!manager)throw new RequestError('Only the person who added this can change its '+label+'.',403);
    if(display&&!item.mime.startsWith('image/'))throw new RequestError('Only photos have a display copy.');
    if(request.headers.get('sec-fetch-site')==='cross-site')throw new RequestError('Choose a '+label+'.');
    const size=Number(request.headers.get('content-length'));
    if(!Number.isSafeInteger(size)||size<1||size>limit)throw new RequestError('The '+label+' is too large.',413);
    const bytes=await request.arrayBuffer();
    if(bytes.byteLength>limit)throw new RequestError('The '+label+' is too large.',413);
    await validateMediaHeader(new File([bytes],label+'.jpg',{type:'image/jpeg'}));
    const key=display?displayKey(item.id):thumbKey(item.id);
    await bucket.put(key,bytes,{httpMetadata:{contentType:'image/jpeg'}});
    try{
      const result=await db.prepare(`UPDATE shared_album_items SET ${display?'display_key':'thumb_key'}=? WHERE id=?`).bind(key,item.id).run();
      if(!result.meta.changes)throw new RequestError('Photo not found.',404);
    }catch(error){await bucket.delete(key).catch(()=>{});throw error;}
    ctx?.waitUntil?.(drainMediaDeletions(env));
    return json({ok:true,version:key.slice(-8)});
  }
  if(request.method==='PUT'&&!action){
    if(!mine&&!manager)throw new RequestError('Only the person who added this or an album manager can change it.',403);
    const body=await payload(request);
    const now=Date.now(),sets=[],values=[];
    if(body.caption!==undefined){sets.push('caption=?');values.push(short(body.caption,500));}
    // Name, date taken and camera can be edited; the originals stay in original_* and Restore puts them back.
    if(body.restore===true){
      sets.push('name=coalesce(original_name,name)','taken_at=CASE WHEN original_name IS NULL THEN taken_at ELSE original_taken_at END',
        'camera=CASE WHEN original_name IS NULL THEN camera ELSE original_camera END','metadata_edited_at=NULL','metadata_edited_by=NULL');
    }else{
      let changed=false;
      if(body.name!==undefined){
        const name=short(String(body.name??''),160).replace(/[\u0000-\u001f\\/]/g,' ').trim();
        if(!name)throw new RequestError('Enter a file name.');
        sets.push('name=?');values.push(name);changed=true;
      }
      if(body.takenAt!==undefined){
        const taken=body.takenAt===null?null:moment(body.takenAt);
        if(body.takenAt!==null&&taken===null)throw new RequestError('Enter a date taken between 1970 and 2099.');
        sets.push('taken_at=?');values.push(taken);changed=true;
      }
      if(body.camera!==undefined){
        sets.push('camera=?');values.push(short(String(body.camera??''),80).replace(/[\u0000-\u001f]/g,' ').trim()||null);changed=true;
      }
      if(changed){sets.push('metadata_edited_at=?','metadata_edited_by=?');values.push(now,identity.userId);}
    }
    if(!sets.length)throw new RequestError('Nothing to change.');
    await db.prepare('UPDATE shared_album_items SET '+sets.join(',')+' WHERE id=?').bind(...values,item.id).run();
    const row=await db.prepare(`SELECT ${itemColumns} FROM shared_album_items i LEFT JOIN profiles p ON p.user_id=i.uploader_id WHERE i.id=?`).bind(item.id).first();
    const updated=itemShape(row,identity,manager);
    return json({caption:updated.caption,item:updated});
  }
  if(request.method==='DELETE'&&!action){
    if(!mine&&!manager)throw new RequestError('Only the person who added this or an album manager can remove it.',403);
    await db.batch([db.prepare('UPDATE shared_albums SET cover_item_id=NULL WHERE id=? AND cover_item_id=?').bind(access.album.id,item.id),
      db.prepare('DELETE FROM shared_album_items WHERE id=?').bind(item.id)]);
    ctx?.waitUntil?.(drainMediaDeletions(env));
    return json({ok:true});
  }
  throw new RequestError('Invalid method.',405);
}

async function removeMany(request,env,ctx,identity,access){
  const body=await payload(request,40000);
  if(!Array.isArray(body.ids)||!body.ids.length||body.ids.length>500||body.ids.some(id=>!uuid.test(id??'')))throw new RequestError('Choose up to 500 items to remove.');
  const db=env.DB,manager=rank[access.role]>=rank.manager;
  const result=await db.batch([
    db.prepare('UPDATE shared_albums SET cover_item_id=NULL WHERE id=? AND cover_item_id IN (SELECT value FROM json_each(?))').bind(access.album.id,JSON.stringify(body.ids)),
    db.prepare(`DELETE FROM shared_album_items WHERE album_id=? AND id IN (SELECT value FROM json_each(?)) AND (?=1 OR uploader_id=?)`)
      .bind(access.album.id,JSON.stringify(body.ids),Number(manager),identity.userId)]);
  ctx?.waitUntil?.(drainMediaDeletions(env));
  return json({removed:result[1].meta.changes});
}

// /api/albums[/<album>[/people|/remove|/archive|/items[/<item>[/thumb|/display|/social|/reaction|/comments|/tags]]|/uploads[/<upload>[/complete]]]]
export async function sharedAlbums(request,env,ctx,identity){
  const [, , ,id,section,sub,action]=new URL(request.url).pathname.split('/');
  const db=env.DB,method=request.method;
  if(!id){
    if(method==='GET')return listAlbums(db,identity);
    if(method==='POST')return createAlbum(request,db,identity);
    throw new RequestError('Invalid method.',405);
  }
  if(section==='access'&&!sub)return accessRoute(request,env,ctx,identity,id);
  const access=await albumAccess(db,identity,id);
  if(!section){
    if(method==='GET')return albumDetail(request,env,identity,access);
    if(method==='PUT')return updateAlbum(request,db,identity,access);
    if(method==='DELETE'){
      requireRole(access,'owner','Only the album owner or an administrator can delete the album.');
      await db.prepare('DELETE FROM shared_albums WHERE id=?').bind(id).run();
      ctx?.waitUntil?.(drainMediaDeletions(env));
      if(access.album.archive_folder)ctx?.waitUntil?.(deleteAlbumFolder(env,access.album.archive_folder).catch(()=>{}));
      return json({ok:true});
    }
    throw new RequestError('Invalid method.',405);
  }
  if(section==='people'){
    // Anyone who can open the album can look up people to tag.
    if(method==='GET'&&new URL(request.url).searchParams.get('tag')==='1')
      return json({people:await taggable(db,identity,access.album,new URL(request.url).searchParams.get('q'))});
    if(method==='GET'){
      requireRole(access,'manager','Only album managers can choose who has access.');
      const params=new URL(request.url).searchParams;
      if(params.has('groups')){
        const {results}=await db.prepare(`SELECT g.id,g.title,(SELECT count(*) FROM members x WHERE x.group_id=g.id) AS size FROM groups g
          WHERE ?=1 OR EXISTS(SELECT 1 FROM members m WHERE m.group_id=g.id AND m.user_id=?) ORDER BY g.title COLLATE NOCASE LIMIT 200`)
          .bind(Number(Boolean(identity.admin)),identity.userId).all();
        return json({groups:results});
      }
      return json({people:await findPeople(db,identity,params.get('q'))});
    }
    if(method==='PUT')return changePeople(request,env,ctx,identity,access);
    throw new RequestError('Invalid method.',405);
  }
  if(section==='remove'&&method==='POST')return removeMany(request,env,ctx,identity,access);
  if(section==='archive'&&method==='PUT'){
    requireRole(access,'owner','Only the album owner or an administrator can archive the album.');
    return json({archive:await setArchived(env,identity,access.album,(await payload(request)).archive)});
  }
  if(section==='items'){
    if(!sub&&method==='POST')return simpleUpload(request,env,ctx,identity,access);
    return itemRoute(request,env,ctx,identity,access,sub,action);
  }
  if(section==='uploads')return largeUpload(request,env,ctx,identity,access,sub,action);
  missing();
}
