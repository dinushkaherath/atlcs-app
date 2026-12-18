import {RequestError} from './common.js';
import {json,payload} from './http.js';
import {withImpliedRoles} from './accounts.js';
import {atLeast,requireRole,resolveRoles} from './library-access.js';
import {notifyLibrary} from './library-notify.js';

// Mentions are written @[Name](account id). Everything else in a comment is plain text.
export const mentionPattern=/@\[([^\]\n]{1,80})\]\(([a-f0-9-]{36})\)/g;
export const mentionsIn=body=>[...new Set([...String(body).matchAll(mentionPattern)].map(match=>match[2]))];
const plain=body=>String(body).replace(mentionPattern,'@$1');
const columns='id,parent,creator,staff_access,link_token,link_access,link_role';

// Everyone who can open a file, so a mention only reaches people who can read it.
export async function peopleWithAccess(db,fileId){
  const {results:rows}=await db.prepare(`WITH RECURSIVE chain(${columns},depth) AS (
      SELECT ${columns},0 FROM staff_library WHERE id=?
      UNION ALL SELECT ${columns.split(',').map(c=>'l.'+c).join(',')},c.depth+1 FROM staff_library l JOIN chain c ON l.id=c.parent WHERE c.depth<64)
    SELECT ${columns} FROM chain`).bind(fileId).all();
  if(!rows.length)return [];
  const chain=JSON.stringify(rows.map(row=>row.id));
  const [{results:shares},{results:people}]=await Promise.all([
    db.prepare('SELECT item_id,user_id,role FROM library_shares WHERE item_id IN (SELECT value FROM json_each(?))').bind(chain).all(),
    db.prepare(`WITH roles(user_id,role) AS (
        SELECT user_id,'administrator' FROM media_admins UNION ALL SELECT user_id,role FROM account_roles UNION ALL SELECT user_id,'intern' FROM staff_intern_grants)
      SELECT a.user_id,coalesce(p.name,'') AS name,(SELECT group_concat(role) FROM roles r WHERE r.user_id=a.user_id) AS roles
      FROM accounts a LEFT JOIN profiles p ON p.user_id=a.user_id
      WHERE a.user_id IN (SELECT user_id FROM roles) OR a.user_id IN (SELECT user_id FROM library_shares WHERE item_id IN (SELECT value FROM json_each(?)))
        OR a.user_id IN (SELECT creator FROM staff_library WHERE id IN (SELECT value FROM json_each(?)))`).bind(chain,chain).all()]);
  const result=[];
  for(const person of people){
    const roles=withImpliedRoles(person.roles?.split(',')??[]);
    const identity={userId:person.user_id,email:'-',roles,admin:roles.includes('administrator')};
    const role=resolveRoles(rows,shares.filter(share=>share.user_id===person.user_id),identity).get(fileId)?.role;
    if(role)result.push({user_id:person.user_id,name:person.name||'ACS member',role});
  }
  return result.sort((a,b)=>a.name.localeCompare(b.name));
}

async function threads(db,fileId){
  const {results}=await db.prepare(`SELECT c.id,c.thread_id,c.author_id,coalesce(p.name,'Former member') AS author,c.body,c.anchor,c.suggestion,c.created_at,c.edited_at,
      c.resolved_at,c.outcome,r.name AS resolved_by FROM library_comments c LEFT JOIN profiles p ON p.user_id=c.author_id LEFT JOIN profiles r ON r.user_id=c.resolved_by
    WHERE c.file_id=? ORDER BY c.created_at,c.id`).bind(fileId).all();
  const top=[],byId=new Map();
  for(const row of results){
    const comment={...row,anchor:row.anchor?JSON.parse(row.anchor):null};
    if(!row.thread_id){comment.replies=[];top.push(comment);byId.set(row.id,comment);}
    else byId.get(row.thread_id)?.replies.push(comment);
  }
  return top;
}
function anchorOf(value){
  if(value==null)return null;
  if(typeof value!=='object'||Array.isArray(value))throw new RequestError('Choose what the comment is about.');
  const anchor={};
  if(value.quote!=null){
    if(typeof value.quote!=='string'||!value.quote.trim()||value.quote.length>500)throw new RequestError('Quote up to 500 characters.');
    anchor.quote=value.quote;
  }
  if(value.cell!=null){
    if(typeof value.cell!=='string'||!/^(?:[^!]{1,60}!)?[A-Z]{1,3}[1-9]\d{0,5}(?::[A-Z]{1,3}[1-9]\d{0,5})?$/.test(value.cell))throw new RequestError('Choose a valid cell.');
    anchor.cell=value.cell;
  }
  for(const key of ['slide','question','entry']){
    if(value[key]==null)continue;
    if(!Number.isInteger(value[key])||value[key]<0||value[key]>100000)throw new RequestError('Choose a valid place for the comment.');
    anchor[key]=value[key];
  }
  return Object.keys(anchor).length?anchor:null;
}
const actorName=async(db,user)=>(await db.prepare('SELECT name FROM profiles WHERE user_id=?').bind(user).first())?.name||'Someone';

