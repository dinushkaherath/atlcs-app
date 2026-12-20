import {libraryRoom,editorPresence} from './library-live.js';
import {attachment,initialContent,nativeFile,checkCapacity,packContent,readContent,valid} from './library-editors.js';
import {libraryActivity,logChanged,logCreated} from './library-activity.js';
import {teamStorage} from './team-storage.js';
import {RequestError} from './common.js';
import {isStaff} from './roles.js';
import {payload,json} from './http.js';
import {atLeast,itemRole,libraryRoles,linkTokens,newLinkToken,rememberLink,requireFolder,requireRole,shareRoles,staffAccessLevels} from './library-access.js';
import {notifyLibrary} from './library-notify.js';
import {libraryComments,notifyFollowers} from './library-comments.js';
import {indexItem,savePdfText,searchText} from './library-search.js';
import {readUploadForm} from './media-files.js';
import {libraryUpload,maxLarge,maxDrive} from './library-uploads.js';
import {saveFormSettings} from './library-forms.js';
import {googleImport,googleCopy,googleLink,sourceLink} from './library-google.js';
import {driveSettings,driveConfigured,driveDownload,isDriveKey,isRefKey,refPrefix} from './library-drive.js';
import {auditActions,canAudit,checkQuota,held,organize,organizeActions,policyInfo,recordView,savePolicy,thumbnail} from './library-organize.js';

const maxFile=25_000_000;
// Types that share another type's storage and saving. `format` tells them apart.
const storedAs={text:'document',schedule:'spreadsheet',link:'spreadsheet',shortcut:'spreadsheet'};
const key=id=>'staff-library-'+id;
// Remembers the Google link an item was imported from, once the item exists (see library_sources).
// Marks a picture as belonging to a document or presentation beside it, which hides it from folder lists.
const attachTo=(db,item,owner,parent)=>db.prepare(`UPDATE staff_library SET attached_to=? WHERE id=? AND EXISTS(SELECT 1 FROM staff_library d
  WHERE d.id=? AND d.kind IN ('document','presentation') AND d.trashed_at IS NULL AND ifnull(d.parent,'')=ifnull(?,''))`).bind(owner,item,owner,parent);
const linkSource=(db,item,link,now)=>db.prepare(`INSERT INTO library_sources(file_id,link,linked_at) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM staff_library WHERE id=?)
  ON CONFLICT(file_id) DO UPDATE SET link=excluded.link`).bind(item,link,now,item);
