import {songMedia} from '../public/song-media.js';
import {RequestError} from './common.js';
import {groupId,json} from './http.js';
import {readUploadForm,serveMediaFile} from './media-files.js';
import {communityLimit} from './rate-limits.js';
import {validateMediaHeader} from './upload-validation.js';

const missing='This song file is unavailable.';
export const songObjectKey=id=>'personal-song-'+id;
const aliases={'image/jpg':'image/jpeg','audio/x-wav':'audio/wav','audio/x-m4a':'audio/mp4','audio/m4a':'audio/mp4','video/x-m4v':'video/mp4'};
const extensions={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',heic:'image/heic',heif:'image/heif',
  mp3:'audio/mpeg',m4a:'audio/mp4',wav:'audio/wav',aac:'audio/aac',oga:'audio/ogg',ogg:'audio/ogg',flac:'audio/flac',
  mp4:'video/mp4',m4v:'video/mp4',mov:'video/quicktime',webm:'video/webm'};
export const linkedSongMedia=`CASE m.slot WHEN 'photo' THEN json_extract(s.value,'$.photo.id') ELSE json_extract(s.value,'$.recording.id') END`;

export async function personalSongMedia(request,env,identity,song,action){
  if(!identity.email)throw new RequestError('Sign in to use personal songs.',401);
  if(!groupId.test(song))throw new RequestError(missing,404);
  const {DB:db,MEDIA_BUCKET:bucket}=env;
  if(['GET','HEAD'].includes(request.method)&&groupId.test(action)){
    const file=await db.prepare(`SELECT m.mime,m.size FROM personal_song_media m
      JOIN account_content s ON s.user_id=m.user_id AND s.kind='song' AND s.item=m.song_id
      WHERE m.id=? AND m.user_id=? AND m.song_id=? AND m.ready=1 AND m.id=${linkedSongMedia}`)
      .bind(action,identity.userId,song).first();
    if(!file||!bucket)throw new RequestError(missing,404);
    return serveMediaFile(request,bucket,songObjectKey(action),file,missing);
  }
  if(request.method!=='POST'||!Object.hasOwn(songMedia,action))throw new RequestError(missing,404);
  if(!bucket)throw new RequestError('Song uploads are unavailable.',503);
  const {limit,types}=songMedia[action];
  const tooLarge='Choose a file up to '+(limit/1048576)+' MB.';
  await communityLimit(request,db,identity.userId,'personal-song-upload',12,80);
  const form=await readUploadForm(request,limit+8192,tooLarge,'Choose a song file.');
  const fields=[...form];
  const file=fields.length===1&&fields[0][0]==='file'?fields[0][1]:null;
  if(!file||typeof file==='string'||!file.size)throw new RequestError('Choose one nonempty song file.');
  if(file.size>limit)throw new RequestError(tooLarge,413);
  const declared=file.type||'application/octet-stream';
  const mime=declared==='application/octet-stream'?extensions[file.name.split('.').at(-1).toLowerCase()]:aliases[declared]??declared;
  if(!types.includes(mime))throw new RequestError(action==='photo'?'Choose a JPEG, PNG, WebP or HEIC photo.':'Choose a supported audio or video file.');
  await validateMediaHeader(file.slice(0,file.size,mime));
  const id=crypto.randomUUID(),now=Date.now();
  const session=[identity.tokenHash,identity.userId];
  const authorized='EXISTS (SELECT 1 FROM account_sessions WHERE token_hash=? AND user_id=? AND expires>?)';
  const stage=await db.prepare(`INSERT INTO personal_song_media(id,user_id,song_id,slot,mime,size,created)
    SELECT ?,?,?,?,?,?,? WHERE ${authorized}`).bind(id,identity.userId,song,action,mime,file.size,now,...session,now).run();
  if(!stage.meta.changes)throw new RequestError('Sign in again to upload a song file.',401);
  try{
    await bucket.put(songObjectKey(id),await file.arrayBuffer(),{httpMetadata:{contentType:mime}});
    const ready=await db.prepare(`UPDATE personal_song_media SET ready=1 WHERE id=? AND ${authorized}`)
      .bind(id,...session,Date.now()).run();
    if(!ready.meta.changes)throw new RequestError('Sign in again to upload a song file.',401);
  }catch(error){
    await db.batch([
      db.prepare('DELETE FROM personal_song_media WHERE id=? AND ready=0').bind(id),
      db.prepare(`INSERT OR IGNORE INTO pending_media_deletions(id) SELECT ? WHERE NOT EXISTS
        (SELECT 1 FROM personal_song_media WHERE id=?)`).bind(songObjectKey(id),id)
    ]).catch(()=>console.error('Song upload cleanup could not be queued.'));
    throw error;
  }
  return json({id,mime},201);
}

export async function prunePersonalSongMedia(db,now){
  await db.prepare(`DELETE FROM personal_song_media WHERE id IN (
    SELECT m.id FROM personal_song_media m WHERE m.created<=? AND NOT EXISTS (
      SELECT 1 FROM account_content s WHERE s.user_id=m.user_id AND s.kind='song' AND s.item=m.song_id AND m.id=${linkedSongMedia}
    ) ORDER BY m.created,m.id LIMIT 25
  )`).bind(now-86400000).run();
}
