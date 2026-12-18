import {publishedRecording} from './media-visibility.js';
import { RequestError } from './common.js';
import { json,short,groupId,payload } from './http.js';
import { digest } from './identity-crypto.js';
import { communityLimit } from './rate-limits.js';
import { drainMediaDeletions } from './media-cleanup.js';
import {communityUsersSQL} from './community-membership.js';
import { queuePush,sendTargetedNotice } from './notifications.js';
import { readUploadForm,serveMediaFile } from './media-files.js';
import { validateMediaHeader,validateUploadFields } from './upload-validation.js';
import {canManage} from './roles.js';
import { profilePhotoResponse } from './profile.js';

const glimmerLifetime=86400000;
const activeGlimmer=(prefix="")=>`${prefix}archived=0 AND ${prefix}created>? AND (${prefix}expires IS NULL OR ${prefix}expires>?)`;
const archivedGlimmer=(prefix="")=>`(${prefix}archived<>0 OR ${prefix}created<=? OR ${prefix}expires<=?)`;
// Keep in step with maxFileSize in public/reels.js. Stored as uploaded, without re-encoding.
const reelSizeLimit=60*1024*1024;
const imageReelTypes=['image/jpeg','image/png','image/webp','image/gif','image/heic','image/heif'];
const videoReelTypes=['video/mp4','video/webm','video/quicktime'];
const musicHosts=new Set(['open.spotify.com','music.apple.com','soundcloud.com','www.soundcloud.com','music.youtube.com','tidal.com','www.deezer.com']);
const reelQuery=`SELECT r.*,p.name,a.emoji AS avatar_emoji,a.frame AS avatar_frame,a.photo<>'' AS has_author_photo,
  COALESCE(NULLIF(m.audio,''),NULLIF(m.video,'')) AS music_audio,m.title AS music_title
  FROM community_reels r LEFT JOIN profiles p ON p.user_id=r.user_id
  LEFT JOIN profile_avatars a ON a.user_id=r.user_id
  LEFT JOIN media_items m ON m.id=r.soundtrack_media AND ${publishedRecording('m')}`;
const reelContent=id=>'/api/glimmers/content/'+id;
const canRemoveGlimmer=(row,identity)=>Boolean(canManage(identity,'community')||identity.userId===row.user_id);
function reelCard(row,identity) {
  const author=row.name||'ACS member';
  const content=reelContent(row.id);
  const photo=row.mime.startsWith('image/');
  const authorAvatar={emoji:row.avatar_emoji||'',photo:row.has_author_photo?'/api/glimmers/'+row.id+'/author-photo':'',
    frame:row.has_author_photo&&row.avatar_frame?JSON.parse(row.avatar_frame):null};
  return {
    id:row.id,community:true,title:row.caption.split('\n')[0].slice(0,85)||'Glimmer by '+author,
    caption:row.caption,author,authorId:row.user_id,authorAvatar,created:row.created,expires:Math.min(row.created+glimmerLifetime,row.expires??Infinity),photo:photo?content:'',video:photo?'':content,
    art:photo?content:'assets/acs-icon.png',duration:0,canRemove:canRemoveGlimmer(row,identity),
    canViewActivity:identity.userId===row.user_id,canEdit:identity.userId===row.user_id,
    tags:row.tags??[],tagRevision:row.tagRevision??null,
    soundtrack:row.music_audio?{track:row.music_audio,title:row.music_title}:row.soundtrack_url?{link:row.soundtrack_url}:null
  };
}
function soundtrackLink(value) {
  if (!value) return '';
  try {
    const url=new URL(value);
    if (value.length<=1200&&url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&musicHosts.has(url.hostname)&&url.pathname!=='/') {
      return url.href;
    }
  } catch {}
  throw new RequestError('Enter a link from Spotify, Apple Music, SoundCloud, YouTube Music, TIDAL, or Deezer.');
}
async function verifyReelRate(request,db,user) {
  const window=Math.floor(Date.now()/600000);
  const address=request.headers.get('CF-Connecting-IP');
  const keys=[await digest('reel:member:'+user)];
  if (address) keys.push(await digest('reel:network:'+address));
  for (const [i,key] of keys.entries()) {
    const result=await db.prepare('INSERT INTO auth_attempts(scope,window,count) VALUES (?,?,1) ON CONFLICT(scope,window) DO UPDATE SET count=MIN(count+1,101) RETURNING count').bind(key,window).first();
    if (result.count>(i===0?8:35)) throw new RequestError('Please wait a few minutes before sharing another glimmer.',429);
  }
}
const eligibleTags=`SELECT a.user_id FROM accounts a JOIN (${communityUsersSQL}) c USING(user_id)
  WHERE a.user_id IN (SELECT value FROM json_each(?)) AND a.user_id<>? AND NOT EXISTS(
    SELECT 1 FROM direct_message_blocks b
    WHERE (b.blocker=a.user_id AND b.blocked=?) OR (b.blocker=? AND b.blocked=a.user_id))`;
