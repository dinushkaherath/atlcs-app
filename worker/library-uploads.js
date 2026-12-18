import {RequestError} from './common.js';
import {json,payload} from './http.js';
import {itemRole,requireFolder} from './library-access.js';
import {logCreated} from './library-activity.js';
import {teamStorage} from './team-storage.js';
import {indexItem} from './library-search.js';
import {checkQuota} from './library-organize.js';
import {driveConnected,startDriveUpload,driveUploadStatus,checkDriveFile,cancelDriveSession,deleteDriveFile} from './library-drive.js';

// Files over the simple upload limit go up in parts with R2 multipart uploads, or, when an administrator has
// connected Google Drive, straight from the browser to Drive (see library-drive.js; upload_id holds `gdrive:<session>`). The browser remembers
// an unfinished upload, asks which parts arrived, and sends only the rest. Unfinished uploads expire after a day.
const MiB=1048576;
export const maxLarge=5*1024*MiB;
// Files kept in Google Drive do not use ACS storage, so they can be larger.
export const maxDrive=50*1000*1000*1000;
const minPart=16*MiB,day=86400000,week=7*day;
// Parts sent to Drive must be multiples of 256 KiB.
const driveChunk=32*MiB;
const objectKey=id=>'staff-library-'+id;
const partsFor=row=>Math.ceil(row.size/row.part_size);
const unavailable=()=>{throw new RequestError('This upload expired or was cancelled. Start it again.',404);};

