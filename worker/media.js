import {publishedRecording} from './media-visibility.js';
import {movedRecording,serveDriveRecording} from './media-drive.js';
import {curatedMediaCatalog,manageCuratedMedia,decodeCollectionImage} from './curated-media.js';
import {youtubeChannelLookup,youtubeFormat,youtubeId,youtubePlaylistId,youtubeVideoUrl} from '../public/youtube.js';
import {importedVideoUrl,playlistRoute,refreshYoutubeFormats,youtubeLookup,youtubeVideoDetails} from './youtube-playlists.js';
import {channelRoute} from './youtube-channels.js';
import { listFeedback,updateFeedback } from './feedback.js';
import { RequestError } from './common.js';
import { json,short,groupId,payload } from './http.js';
import { requireManagement,roleRoute } from './roles.js';
import { adminAnnouncements,notifyRelease,releasePlan } from './releases.js';
import { readUploadForm,serveMediaFile } from './media-files.js';
import { validateMediaHeader } from './upload-validation.js';
import { drainMediaDeletions } from './media-cleanup.js';

import {
  abandonRecording,completeRecording,contentPrefix,recordingFile,
  recordingType,recordingUploadRoute,stagedRecording
} from './recording-uploads.js';

export async function recordingObject(request,env,key) {
  const missing='This recording could not be found.';
  const type=recordingType(key);
  if (!env.MEDIA_BUCKET||!type) throw new RequestError(missing,404);
  const path=contentPrefix+key;
  const row=await env.DB.prepare(`SELECT video FROM media_items WHERE ((video<>'' AND video=?) OR (audio<>'' AND audio=?) OR (companion_video<>'' AND companion_video=?)) AND ${publishedRecording()} LIMIT 1`).bind(path,path,path,Date.now()).first();
  if(!row)throw new RequestError(missing,404);
  // Uploaded copies of YouTube recordings may have moved to Google Drive.
  const moved=!type.startsWith('audio/')&&await movedRecording(env.DB,key);
  if(moved?.drive_id)return serveDriveRecording(request,env,moved);
  const fullRead=request.method==='GET'&&!request.headers.has('range');
  const object=await (fullRead?env.MEDIA_BUCKET.get(key):env.MEDIA_BUCKET.head(key));
  if(!object)throw new RequestError(missing,404);
  const mime=type==='legacy'?(row.video===path?'video/mp4':'audio/mpeg'):type;
  return serveMediaFile(request,env.MEDIA_BUCKET,key,{size:object.size,mime,etag:object.httpEtag,body:fullRead?object.body:null},missing);
}

