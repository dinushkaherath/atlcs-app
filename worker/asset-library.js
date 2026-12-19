import {RequestError} from './common.js';
import {json,payload,short,groupId} from './http.js';
import {canManage,requireManagement} from './roles.js';
import {requireCommunityMembership} from './community-membership.js';
import {readUploadForm,serveMediaFile} from './media-files.js';
import {validateMediaHeader} from './upload-validation.js';
import {communityLimit} from './rate-limits.js';
import {recordingType} from './recording-uploads.js';

const trashRetention=30*86400000;
const thumbKey=id=>'asset-thumb-'+id;
export async function pruneAssetTrash(db,now=Date.now()){
  const expired='SELECT id FROM asset_library WHERE trashed_at<=? ORDER BY trashed_at,id LIMIT 100';
  // Grid previews go with their asset (queued first; queuing one twice is harmless).
  await db.prepare(`INSERT OR IGNORE INTO pending_media_deletions(id) SELECT 'asset-thumb-'||id FROM (${expired})`).bind(now-trashRetention).run();
  await db.prepare(`DELETE FROM asset_library WHERE id IN (${expired})`).bind(now-trashRetention).run();
}

const missing='Asset not found.';
const categories=['home','event','artwork','recording','chat','member'];
export const assetCategoriesFor=identity=>categories.filter(c=>identity.admin||(c==='event'?canManage(identity,'events'):['home','artwork','recording'].includes(c)&&canManage(identity,'media')));
const defaultNames=['Home photos','Event graphics','Artwork','Recordings','Chat contributions','Member uploads'];
const supported=mime=>/^(image\/(jpeg|png|webp|gif)|video\/(mp4|quicktime|webm))$/.test(mime);

