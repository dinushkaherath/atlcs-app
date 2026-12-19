import {RequestError} from './common.js';
import {groupId,json,payload,short} from './http.js';
import {requireManagement} from './roles.js';
import {validateMediaHeader} from './upload-validation.js';
import {readUploadForm} from './media-files.js';
import {assetCategoriesFor} from './asset-library.js';
import {drainMediaDeletions} from './media-cleanup.js';

const original='original';
const maxPhotos=24;
const legacyImageBytes=256*1024;
const maxImageBytes=10*1024*1024;
const maxUploadBytes=30*1024*1024;
const imageTypes=new Set(['image/jpeg','image/png','image/webp']);
const allowedModes=['single','carousel'];
const notFound=()=>new RequestError('Home photo not found.',404);
// Screen-sized copies (JPEG) made by a media manager's browser from the original; Home asks for one
// with ?w= and falls back to the original. Viewers and downloads use the original.
export const displayWidths=[1280,2560];
const displayKey=(id,width)=>`home-display-${id}-${width}`;
const maxDisplayBytes=3*1024*1024;
const clockTime=/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;

async function settings(db){
  const {results}=await db.prepare(`SELECT s.mode,s.revision,p.id,p.preview,p.center_line,p.display_hours FROM home_photo_settings s
    LEFT JOIN home_photos p ON 1=1 WHERE s.id=1 ORDER BY p.position`).all();
  const {mode,revision}=results[0];
  return {mode,revision,photos:results.filter(row=>row.id!==null).map(({id,preview,center_line,display_hours})=>({
    id,src:id===original?'/assets/acs-intro.jpg':'/api/home-photos/'+id,...(preview?{preview}:{}),...(center_line==null?{}:{centerLine:center_line}),
    ...(display_hours===null?{}:{displayHours:JSON.parse(display_hours)})
  }))};
}

export async function publicHomePhotos(request,{DB:db,MEDIA_BUCKET:bucket},id) {
  if(!id){
    const {mode,photos}=await settings(db);
    return json({mode,photos});
  }
  if(!groupId.test(id))throw notFound();
  const image=await db.prepare('SELECT mime,image_base64,object_key FROM home_photos WHERE id=?').bind(id).first();
  if(!image)throw notFound();
  const {mime,image_base64,object_key}=image;
  const head=request.method==='HEAD';
  const width=Number(new URL(request.url).searchParams.get('w'));
  if(object_key&&!head&&displayWidths.includes(width)){
    const copy=await bucket?.get(displayKey(id,width));
    if(copy)return new Response(copy.body,{headers:{'Content-Type':'image/jpeg','Content-Length':String(copy.size),
      'Cache-Control':'public, max-age=300','Content-Security-Policy':"default-src 'none'",'X-Content-Type-Options':'nosniff'}});
  }
  let bytes=null,size;
  if(object_key){
    const object=await (head?bucket?.head(object_key):bucket?.get(object_key));
    if(!object)throw notFound();
    if(!head)bytes=object.body;
    size=object.size;
  }else{
    const decoded=atob(image_base64);
    size=decoded.length;
    if(!head)bytes=Uint8Array.from(decoded,letter=>letter.charCodeAt(0));
  }
  return new Response(bytes,{headers:{
    'Content-Type':mime,'Content-Length':String(size),'Cache-Control':'public, max-age=300',
    'Content-Security-Policy':"default-src 'none'",'X-Content-Type-Options':'nosniff'
  }});
}

async function legacyImageEntry(value) {
  if(typeof value!=='string'||value.length>Math.ceil(legacyImageBytes/3)*4+32)throw new RequestError('Each prepared photo must be 256 KB or smaller.',413);
  const parts=/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if(!parts)throw new RequestError('Choose a JPEG, PNG or WebP photo.');
  const [,mime,encoded]=parts;
  let bytes;
  try{bytes=Uint8Array.from(atob(encoded),letter=>letter.charCodeAt(0));}
  catch{throw new RequestError('This photo could not be read.');}
  if(!bytes.length||bytes.length>legacyImageBytes)throw new RequestError('Each prepared photo must be 256 KB or smaller.',413);
  await validateMediaHeader(new Blob([bytes],{type:mime}));
  return {id:crypto.randomUUID(),mime,encoded};
}