function tagSelection(value){
  if(!Array.isArray(value)||value.length>10||value.some(id=>typeof id!=='string'||!groupId.test(id))){
    throw new RequestError('Select up to 10 approved ACS members.');
  }
  return [...new Set(value)];
}
function readTags(value){
  try{return tagSelection(JSON.parse(value??'[]'));}catch{throw new RequestError('Select valid ACS members.');}
}
async function allowedTags(db,owner,tags){
  if(!tags.length)return [];
  const {results}=await db.prepare(eligibleTags).bind(JSON.stringify(tags),owner,owner,owner).all();
  return results.map(row=>row.user_id);
}
async function notifyTags(env,id,owner,tags){
  if(!tags.length)return;
  const name=(await env.DB.prepare('SELECT name FROM profiles WHERE user_id=?').bind(owner).first())?.name||'An ACS member';
  const users=await allowedTags(env.DB,owner,tags);
  for(const user of users){
    const row=await env.DB.prepare(`SELECT 1 FROM glimmer_tag_sets t JOIN community_reels r ON r.id=t.reel_id
      WHERE r.id=? AND ${activeGlimmer('r.')} AND ? IN (SELECT value FROM json_each(t.members))`)
      .bind(id,Date.now()-glimmerLifetime,Date.now(),user).first();
    if(row)await sendTargetedNotice(env,'reels',{user,glimmerId:id,deliveryCategory:'mentions'},
      {title:'Tagged in a Glimmer',body:name+' tagged you in a Glimmer.',path:'#glimmers/'+id,tag:'acs-glimmer-tag-'+id},
      'glimmer-tag:'+id+':'+user);
  }
}
async function addTagDetails(db,rows,viewer){
  if(!rows.length)return rows;
  const {results}=await db.prepare(`SELECT t.reel_id,t.revision,r.user_id AS owner,c.user_id AS memberCode,
    COALESCE(NULLIF(p.name,''),'ACS member') AS name
    FROM glimmer_tag_sets t JOIN community_reels r ON r.id=t.reel_id
    LEFT JOIN json_each(t.members) e
    LEFT JOIN (${communityUsersSQL}) c ON c.user_id=e.value AND NOT EXISTS(
      SELECT 1 FROM direct_message_blocks b WHERE (b.blocked=c.user_id AND b.blocker IN (r.user_id,?))
      OR (b.blocker=c.user_id AND b.blocked IN (r.user_id,?)))
    LEFT JOIN profiles p ON p.user_id=c.user_id
    WHERE t.reel_id IN (SELECT value FROM json_each(?))`).bind(viewer,viewer,JSON.stringify(rows.map(row=>row.id))).all();
  const byId=new Map(rows.map(row=>[row.id,row]));
  for(const tag of results){
    const row=byId.get(tag.reel_id);
    if(tag.owner===viewer)row.tagRevision=tag.revision;
    if(tag.memberCode)(row.tags??=[]).push({name:tag.name,...(tag.owner===viewer?{memberCode:tag.memberCode}:{})});
  }
  return rows;
}