export async function assetLibrary(request,env,identity,id,publicGallery=false){
  const db=env.DB, bucket=env.MEDIA_BUCKET;
  if(!publicGallery&&!identity.email)throw new RequestError('Sign in to view assets.',401);
  const access=publicGallery?categories:assetCategoriesFor(identity);
  if(!access.length)throw new RequestError('Asset library access required.',403);
  const p=new URL(request.url).searchParams;
  const now=Date.now(), cutoff=now-trashRetention;
  const trash=!publicGallery&&p.get('view')==='trash'&&p.get('purpose')!=='home';
  const provenance='category IN ('+access.map(()=>'?').join(',')+')';
  if(id&&!publicGallery&&request.method==='DELETE'){
    const result=await db.prepare('UPDATE asset_library SET trashed_at=? WHERE id=? AND '+provenance+' AND trashed_at IS NULL'+(identity.admin?'':' AND gallery=0')).bind(now,id,...access).run();
    if(!result.meta.changes)throw new RequestError('Asset unavailable or administrator access required.',404);
    return json({ok:true});
  }
  // The original category is provenance and remains the access-control boundary.
  if(id==='categories'&&!publicGallery&&request.method==='POST'){
    if(!identity.admin)throw new RequestError('Administrator access required.',403);
    const {action,name,categoryId}=await payload(request);
    if(action==='add'){
      const label=short(name,80).trim();
      if(!label)throw new RequestError('Enter a category name.');
      const index=defaultNames.findIndex(n=>n.toLowerCase()===label.toLowerCase());
      const result=await db.prepare('INSERT OR IGNORE INTO asset_categories(id,name) VALUES (?,?)').bind(index<0?crypto.randomUUID():categories[index],index<0?label:defaultNames[index]).run();
      if(!result.meta.changes)throw new RequestError('That category already exists.',409);
    }else if(action==='remove'){
      await db.prepare('DELETE FROM asset_categories WHERE id=?').bind(categoryId??'').run();
    }else if(action==='restore'){
      await db.batch(categories.map((c,i)=>db.prepare('INSERT OR IGNORE INTO asset_categories(id,name) VALUES (?,?)').bind(c,defaultNames[i])));
    }else throw new RequestError('Invalid category action.');
    return json({ok:true});
  }
  // A grid preview made by the manager's browser from the picture it already loaded (480 px JPEG).
  if(request.method==='PUT'&&id&&!publicGallery&&p.has('thumb')){
    const row=await db.prepare("SELECT id FROM asset_library WHERE id=? AND trashed_at IS NULL AND mime LIKE 'image/%' AND "+provenance).bind(id,...access).first();
    if(!row)throw new RequestError(missing,404);
    if(Number(request.headers.get('content-length'))>300_000)throw new RequestError('Preview too large.',413);
    const bytes=new Uint8Array(await request.arrayBuffer());
    if(bytes.length>300_000||bytes[0]!==0xff||bytes[1]!==0xd8||bytes[2]!==0xff)throw new RequestError('Send a JPEG preview.');
    await bucket.put(thumbKey(id),bytes,{httpMetadata:{contentType:'image/jpeg'}});
    return json({ok:true});
  }
  if(request.method==='PUT'&&id&&!publicGallery){
    const body=await payload(request);
    if(body.restore===true){
      const result=await db.prepare('UPDATE asset_library SET trashed_at=NULL WHERE id=? AND '+provenance+' AND trashed_at>?'+(identity.admin?'':' AND gallery=0')).bind(id,...access,cutoff).run();
      if(!result.meta.changes)throw new RequestError('Asset unavailable or administrator access required.',404);
      return json({ok:true});
    }
    if(Object.hasOwn(body,'categoryIds')){
      const {categoryIds}=body;
      if(!Array.isArray(categoryIds)||categoryIds.length>100||categoryIds.some(c=>typeof c!=='string'||c.length>80))throw new RequestError('Choose valid categories.');
      const row=await db.prepare('SELECT id FROM asset_library WHERE id=? AND trashed_at IS NULL AND category IN ('+access.map(()=>'?').join(',')+')').bind(id,...access).first();
      if(!row)throw new RequestError(missing,404);
      const ids=[...new Set(categoryIds)];
      const {results}=await db.prepare('SELECT id FROM asset_categories').all();
      if(ids.some(c=>!results.some(r=>r.id===c)))throw new RequestError('A category no longer exists. Refresh and try again.',409);
      await db.batch([db.prepare('DELETE FROM asset_category_memberships WHERE asset_id=?').bind(id),...ids.map(c=>db.prepare('INSERT INTO asset_category_memberships(asset_id,category_id) VALUES (?,?)').bind(id,c))]);
      return json({ok:true});
    }
    if(!identity.admin)throw new RequestError('Administrator access required.',403);
    const {gallery}=body;
    if(typeof gallery!=='boolean')throw new RequestError('Choose gallery visibility.');
    const result=await db.prepare("UPDATE asset_library SET gallery=? WHERE id=? AND trashed_at IS NULL AND (mime LIKE 'image/%' OR mime LIKE 'video/%')").bind(Number(gallery),id).run();
    if(!result.meta.changes)throw new RequestError(missing,404);
    return json({ok:true});
  }
  if(!['GET','HEAD'].includes(request.method))throw new RequestError('Invalid method.',405);
  const scope=provenance+(publicGallery?' AND gallery=1':'')+(trash?' AND trashed_at>?':' AND trashed_at IS NULL');
  const scopeValues=[...access,...(trash?[cutoff]:[])];
  if(id){
    const row=await db.prepare('SELECT * FROM asset_library WHERE id=? AND '+scope).bind(id,...scopeValues).first();
    if(!row)throw new RequestError(missing,404);
    // Grids ask for a preview; without one they get the original, marked so the page can make the preview.
    const preview=p.has('thumb')&&row.mime.startsWith('image/')&&request.method==='GET'&&await bucket?.get(thumbKey(id));
    if(preview)return new Response(preview.body,{headers:{'Content-Type':'image/jpeg','Cache-Control':'private, max-age=86400','ETag':preview.httpEtag,
      'Content-Security-Policy':"default-src 'none'",'X-Content-Type-Options':'nosniff'}});
    if(p.has('thumb')&&row.mime.startsWith('image/')){
      const original=await assetOriginal(request,bucket,row);
      const marked=new Response(original.body,original);
      marked.headers.set('X-ACS-Thumb','missing');
      return marked;
    }
    return assetOriginal(request,bucket,row);
  }
  async function assetOriginal(request,bucket,row){
    if(row.object_key){
      const object=await bucket?.head(row.object_key);
      if(!object)throw new RequestError(missing,404);
      const type=row.category==='recording'?recordingType(row.object_key):null;
      return serveMediaFile(request,bucket,row.object_key,{mime:type&&type!=='legacy'?type:row.mime,size:object.size,etag:object.httpEtag},missing);
    }
    const bytes=Uint8Array.from(atob(row.image_base64),c=>c.charCodeAt(0));
    return new Response(request.method==='HEAD'?null:bytes,{headers:{'Content-Type':row.mime,'Content-Length':String(bytes.length),'Cache-Control':'private, no-store','Content-Security-Policy':"default-src 'none'",'X-Content-Type-Options':'nosniff'}});
  }
  const category=p.get('category')||'all', type=p.get('type')||'all';
  if((publicGallery&&category!=='all'&&!access.includes(category))||!['all','image','video','audio'].includes(type))throw new RequestError('Invalid filter.');
  const homePicker=!publicGallery&&p.get('purpose')==='home';
  if(homePicker)requireManagement(identity,'media');
  const q=short(p.get('q'),160).toLowerCase();
  const selection=p.get('selection')||'all';
  if(!['all','selected','unselected'].includes(selection))throw new RequestError('Invalid gallery filter.');
  const offset=Number(p.get('offset')||0);
  if(!Number.isSafeInteger(offset)||offset<0)throw new RequestError('Invalid page.');
  const {results}=await db.prepare(`SELECT id,category,title,mime,created,gallery,trashed_at AS trashedAt,object_key IS NOT NULL AS original, (SELECT json_group_array(category_id) FROM asset_category_memberships WHERE asset_id=asset_library.id) AS categoryIds${homePicker?", (SELECT h.id FROM home_photos h WHERE h.mime=asset_library.mime AND (h.object_key=asset_library.object_key OR h.image_base64=asset_library.image_base64) LIMIT 1) AS homePhotoId":""} FROM asset_library WHERE ${scope}
    ${homePicker?"AND mime IN ('image/jpeg','image/png','image/webp')":""}
    AND (?='all' OR gallery=?) AND ${publicGallery?"(?='all' OR category=? OR category=?)":"(?='all' OR (?='uncategorized' AND NOT EXISTS (SELECT 1 FROM asset_category_memberships WHERE asset_id=asset_library.id)) OR EXISTS (SELECT 1 FROM asset_category_memberships WHERE asset_id=asset_library.id AND category_id=?))"} AND (?='all' OR mime LIKE ?||'/%') AND instr(lower(title||' '||${publicGallery?'category':"COALESCE((SELECT group_concat(c.name,' ') FROM asset_category_memberships m JOIN asset_categories c ON c.id=m.category_id WHERE m.asset_id=asset_library.id),'')"}||' '||COALESCE(source_id,'')||' '||COALESCE(object_key,'')),?)>0
    ORDER BY created DESC,id DESC LIMIT 31 OFFSET ?`).bind(...scopeValues,selection,Number(selection==='selected'),category,category,category,type,type,q,offset).all();
  const catalog=publicGallery?[]:(await db.prepare('SELECT id,name FROM asset_categories ORDER BY name COLLATE NOCASE').all()).results;
  return json({canCurate:!publicGallery&&Boolean(identity.admin),categories:access,categoryCatalog:catalog,assets:results.slice(0,30).map(({categoryIds,...asset})=>publicGallery?asset:{...asset,categoryIds:JSON.parse(categoryIds||'[]')}),next:results.length>30?offset+30:null});
}