async function photoInput(request){
  if(!request.headers.get('content-type')?.startsWith('multipart/form-data;')){
    return {body:await payload(request,Math.ceil(legacyImageBytes/3)*4*maxPhotos+8192),files:new Map()};
  }
  const tooLarge='Upload up to 30 MB of new Home photos per save.';
  const form=await readUploadForm(request,maxUploadBytes+maxPhotos*16384+16384,tooLarge,'Choose Home photos to upload.');
  const files=new Map();
  let body,total=0;
  for(const [name,value] of form){
    if(name==='settings'&&typeof value==='string'&&body===undefined){
      try{body=JSON.parse(value);}catch{throw new RequestError('Home photo settings could not be read.');}
      continue;
    }
    if(!/^photo-(?:0|[1-9][0-9]*)$/.test(name)||Number(name.slice(6))>=maxPhotos||files.has(name)||typeof value==='string'||!value.size||!imageTypes.has(value.type)){
      throw new RequestError('Choose a JPEG, PNG or WebP photo.');
    }
    if(value.size>maxImageBytes)throw new RequestError('Each Home photo must be 10 MB or smaller.',413);
    total+=value.size;
    if(total>maxUploadBytes)throw new RequestError(tooLarge,413);
    files.set(name,value);
  }
  return {body,files};
}

