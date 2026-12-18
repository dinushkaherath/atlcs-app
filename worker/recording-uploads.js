import { RequestError } from './common.js';
import { groupId,json,payload } from './http.js';
import { validateMediaHeader } from './upload-validation.js';

const MiB=1024*1024;
const maxParts=10000;
const maxPartSize=64*MiB;
const day=86400000;
export const contentPrefix='/api/media/content/';

const videoTypes=new Map([
  ['mp4','video/mp4'],['m4v','video/mp4'],['mov','video/quicktime'],['webm','video/webm']
]);
const audioTypes=new Map([
  ['mp3','audio/mpeg'],['m4a','audio/mp4'],['aac','audio/aac'],['wav','audio/wav'],
  ['flac','audio/flac'],['ogg','audio/ogg'],['oga','audio/ogg'],['opus','audio/ogg'],['weba','audio/webm']
]);
export function recordingType(key) {
  const [id,extension,extra]=key.split('.');
  if (!groupId.test(id)||extra!==undefined) return null;
  return extension===undefined?'legacy':videoTypes.get(extension)??audioTypes.get(extension)??null;
}
export function recordingFile(kind,name) {
  const extension=typeof name==='string'?name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase():null;
  const mime=(kind==='video'?videoTypes:kind==='audio'?audioTypes:null)?.get(extension);
  if (!mime) throw new RequestError(kind==='video'
    ?'Choose an MP4, M4V, MOV, or WebM video.'
    :'Choose an MP3, M4A, AAC, WAV, FLAC, Ogg, Opus, or WebM audio file.');
  return {mime,key:crypto.randomUUID()+'.'+extension};
}
function multipart(bucket,row) {
  return bucket.resumeMultipartUpload(row.key,row.upload_id);
}
async function deleteStaging(env,row) {
  const {DB:db,MEDIA_BUCKET:bucket}=env;
  // An expired upload can have a completed object if a save was interrupted.
  await multipart(bucket,row).abort().catch(async error=>{
    if (!await bucket.head(row.key)&&row.expires>Date.now()) throw error;
  });
  await db.batch([
    db.prepare('INSERT OR IGNORE INTO pending_media_deletions SELECT ? WHERE NOT EXISTS (SELECT 1 FROM media_items WHERE video=? OR audio=?)')
      .bind(row.key,contentPrefix+row.key,contentPrefix+row.key),
    db.prepare('DELETE FROM recording_uploads WHERE key=?').bind(row.key)
  ]);
}
export async function pruneRecordingUploads(env,now) {
  if (!env.MEDIA_BUCKET?.resumeMultipartUpload) return;
  const {results}=await env.DB.prepare('SELECT * FROM recording_uploads WHERE expires<=? ORDER BY expires LIMIT 30').bind(now).all();
  for (const row of results) {
    try {
      const claimed=await env.DB.prepare("UPDATE recording_uploads SET state='discard' WHERE key=? AND expires<=?").bind(row.key,now).run();
      if (claimed.meta.changes) await deleteStaging(env,row);
    } catch {console.error('Recording upload cleanup failed');}
  }
}
async function readPart(request,size) {
  if (!request.body||Number(request.headers.get('content-length')??size)!==size) {
    throw new RequestError('This upload part has the wrong length.');
  }
  const reader=request.body.getReader();
  const bytes=new Uint8Array(size);
  let offset=0;
  try {
    while (true) {
      const {done,value}=await reader.read();
      if (done) break;
      if (value.byteLength>size-offset) {
        await reader.cancel().catch(()=>{});
        throw new RequestError('This upload part has the wrong length.');
      }
      bytes.set(value,offset);
      offset+=value.byteLength;
    }
  } finally {reader.releaseLock();}
  if (offset!==size) throw new RequestError('This upload part is incomplete.');
  return bytes;
}
export async function recordingUploadRoute(request,env,identity,key) {
  const {DB:db,MEDIA_BUCKET:bucket}=env;
  if (!bucket?.createMultipartUpload) throw new RequestError('Recording uploads are unavailable on this deployment.',503);
  if (!key&&request.method==='POST') {
    const {kind,name,size}=await payload(request);
    const format=recordingFile(kind,name);
    if (!Number.isSafeInteger(size)||size<1) throw new RequestError('Choose a nonempty recording.');
    const partSize=Math.max(8,Math.ceil(size/(maxParts*MiB)))*MiB;
    if (partSize>maxPartSize) throw new RequestError('This file exceeds the hosting platform’s upload capacity.',413);
    const upload=await bucket.createMultipartUpload(format.key,{httpMetadata:{contentType:format.mime}});
    try {
      await db.prepare('INSERT INTO recording_uploads (key,owner,kind,upload_id,size,part_size,expires) VALUES (?,?,?,?,?,?,?)')
        .bind(format.key,identity.userId,kind,upload.uploadId,size,partSize,Date.now()+day).run();
    } catch(error) {await upload.abort().catch(()=>{});throw error;}
    return json({key:format.key,partSize},201);
  }
  const row=recordingType(key??'')&&await db.prepare('SELECT * FROM recording_uploads WHERE key=? AND owner=? AND expires>?')
    .bind(key,identity.userId,Date.now()).first();
  if (!row||row.state!=='open') throw new RequestError('This recording upload is unavailable.',404);
  if (request.method==='DELETE') {
    const result=await db.prepare("UPDATE recording_uploads SET state='discard',expires=? WHERE key=? AND state='open'").bind(Date.now(),key).run();
    if (result.meta.changes) await deleteStaging(env,{...row,expires:Date.now()});
    return json({ok:true});
  }
  const part=Number(new URL(request.url).searchParams.get('part'));
  if (request.method!=='PUT'||!Number.isInteger(part)||part<1||part>Math.ceil(row.size/row.part_size)) {
    throw new RequestError('This upload part could not be found.',404);
  }
  const size=Math.min(row.part_size,row.size-(part-1)*row.part_size);
  // Validate the first part from the uploaded bytes and the declared object length.
  // R2 checks the other parts against the ETags submitted when the upload is finalized.
  let body;
  if (part===1||!request.body||request.headers.get('content-length')!==String(size)) {
    body=await readPart(request,size);
    if (part===1) {
      const prefix=new Blob([body.subarray(0,Math.min(body.length,4096))]);
      await validateMediaHeader({type:recordingType(key),size:row.size,slice:(start,end)=>{
        if (end<=prefix.size) return prefix.slice(start,end);
        return new Blob([body.subarray(start,end)]);
      }});
    }
  } else body=request.body;
  const uploaded=await multipart(bucket,row).uploadPart(part,body);
  await db.prepare("UPDATE recording_uploads SET expires=? WHERE key=? AND state='open'")
    .bind(Date.now()+day,row.key).run();
  return json(uploaded);
}
export async function stagedRecording(env,identity,kind,value) {
  if (!value||typeof value.key!=='string'||!recordingType(value.key)||!Array.isArray(value.parts)) {
    throw new RequestError('Invalid recording upload.');
  }
  const row=await env.DB.prepare("SELECT * FROM recording_uploads WHERE key=? AND owner=? AND kind=? AND state='open' AND expires>?")
    .bind(value.key,identity.userId,kind,Date.now()).first();
  if (!row||value.parts.length!==Math.ceil(row.size/row.part_size)||
      !value.parts.every(etag=>typeof etag==='string'&&/^[\x21-\x7e]{1,128}$/.test(etag))) {
    throw new RequestError('This recording upload is incomplete.');
  }
  const parts=value.parts.map((etag,i)=>({partNumber:i+1,etag}));
  return {...row,path:contentPrefix+row.key,parts};
}
export async function completeRecording(env,upload) {
  const claimed=await env.DB.prepare("UPDATE recording_uploads SET state='publishing',expires=? WHERE key=? AND state='open' AND expires>?")
    .bind(Date.now()+day,upload.key,Date.now()).run();
  if (!claimed.meta.changes) throw new RequestError('This recording upload is already being saved.',409);
  try {
    const object=await multipart(env.MEDIA_BUCKET,upload).complete(upload.parts);
    if (object.size!==upload.size) throw new RequestError('This recording upload is incomplete.');
  } catch(error) {
    await abandonRecording(env,upload.key);
    throw error;
  }
}
export async function abandonRecording(env,key) {
  await env.DB.prepare("UPDATE recording_uploads SET expires=? WHERE key=? AND state='publishing'")
    .bind(Date.now(),key).run().catch(()=>console.error('Recording cleanup could not be scheduled'));
}