export async function contributeAsset(request,env,identity,action){
  const managed=action==='event'||action==='artwork';
  if(managed)requireManagement(identity,action==='event'?'events':'media');else requireCommunityMembership(identity);
  if(request.method!=='POST')throw new RequestError('Invalid method.',405);
  const {DB:db,MEDIA_BUCKET:bucket}=env;
  if(!bucket)throw new RequestError('Uploads unavailable.',503);
  await communityLimit(request,db,identity.userId,'asset-contribution',12,60);
  if(action==='chat'){
    const {kind,id,messageId,title}=await payload(request);
    if(!['group','direct'].includes(kind)||!groupId.test(id??'')||!Number.isSafeInteger(messageId)||messageId<1)throw new RequestError('Choose an attachment.');
    const group=kind==='group';
    const sql=group?`SELECT m.attachment_key AS key,m.attachment_mime AS mime FROM messages m JOIN members s ON s.group_id=m.group_id AND s.user_id=? WHERE m.group_id=? AND m.id=? AND m.user_id=? AND m.deleted_at IS NULL`:
      `SELECT m.attachment_key AS key,m.attachment_mime AS mime FROM direct_messages m JOIN direct_conversations c ON c.id=m.conversation_id AND (c.first_user=? OR c.second_user=?) WHERE m.conversation_id=? AND m.id=? AND m.sender_id=? AND m.deleted_at IS NULL`;
    const row=await db.prepare(sql).bind(identity.userId,...(group?[]:[identity.userId]),id,messageId,identity.userId).first();
    if(!row?.key||!supported(row.mime))throw new RequestError('Only your own photo or video attachments can be contributed.',404);
    // Copy rather than retain the private chat object; deleting a chat still deletes its private bytes.
    const obj=await bucket.get(row.key);
    if(!obj)throw new RequestError(missing,404);
    const key='asset-'+crypto.randomUUID();
    const source='chat-'+row.key;
    await bucket.put(key,await new Response(obj.body).arrayBuffer(),{httpMetadata:{contentType:row.mime}});
    try{
      const result=await db.prepare("INSERT OR IGNORE INTO asset_library(category,title,mime,object_key,source_id) VALUES ('chat',?,?,?,?)").bind(short(title,160)||'Chat '+(row.mime.startsWith('image/')?'photo':'video'),row.mime,key,source).run();
      if(!result.meta.changes)await bucket.delete(key);
    }catch(error){await bucket.delete(key);throw error;}
    return json({ok:true});
  }
  if(action&&!managed)throw new RequestError(missing,404);
  const limit=(managed?20:10)*1024*1024;
  const form=await readUploadForm(request,limit+8192,'File exceeds the upload limit.','Choose a photo or video.');
  const file=form.get('file');
  if(!file||typeof file==='string'||!file.size||file.size>limit||!supported(file.type))throw new RequestError('Choose a supported photo or video within the upload limit.');
  const mime=await validateMediaHeader(file), key='asset-'+crypto.randomUUID();
  await bucket.put(key,await file.arrayBuffer(),{httpMetadata:{contentType:mime}});
  try{await db.prepare("INSERT INTO asset_library(category,title,mime,object_key) VALUES (?,?,?,?)").bind(managed?action:'member',short(form.get('title'),160)||short(file.name,160)||'Member upload',mime,key).run();}
  catch(error){await bucket.delete(key);throw error;}
  return json({ok:true},201);
}