const mediaRow=(m,admin)=>({
  id:m.id,title:m.title,subtitle:m.description,collection:m.collection,
  video:m.video,audio:m.audio,art:m.artwork,duration:m.duration,reel:Boolean(m.reel)&&!youtubeId(m.video),created:m.release_at??m.created,recordedOn:m.recorded_on,sortOrder:Number(m.sort_order??0),
  ...(m.aliases?{aliases:m.aliases}:{}),
  ...(m.alternateReplay?{alternateReplay:m.alternateReplay}:{}),
  ...(m.companion_video?{companionVideo:m.companion_video}:{}),
  ...(admin?{releaseAt:m.release_at}:{})
});
// Legacy ACS links remain valid. Collapse only the known historical copies
// when both original URLs still match the reviewed import.
const legacyRecordings=[
  {
    "old": "339afaf5-eeb9-4b11-aa02-c21bd17aefc7",
    "target": "23dcb5ac-6d8d-4c2e-b81d-5fb24b185254",
    "before": "https://www.youtube.com/watch?v=5XMVndbOxXg",
    "after": "https://www.youtube.com/watch?v=5XMVndbOxXg"
  },
  {
    "old": "b940900c-bd25-488f-8aa4-55e345b403db",
    "target": "e952d8b3-1a02-4398-b7b1-4538592fba2f",
    "before": "https://www.youtube.com/watch?v=64EW_dQ7EFI",
    "after": "https://www.youtube.com/watch?v=64EW_dQ7EFI"
  },
  {
    "old": "4df69aa4-fcea-4a1e-93c8-d1001a855144",
    "target": "fff8cf63-18dc-478d-98c8-34879ac45949",
    "before": "https://www.youtube.com/watch?v=BH0IV2WfgmM",
    "after": "https://www.youtube.com/watch?v=BH0IV2WfgmM"
  },
  {
    "old": "2db5c3dd-986e-4d52-8f54-6579356605a4",
    "target": "4118c371-3985-4940-b9fe-8563fc91db39",
    "before": "https://www.youtube.com/watch?v=L99NNn8TVNs",
    "after": "https://www.youtube.com/watch?v=L99NNn8TVNs"
  },
  {
    "old": "92c0085a-4674-4bfd-bd99-4a4e26cc4146",
    "target": "8619e241-1617-4f88-b110-f4e359cff005",
    "before": "https://www.youtube.com/watch?v=ObvfvljMzgY",
    "after": "https://www.youtube.com/watch?v=ObvfvljMzgY"
  },
  {
    "old": "604b41ab-c597-4887-833b-23cebf6c266c",
    "target": "40732a7a-af07-432c-a05d-584c57059bc2",
    "before": "https://www.youtube.com/watch?v=ZMcEXD7KyI0",
    "after": "https://www.youtube.com/watch?v=ZMcEXD7KyI0"
  },
  {
    "old": "6ec34c52-8817-4a0a-9742-947ccc24b859",
    "target": "32007401-05c7-4785-b2e9-5d13ac63501b",
    "before": "https://www.youtube.com/watch?v=ZX5ifOmkqKg",
    "after": "https://www.youtube.com/watch?v=ZX5ifOmkqKg"
  },
  {
    "old": "d42f3a94-d1d2-497e-8e9e-ae11cb64baf7",
    "target": "e2f20a4c-4cc3-48c2-89b5-1155afc8b9f0",
    "before": "https://www.youtube.com/watch?v=e3IkZOyvtj8",
    "after": "https://www.youtube.com/watch?v=e3IkZOyvtj8"
  },
  {
    "old": "bad08331-2a25-4648-b862-433d15b15d40",
    "target": "d8e01336-6a35-4008-be6f-2b421b4b5624",
    "before": "https://www.youtube.com/watch?v=pdJ4NlmPGj0",
    "after": "https://www.youtube.com/watch?v=pdJ4NlmPGj0"
  },
  {
    "old": "a96daba8-b066-4cd2-ac2d-90781888186f",
    "target": "df81db04-c7a4-4bbd-b188-cd425c76adef",
    "before": "https://www.youtube.com/watch?v=vrVh19XXFxY",
    "after": "https://www.youtube.com/watch?v=vrVh19XXFxY"
  },
  {
    "old": "925fa265-3791-4d4c-8e3e-71ecb4694b7d",
    "target": "cba4fc2f-970e-4029-a51b-950d260ecf48",
    "before": "https://www.youtube.com/watch?v=KEF7D2TLso4",
    "after": "https://www.youtube.com/watch?v=KEF7D2TLso4"
  },
  {
    "old": "97171833-908e-49c3-be1f-6732a94fc964",
    "target": "39d574eb-5fe3-498d-8029-3639696ed3b6",
    "before": "https://www.youtube.com/watch?v=IvMp1g45oU4",
    "after": "https://www.youtube.com/watch?v=uOLJmJJRLu4"
  },
  {
    "old": "02f35079-78bf-403f-a016-2fd6afd8a558",
    "target": "ae2ea055-38e5-4e7c-bd8d-6956b1868393",
    "before": "https://www.youtube.com/watch?v=Br18MPLG6JA",
    "after": "https://www.youtube.com/watch?v=8X8vRLjUPf8"
  }
];
function consolidateMedia(rows) {
  const byId=new Map(rows.map(row=>[row.id,row])),hidden=new Set();
  for(const {old,target,before,after} of legacyRecordings){
    const copy=byId.get(old),primary=byId.get(target);
    if(copy?.video!==before||primary?.video!==after||copy.audio||copy.companion_video)continue;
    hidden.add(old);
    (primary.aliases??=[]).push(old);
    if(before!==after)primary.alternateReplay=before;
  }
  return rows.filter(row=>!hidden.has(row.id));
}
export async function mediaCatalog(db,admin=false,all=false) {
  const order='ORDER BY COALESCE(release_at,created) DESC,id';
  const published=admin?'1':publishedRecording();
  // Keep older collection entries playable when newer recordings fill the recent catalog.
  const query=all?db.prepare(`SELECT * FROM media_items WHERE ${published} ${order}`):db.prepare(`WITH recent AS (SELECT id FROM media_items WHERE ${published} ${order} LIMIT 1000),
    collection_entries AS MATERIALIZED (SELECT value->>'kind' AS kind,value->>'value' AS target
      FROM curated_media_collections,json_each(curated_media_collections.entries))
    SELECT * FROM media_items WHERE ${published} AND id IN (
      SELECT id FROM recent
      UNION SELECT target FROM collection_entries WHERE kind='recording'
      UNION SELECT id FROM media_items WHERE collection IN (SELECT target FROM collection_entries WHERE kind='series')
    ) ${order}`);
  const now=Date.now();
  const {results:rawRows}=await (admin?query:all?query.bind(now):query.bind(now,now)).all();
  const results=admin?rawRows:consolidateMedia(rawRows);
  const [{results:covers},{results:sorts},curatedCollections]=await Promise.all([
    db.prepare('SELECT collection,artwork,image_id FROM media_collection_artwork').all(),
    db.prepare('SELECT collection,sort_mode FROM media_collection_sort').all(),
    curatedMediaCatalog(db,results,admin)
  ]);
  const names=new Set(results.map(item=>item.collection));
  return json({items:results.map(item=>mediaRow(item,admin)),collectionArtwork:covers.filter(c=>names.has(c.collection)).map(c=>({collection:c.collection,art:c.image_id?(admin?'/api/admin/media-collections/':'/api/media/collection-art/')+c.image_id:c.artwork})),collectionSort:sorts.filter(s=>names.has(s.collection)).map(s=>({collection:s.collection,mode:s.sort_mode})),curatedCollections});
}
function recordingDate(value,previous) {
  if (value===undefined) return previous??null;
  if (value===null||value==='') return null;
  if (typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&!value.startsWith('0000')) {
    const date=new Date(value+'T00:00:00Z');
    if (Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value) return value;
  }
  throw new RequestError('Enter a valid recording date.');
}
function mediaUrl(value) {
  if (!value) return '';
  try {
    const u=new URL(value);
    const hostname=u.hostname.toLowerCase();
    if (u.protocol==='https:'&&!u.username&&!u.password&&!/(^|\.)(subsplash\.com|subsplash\.io)$/.test(hostname)&&value.length<=1800) return u.href;
  } catch {}
  throw new RequestError('Enter a direct HTTPS address from your media host. Subsplash media is unavailable.');
}
function recordingArt(value) {
  if(typeof value==='string'&&/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)&&value.length<=180000)return value;
  return mediaUrl(value);
}
// Small thumbnails live in D1 so replacement is atomic and leaves no orphaned R2 objects.
async function collectionArtwork(request,db) {
  const body=await payload(request,400000);
  const collection=short(body.collection,60);
  if (!collection||collection!==body.collection) throw new RequestError('Choose a series.');
  if (!await db.prepare('SELECT 1 FROM media_items WHERE collection=? LIMIT 1').bind(collection).first()) throw new RequestError('Series not found.',404);
  if (body.sortMode!==undefined||body.order!==undefined) {
    const modes=['manual','title_asc','title_desc','newest','oldest'];
    const mode=body.sortMode??'manual';
    if (!modes.includes(mode)) throw new RequestError('Choose a valid series sort order.');
    const updated=Date.now();
    const setMode='INSERT INTO media_collection_sort(collection,sort_mode,updated) SELECT ?,?,?';
    const upsert=' ON CONFLICT(collection) DO UPDATE SET sort_mode=excluded.sort_mode,updated=excluded.updated';
    if (body.order!==undefined) {
      if (!Array.isArray(body.order)||!body.order.length||body.order.length>1000||body.order.some(id=>typeof id!=='string'||!groupId.test(id))||new Set(body.order).size!==body.order.length) throw new RequestError('Choose a valid manual media order.');
      const encoded=JSON.stringify(body.order),count=body.order.length;
      const cte=`WITH requested AS MATERIALIZED (SELECT value AS id,CAST(key AS INTEGER)+1 AS position FROM json_each(?)),
        valid AS (SELECT COUNT(*)=? AND COUNT(requested.id)=? AS matches
          FROM media_items LEFT JOIN requested USING(id) WHERE collection=?) `;
      const guard=[encoded,count,count,collection];
      const [,modeResult]=await db.batch([
        db.prepare(cte+`UPDATE media_items SET sort_order=(SELECT position FROM requested WHERE requested.id=media_items.id)
          WHERE collection=? AND (SELECT matches FROM valid)`).bind(...guard,collection),
        db.prepare(cte+setMode+' WHERE (SELECT matches FROM valid)'+upsert).bind(...guard,collection,mode,updated)
      ]);
      if (!modeResult.meta.changes) throw new RequestError('The series changed. Refresh and try again.',409);
    } else {
      const result=await db.prepare(setMode+' WHERE EXISTS (SELECT 1 FROM media_items WHERE collection=?)'+upsert)
        .bind(collection,mode,updated,collection).run();
      if (!result.meta.changes) throw new RequestError('Series not found.',404);
    }
    return json({ok:true,collection,mode});
  }
  if (body.clear===true) {
    await db.prepare('DELETE FROM media_collection_artwork WHERE collection=?').bind(collection).run();
    return json({ok:true});
  }
  let art='',id=null,mime=null,base64=null;
  if (typeof body.image==='string'&&body.image) {
    [id,mime,base64]=await decodeCollectionImage(body.image);
  } else {
    art=mediaUrl(body.art);
    if (!art) throw new RequestError('Choose an image or enter an HTTPS image URL.');
  }
  await db.prepare(`INSERT INTO media_collection_artwork(collection,artwork,image_id,image_mime,image_base64,updated) VALUES(?,?,?,?,?,?)
    ON CONFLICT(collection) DO UPDATE SET artwork=excluded.artwork,image_id=excluded.image_id,image_mime=excluded.image_mime,image_base64=excluded.image_base64,updated=excluded.updated`)
    .bind(collection,art,id,mime,base64,Date.now()).run();
  return json({ok:true});
}
export async function collectionArtworkObject(request,db,id,admin=false) {
  if (!groupId.test(id)) throw new RequestError('Artwork not found.',404);
  const row=await db.prepare('SELECT image_mime,image_base64 FROM media_collection_artwork WHERE image_id=?'+(admin?'':` AND EXISTS (SELECT 1 FROM media_items WHERE collection=media_collection_artwork.collection AND ${publishedRecording()})`)).bind(id,...(admin?[]:[Date.now()])).first()??
    await db.prepare(`SELECT image_mime,image_base64 FROM curated_media_collections c WHERE image_id=?`+(admin?'':` AND EXISTS (
      SELECT 1 FROM json_each(c.entries) e JOIN media_items m ON
        (e.value->>'kind'='series' AND m.collection=e.value->>'value') OR (e.value->>'kind'='recording' AND m.id=e.value->>'value')
      WHERE ${publishedRecording('m')})`)).bind(id,...(admin?[]:[Date.now()])).first();
  if (!row) throw new RequestError('Artwork not found.',404);
  const bytes=Uint8Array.from(atob(row.image_base64),c=>c.charCodeAt(0));
  return new Response(request.method==='HEAD'?null:bytes,{headers:{'Content-Type':row.image_mime,'Content-Length':String(bytes.length),'Cache-Control':admin?'private, no-store':'public, max-age=300'}});
}
async function bulkMedia(request,db) {
  const body=await payload(request,100000);
  const scope=body.collection;
  const ids=body.ids;
  if (scope!==undefined&&(typeof scope!=='string'||!scope||scope.length>60)) throw new RequestError('Choose a valid series.');
  if (ids!==undefined&&(!Array.isArray(ids)||!ids.length||ids.length>1000||ids.some(id=>typeof id!=='string'||!groupId.test(id))||new Set(ids).size!==ids.length)) throw new RequestError('Choose valid recordings.');
  if (!ids&&!scope) throw new RequestError('Select recordings or a series.');
  const changes=body.changes;
  if (!changes||typeof changes!=='object'||Array.isArray(changes)) throw new RequestError('Choose changes to apply.');
  const setters=[],values=[];
  for (const [key,value] of Object.entries(changes)) {
    if (key==='collection'&&typeof value==='string'&&value.trim()&&value.length<=60) {setters.push('collection=?');values.push(value.trim());}
    else if (key==='description'&&typeof value==='string'&&value.length<=600) {setters.push('description=?');values.push(value.trim());}
    else if (key==='recordedOn') {setters.push('recorded_on=?');values.push(recordingDate(value,null));}
    else if (key==='art'&&typeof value==='string') {setters.push('artwork=?');values.push(mediaUrl(value));}
    else if (key==='reel'&&typeof value==='boolean') {setters.push('reel=?');values.push(Number(value));}
    else throw new RequestError('Invalid bulk edit field.');
  }
  if (!setters.length) throw new RequestError('Choose at least one change.');
  const conditions=[],args=[];
  if (scope) {conditions.push('collection=?');args.push(scope);}
  if (ids) {conditions.push('id IN (SELECT value FROM json_each(?))');args.push(JSON.stringify(ids));}
  const where=conditions.join(' AND ');
  const {n}=await db.prepare('SELECT COUNT(*) AS n FROM media_items WHERE '+where).bind(...args).first();
  if (!n||(ids&&n!==ids.length)) throw new RequestError('The selection changed. Refresh and select again.',409);
  // Materialize the selection before changing a collection name; one SQL statement is atomic.
  const videoGuard=changes.reel===true?" AND NOT EXISTS (SELECT 1 FROM target WHERE video IS NULL OR video='')":'';
  const result=await db.prepare('WITH target AS MATERIALIZED (SELECT id,video FROM media_items WHERE '+where+') UPDATE media_items SET '+setters.join(',')+',updated=? WHERE id IN (SELECT id FROM target) AND (SELECT COUNT(*) FROM target)=?'+videoGuard)
    .bind(...args,...values,Date.now(),n).run();
  if (Number(result.meta.changes)!==n) throw new RequestError('The selection changed, or contains audio-only recordings that cannot be shown in Glimmers.',409);
  return json({ok:true,count:n});
}
function mediaInput(body,current,uploads,now) {
  const title=short(body.title,110);
  const collection=body.collection===null||(body.collection===undefined&&current?.collection==='')?'':short(body.collection,60)||'ACS Media';
  const description=short(body.description,600);
  const duration=Number(body.duration)||0;
  const source=kind=>uploads.get(kind)?.path
    ??(body[kind]===current?.[kind]&&current?.[kind]?.startsWith(contentPrefix)?current[kind]:mediaUrl(body[kind]));
  const rawVideo=source('video');
  if(!youtubeId(rawVideo)&&youtubePlaylistId(rawVideo))throw new RequestError('Import playlists using Bulk upload.');
  if(youtubeChannelLookup(rawVideo))throw new RequestError('Use Import YouTube channel to add a channel.');
  const ytId=youtubeId(rawVideo);
  const video=ytId?youtubeVideoUrl(ytId,youtubeFormat(rawVideo)):rawVideo,audio=source('audio'),artwork=recordingArt(body.art||((video===current?.video&&video&&current?.artwork?.startsWith('data:image/jpeg;base64,'))?current.artwork:''));
  if (!title||!(video||audio)||!Number.isInteger(duration)||duration<0||duration>86400) {
    throw new RequestError('Add a title, a video or audio file or URL, and a duration in seconds if known.');
  }
  if(youtubeId(audio)) throw new RequestError('Add YouTube links as video, not audio.');
  const companionInput=body.companionVideo??current?.companion_video;
  const companionVideo=!youtubeId(video)?'':companionInput?.startsWith(contentPrefix)&&companionInput===current?.companion_video?companionInput:mediaUrl(companionInput);
  if(companionVideo&&!companionVideo.startsWith(contentPrefix)&&(youtubeId(companionVideo)||youtubePlaylistId(companionVideo)||
    /(^|\.)(youtube\.com|youtu\.be|googlevideo\.com|youtube-nocookie\.com)$/i.test(new URL(companionVideo).hostname))){
    throw new RequestError('Use a direct video file hosted separately from YouTube.');
  }
  if (body.reel&&(!video||youtubeId(video))) throw new RequestError('Glimmers require a directly playable video file.');
  return {title,collection,description,duration,video,audio,companionVideo,artwork,reel:body.reel?1:0,
    recordedOn:recordingDate(body.recordedOn,current?.recorded_on),release:releasePlan(body.releaseAt,current,now)};
}
async function recordingInput(request,env,identity,current,now) {
  const uploads=new Map();
  if (!request.headers.get('content-type')?.startsWith('multipart/form-data;')) {
    const body=await payload(request,4*1024*1024);
    for (const kind of ['video','audio']) {
      if (body.uploads?.[kind]) uploads.set(kind,await stagedRecording(env,identity,kind,body.uploads[kind]));
    }
    return {media:mediaInput(body,current,uploads,now),uploads,youtubeFormatChecked:body.youtubeFormatChecked===true};
  }
  // Existing form clients can still send a small single request.
  const form=await readUploadForm(request,32*1024*1024,'Send large recordings in upload parts.','Choose a recording to upload.');
  const fields=new Set(['title','collection','description','duration','video','audio','companionVideo','art','reel','recordedOn','releaseAt']);
  const body=Object.create(null);
  for (const [name,value] of form) {
    if (fields.has(name)&&typeof value==='string'&&!Object.hasOwn(body,name)) {
      body[name]=value;
      continue;
    }
    const kind=name==='videoFile'?'video':name==='audioFile'?'audio':null;
    if (!kind||typeof value==='string'||!value.size||uploads.has(kind)) {
      throw new RequestError('This upload contains invalid or repeated fields.');
    }
    const {mime,key}=recordingFile(kind,value.name);
    const file=value.slice(0,value.size,mime);
    await validateMediaHeader(file);
    uploads.set(kind,{file,key,path:contentPrefix+key});
  }
  if (uploads.size&&!env.MEDIA_BUCKET) throw new RequestError('Recording uploads are unavailable on this deployment.',503);
  return {media:mediaInput(body,current,uploads,now),uploads};
}
async function saveRecording(request,env,ctx,identity,id) {
  const {DB:db,MEDIA_BUCKET:bucket}=env;
  const missing='This media item could not be found.';
  const current=id&&await db.prepare('SELECT video,audio,companion_video,artwork,recorded_on,release_at,collection FROM media_items WHERE id=?').bind(id).first();
  if (id&&!current) throw new RequestError(missing,404);
  const now=Date.now();
  const {media:m,uploads,youtubeFormatChecked}=await recordingInput(request,env,identity,current,now);
  if(env.ACS_YOUTUBE_API_KEY&&!youtubeFormatChecked&&youtubeFormat(m.video)==='video'&&youtubeId(m.video)!==youtubeId(current?.video)){
    const videoId=youtubeId(m.video);
    // A pasted link remains playable if metadata is unavailable. Managers can retry in Media library.
    const details=await youtubeVideoDetails(youtubeLookup(env.ACS_YOUTUBE_API_KEY,'format'),[videoId]).catch(()=>null);
    if(details?.has(videoId))m.video=importedVideoUrl(details.get(videoId));
  }
  const release=m.release,sender=release.scheduled?identity.userId:null;
  const itemId=id||crypto.randomUUID();
  const attempted=[];
  try {
    for (const upload of uploads.values()) {
      if (upload.file) {
        attempted.push(upload);
        await bucket.put(upload.key,await upload.file.arrayBuffer(),{httpMetadata:{contentType:upload.file.type}});
      } else {
        await completeRecording(env,upload);
        attempted.push(upload);
      }
    }
    if (id) {
      const result=await db.prepare(`UPDATE media_items SET title=?,description=?,collection=?,
        sort_order=CASE WHEN collection<>? THEN (SELECT COALESCE(MAX(sort_order),0)+1 FROM media_items WHERE collection=?) ELSE sort_order END,
        video=?,audio=?,companion_video=?,artwork=?,duration=?,reel=?,updated=?,recorded_on=?,release_at=?,
        release_sender=CASE WHEN ? THEN ? ELSE release_sender END
        WHERE id=? AND video=? AND audio=? AND companion_video=? AND release_at IS ? AND (?=0 OR release_at>?)`)
        .bind(m.title,m.description,m.collection,m.collection,m.collection,m.video,m.audio,m.companionVideo,m.artwork,m.duration,m.reel,now,m.recordedOn,
          release.at,Number(release.change),sender,id,current.video,current.audio,current.companion_video,current.release_at,Number(release.change),Date.now()).run();
      if (!result.meta.changes) throw new RequestError('This recording changed while you were editing it. Refresh and try again.',409);
    } else {
      await db.prepare(`INSERT INTO media_items (id,title,description,collection,video,audio,companion_video,artwork,duration,reel,created,updated,recorded_on,release_at,release_sender,sort_order)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,(SELECT COALESCE(MAX(sort_order),0)+1 FROM media_items WHERE collection=?))`)
        .bind(itemId,m.title,m.description,m.collection,m.video,m.audio,m.companionVideo,m.artwork,m.duration,m.reel,now,now,m.recordedOn,release.at,sender,m.collection).run();
    }
  } catch(error) {
    for (const {key,path,file} of attempted) {
      if (!file) {
        await abandonRecording(env,key);
        continue;
      }
      await db.prepare('INSERT OR IGNORE INTO pending_media_deletions SELECT ? WHERE NOT EXISTS (SELECT 1 FROM media_items WHERE video=? OR audio=?)')
        .bind(key,path,path).run().catch(()=>console.error('Recording cleanup could not be queued'));
    }
    if (attempted.length) ctx.waitUntil(drainMediaDeletions(env));
    throw error;
  }
  for (const upload of attempted) {
    if (!upload.file) await db.prepare('DELETE FROM recording_uploads WHERE key=?').bind(upload.key).run()
      .catch(()=>console.error('Published upload staging record could not be removed'));
  }
  if (id) ctx.waitUntil(drainMediaDeletions(env));
  if (release.publishNow) notifyRelease(ctx,env,'media',identity.userId,itemId,m.title);
  return json({id:itemId,releaseAt:release.at,scheduled:release.scheduled},id?200:201);
}
export async function adminRoute(request,env,ctx,identity,id,action) {
  const db=env.DB;
  const method=request.method;
  if (['access','setup','admins','roles','community-membership','users','audit'].includes(id)&&!action) return roleRoute(request,env,ctx,identity,id);
  if(id==='youtube-playlist'&&!action&&method==='GET'){
    requireManagement(identity,'media');
    return playlistRoute(request,env);
  }
  if(id==='youtube-channel'&&!action&&method==='POST'){
    requireManagement(identity,'media');
    return channelRoute(request,env);
  }
  if(id==='youtube-formats'&&!action&&method==='POST'){
    requireManagement(identity,'media');
    return refreshYoutubeFormats(request,env);
  }
  if (id==='feedback') {
    requireManagement(identity);
    return action?updateFeedback(request,env,ctx,action):listFeedback(request,db);
  }
  if (id==='announcements') {
    requireManagement(identity,'announcements');
    return adminAnnouncements(request,env,ctx,identity,action);
  }
  if(id==='media-thumbnail'&&action&&groupId.test(action)&&method==='PUT') {
    requireManagement(identity,'media');
    const {video,art}=await payload(request,200000);
    if(typeof video!=='string'||!video||typeof art!=='string'||!art.startsWith('data:image/jpeg;base64,'))throw new RequestError('A video frame is required.');
    const image=recordingArt(art);
    const result=await db.prepare('UPDATE media_items SET artwork=?,updated=? WHERE id=? AND video=?').bind(image,Date.now(),action,video).run();
    if(!result.meta.changes)throw new RequestError('The recording changed or no longer exists.',409);
    return json({ok:true});
  }
  if (id==='media-uploads') {
    requireManagement(identity,'media');
    return recordingUploadRoute(request,env,identity,action);
  }
  if (id==='collections') {
    requireManagement(identity,'media');
    return manageCuratedMedia(request,db,action);
  }
  if (id==='media-collections'&&action&&['GET','HEAD'].includes(method)) {
    requireManagement(identity,'media');
    return collectionArtworkObject(request,db,action,true);
  }
  if (['media-collections','media-bulk'].includes(id)&&!action) {
    requireManagement(identity,'media');
    if (method!=='PUT') throw new RequestError('This endpoint could not be found.',404);
    return id==='media-collections'?collectionArtwork(request,db):bulkMedia(request,db);
  }
  if (id!=='media'||(action&&!groupId.test(action))) throw new RequestError('This endpoint could not be found.',404);
  requireManagement(identity,'media');
  if (method==='GET') {
    if(!action)return mediaCatalog(db,true,new URL(request.url).searchParams.get('all')==='1');
    const row=await db.prepare('SELECT * FROM media_items WHERE id=?').bind(action).first();
    if(!row)throw new RequestError('This recording is no longer available.',404);
    return json({item:mediaRow(row,true)});
  }
  if ((!action&&method==='POST')||(action&&method==='PUT')) {
    return saveRecording(request,env,ctx,identity,action);
  }
  if (action&&method==='DELETE') {
    const result=await db.prepare('DELETE FROM media_items WHERE id=?').bind(action).run();
    if (!result.meta.changes) throw new RequestError('This media item could not be found.',404);
    ctx.waitUntil(drainMediaDeletions(env));
    return json({ok:true});
  }
  throw new RequestError('This endpoint could not be found.',404);
}