export async function libraryUpload(request,env,identity,tokens,ctx,nameOf){
  const {DB:db,MEDIA_BUCKET:bucket}=env,url=new URL(request.url),id=url.searchParams.get('upload');
  if(!identity.email)throw new RequestError('Sign in to add to the Library.',401);
  if(id==='new'&&request.method==='POST'){
    const body=await payload(request);
    const drive=body.drive===true&&await driveConnected(env);
    if(!drive&&!bucket?.createMultipartUpload)throw new RequestError('Large uploads are unavailable on this deployment.',503);
    const name=nameOf(body.name),size=body.size,parent=body.parent||null;
    if(!Number.isSafeInteger(size)||size<1||size>(drive?maxDrive:maxLarge))throw new RequestError(drive?'Files can be up to 50 GB.':'Files can be up to 5 GB.');
    if(parent&&(typeof parent!=='string'||!await db.prepare('SELECT id FROM staff_library WHERE id=? AND bytes IS NULL AND trashed_at IS NULL').bind(parent).first()))
      throw new RequestError('Library item unavailable.',404);
    requireFolder(identity,parent&&await itemRole(db,identity,parent,tokens),parent);
    if(await db.prepare(`SELECT 1 FROM staff_library WHERE ifnull(parent,'')=ifnull(?,'') AND name=? AND bytes IS NOT NULL AND kind IS NULL AND trashed_at IS NULL`).bind(parent,name).first())
      throw new RequestError('Something of the same type already has that name in this folder.',409);
    if(!drive)await checkQuota(db,identity.userId,size);
    if(drive){
      // Drive files do not use ACS storage. The browser sends the bytes to Google; this only records the upload.
      const upload=crypto.randomUUID(),type=typeof body.type==='string'&&/^[\w.+-]+\/[\w.+-]+$/.test(body.type)?body.type:'application/octet-stream';
      const session=await startDriveUpload(env,{name,size,type,origin:new URL(request.url).origin,upload});
      const now=Date.now();
      await db.prepare('INSERT INTO library_uploads(id,owner,parent,name,size,part_size,upload_id,created_at,expires) VALUES(?,?,?,?,?,?,?,?,?)')
        .bind(upload,identity.userId,parent,name,size,driveChunk,'gdrive:'+session,now,now+week).run();
      return json({id:upload,size,drive:session,chunk:driveChunk,received:0},201);
    }
    if(!bucket?.createMultipartUpload)throw new RequestError('Large uploads are unavailable on this deployment.',503);
    const storage=await teamStorage(env).catch(()=>null);
    if(!storage)throw new RequestError('Storage usage is unavailable. Try uploading again later.',503);
    // Space promised to other unfinished uploads counts too.
    const pending=(await db.prepare("SELECT coalesce(sum(size),0) AS bytes FROM library_uploads WHERE expires>? AND upload_id NOT LIKE 'gdrive:%'").bind(Date.now()).first()).bytes;
    if(size+pending>storage.available)throw new RequestError('This file would exceed the 100 GB ACS storage budget.',409);
    const upload=crypto.randomUUID(),partSize=Math.max(minPart,Math.ceil(size/10000/MiB)*MiB);
    const multipart=await bucket.createMultipartUpload(objectKey(upload));
    const now=Date.now();
    try{
      await db.prepare('INSERT INTO library_uploads(id,owner,parent,name,size,part_size,upload_id,created_at,expires) VALUES(?,?,?,?,?,?,?,?,?)')
        .bind(upload,identity.userId,parent,name,size,partSize,multipart.uploadId,now,now+day).run();
    }catch(error){await multipart.abort().catch(()=>{});throw error;}
    return json({id:upload,partSize,size,done:[]},201);
  }
  if(!/^[a-f0-9-]{36}$/.test(id??''))unavailable();
  const row=await db.prepare('SELECT * FROM library_uploads WHERE id=? AND owner=? AND expires>?').bind(id,identity.userId,Date.now()).first();
  if(!row)unavailable();
  if(row.upload_id.startsWith('gdrive:'))return driveUpload(request,env,identity,row,ctx);
  const multipart=bucket.resumeMultipartUpload(objectKey(row.id),row.upload_id);
  const parts=async()=>(await db.prepare('SELECT part,etag FROM library_upload_parts WHERE upload=? ORDER BY part').bind(row.id).all()).results;
  if(request.method==='GET')return json({id:row.id,name:row.name,size:row.size,partSize:row.part_size,done:(await parts()).map(part=>part.part)});
  if(request.method==='DELETE'){
    await multipart.abort().catch(()=>{});
    await db.prepare('DELETE FROM library_uploads WHERE id=?').bind(row.id).run();
    return json({ok:true});
  }
  if(request.method==='PUT'){
    const part=Number(url.searchParams.get('part'));
    if(!Number.isInteger(part)||part<1||part>partsFor(row))throw new RequestError('This upload part could not be found.',404);
    const size=Math.min(row.part_size,row.size-(part-1)*row.part_size);
    if(!request.body||request.headers.get('content-length')!==String(size))throw new RequestError('This upload part has the wrong length.');
    const uploaded=await multipart.uploadPart(part,request.body);
    await db.batch([
      db.prepare('INSERT INTO library_upload_parts(upload,part,etag) VALUES(?,?,?) ON CONFLICT(upload,part) DO UPDATE SET etag=excluded.etag').bind(row.id,part,uploaded.etag),
      db.prepare('UPDATE library_uploads SET expires=? WHERE id=?').bind(Date.now()+day,row.id)]);
    return json({part});
  }
  if(request.method==='POST'&&url.searchParams.has('complete')){
    const done=await parts();
    if(done.length!==partsFor(row)||done.some((part,i)=>part.part!==i+1))throw new RequestError('Some parts of this upload are missing. Resume it to send them.',409);
    if(row.parent&&!await db.prepare('SELECT id FROM staff_library WHERE id=? AND bytes IS NULL AND trashed_at IS NULL').bind(row.parent).first())
      throw new RequestError('The folder for this upload is gone. Cancel the upload and choose another folder.',409);
    await multipart.complete(done.map(part=>({partNumber:part.part,etag:part.etag})));
    const now=Date.now();
    try{
      const results=await db.batch([
        db.prepare(`INSERT INTO staff_library(id,parent,name,bytes,creator,created_at,object_key)
          SELECT ?,?,?,?,?,?,? WHERE (? IS NULL OR EXISTS(SELECT 1 FROM staff_library WHERE id=? AND bytes IS NULL AND trashed_at IS NULL))`)
          .bind(row.id,row.parent,row.name,row.size,identity.userId,now,objectKey(row.id),row.parent,row.parent),
        logCreated(db,identity.userId,row.id,row.name,'upload',now),
        db.prepare('DELETE FROM library_uploads WHERE id=?').bind(row.id)]);
      if(!results[0].meta.changes)throw new RequestError('The folder for this upload changed. Upload the file again.',409);
    }catch(error){
      await bucket.delete(objectKey(row.id)).catch(()=>{});
      await db.prepare('DELETE FROM library_uploads WHERE id=?').bind(row.id).run().catch(()=>{});
      if(/UNIQUE constraint failed/i.test(error.message))throw new RequestError('Something of the same type already has that name in this folder. Rename it and upload again.',409);
      throw error;
    }
    ctx?.waitUntil?.(indexItem(env,row.id).catch(()=>{}));
    return json({id:row.id,name:row.name});
  }
  throw new RequestError('Unsupported upload action.',405);
}
// Uploads to Drive: GET reports how much Google has, DELETE cancels, POST ?complete makes the Library file.
async function driveUpload(request,env,identity,row,ctx){
  const db=env.DB,url=new URL(request.url),session=row.upload_id.slice('gdrive:'.length);
  if(request.method==='GET'){
    const {received}=await driveUploadStatus(env,session,row.size);
    await db.prepare('UPDATE library_uploads SET expires=? WHERE id=?').bind(Date.now()+week,row.id).run();
    return json({id:row.id,name:row.name,size:row.size,drive:session,chunk:row.part_size,received});
  }
  if(request.method==='DELETE'){
    await cancelDriveSession(session);
    await db.prepare('DELETE FROM library_uploads WHERE id=?').bind(row.id).run();
    return json({ok:true});
  }
  if(request.method!=='POST'||!url.searchParams.has('complete'))throw new RequestError('Unsupported upload action.',405);
  const {received,file}=await driveUploadStatus(env,session,row.size);
  if(!file)throw new RequestError('Google Drive has '+received+' of '+row.size+' bytes. Resume the upload to send the rest.',409);
  const key=await checkDriveFile(env,file.id,{size:row.size,upload:row.id});
  const now=Date.now();
  try{
    const results=await db.batch([
      db.prepare(`INSERT INTO staff_library(id,parent,name,bytes,creator,created_at,object_key)
        SELECT ?,?,?,?,?,?,? WHERE (? IS NULL OR EXISTS(SELECT 1 FROM staff_library WHERE id=? AND bytes IS NULL AND trashed_at IS NULL))`)
        .bind(row.id,row.parent,row.name,row.size,identity.userId,now,key,row.parent,row.parent),
      logCreated(db,identity.userId,row.id,row.name,'upload',now),
      db.prepare('DELETE FROM library_uploads WHERE id=?').bind(row.id)]);
    if(!results[0].meta.changes)throw new RequestError('The folder for this upload changed. Upload the file again.',409);
  }catch(error){
    await deleteDriveFile(env,key);
    await db.prepare('DELETE FROM library_uploads WHERE id=?').bind(row.id).run().catch(()=>{});
    if(/UNIQUE constraint failed/i.test(error.message))throw new RequestError('Something of the same type already has that name in this folder. Rename it and upload again.',409);
    throw error;
  }
  return json({id:row.id,name:row.name});
}
// Abort uploads nobody finished within a day of their last part.
export async function pruneLibraryUploads(env,now){
  if(!env.MEDIA_BUCKET?.resumeMultipartUpload)return;
  const {results}=await env.DB.prepare('SELECT id,upload_id FROM library_uploads WHERE expires<=? LIMIT 50').bind(now).all();
  for(const row of results){
    if(row.upload_id.startsWith('gdrive:'))await cancelDriveSession(row.upload_id.slice(7));
    else await env.MEDIA_BUCKET.resumeMultipartUpload(objectKey(row.id),row.upload_id).abort().catch(()=>{});
    await env.DB.prepare('DELETE FROM library_uploads WHERE id=? AND expires<=?').bind(row.id,now).run();
  }
}