export async function manageHomePhotos(request,env,identity,ctx) {
  const {DB:db,MEDIA_BUCKET:bucket}=env;
  requireManagement(identity,'media');
  if(request.method==='GET')return json(await settings(db));
  if(request.method!=='PUT')throw new RequestError('Invalid method.',405);
  const {body,files}=await photoInput(request);
  const {mode,revision,photos}=body??{};
  if(!allowedModes.includes(mode)||typeof revision!=='string'||!Array.isArray(photos)||photos.length<1||photos.length>maxPhotos){
    throw new RequestError('Choose a display mode and one to '+maxPhotos+' photos.');
  }
  const conflict=()=>new RequestError('The Home photos changed. Reload this page before saving again.',409);
  const current=await settings(db);
  if(current.revision!==revision)throw conflict();
  const available=new Map(current.photos.map(photo=>[photo.id,photo]));
  const entries=[];
  const assetCategories=assetCategoriesFor(identity);
  const selectedAssets=new Set();
  for(const photo of photos){
    if(!photo||typeof photo!=='object'||Array.isArray(photo)||Object.keys(photo).filter(key=>!['preview','centerLine','displayHours'].includes(key)).length!==1){
      throw new RequestError('Choose an existing photo or upload a new one.');
    }
    const preview=photo.preview??null;
    const centerLine=photo.centerLine===undefined?(available.get(photo.id)?.centerLine??null):photo.centerLine;
    if(centerLine!==null&&(!Number.isInteger(centerLine)||centerLine<0||centerLine>100)){
      throw new RequestError('Choose a horizontal center line between 0 and 100%.');
    }
    const hours=photo.displayHours===undefined?(available.get(photo.id)?.displayHours??null):photo.displayHours;
    if(hours!==null&&(typeof hours?.start!=='string'||typeof hours?.end!=='string'||
      !clockTime.test(hours.start)||!clockTime.test(hours.end)||hours.start===hours.end)){
      throw new RequestError('Choose two different times for the Home photo display hours.');
    }
    const displayHours=hours===null?null:JSON.stringify({start:hours.start,end:hours.end});
    if(preview!==null){
      if(typeof preview!=='string'||preview.length>16384||!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(preview)){
        throw new RequestError('Choose a smaller JPEG preview.');
      }
      await legacyImageEntry(preview);
    }
    const file=files.get(photo.file);
    if(file){
      const mime=await validateMediaHeader(file);
      const id=crypto.randomUUID();
      entries.push({id,mime,file,preview,centerLine,displayHours,key:'home-photo-'+id});
      files.delete(photo.file);
    }else if(typeof photo.assetId==='string'){
      if(selectedAssets.has(photo.assetId))throw new RequestError('Each photo can only appear once.');
      selectedAssets.add(photo.assetId);
      const asset=await db.prepare(`SELECT a.*, (SELECT h.id FROM home_photos h WHERE h.mime=a.mime
        AND (h.object_key=a.object_key OR h.image_base64=a.image_base64) LIMIT 1) AS homePhotoId
        FROM asset_library a WHERE a.id=? AND a.trashed_at IS NULL AND a.category IN (${assetCategories.map(()=>'?').join(',')})`)
        .bind(photo.assetId,...assetCategories).first();
      if(!asset||!imageTypes.has(asset.mime))throw new RequestError('Choose an available photo from the Asset library.',404);
      if(asset.object_key){
        const object=await bucket?.head(asset.object_key);
        if(!object)throw new RequestError('This library photo is no longer available.',404);
        if(object.size>maxImageBytes)throw new RequestError('Each Home photo must be 10 MB or smaller.',413);
      }
      const id=asset.homePhotoId??(asset.category==='home'&&groupId.test(asset.source_id??'')?asset.source_id:crypto.randomUUID());
      entries.push({id,mime:asset.mime,key:asset.object_key,encoded:asset.image_base64,preview,centerLine,displayHours,
        reusedLegacy:!asset.object_key&&!asset.homePhotoId&&asset.category!=='home'});
    }else if(photo.image!==undefined){
      entries.push({...await legacyImageEntry(photo.image),centerLine,displayHours});
    }else if(photo.id===original||available.has(photo.id)){
      entries.push({id:photo.id,preview,centerLine,displayHours});
    }else throw new RequestError('Choose an existing photo or upload a new one.');
  }
  if(files.size)throw new RequestError('The upload contains unused photo files.');
  const ids=entries.map(photo=>photo.id);
  const keys=entries.flatMap(photo=>photo.key?[photo.key]:[]);
  if(new Set(keys).size!==keys.length||new Set(ids).size!==ids.length)throw new RequestError('Each photo can only appear once.');
  const next=crypto.randomUUID();
  const changed='EXISTS (SELECT 1 FROM home_photo_settings WHERE id=1 AND revision=?)';
  const update=db.prepare(`UPDATE home_photo_settings SET mode=?,revision=? WHERE id=1 AND revision=?
    AND EXISTS (SELECT 1 FROM account_sessions WHERE token_hash=? AND user_id=? AND expires>?)
    AND (EXISTS (SELECT 1 FROM media_admins WHERE user_id=?) OR
      EXISTS (SELECT 1 FROM application_roles WHERE user_id=? AND role='media_manager'))`)
    .bind(mode,next,revision,identity.tokenHash,identity.userId,Date.now(),identity.userId,identity.userId);
  const writes=entries.map(({id,mime,encoded,key,preview,centerLine,displayHours},position)=>mime||id===original?
    db.prepare(`INSERT INTO home_photos(id,position,mime,image_base64,object_key,preview,center_line,display_hours) SELECT ?,?,?,?,?,?,?,? WHERE ${changed}
      ON CONFLICT(id) DO UPDATE SET position=excluded.position,center_line=excluded.center_line,display_hours=excluded.display_hours,
        preview=COALESCE(home_photos.preview,excluded.preview)`).bind(id,position,mime??null,encoded??null,key??null,preview??null,centerLine,displayHours,next):
    db.prepare(`UPDATE home_photos SET position=?,preview=COALESCE(preview,?),center_line=?,display_hours=? WHERE id=? AND ${changed}`)
      .bind(position,preview??null,centerLine,displayHours,id,next));
  const uploads=entries.filter(entry=>entry.file);
  if(uploads.length&&!bucket)throw new RequestError('Home photo uploads are unavailable.',503);
  const removed=`id NOT IN (${ids.map(()=>'?').join(',')}) AND ${changed}`;
  const attempted=[];
  try{
    for(const {key,file,mime} of uploads){
      attempted.push(key);
      await bucket.put(key,await file.arrayBuffer(),{httpMetadata:{contentType:mime}});
    }
    const [result,deletions]=await db.batch([
      update,
      // Removed photos take their screen-sized copies with them.
      db.prepare(`INSERT OR IGNORE INTO pending_media_deletions SELECT object_key FROM home_photos
        WHERE object_key IS NOT NULL AND ${removed}
        ${displayWidths.map(width=>`UNION ALL SELECT 'home-display-'||id||'-${width}' FROM home_photos WHERE object_key IS NOT NULL AND ${removed}`).join(' ')}`)
        .bind(...ids,next,...displayWidths.flatMap(()=>[...ids,next])),
      db.prepare(`DELETE FROM home_photos WHERE ${removed}`).bind(...ids,next),
      ...writes,
      // The existing retention trigger also runs for legacy inline images.
      // Keep the original library entry instead of a second, identical entry.
      ...entries.filter(entry=>entry.reusedLegacy).map(({id})=>db.prepare(
        "DELETE FROM asset_library WHERE category='home' AND source_id=? AND "+changed).bind(id,next)),
      ...uploads.map(({key,file})=>db.prepare('UPDATE asset_library SET title=? WHERE object_key=? AND '+changed).bind(short(file.name,160)||'Home photo',key,next))
    ]);
    if(!result.meta.changes){
      if((await settings(db)).revision!==revision)throw conflict();
      throw new RequestError('You no longer have permission to manage Home photos.',403);
    }
    if(deletions.meta.changes)ctx.waitUntil(drainMediaDeletions(env));
  }catch(error){
    for(const key of attempted){
      await db.prepare(`INSERT OR IGNORE INTO pending_media_deletions SELECT ?
        WHERE NOT EXISTS (SELECT 1 FROM home_photos WHERE object_key=?)`).bind(key,key).run()
        .catch(()=>console.error('Home photo cleanup could not be queued'));
    }
    if(attempted.length)ctx.waitUntil(drainMediaDeletions(env));
    throw error;
  }
  return json(await settings(db));
}