const missing=()=>{throw new RequestError('Library item unavailable.',404);};
function nameOf(value){
  const name=typeof value==='string'?value.trim().normalize('NFC'):'';
  if(!name||name.length>180||/[\x00-\x1f\x7f/\\]/.test(name)||/^\.{1,2}$/.test(name))
    throw new RequestError('Use a name of 1–180 characters without slashes or control characters.');
  return name;
}
// Pictures pasted from Google Docs point at Google's image servers, which browsers cannot read across sites.
// Fetch only from those hosts, follow their redirects by hand, and keep only real pictures.
const pictureHost=/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.googleusercontent\.com$/i;
const pictureKinds={'image/jpeg':'jpg','image/png':'png','image/gif':'gif','image/webp':'webp'};
export async function remotePicture(value,fetcher=fetch){
  let url;
  try{url=new URL(String(value));}catch{throw new RequestError('Use a picture copied from Google Docs.');}
  for(let hops=0;hops<4;hops++){
    if(url.protocol!=='https:'||url.username||url.password||url.port||!pictureHost.test(url.hostname))
      throw new RequestError('Only pictures copied from Google Docs can be fetched.');
    let response;
    try{response=await fetcher(url.href,{redirect:'manual',headers:{accept:'image/*'},signal:AbortSignal.timeout(15000)});}
    catch{throw new RequestError('That picture could not be downloaded.',502);}
    const next=response.status>=300&&response.status<400&&response.headers.get('location');
    if(next){response.body?.cancel();url=new URL(next,url);continue;}
    const type=(response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
    if(!response.ok||!pictureKinds[type]){response.body?.cancel();throw new RequestError('That picture could not be downloaded.',502);}
    if(Number(response.headers.get('content-length'))>maxFile){response.body?.cancel();throw new RequestError('Pictures must be at most 25 MB.');}
    const parts=[];let size=0;
    for await(const part of response.body??[]){
      size+=part.byteLength;
      if(size>maxFile)throw new RequestError('Pictures must be at most 25 MB.');
      parts.push(part);
    }
    if(!size)throw new RequestError('That picture could not be downloaded.',502);
    return new File(parts,'Pasted picture '+crypto.randomUUID().slice(0,8)+'.'+pictureKinds[type],{type});
  }
  throw new RequestError('That picture could not be downloaded.',502);
}
// Commit a change together with its history entry.
// `before` runs first in the same write (Replace moves the item using the name to trash there) and is not the result.
async function save(db,statement,entry,...more){return saveAfter(db,[],statement,entry,...more);}
async function saveAfter(db,before,statement,...more){
  try{return (await db.batch([...before,statement,...more]))[before.length];}
  catch(error){
    if(/UNIQUE constraint failed/i.test(error.message))throw new RequestError('Something of the same type already has that name in this folder.',409);
    throw error;
  }
}
// Audio and video say what they are, so browsers (Safari especially) play them; everything else downloads as before.
// Names from Google sometimes lack an extension; the Library tells videos and photos apart by it.
const extensions={'video/quicktime':'.mov','video/mp4':'.mp4','video/webm':'.webm','image/jpeg':'.jpg','image/png':'.png','image/heic':'.heic'};
function withExtension(name,type){
  const extension=extensions[String(type??'').split(';')[0].trim().toLowerCase()];
  return extension&&!/\.[a-z0-9]{2,5}$/i.test(name)?name+extension:name;
}
const mediaTypes={mp4:'video/mp4',m4v:'video/mp4',mov:'video/quicktime',webm:'video/webm',mp3:'audio/mpeg',m4a:'audio/mp4',wav:'audio/wav',aac:'audio/aac',ogg:'audio/ogg',flac:'audio/flac'};
const mediaHeaders=name=>{const headers=attachment(name),type=mediaTypes[name.split('.').pop().toLowerCase()];return type?{...headers,'Content-Type':type}:headers;};
const driveSettingsRow=db=>db.prepare(`SELECT refresh_cipher IS NOT NULL AS connected,email,folder_name,folder_drive,instr(' '||coalesce(scope,'')||' ',' https://www.googleapis.com/auth/drive ')>0 AS full_access,
  (SELECT count(*) FROM (SELECT 1 FROM staff_library WHERE kind IS NULL AND packed_bytes IS NULL AND bytes>? AND object_key LIKE 'staff-library-%' GROUP BY object_key)) AS movable,
  (SELECT coalesce(sum(bytes),0) FROM (SELECT max(bytes) AS bytes FROM staff_library WHERE kind IS NULL AND packed_bytes IS NULL AND bytes>? AND object_key LIKE 'staff-library-%' GROUP BY object_key)) AS movable_bytes
  FROM library_drive WHERE id=1`).bind(maxFile,maxFile).first();
export async function staffLibrary(request,env,identity,id,ctx){
  const url=new URL(request.url),tokens=linkTokens(request),staff=isStaff(identity);
  // More asks whether a signed-in account outside staff has anything shared with it, by name or through a link this browser opened,
  // or anything it made itself (staff taken off the team keep their own files).
  if(!id&&request.method==='GET'&&url.searchParams.has('any')){
    if(!identity.email)throw new RequestError('Sign in to use ACS.',401);
    const any=staff||Boolean(await env.DB.prepare(`SELECT 1 FROM library_shares s JOIN staff_library l ON l.id=s.item_id WHERE s.user_id=? AND l.trashed_at IS NULL
      UNION ALL SELECT 1 FROM staff_library WHERE creator=? AND trashed_at IS NULL
      UNION ALL SELECT 1 FROM staff_library WHERE link_token IN (SELECT value FROM json_each(?)) AND link_access IS NOT NULL AND trashed_at IS NULL LIMIT 1`)
      .bind(identity.userId,identity.userId,JSON.stringify(tokens)).first());
    return json({any});
  }
  // Staff see the Library. Anyone else sees only what is shared with them by name, opened through a link, or made by them.
  if(!staff&&!tokens.length&&!(identity.email&&await env.DB.prepare('SELECT 1 FROM library_shares WHERE user_id=? UNION ALL SELECT 1 FROM staff_library WHERE creator=? LIMIT 1').bind(identity.userId,identity.userId).first()))
    throw new RequestError(identity.email?'Nothing in the Team Library is shared with you.':'Sign in to use ACS.',identity.email?403:401);
  if(request.method==='GET'&&url.pathname==='/api/staff/library/live'){
    return libraryRoom(env).fetch(new Request('https://library.internal/'));
  }
  if(id&&url.searchParams.has('presence'))return editorPresence(request,env,identity,id,ctx,tokens);
  if(!id&&request.method==='GET'&&url.searchParams.has('editing'))
    return staff?libraryRoom(env).fetch(new Request('https://library.internal/editing')):json({editing:[]});
  if(!id&&request.method==='GET'&&url.searchParams.has('google'))return googleImport(request,identity,fetch,env);
  if(!id&&url.searchParams.has('drive'))return driveSettings(request,env,identity);
  if(id==='drive-callback'&&request.method==='GET')return driveSettings(request,env,identity,{callback:true});
  let response=await operate(request,env,identity,id,ctx,tokens);
  if(request.method!=='GET'&&response.ok){
    const event=url.searchParams.has('comments')?'comments':request.method==='POST'&&id?'responses':request.method==='PATCH'?'edit':'list';
    const notice=new Request('https://library.internal/',{method:'POST',body:event});
    ctx.waitUntil(libraryRoom(env).fetch(notice).catch(()=>{}));
  }
  // Remember an opened link, so files and pictures inside what it shares load too.
  const asked=url.searchParams.get('link');
  if(asked&&response.ok&&tokens[0]===asked){
    response=new Response(response.body,response);
    response.headers.append('Set-Cookie',rememberLink(request,asked));
  }
  return response;
}
// Who has access to an item, for the Share dialog.
async function sharingInfo(db,identity,id,access){
  const item=await db.prepare('SELECT id,name,bytes,staff_access,link_token,link_access,link_role FROM staff_library WHERE id=? AND trashed_at IS NULL').bind(id).first();
  if(!item)missing();
  const {results}=await db.prepare(`WITH RECURSIVE chain(id,parent,name,depth) AS (
      SELECT id,parent,name,0 FROM staff_library WHERE id=?
      UNION ALL SELECT l.id,l.parent,l.name,c.depth+1 FROM staff_library l JOIN chain c ON l.id=c.parent WHERE c.depth<64)
    SELECT s.user_id,s.role,c.depth,c.name AS folder,p.name,a.email,
      EXISTS(SELECT 1 FROM application_roles r WHERE r.user_id=s.user_id AND r.role IN ('administrator','staff','staff_coach')) AS staff
    FROM chain c JOIN library_shares s ON s.item_id=c.id JOIN accounts a ON a.user_id=s.user_id LEFT JOIN profiles p ON p.user_id=s.user_id
    ORDER BY c.depth,coalesce(p.name,a.email)`).bind(id).all();
  const editor=atLeast(access.role,'editor'),seen=new Set();
  const people=[];
  for(const row of results){
    const existing=people.find(person=>person.user_id===row.user_id);
    if(existing){if(row.depth>0&&!existing.inherited_role)existing.inherited_role=row.role;continue;}
    seen.add(row.user_id);
    people.push({user_id:row.user_id,name:row.name||'ACS member',email:editor&&isStaff(identity)?row.email:undefined,role:row.role,staff:Boolean(row.staff),
      inherited:row.depth>0,from:row.depth>0?row.folder:undefined});
  }
  return json({id,name:item.name,folder:item.bytes===null,role:access.role,can_share:editor,can_restrict:atLeast(access.role,'owner'),
    staff_access:item.staff_access,inherited_staff:access.inheritedStaff,
    link:{access:item.link_access,role:item.link_role??'viewer',token:editor?item.link_token:undefined},people});
}
// Find someone to share with. Partial names match names only; an exact email address finds that account.
async function findPeople(db,identity,query){
  const text=String(query??'').trim().slice(0,120);
  if(text.length<1)return json({people:[]});
  const email=/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text);
  const {results}=await db.prepare(`SELECT a.user_id,coalesce(p.name,'') AS name,CASE WHEN lower(a.email)=lower(?) THEN a.email END AS email,
      EXISTS(SELECT 1 FROM application_roles r WHERE r.user_id=a.user_id AND r.role IN ('administrator','staff','staff_coach')) AS staff
    FROM accounts a LEFT JOIN profiles p ON p.user_id=a.user_id
    WHERE a.user_id<>? AND (${email?'lower(a.email)=lower(?)':"p.name LIKE ?||'%' ESCAPE '\\' OR p.name LIKE '% '||?||'%' ESCAPE '\\'"})
    ORDER BY staff DESC,p.name LIMIT 12`)
    .bind(text,identity.userId,...(email?[text]:[text.replace(/[\\%_]/g,c=>'\\'+c),text.replace(/[\\%_]/g,c=>'\\'+c)])).all();
  return json({people:results.filter(row=>row.name||row.email).map(row=>({...row,staff:Boolean(row.staff)}))});
}
const roleWords={viewer:'view',commenter:'comment on',editor:'edit'};
async function shareItem(env,identity,id,ctx,body,tokens){
  const db=env.DB,access=requireRole(await itemRole(db,identity,id,tokens),'editor','Only people who can edit this item can share it.');
  if(!identity.email)throw new RequestError('Sign in to share.',401);
  const item=await db.prepare('SELECT id,name,bytes,link_token,link_access FROM staff_library WHERE id=? AND trashed_at IS NULL').bind(id).first();
  if(!item)missing();
  const statements=[],added=[],now=Date.now(),changes=[];
  if(body.staff_access!==undefined){
    if(!atLeast(access.role,'owner'))throw new RequestError('Only the owner or an administrator can change staff access.',403);
    const value=body.staff_access==='inherit'?null:body.staff_access;
    if(value!==null&&!staffAccessLevels.includes(value))throw new RequestError('Choose a valid staff access level.');
    statements.push(db.prepare('UPDATE staff_library SET staff_access=? WHERE id=?').bind(value,id));
    changes.push('staff:'+(value??'inherit'));
  }
  if(body.people!==undefined){
    if(!Array.isArray(body.people)||body.people.length>100||body.people.some(p=>!/^[a-f0-9-]{36}$/.test(p?.user_id??'')||(p.role!==null&&!shareRoles.includes(p.role))))
      throw new RequestError('Choose up to 100 people, each as a viewer, commenter or editor.');
    const ids=body.people.map(p=>p.user_id);
    const [{results:known},{results:current}]=await Promise.all([
      db.prepare('SELECT user_id FROM accounts WHERE user_id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids)).all(),
      db.prepare('SELECT user_id,role FROM library_shares WHERE item_id=?').bind(id).all()]);
    const exists=new Set(known.map(row=>row.user_id)),before=new Map(current.map(row=>[row.user_id,row.role]));
    const after=new Map(before);
    for(const person of body.people){
      if(!exists.has(person.user_id))throw new RequestError('One of those accounts no longer exists.',404);
      if(person.role===null){
        if(!before.has(person.user_id))continue;
        after.delete(person.user_id);
        statements.push(db.prepare('DELETE FROM library_shares WHERE item_id=? AND user_id=?').bind(id,person.user_id));
        changes.push('-'+person.user_id);
      }else{
        if(before.get(person.user_id)===person.role)continue;
        if(!before.has(person.user_id)&&person.user_id!==identity.userId)added.push(person);
        after.set(person.user_id,person.role);
        statements.push(db.prepare(`INSERT INTO library_shares(item_id,user_id,role,shared_by,created_at) VALUES(?,?,?,?,?)
          ON CONFLICT(item_id,user_id) DO UPDATE SET role=excluded.role`).bind(id,person.user_id,person.role,identity.userId,now));
        changes.push(person.user_id+':'+person.role);
      }
    }
    if(after.size>200)throw new RequestError('An item can be shared with up to 200 people. Share a folder or use a link instead.');
  }
  if(body.link!==undefined){
    const {access:audience=null,role='viewer',reset=false}=body.link??{};
    if(![null,'accounts','public'].includes(audience)||!shareRoles.includes(role))throw new RequestError('Choose who the link opens for and what they can do.');
    const token=audience&&(reset||!item.link_token)?newLinkToken():reset?null:item.link_token;
    statements.push(db.prepare('UPDATE staff_library SET link_access=?,link_role=?,link_token=? WHERE id=?').bind(audience,audience?role:null,token,id));
    changes.push('link:'+(audience?audience+'/'+role:'off')+(reset?'/reset':''));
  }
  if(!statements.length)return sharingInfo(db,identity,id,access);
  statements.push(db.prepare(`INSERT INTO library_activity(item_id,actor_id,action,item_name,detail,created_at,updated_at) VALUES(?,?,'share',?,?,?,?)`)
    .bind(id,identity.userId,item.name,JSON.stringify({changes}),now,now));
  await db.batch(statements);
  if(added.length&&body.notify!==false){
    const actor=(await db.prepare('SELECT name FROM profiles WHERE user_id=?').bind(identity.userId).first())?.name||'Someone on staff';
    const what=item.bytes===null?'folder':'file';
    for(const role of shareRoles){
      const users=added.filter(person=>person.role===role).map(person=>person.user_id);
      if(users.length)await notifyLibrary(env,ctx,users,{title:actor+' shared a '+what+' with you',
        body:'You can '+roleWords[role]+' “'+item.name+'”.'+(typeof body.message==='string'&&body.message.trim()?' '+body.message.trim().slice(0,300):''),
        path:'#files/'+id,key:'share:'+id+':'+role+':'+now});
    }
  }
  return sharingInfo(db,identity,id,await itemRole(db,identity,id,tokens));
}
// A copy starts its own history and responses. Uploads share the stored bytes.
async function copyFile(env,identity,source,item,name,parent,ctx,tokens){
  const {DB:db,MEDIA_BUCKET:bucket}=env,user=identity.userId;
  if(typeof source==='string')requireRole(await itemRole(db,identity,source,tokens),'viewer');
  const file=typeof source==='string'?await db.prepare(`SELECT id,kind,format,content,bytes,object_key,digest FROM staff_library
    WHERE id=? AND bytes IS NOT NULL AND trashed_at IS NULL`).bind(source).first():null;
  if(!file)missing();
  let {bytes,digest}=file,content=null,objectKey=file.object_key||key(file.id),packed=null;
  if(file.kind){
    content=JSON.stringify(await readContent(env,file));
    bytes=new TextEncoder().encode(content).length;
    ({objectKey,packed}=await packContent(content,bytes));
    await checkCapacity(env,packed?.byteLength??bytes,ctx);
    if(packed)await bucket.put(objectKey,packed);
  }
  try{
    const now=Date.now();
    // Name the original's object first so storage counts the shared bytes once.
    const results=await db.batch([
      db.prepare('UPDATE staff_library SET object_key=? WHERE id=? AND kind IS NULL AND object_key IS NULL').bind(objectKey,file.id),
      db.prepare(`INSERT INTO staff_library(id,parent,name,bytes,creator,created_at,kind,format,content,digest,object_key,packed_bytes)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE ? IS NULL OR EXISTS(SELECT 1 FROM staff_library WHERE id=? AND bytes IS NULL AND trashed_at IS NULL)`)
        .bind(item,parent,name,bytes,user,now,file.kind,file.format,packed?null:content,digest,objectKey,packed?.byteLength??null,parent,parent),
      logCreated(db,user,item,name,'create',now)]);
    if(!results[1].meta.changes)throw new RequestError('The folder changed. Refresh the Library.',409);
  }catch(error){
    if(packed)await bucket.delete(objectKey);
    if(/UNIQUE constraint failed/i.test(error.message))throw new RequestError('Something of the same type already has that name in this folder.',409);
    throw error;
  }
  return json({id:item});
}
// The list carries a tag of its items; a client that already holds that list gets only "unchanged".
async function listAnswer(payload,known){
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(payload.items)));
  const tag=[...new Uint8Array(digest).slice(0,12)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
  if(known===tag){const {items,...rest}=payload;return json({...rest,unchanged:true,tag});}
  return json({...payload,tag});
}
async function operate(request,env,identity,id,ctx,tokens){
  const {DB:db,MEDIA_BUCKET:bucket}=env;
  const {method}=request,user=identity.userId;
  if(new URL(request.url).pathname!=='/api/staff/library'+(id?'/'+id:''))missing();
  if(!id&&new URL(request.url).searchParams.has('upload'))return libraryUpload(request,env,identity,tokens,ctx,nameOf);
  const query=(sql,...args)=>db.prepare(sql).bind(...args);
  if(method==='GET'&&!id){
    const params=new URL(request.url).searchParams,staff=isStaff(identity);
    if(params.has('people')){
      if(!identity.email)throw new RequestError('Sign in to share.',401);
      return findPeople(db,identity,params.get('people'));
    }
    const listing=!['people','policy','q','activity','editing','drive','pdf-text'].some(key=>params.has(key));
    const listQuery=()=>query(`SELECT l.id,l.parent,l.name,coalesce(l.format,l.kind) AS kind,l.bytes,l.created_at,l.modified_at,l.trashed_at,l.revision,
      CASE WHEN l.format='link' THEN l.content->>'url' END AS link,CASE WHEN l.object_key LIKE 'gdrive-ref:%' THEN substr(l.object_key,12) END AS drive_ref,CASE WHEN l.format='shortcut' THEN l.content->>'target' END AS target,
      src.link AS source,l.attached_to IS NOT NULL AS attached,l.color,l.labels,l.thumbnail,l.held_at,EXISTS(SELECT 1 FROM library_stars st WHERE st.item_id=l.id AND st.user_id=?) AS starred,l.creator=? AS mine,
      p.name AS modified_by,p.user_id AS modified_by_id,
      l.staff_access,l.link_access,l.link_token,EXISTS(SELECT 1 FROM library_shares s WHERE s.item_id=l.id) AS has_shares,
      EXISTS(SELECT 1 FROM library_shares s WHERE s.item_id=l.id AND s.user_id=?) AS shared_with_me
      FROM staff_library l LEFT JOIN library_sources src ON src.file_id=l.id LEFT JOIN profiles p ON p.user_id=coalesce(l.modified_by,CASE WHEN l.modified_at IS NULL THEN l.creator END)
      ORDER BY l.bytes IS NOT NULL,l.name,l.id`,identity.userId,identity.userId,identity.userId).all();
    // The list is read alongside who may see what, not after it.
    const early=listing?listQuery():null;
    early?.catch(()=>{});
    const roles=await libraryRoles(db,identity,tokens);
    const visible=[...roles].filter(([,access])=>access?.role).map(([key])=>key);
    if(params.has('policy'))return policyInfo(db,identity);
    if(params.has('q'))return searchText(db,params.get('q').slice(0,200),new Set(visible));
    // PDFs this person can edit whose words nobody has read yet: the browser reads them, since the Worker cannot.
    if(params.has('pdf-text')){
      const {results}=await query(`SELECT l.id FROM staff_library l LEFT JOIN library_text t ON t.item_id=l.id WHERE l.kind IS NULL AND lower(l.name) LIKE '%.pdf'
        AND l.bytes<=25000000 AND l.trashed_at IS NULL AND coalesce(l.object_key,'') NOT LIKE 'gdrive%' AND coalesce(t.body,'')='' ORDER BY coalesce(l.modified_at,l.created_at) DESC LIMIT 200`).all();
      return json({ids:results.map(row=>row.id).filter(each=>atLeast(roles.get(each)?.role,'editor')).slice(0,20)});
    }
    if(params.has('activity')){
      const item=params.get('item');
      if(item&&!roles.get(item)?.role)missing();
      // Who opened or downloaded what is a separate list, for administrators and owners.
      if(params.has('audit')){
        if(!canAudit(identity,item&&roles.get(item)))throw new RequestError('Only administrators and owners can see who opened files.',403);
        return libraryActivity(db,params,visible,null,auditActions);
      }
      return libraryActivity(db,params,visible,auditActions);
    }
    const items=early??listQuery();
    const shape=results=>{
      const out=[];
      for(const row of results){
        const access=roles.get(row.id);
        if(!access?.role)continue;
        const {staff_access,link_access,link_token,has_shares,shared_with_me,labels,...rest}=row;
        rest.labels=labels?JSON.parse(labels):[];
        // Where it was imported from is for the people who can update it.
        if(!atLeast(access.role,'editor'))rest.source=null;
        // Something shared from inside a folder this person cannot open starts its own tree.
        const hidden=rest.parent&&!roles.get(rest.parent)?.role;
        out.push({...rest,parent:hidden?null:rest.parent,shared_root:hidden?1:0,role:access.role,editable:atLeast(access.role,'editor')?1:0,
          shared:has_shares||link_access||staff_access?1:0,restricted:access.staff==='none'?1:0,shared_with_me:shared_with_me?1:0,
          linked:link_token&&tokens.includes(link_token)?1:0,...(identity.email?{}:{modified_by:null,modified_by_id:null})});
      }
      return out;
    };
    const linked=params.get('link');
    const opened=linked?await query('SELECT id,link_access,link_role FROM staff_library WHERE link_token=? AND link_access IS NOT NULL AND trashed_at IS NULL',linked).first():null;
    // A visitor who is not signed in can only view; say what signing in would allow.
    const extra=linked?{linked:opened?.id??null,...(!identity.email&&opened&&opened.link_role!=='viewer'?{signInTo:opened.link_role}:{})}:{};
    if(linked&&!extra.linked)throw new RequestError('This link was turned off or reset. Ask for a new one.',404);
    if(linked&&!roles.get(extra.linked)?.role)throw new RequestError(identity.email?'This link is limited to signed-in ACS accounts that have access.':'Sign in to open this link.',identity.email?403:401);
    if(params.has('items')||!staff)return listAnswer({items:shape((await items).results),maxFile,maxLarge,...extra},params.get('known'));
    const [{results},storage,drive]=await Promise.all([items,teamStorage(env,true,ctx).catch(()=>null),
      driveSettingsRow(db).catch(()=>null)]);
    // Large uploads go to Google Drive when an administrator has connected it.
    const connected=Boolean(drive?.connected)&&driveConfigured(env);
    return listAnswer({items:shape(results),maxFile,maxLarge,storage,drive:{connected,max:maxDrive,...(identity.admin?{email:drive?.email??null,folder:drive?.folder_name?{name:drive.folder_name,drive:drive.folder_drive}:null,full:Boolean(drive?.full_access),movable:drive?.movable??0,movable_bytes:drive?.movable_bytes??0}:{})},...extra},params.get('known'));
  }
  if(id&&method==='GET'&&new URL(request.url).searchParams.has('sharing'))
    return sharingInfo(db,identity,id,requireRole(await itemRole(db,identity,id,tokens),'viewer'));
  if(id&&method==='PUT'&&new URL(request.url).searchParams.has('form-settings')){
    const access=await itemRole(db,identity,id,tokens);requireRole(access,'editor');
    const form=await db.prepare('SELECT * FROM staff_library WHERE id=? AND trashed_at IS NULL').bind(id).first();
    if(!form)missing();
    return saveFormSettings(env,identity,form,await payload(request,1000),ctx);
  }
  if(id&&new URL(request.url).searchParams.has('thumbnail'))return thumbnail(request,env,identity,id,await itemRole(db,identity,id,tokens));
  if(id&&new URL(request.url).searchParams.has('comments')){
    const access=requireRole(await itemRole(db,identity,id,tokens),'viewer');
    const file=await query('SELECT id,name,creator FROM staff_library WHERE id=? AND bytes IS NOT NULL AND trashed_at IS NULL',id).first();
    if(!file)missing();
    return libraryComments(request,env,identity,file,access,ctx);
  }
  if(id&&['GET','POST','PATCH'].includes(method)){
    const access=requireRole(await itemRole(db,identity,id,tokens),method==='PATCH'?'editor':'viewer');
    const file=await query(`SELECT id,name,kind,format,content,bytes,creator,revision,object_key,modified_at,packed_bytes,edited_by,
      (SELECT created_at FROM library_versions WHERE file_id=staff_library.id ORDER BY id DESC LIMIT 1) AS versioned_at
      FROM staff_library WHERE id=? AND bytes IS NOT NULL AND trashed_at IS NULL`,id).first();
    if(!file)missing();
    if(method==='GET')ctx?.waitUntil?.(recordView(env,identity,file,file.kind||new URL(request.url).searchParams.has('edit')?'view':'download').catch(()=>{}));
    if(file.kind)return nativeFile(request,env,identity,file,ctx,access);
    file.object_key||=key(id);
    if(method==='PATCH'||method==='GET'&&new URL(request.url).searchParams.has('edit'))return nativeFile(request,env,identity,file,ctx,access);
    if(method!=='GET')missing();
    if(isDriveKey(file.object_key)||isRefKey(file.object_key))return driveDownload(env,file.object_key,request,mediaHeaders(file.name));
    // Videos and audio play from here, so a byte range is answered on its own (Safari needs it to play them).
    const range=request.headers.get('range')?.match(/^bytes=(\d+)-(\d*)$/);
    const size=file.packed_bytes?null:file.bytes;
    if(range&&size&&Number(range[1])<size){
      const offset=Number(range[1]),end=Math.min(size-1,range[2]?Number(range[2]):size-1);
      const part=await bucket.get(file.object_key,{range:{offset,length:end-offset+1}});
      if(!part)missing();
      const headers=new Headers(mediaHeaders(file.name));
      headers.set('Content-Range','bytes '+offset+'-'+end+'/'+size);headers.set('Content-Length',String(end-offset+1));headers.set('Accept-Ranges','bytes');
      return new Response(part.body,{status:206,headers});
    }
    const object=await bucket.get(file.object_key);
    if(!object)missing();
    const whole=new Response(object.body,{headers:mediaHeaders(file.name)});
    whole.headers.set('Accept-Ranges','bytes');
    return whole;
  }
  if(method==='POST'&&!id){
    const upload=request.headers.get('content-type')?.startsWith('multipart/form-data');
    const form=upload?await readUploadForm(request,maxFile+65536,'Files must be at most 25 MB.','Choose a file.'):null;
    // An imported Word, Excel or PowerPoint file arrives already converted.
    const body=upload?{}:await payload(request,2200000);
    // A Google Drive file is copied here straight from Google. A large photo or video stays there and comes back as a link to make.
    if(!upload&&body.google!==undefined&&!identity.email)throw new RequestError('Sign in to import from Google Drive.',401);
    const copied=upload||body.google===undefined?null:await googleCopy(body.google,maxFile,fetch,env);
    // A large photo or video stays in Google Drive and becomes a Library file that opens it from there.
    const reference=copied&&!(copied instanceof Blob)?{id:googleLink(copied.link)?.id,size:Number(copied.size)||0,type:copied.type}:null;
    if(reference&&!/^[A-Za-z0-9_-]{10,}$/.test(reference.id??''))return json({google_link:copied});
    if(reference)body.name=withExtension(typeof body.name==='string'&&body.name.trim()?body.name:copied.name,reference.type);
    const file=upload?form.get('file'):copied?new File([copied],typeof body.name==='string'&&body.name.trim()?body.name:copied.name):body.picture!==undefined?await remotePicture(body.picture):null;
    if((upload||file)&&(!(file instanceof Blob)||!file.size||file.size>maxFile))throw new RequestError('Choose a nonempty file up to 25 MB.');
    const name=nameOf(file?file.name:body.name),parent=(upload?form.get('parent'):body.parent)||null;
    if(parent&&(typeof parent!=='string'||!await query('SELECT id FROM staff_library WHERE id=? AND bytes IS NULL AND trashed_at IS NULL',parent).first()))missing();
    if(!identity.email)throw new RequestError('Sign in to add to the Library.',401);
    requireFolder(identity,parent&&await itemRole(db,identity,parent,tokens),parent);
    const item=crypto.randomUUID();
    // Items imported from a Google link keep it, so files made from Google files can be updated from them later.
    const source=sourceLink(upload?form.get('source'):body.source??body.google);
    // A picture made for a document or presentation in the same folder belongs to it.
    const attach=file&&String((upload?form.get('attach'):body.attach)??'').match(/^[a-f0-9-]{36}$/)?.[0]||null;
    if(reference){
      const now=Date.now();
      const result=await save(db,query(`INSERT INTO staff_library(id,parent,name,bytes,creator,created_at,object_key)
        SELECT ?,?,?,?,?,?,? WHERE ? IS NULL OR EXISTS(SELECT 1 FROM staff_library WHERE id=? AND bytes IS NULL AND trashed_at IS NULL)`,
        item,parent,name,reference.size,user,now,refPrefix+reference.id,parent,parent),logCreated(db,user,item,name,'import',now),
        ...(source?[linkSource(db,item,source,now)]:[]));
      if(!result.meta.changes)throw new RequestError('The folder changed. Refresh the Library.',409);
      return json({id:item,name});
    }
    if(body.copy!==undefined&&!file)return copyFile(env,identity,body.copy,item,name,parent,ctx,tokens);
    const kind=file?null:body.kind??null;
    const imported=kind!==null&&kind!=='shortcut'&&body.content!==undefined;
    if(imported&&(!['document','spreadsheet','presentation','form'].includes(kind)||!valid(kind,body.content)))
      throw new RequestError('This file could not be imported. Its contents are larger or different from what the Library holds.');
    // A shortcut points at something the person can open, and opens it.
    if(kind==='shortcut'){
      const target=typeof body.target==='string'&&await query('SELECT id,format FROM staff_library WHERE id=? AND trashed_at IS NULL',body.target).first();
      if(!target||target.format==='shortcut')throw new RequestError('Choose something to make a shortcut to.',404);
      requireRole(await itemRole(db,identity,target.id,tokens),'viewer');
    }
    const content=kind===null?null:JSON.stringify(kind==='shortcut'?{target:body.target}:imported?body.content:initialContent(kind,body.url));
    const bytes=file?.size??(content?new TextEncoder().encode(content).length:null);
    if(imported&&bytes>2000000)throw new RequestError('This file is too large to import. Upload it as it is instead.');
    if(bytes)await checkQuota(db,user,bytes);
    // Large imported files are kept compressed in storage, as saving them would.
    const pack=imported?await packContent(content,bytes):{objectKey:null,packed:null};
    if(content)await checkCapacity(env,pack.packed?.byteLength??bytes,ctx);
    let capacity=null,digest=null,objectKey=pack.objectKey;
    if(pack.packed)await bucket.put(objectKey,pack.packed);
    if(file){
      const storage=await teamStorage(env).catch(()=>null);
      if(!storage)throw new RequestError('Storage usage is unavailable. Try uploading again later.',503);
      const buffer=await file.arrayBuffer();
      digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buffer)),v=>v.toString(16).padStart(2,'0')).join('');
      const duplicate=await query('SELECT object_key FROM staff_library WHERE digest=? AND kind IS NULL LIMIT 1',digest).first();
      objectKey=duplicate?.object_key||key(item);
      if(!duplicate){
        if(file.size>storage.available)throw new RequestError('This file would exceed the 100 GB ACS storage budget.',409);
        capacity=storage.limit-storage.media-storage.songbase-storage.database-storage.versions-file.size;
        await bucket.put(objectKey,buffer);
      }
    }
    try{
      // Folders can only be trashed when empty. Check the parent again atomically.
      const now=Date.now();
      const result=await save(db,query(`INSERT INTO staff_library(id,parent,name,bytes,creator,created_at,kind,format,content,digest,object_key,packed_bytes)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE (? IS NULL OR EXISTS(SELECT 1 FROM staff_library WHERE id=? AND bytes IS NULL AND trashed_at IS NULL))
          AND (? IS NULL OR (SELECT coalesce(sum(bytes),0) FROM (SELECT coalesce(packed_bytes,bytes) AS bytes FROM staff_library WHERE (kind IS NULL AND bytes IS NOT NULL OR object_key IS NOT NULL) AND coalesce(object_key,'') NOT LIKE 'gdrive%' GROUP BY coalesce(object_key,id)))<=?)`,
        item,parent,name,bytes,user,now,storedAs[kind]??kind,storedAs[kind]?kind:null,pack.packed?null:content,digest,objectKey,pack.packed?.byteLength??null,parent,parent,capacity,capacity),
        logCreated(db,user,item,name,file?'upload':imported?'import':'create',now),...(source?[linkSource(db,item,source,now)]:[]),...(attach?[attachTo(db,item,attach,parent)]:[]));
      if(!result.meta.changes)throw new RequestError('The folder or available storage changed. Refresh the Library.',409);
    }catch(error){
      if(objectKey===key(item)||pack.packed)await bucket.delete(objectKey);
      throw error;
    }
    // New blank files have nothing to find yet; their first save indexes them.
    if(file||imported)ctx?.waitUntil?.(indexItem(env,item).catch(()=>{}));
    // A new file opens straight away, so send what reading it with ?edit=1 would return.
    return json(content?{id:item,file:{kind,name,revision:0,content:JSON.parse(content),editable:true,role:'owner',owner:true}}:{id:item});
  }
  if(method==='PUT'){
    const body=await payload(request,100000),{action}=body,ids=id?[id]:body.ids;
    if(action==='share'&&id)return shareItem(env,identity,id,ctx,body,tokens);
    if(action==='policy')return savePolicy(db,identity,body);
    // Records where a file uploaded in parts was imported from (a single request records it as it creates the file).
    // The words of a PDF, read by a staff browser for searching inside files.
    if(action==='text'&&id){
      if(!identity.email)throw new RequestError('Sign in to change Library items.',401);
      requireRole(await itemRole(db,identity,id,tokens),'editor');
      if(typeof body.text!=='string'||body.text.length>400000)throw new RequestError('Send the text of a PDF.');
      await savePdfText(env,id,body.text);
      return json({ok:true});
    }
    if(action==='source'&&id){
      if(!identity.email)throw new RequestError('Sign in to change Library items.',401);
      requireRole(await itemRole(db,identity,id,tokens),'editor');
      const link=sourceLink(body.link);
      if(!link)throw new RequestError('Use a Google Drive, Docs, Sheets or Slides link.');
      await linkSource(db,id,link,Date.now()).run();
      return json({source:link});
    }
    if(!Array.isArray(ids)||!ids.length||ids.length>1000||ids.some(value=>typeof value!=='string'||!/^[a-f0-9-]{36}$/.test(value)))
      throw new RequestError('Choose between 1 and 1,000 items.');
    if(!identity.email)throw new RequestError('Sign in to change Library items.',401);
    // Every chosen item needs editing access, and so does the folder it moves to.
    const roles=await libraryRoles(db,identity,tokens);
    if(organizeActions.has(action))return organize(env,identity,body,roles,ids);
    for(const value of ids)requireRole(roles.get(value),'editor','You can view some of these items but not change them.');
    if(action==='trash'&&await held(db,ids))throw new RequestError('Something here is on hold, so it cannot go to trash.',403);
    if(action==='move'&&(body.parent===null||typeof body.parent==='string'))requireFolder(identity,body.parent&&roles.get(body.parent),body.parent);
    // Keep both: a move or restore may give chosen items new names (`names`, id → name) in the same write.
    const names={};
    if(body.names!=null&&(action==='move'||action==='restore')){
      if(typeof body.names!=='object'||Array.isArray(body.names))throw new RequestError('Choose valid names.');
      for(const [key,value] of Object.entries(body.names)){
        if(!ids.includes(key))throw new RequestError('Choose valid names.');
        names[key]=nameOf(value);
      }
    }
    // Replace: an item of the same type already using the name where a chosen item goes moves to trash in the same write.
    // Folders and pictures that belong to a document are never replaced. Earlier Workers ignore `replace` and refuse with 409.
    let replacing=[];
    if(body.replace===true&&(action==='move'||action==='rename'||action==='restore')){
      const {results}=await query(`SELECT DISTINCT x.id,x.name,x.bytes IS NULL AS folder,x.attached_to IS NOT NULL AS attached
        FROM json_each(?) chosen JOIN staff_library c ON c.id=chosen.value
        JOIN staff_library x ON ifnull(x.parent,'')=ifnull(CASE WHEN ?='move' THEN ? ELSE c.parent END,'')
          AND x.name=coalesce(json_extract(?,'$."'||c.id||'"'),?,c.name)
          AND (x.bytes IS NULL)=(c.bytes IS NULL) AND ifnull(x.kind,'')=ifnull(c.kind,'') AND ifnull(x.format,'')=ifnull(c.format,'')
        WHERE x.trashed_at IS NULL AND x.id NOT IN (SELECT value FROM json_each(?))`,
      JSON.stringify(ids),action,action==='move'?body.parent??null:null,JSON.stringify(names),action==='rename'?nameOf(body.name):null,JSON.stringify(ids)).all();
      for(const row of results){
        if(row.folder)throw new RequestError('A folder named “'+row.name+'” is already there. Folders are never replaced: keep both or choose another name.',409);
        if(row.attached)throw new RequestError('“'+row.name+'” belongs to a document, so it cannot be replaced. Keep both or choose another name.',409);
        requireRole(roles.get(row.id),'editor','You can view “'+row.name+'” but not replace it.');
      }
      replacing=results.map(row=>row.id);
      if(replacing.length&&await held(db,replacing))throw new RequestError('What this would replace is on hold, so it cannot go to trash.',403);
    }
    // Materialize the full eligibility check before changing any row, even for a bulk move.
    let assignment,condition,checks=[],values=[];
    if(action==='move'){
      const destination=body.parent;
      if(destination!==null&&typeof destination!=='string')throw new RequestError('Choose a folder.');
      assignment='parent=?';
      condition=`(? IS NULL OR (EXISTS(SELECT 1 FROM ancestors)
        AND NOT EXISTS(SELECT 1 FROM ancestors JOIN chosen USING(id))))`;
      checks=[destination];
      values=[destination];
    }else if(action==='rename'&&ids.length===1){
      assignment='name=?';
      condition='1';
      values=[nameOf(body.name)];
    }else if(action==='trash'){
      // A folder goes to trash with everything in it, all marked with the same time so they return together.
      assignment='trashed_at=?';
      // Later than anything already in trash inside, so Restore never brings back what was trashed on its own.
      const latest=(await query(`WITH RECURSIVE tree(id) AS (SELECT value FROM json_each(?) UNION SELECT c.id FROM staff_library c JOIN tree t ON c.parent=t.id)
        SELECT max(trashed_at) AS at FROM staff_library WHERE id IN (SELECT id FROM tree)`,JSON.stringify(ids)).first())?.at??0;
      values=[Math.max(Date.now(),latest+1)];
      condition='1';
    }else if(action==='restore'){
      assignment='trashed_at=NULL';
      condition='(item.parent IS NULL OR EXISTS(SELECT 1 FROM staff_library p WHERE p.id=item.parent AND p.trashed_at IS NULL))';
    }else throw new RequestError('Choose a valid Library action.');
    const now=Date.now();
    // What went to trash with a folder comes back with it: the items inside marked with the folder's time.
    let inside=[];
    if(action==='trash')inside=[query(`WITH RECURSIVE tree(id) AS (
        SELECT id FROM staff_library WHERE id IN (SELECT value FROM json_each(?)) AND bytes IS NULL AND trashed_at=?
        UNION SELECT c.id FROM staff_library c JOIN tree t ON c.parent=t.id WHERE c.trashed_at IS NULL OR c.trashed_at=?)
      UPDATE staff_library SET trashed_at=?,revision=revision+1,edit_op=NULL WHERE id IN (SELECT id FROM tree) AND trashed_at IS NULL`,JSON.stringify(ids),values[0],values[0],values[0])];
    if(action==='restore'){
      const {results:folders}=await query('SELECT id,trashed_at FROM staff_library WHERE id IN (SELECT value FROM json_each(?)) AND bytes IS NULL AND trashed_at IS NOT NULL',JSON.stringify(ids)).all();
      inside=folders.map(folder=>query(`WITH RECURSIVE tree(id) AS (
          SELECT id FROM staff_library WHERE id=? AND trashed_at IS NULL
          UNION SELECT c.id FROM staff_library c JOIN tree t ON c.parent=t.id WHERE c.trashed_at=?)
        UPDATE staff_library SET trashed_at=NULL,revision=revision+1 WHERE id IN (SELECT id FROM tree) AND trashed_at=?`,folder.id,folder.trashed_at,folder.trashed_at));
    }
    // A document's pictures move and go to trash with it, and come back with it.
    const chosen=JSON.stringify(ids);
    if(action==='move')inside.push(query(`UPDATE OR IGNORE staff_library SET parent=?,revision=revision+1 WHERE attached_to IN (SELECT value FROM json_each(?))
      AND trashed_at IS NULL AND ifnull(parent,'')<>ifnull(?,'') AND attached_to IN (SELECT id FROM staff_library WHERE ifnull(parent,'')=ifnull(?,''))`,body.parent,chosen,body.parent,body.parent));
    if(action==='trash')inside.push(query(`UPDATE staff_library SET trashed_at=?,revision=revision+1 WHERE attached_to IN (SELECT value FROM json_each(?)) AND trashed_at IS NULL
      AND attached_to IN (SELECT id FROM staff_library WHERE trashed_at=?)`,values[0],chosen,values[0]));
    if(action==='restore'){
      const {results:owners}=await query(`SELECT id,trashed_at FROM staff_library WHERE id IN (SELECT value FROM json_each(?)) AND kind IN ('document','presentation') AND trashed_at IS NOT NULL`,chosen).all();
      for(const owner of owners)inside.push(query(`UPDATE staff_library SET trashed_at=NULL,revision=revision+1 WHERE attached_to=? AND trashed_at=?
        AND EXISTS(SELECT 1 FROM staff_library WHERE id=? AND trashed_at IS NULL)`,owner.id,owner.trashed_at,owner.id));
    }
    // Which chosen items may change: the same check guards Replace's trash and the change itself.
    const eligible=`WITH RECURSIVE chosen(id) AS (SELECT DISTINCT value FROM json_each(?)),
      ancestors(id,parent) AS (
        SELECT id,parent FROM staff_library WHERE id=? AND bytes IS NULL AND trashed_at IS NULL
        UNION SELECT p.id,p.parent FROM staff_library p JOIN ancestors a ON p.id=a.parent
      ), allowed AS MATERIALIZED (
        SELECT item.id FROM staff_library item JOIN chosen USING(id)
        WHERE (? IS NULL OR item.revision=(SELECT value FROM json_each(?) WHERE key=item.id)) AND item.trashed_at IS ${action==='restore'?'NOT ':''}NULL AND ${condition}
      )`;
    const eligibleValues=[JSON.stringify(ids),action==='move'?body.parent:null,body.expected==null?null:1,JSON.stringify(body.expected??{}),...checks];
    // What Replace sends to trash goes first, with its own history entry and any pictures that belong to it,
    // and only when every chosen item can change, since a batch is undone only by an error.
    const before=replacing.length?[
      query(`${eligible} UPDATE staff_library SET trashed_at=?,revision=revision+1,edit_op=NULL,modified_at=?,modified_by=?
        WHERE id IN (SELECT value FROM json_each(?)) AND trashed_at IS NULL AND (SELECT count(*) FROM allowed)=?`,
      ...eligibleValues,now,now,user,JSON.stringify(replacing),ids.length),
      await logChanged(db,user,replacing,'trash',now),
      query(`UPDATE staff_library SET trashed_at=?,revision=revision+1 WHERE attached_to IN (SELECT value FROM json_each(?)) AND trashed_at IS NULL
        AND attached_to IN (SELECT id FROM staff_library WHERE trashed_at=?)`,now,JSON.stringify(replacing),now)]:[];
    if(Object.keys(names).length){
      assignment+=`,name=coalesce(json_extract(?,'$."'||id||'"'),name)`;
      values.push(JSON.stringify(names));
    }
    const result=await saveAfter(db,before,query(`${eligible}
      UPDATE staff_library SET revision=revision+1,edit_op=NULL,modified_at=?,modified_by=?,${assignment} WHERE id IN (SELECT id FROM allowed) AND (SELECT count(*) FROM allowed)=?`,
      ...eligibleValues,now,user,...values,ids.length),await logChanged(db,user,ids,action,now),...inside);
    if(!result.meta.changes)throw new RequestError(action==='trash'?'These items changed or are already in trash. Refresh the Library.':
      action==='restore'?'Restore the parent folder first.':'The items changed, or the destination is inside a selected folder. Refresh the Library.',409);
    return json(replacing.length?{ok:true,replaced:replacing}:{ok:true});
  }
  missing();
}