async function createReel(request,env,ctx,identity) {
  // Charge attempts before parsing the multipart body, including malformed uploads.
  await verifyReelRate(request,env.DB,identity.userId);
  const form=await readUploadForm(request,reelSizeLimit+32*1024,'Glimmers must be 60 MB or smaller.','Choose a photo or video to share.');
  validateUploadFields(form);
  const file=form.get('media');
  const mediaId=short(form.get('soundtrackMedia'),40);
  const musicUrl=soundtrackLink(short(form.get('soundtrackUrl'),1201));
  const caption=short(form.get('caption'),500);
  const tags=readTags(form.get('tags'));
  if (!file||typeof file==='string'||!file.size) throw new RequestError('Choose a photo or video to share.');
  if (file.size>reelSizeLimit) throw new RequestError('Glimmers must be 60 MB or smaller.',413);
  if (!imageReelTypes.includes(file.type)&&!videoReelTypes.includes(file.type)) {
    throw new RequestError('Choose a JPEG, PNG, WebP, GIF, HEIC, MP4, MOV, or WebM file.');
  }
  const mime=await validateMediaHeader(file);
  const {DB:db,MEDIA_BUCKET:bucket}=env;
  if (mediaId&&musicUrl) throw new RequestError('Choose either app audio or a streaming link for the soundtrack.');
  if (mediaId&&(!groupId.test(mediaId)||!await db.prepare(`SELECT 1 FROM media_items WHERE id=? AND (audio<>'' OR video<>'') AND ${publishedRecording()}`).bind(mediaId,Date.now()).first())) {
    throw new RequestError('That ACS media track is unavailable.');
  }
  if((await allowedTags(db,identity.userId,tags)).length!==tags.length)throw new RequestError('A tagged member is unavailable.');
  const id=crypto.randomUUID();
  // Pass the File itself so a large video is not copied into a second buffer.
  await bucket.put(id,file,{httpMetadata:{contentType:mime}});
  const created=Date.now();
  try {
    const insert=db.prepare('INSERT INTO community_reels (id,user_id,caption,mime,size,soundtrack_media,soundtrack_url,created,expires) VALUES (?,?,?,?,?,?,?,?,?)').bind(
      id,identity.userId,caption,mime,file.size,mediaId||null,musicUrl,created,created+glimmerLifetime
    );
    if(tags.length)await db.batch([insert,db.prepare(`INSERT INTO glimmer_tag_sets(reel_id,members,revision) VALUES (?,
      CASE WHEN (SELECT COUNT(*) FROM (${eligibleTags}))=? THEN ? ELSE NULL END,?)`).bind(
        id,JSON.stringify(tags),identity.userId,identity.userId,identity.userId,tags.length,JSON.stringify(tags),crypto.randomUUID())]);
    else await insert.run();
  } catch(error) {
    await bucket.delete(id).catch(()=>{});
    throw error;
  }
  if(tags.length)ctx.waitUntil(notifyTags(env,id,identity.userId,tags).catch(()=>console.warn('Glimmer tag notification failed.')));
  queuePush(ctx,env,'reels',{sender:identity.userId,exclude:tags},'New ACS glimmer','A photo or video was shared.','#glimmers/'+id,'acs-reel-'+id);
  return json({id},201);
}
export async function reelObject(request,env,id,identity) {
  if (!groupId.test(id)||!env.MEDIA_BUCKET) throw new RequestError('This glimmer could not be found.',404);
  const now=Date.now();
  const data=await env.DB.prepare('SELECT mime,size FROM community_reels WHERE id=? AND media_pruned_at IS NULL AND ('+activeGlimmer()+' OR (user_id=? AND '+archivedGlimmer()+'))').bind(id,now-glimmerLifetime,now,identity.userId,now-glimmerLifetime,now).first();
  if (!data) throw new RequestError('This glimmer could not be found.',404);
  return serveMediaFile(request,env.MEDIA_BUCKET,id,data,'This glimmer could not be found.');
}
async function glimmerActivity(request,db,identity,id,action,now) {
  const owner=await db.prepare('SELECT user_id FROM community_reels WHERE id=? AND '+activeGlimmer())
    .bind(id,now-glimmerLifetime,now).first();
  if(!owner||owner.user_id!==identity.userId)throw new RequestError('Glimmer activity is unavailable.',404);
  if(action==='viewer-photo') {
    const user=new URL(request.url).searchParams.get('user');
    if(!groupId.test(user))throw new RequestError('Profile photo unavailable.',404);
    const photo=await db.prepare(`SELECT photo,mime FROM profile_avatars WHERE user_id=? AND photo<>''
      AND (EXISTS (SELECT 1 FROM glimmer_views WHERE reel_id=? AND user_id=?)
      OR EXISTS (SELECT 1 FROM reel_reactions WHERE reel_id=? AND user_id=? AND emoji='❤️'))`).bind(user,id,user,id,user).first();
    return profilePhotoResponse(photo,request.method);
  }
  const activityLimit=40;
  const params=new URL(request.url).searchParams;
  const offset=key=>{
    const value=Number(params.get(key)??0);
    if(!Number.isSafeInteger(value)||value<0)throw new RequestError('Invalid Glimmer activity page.');
    return value;
  };
  const viewsOffset=offset('viewsOffset'),reactionsOffset=offset('reactionsOffset');
  const list=params.get('list');
  if(list&&!['views','reactions'].includes(list))throw new RequestError('Invalid Glimmer activity list.');
  const entry=(row)=>{
    let frame=null;
    try{if(row.frame)frame=JSON.parse(row.frame);}catch{}
    return {name:row.name||'ACS member',at:row.at,emoji:row.emoji||'',avatar:{
      emoji:row.avatar_emoji||'',frame,
      photo:row.has_photo?'/api/glimmers/'+id+'/viewer-photo?user='+encodeURIComponent(row.user_id):''
    }};
  };
  const [views,reactions]=await Promise.all([
    list==='reactions'?null:db.prepare(`SELECT v.user_id,p.name,v.at,a.emoji AS avatar_emoji,a.frame,a.photo<>'' AS has_photo
      FROM glimmer_view_times v LEFT JOIN profiles p USING(user_id) LEFT JOIN profile_avatars a USING(user_id)
      WHERE v.reel_id=? ORDER BY v.at DESC,v.user_id LIMIT ? OFFSET ?`).bind(id,activityLimit+1,viewsOffset).all(),
    list==='views'?null:db.prepare(`SELECT t.user_id,p.name,t.at,r.emoji,a.emoji AS avatar_emoji,a.frame,a.photo<>'' AS has_photo
      FROM reel_reaction_times t JOIN reel_reactions r USING(reel_id,user_id)
      LEFT JOIN profiles p USING(user_id) LEFT JOIN profile_avatars a USING(user_id)
      WHERE t.reel_id=? AND r.emoji='❤️' ORDER BY t.at DESC,t.user_id LIMIT ? OFFSET ?`).bind(id,activityLimit+1,reactionsOffset).all()
  ]);
  const page=(result,start)=>({entries:result.results.slice(0,activityLimit).map(entry),
    nextOffset:result.results.length>activityLimit?start+activityLimit:null});
  return json({...views&&{views:page(views,viewsOffset)},...reactions&&{reactions:page(reactions,reactionsOffset)}});
}
export async function reelRoute(request,env,ctx,identity,id,action) {
  if (!id&&request.method==='GET') {
    const now=Date.now();
    const [{results},{results:seen}]=await Promise.all([
      env.DB.prepare(reelQuery+' WHERE '+activeGlimmer('r.')+' ORDER BY r.created DESC, r.id LIMIT 150').bind(now,now-glimmerLifetime,now).all(),
      env.DB.prepare(`SELECT v.reel_id FROM community_reels r CROSS JOIN glimmer_views v ON v.reel_id=r.id AND v.user_id=?
        WHERE ${activeGlimmer('r.')}
        UNION ALL SELECT v.reel_id FROM media_items m CROSS JOIN glimmer_views v ON v.reel_id=m.id AND v.user_id=?
        WHERE m.reel=1 AND m.video<>'' AND ${publishedRecording('m')}
          AND COALESCE(m.release_at,m.created)>?`).bind(identity.userId,now-glimmerLifetime,now,identity.userId,now,now-glimmerLifetime).all()
    ]);
    await addTagDetails(env.DB,results,identity.userId);
    return json({reels:results.map(row=>reelCard(row,identity)),seen:seen.map(r=>r.reel_id)});
  }
  if (id==='archive'&&request.method==='GET') {
    const now=Date.now();
    const offset=Number(new URL(request.url).searchParams.get('offset')??0);
    if(!Number.isSafeInteger(offset)||offset<0)throw new RequestError('Invalid archive page.');
    const {results}=await env.DB.prepare(reelQuery+' WHERE r.user_id=? AND '+archivedGlimmer('r.')+' ORDER BY r.created DESC,r.id LIMIT 31 OFFSET ?')
      .bind(now,identity.userId,now-glimmerLifetime,now,offset).all();
    return json({reels:results.slice(0,30).map(row=>({...reelCard(row,identity),mediaUnavailable:row.media_pruned_at!=null})),nextOffset:results.length>30?offset+30:null});
  }
  if (id==='reports'&&request.method==='GET') {
    if (!canManage(identity,'community')) throw new RequestError('Community management access required.',403);
    const reel=new URL(request.url).searchParams.get('glimmer');
    if (reel!==null&&!groupId.test(reel)) throw new RequestError('Invalid Glimmer.');
    const {results}=await env.DB.prepare('SELECT reel_id,reason,created FROM glimmer_reports WHERE (? IS NULL OR reel_id=?) ORDER BY created DESC LIMIT 150')
      .bind(reel,reel).all();
    return json({reports:results});
  }
  if(groupId.test(id)&&((action==='activity'&&request.method==='GET')||
    (action==='viewer-photo'&&['GET','HEAD'].includes(request.method)))) {
    return glimmerActivity(request,env.DB,identity,id,action,Date.now());
  }
  if(groupId.test(id)&&action==='author-photo'&&['GET','HEAD'].includes(request.method)){
    const now=Date.now();
    const row=await env.DB.prepare(`SELECT a.photo,a.mime FROM community_reels r JOIN profile_avatars a USING(user_id)
      WHERE r.id=? AND a.photo<>'' AND ${activeGlimmer('r.')}`).bind(id,now-glimmerLifetime,now).first();
    return profilePhotoResponse(row,request.method);
  }
  if (groupId.test(id)&&request.method==='POST'&&['seen','report','archive'].includes(action)) {
    const db=env.DB;
    if (action==='seen') {
      const now=Date.now();
      const active=await db.prepare(`SELECT 1 FROM community_reels WHERE id=? AND ${activeGlimmer()} UNION ALL SELECT 1 FROM media_items WHERE id=? AND reel=1 AND video<>'' AND ${publishedRecording()} AND COALESCE(release_at,created)>? LIMIT 1`).bind(id,now-glimmerLifetime,now,id,now,now-glimmerLifetime).first();
      if(!active)throw new RequestError('Glimmer not found.',404);
      const [,receipt]=await db.batch([
        db.prepare('INSERT OR IGNORE INTO glimmer_views(user_id,reel_id) VALUES (?,?)').bind(identity.userId,id),
        db.prepare('UPDATE notification_inbox SET read_at=? WHERE user_id=? AND read_at IS NULL AND path IN (?,?)')
          .bind(now,identity.userId,'#reels/'+id,'#glimmers/'+id)
      ]);
      return json({ok:true,notificationsRead:receipt.meta.changes});
    } else {
      if (!await db.prepare('SELECT 1 FROM community_reels WHERE id=? AND '+activeGlimmer()).bind(id,Date.now()-glimmerLifetime,Date.now()).first()) throw new RequestError('Glimmer not found.',404);
      if (action==='archive') {
        if (!canManage(identity,'community')) throw new RequestError('Community management access required.',403);
        throw new RequestError('Glimmers expire after 24 hours and cannot be archived.',410);
      } else {
        const data=await payload(request);const reason=short(data.reason,500);
        if (!reason) throw new RequestError('Enter a reason.');
        await communityLimit(request,db,identity.userId,'report',10,100);
        await db.prepare('INSERT INTO glimmer_reports VALUES (?,?,?,?) ON CONFLICT(reel_id,user_id) DO UPDATE SET reason=excluded.reason,created=excluded.created').bind(id,identity.userId,reason,Date.now()).run();
        queuePush(ctx,env,'glimmer_reports',{sender:''},'New Glimmer report','A community Glimmer was reported.','#glimmer-reports/'+id,'acs-glimmer-report-'+id);
      }
    }
    return json({ok:true});
  }
  if (groupId.test(id)&&!action&&request.method==='GET') {
    const now=Date.now();
    const row=await env.DB.prepare(reelQuery+' WHERE r.id=? AND '+activeGlimmer('r.')).bind(now,id,now-glimmerLifetime,now).first();
    if (!row) throw new RequestError('This glimmer could not be found.',404);
    await addTagDetails(env.DB,[row],identity.userId);
    return json({reel:reelCard(row,identity)});
  }
  if(groupId.test(id)&&!action&&request.method==='PATCH'){
    const db=env.DB,user=identity.userId,now=Date.now();
    const {caption,tags:selection,revision=null}=await payload(request,8192);
    if(typeof caption!=='string'||caption.length>500||(revision!==null&&!groupId.test(revision)))throw new RequestError('Enter a caption of up to 500 characters.');
    const tags=tagSelection(selection),encoded=JSON.stringify(tags),mutation=crypto.randomUUID();
    if((await allowedTags(db,user,tags)).length!==tags.length)throw new RequestError('A tagged member is unavailable.');
    const [updated]=await db.batch([
      db.prepare(`INSERT INTO glimmer_tag_sets(reel_id,members,revision)
        SELECT id,?,? FROM community_reels WHERE id=? AND user_id=? AND ${activeGlimmer()}
        AND (SELECT COUNT(*) FROM (${eligibleTags}))=?
        AND (? IS NULL OR EXISTS(SELECT 1 FROM glimmer_tag_sets WHERE reel_id=? AND revision=?))
        ON CONFLICT(reel_id) DO UPDATE SET members=excluded.members,revision=excluded.revision WHERE glimmer_tag_sets.revision IS ?
        RETURNING revision`).bind(encoded,mutation,id,user,now-glimmerLifetime,now,encoded,user,user,user,tags.length,revision,id,revision,revision),
      db.prepare(`UPDATE community_reels SET caption=? WHERE id=? AND user_id=? AND
        EXISTS(SELECT 1 FROM glimmer_tag_sets WHERE reel_id=? AND revision=?)`).bind(caption.trim(),id,user,id,mutation)
    ]);
    if(!updated.results.length)throw new RequestError('This Glimmer changed or is unavailable.',409);
    if(tags.length)ctx.waitUntil(notifyTags(env,id,user,tags).catch(()=>console.warn('Glimmer tag notification failed.')));
    return json({revision:mutation});
  }
  if (groupId.test(id)&&['social','reaction','comment','comment-heart'].includes(action)) {
    const db=env.DB;
    if (!await db.prepare('SELECT 1 FROM community_reels WHERE id=? AND '+activeGlimmer()).bind(id,Date.now()-glimmerLifetime,Date.now()).first()) throw new RequestError('This glimmer could not be found.',404);
    if (request.method==='POST') {
      const data=await payload(request);
      if (action==='reaction') {
        if (data.emoji!=='❤️') throw new RequestError('Invalid reaction.');
        if (data.active!==undefined&&typeof data.active!=='boolean') throw new RequestError('Invalid reaction state.');
        await communityLimit(request,db,identity.userId,'glimmer-reaction',60,300);
        const current=data.active===undefined?await db.prepare('SELECT emoji FROM reel_reactions WHERE reel_id=? AND user_id=?')
          .bind(id,identity.userId).first():null;
        if (data.active===false||current?.emoji===data.emoji) {
          await db.prepare('DELETE FROM reel_reactions WHERE reel_id=? AND user_id=? AND emoji=?').bind(id,identity.userId,data.emoji).run();
        } else {
          await db.prepare(`INSERT INTO reel_reactions(reel_id,user_id,emoji) VALUES (?,?,?)
            ON CONFLICT(reel_id,user_id) DO UPDATE SET emoji=excluded.emoji
            WHERE emoji<>excluded.emoji`).bind(id,identity.userId,data.emoji).run();
        }
      } else if (action==='comment') {
        const body=short(data.body,500);
        if (!body) throw new RequestError('Enter a comment.');
        await communityLimit(request,db,identity.userId,'comment',30,200);
        await db.prepare('INSERT INTO reel_comments VALUES (?,?,?,?,?)').bind(crypto.randomUUID(),id,identity.userId,body,Date.now()).run();
      } else if (action==='comment-heart') {
        if (!groupId.test(data.commentId)||typeof data.active!=='boolean') throw new RequestError('Invalid comment heart.');
        const comment=db.prepare('SELECT id FROM reel_comments WHERE id=? AND reel_id=?');
        if (!await comment.bind(data.commentId,id).first()) throw new RequestError('This comment could not be found.',404);
        await communityLimit(request,db,identity.userId,'glimmer-comment-heart',60,300);
        if (data.active) {
          await db.prepare(`INSERT INTO reel_comment_hearts(comment_id,user_id)
            SELECT id,? FROM reel_comments WHERE id=? AND reel_id=?
            ON CONFLICT(comment_id,user_id) DO NOTHING`).bind(identity.userId,data.commentId,id).run();
        } else {
          await db.prepare('DELETE FROM reel_comment_hearts WHERE comment_id=? AND user_id=?').bind(data.commentId,identity.userId).run();
        }
      } else throw new RequestError('Invalid action.',405);
    } else if (request.method!=='GET'||action!=='social') throw new RequestError('Invalid action.',405);
    const [{results:counts},{results:comments}]=await Promise.all([
      db.prepare("SELECT emoji,COUNT(*) AS count,MAX(user_id=?) AS mine FROM reel_reactions WHERE reel_id=? AND emoji='❤️' GROUP BY emoji").bind(identity.userId,id).all(),
      db.prepare(`SELECT c.id,c.body,COALESCE(p.name,'ACS member') AS author,c.created,COUNT(*) OVER() AS commentCount,
        (SELECT COUNT(*) FROM reel_comment_hearts h WHERE h.comment_id=c.id) AS heartCount,
        EXISTS(SELECT 1 FROM reel_comment_hearts h WHERE h.comment_id=c.id AND h.user_id=?) AS hearted
        FROM reel_comments c LEFT JOIN profiles p ON p.user_id=c.user_id
        WHERE c.reel_id=? ORDER BY c.created DESC,c.id LIMIT 50`).bind(identity.userId,id).all()
    ]);
    return json({reactions:counts.map(({emoji,count})=>({emoji,count})),mine:counts.find(r=>r.mine)?.emoji||'',
      commentCount:comments[0]?.commentCount??0,comments:comments.map(({commentCount,...comment})=>comment)});
  }
  if (!env.MEDIA_BUCKET) throw new RequestError('Glimmer uploads are unavailable on this deployment.',503);
  if (!id&&request.method==='POST') return createReel(request,env,ctx,identity);
  if (groupId.test(id)&&!action&&request.method==='DELETE') {
    const owner=await env.DB.prepare('SELECT user_id FROM community_reels WHERE id=?').bind(id).first();
    if (!owner) throw new RequestError('This glimmer could not be found.',404);
    if (!canRemoveGlimmer(owner,identity)) throw new RequestError('Only the person who shared this glimmer or an admin can remove it.',403);
    await env.DB.batch([env.DB.prepare('INSERT OR IGNORE INTO pending_media_deletions VALUES (?)').bind(id),env.DB.prepare('DELETE FROM reel_reactions WHERE reel_id=?').bind(id),env.DB.prepare('DELETE FROM reel_comments WHERE reel_id=?').bind(id),env.DB.prepare('DELETE FROM glimmer_views WHERE reel_id=?').bind(id),env.DB.prepare('DELETE FROM glimmer_reports WHERE reel_id=?').bind(id),env.DB.prepare('DELETE FROM community_reels WHERE id=?').bind(id)]);
    ctx.waitUntil(drainMediaDeletions(env));
    return json({ok:true});
  }
  throw new RequestError('This endpoint could not be found.',404);
}