// GET: which screen-sized copies a photo still needs. PUT ?width=1280|2560: store one (JPEG).
export async function homePhotoDisplay(request,{DB:db,MEDIA_BUCKET:bucket},identity,id){
  requireManagement(identity,'media');
  if(!groupId.test(id))throw notFound();
  const photo=await db.prepare('SELECT object_key FROM home_photos WHERE id=? AND object_key IS NOT NULL').bind(id).first();
  if(!photo||!bucket)throw notFound();
  if(request.method==='GET'){
    const present=await Promise.all(displayWidths.map(width=>bucket.head(displayKey(id,width))));
    return json({missing:displayWidths.filter((width,index)=>!present[index])});
  }
  if(request.method!=='PUT')throw new RequestError('Invalid method.',405);
  const width=Number(new URL(request.url).searchParams.get('width'));
  if(!displayWidths.includes(width))throw new RequestError('Choose a display width.');
  if(Number(request.headers.get('content-length'))>maxDisplayBytes)throw new RequestError('This copy is too large.',413);
  const bytes=new Uint8Array(await request.arrayBuffer());
  if(!bytes.length||bytes.length>maxDisplayBytes)throw new RequestError('This copy is too large.',413);
  if(bytes[0]!==0xff||bytes[1]!==0xd8||bytes[2]!==0xff)throw new RequestError('Send a JPEG copy.');
  await bucket.put(displayKey(id,width),bytes,{httpMetadata:{contentType:'image/jpeg'}});
  // A photo removed while its copy was uploading leaves nothing behind.
  if(!await db.prepare('SELECT 1 FROM home_photos WHERE id=?').bind(id).first()){
    await bucket.delete(displayKey(id,width));
    throw notFound();
  }
  return json({ok:true});
}