export async function libraryComments(request,env,identity,file,access,ctx){
  const db=env.DB,user=identity.userId;
  if(request.method==='GET'){
    const signedIn=Boolean(identity.email);
    const [list,following,people]=await Promise.all([threads(db,file.id),
      signedIn?db.prepare('SELECT 1 FROM library_followers WHERE file_id=? AND user_id=?').bind(file.id,user).first():null,
      signedIn&&atLeast(access.role,'commenter')?peopleWithAccess(db,file.id):[]]);
    return json({threads:list,role:access.role,following:Boolean(following),people:people.map(({user_id,name})=>({user_id,name})),me:signedIn?user:null});
  }
  if(!identity.email)throw new RequestError('Sign in to comment.',401);
  const body=await payload(request,20000),now=Date.now();
  if(request.method==='POST'){
    requireRole(access,'commenter','You can view this file but not comment on it.');
    const text=typeof body.body==='string'?body.body.trim():'';
    if(!text||text.length>4000)throw new RequestError('Write a comment of up to 4,000 characters.');
    let thread=null;
    if(body.thread!=null){
      thread=await db.prepare('SELECT id,author_id FROM library_comments WHERE id=? AND file_id=? AND thread_id IS NULL').bind(String(body.thread),file.id).first();
      if(!thread)throw new RequestError('That comment was deleted.',404);
    }
    const anchor=thread?null:anchorOf(body.anchor);
    const suggestion=thread||body.suggestion==null?null:String(body.suggestion);
    if(suggestion!==null&&(!anchor?.quote||suggestion.length>4000))throw new RequestError('Select the text to change before suggesting a replacement.');
    const id=crypto.randomUUID();
    await db.batch([
      db.prepare(`INSERT INTO library_comments(id,file_id,thread_id,author_id,body,anchor,suggestion,created_at) VALUES(?,?,?,?,?,?,?,?)`)
        .bind(id,file.id,thread?.id??null,user,text,anchor?JSON.stringify(anchor):null,suggestion,now),
      // Reopen a resolved thread when someone replies to it.
      ...(thread?[db.prepare('UPDATE library_comments SET resolved_at=NULL,resolved_by=NULL,outcome=NULL WHERE id=? AND outcome IS NOT \'accepted\'').bind(thread.id)]:[]),
      db.prepare(`INSERT INTO library_activity(item_id,actor_id,action,item_name,detail,created_at,updated_at) VALUES(?,?,'comment',?,?,?,?)`)
        .bind(file.id,user,file.name,JSON.stringify({comment:id,thread:thread?.id??id,suggestion:suggestion!==null}),now,now)]);
    // Mentions reach only people who can open the file. Others in the thread and followers hear about it too.
    const allowed=new Set((await peopleWithAccess(db,file.id)).map(person=>person.user_id));
    const mentioned=mentionsIn(text).filter(id=>allowed.has(id)&&id!==user);
    const others=new Set();
    if(thread){
      const {results}=await db.prepare('SELECT DISTINCT author_id FROM library_comments WHERE (id=? OR thread_id=?) AND author_id IS NOT NULL').bind(thread.id,thread.id).all();
      for(const row of results)others.add(row.author_id);
    }else{
      if(file.creator)others.add(file.creator);
      const {results}=await db.prepare('SELECT user_id FROM library_followers WHERE file_id=?').bind(file.id).all();
      for(const row of results)others.add(row.user_id);
    }
    for(const id of [...mentioned,user])others.delete(id);
    const name=await actorName(db,user),preview=plain(text).slice(0,160),path='#files/'+file.id;
    if(mentioned.length)await notifyLibrary(env,ctx,mentioned,{title:name+' mentioned you in “'+file.name+'”',body:preview,path,key:'mention:'+id});
    const listeners=[...others].filter(id=>allowed.has(id));
    if(listeners.length)await notifyLibrary(env,ctx,listeners,{title:name+(suggestion!==null?' suggested a change to “':thread?' replied on “':' commented on “')+file.name+'”',body:preview,path,key:'comment:'+id});
    return json({id,threads:await threads(db,file.id),skipped:mentionsIn(text).filter(id=>!allowed.has(id)).length},201);
  }
  if(request.method!=='PUT')throw new RequestError('Unsupported action.',405);
  const action=body.action;
  if(action==='follow'||action==='unfollow'){
    await db.prepare(action==='follow'?'INSERT OR IGNORE INTO library_followers(file_id,user_id,created_at) VALUES(?,?,?)':'DELETE FROM library_followers WHERE file_id=? AND user_id=? AND ?>0')
      .bind(file.id,user,now).run();
    return json({following:action==='follow'});
  }
  const comment=await db.prepare('SELECT id,thread_id,author_id,suggestion,outcome FROM library_comments WHERE id=? AND file_id=?').bind(String(body.id??''),file.id).first();
  if(!comment)throw new RequestError('That comment was deleted.',404);
  const mine=comment.author_id===user,editor=atLeast(access.role,'editor');
  let statement;
  if(action==='edit'){
    if(!mine)throw new RequestError('Only the person who wrote a comment can edit it.',403);
    const text=typeof body.body==='string'?body.body.trim():'';
    if(!text||text.length>4000)throw new RequestError('Write a comment of up to 4,000 characters.');
    statement=db.prepare('UPDATE library_comments SET body=?,edited_at=? WHERE id=?').bind(text,now,comment.id);
  }else if(action==='delete'){
    if(!mine&&!editor)throw new RequestError('Only the writer or someone who can edit the file can delete a comment.',403);
    statement=db.prepare('DELETE FROM library_comments WHERE id=?').bind(comment.id);
  }else if(['resolve','reopen','accept','reject'].includes(action)){
    if(comment.thread_id)throw new RequestError('Resolve the whole thread instead.');
    requireRole(access,action==='accept'||action==='reject'?'editor':'commenter',action==='accept'||action==='reject'?'Only people who can edit the file can accept or reject a suggestion.':undefined);
    if((action==='accept'||action==='reject')&&comment.suggestion===null)throw new RequestError('That comment does not suggest a change.');
    statement=action==='reopen'?db.prepare('UPDATE library_comments SET resolved_at=NULL,resolved_by=NULL,outcome=NULL WHERE id=?').bind(comment.id):
      db.prepare('UPDATE library_comments SET resolved_at=?,resolved_by=?,outcome=? WHERE id=?').bind(now,user,action==='resolve'?'resolved':action+'ed',comment.id);
  }else throw new RequestError('Choose a valid comment action.');
  await statement.run();
  if((action==='accept'||action==='reject')&&comment.author_id&&comment.author_id!==user){
    await notifyLibrary(env,ctx,[comment.author_id],{title:(await actorName(db,user))+' '+action+'ed your suggestion',body:'In “'+file.name+'”',path:'#files/'+file.id,key:action+':'+comment.id});
  }
  return json({threads:await threads(db,file.id)});
}

// Someone saved a file: tell its followers, at most once an hour each.
export async function notifyFollowers(env,ctx,file,identity){
  const now=Date.now();
  const {results}=await env.DB.prepare(`UPDATE library_followers SET notified_at=? WHERE file_id=? AND user_id<>? AND (notified_at IS NULL OR notified_at<?) RETURNING user_id`)
    .bind(now,file.id,identity.userId,now-3600000).all();
  if(!results.length)return;
  const allowed=new Set((await peopleWithAccess(env.DB,file.id)).map(person=>person.user_id));
  const users=results.map(row=>row.user_id).filter(id=>allowed.has(id));
  if(users.length)await notifyLibrary(env,ctx,users,{title:(await actorName(env.DB,identity.userId))+' edited “'+file.name+'”',
    body:'Open the file to see what changed, or its version history.',path:'#files/'+file.id,key:'edit:'+file.id+':'+now});
}
