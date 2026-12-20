// Uploaded video copies of YouTube recordings live in the connected Google Drive. The app plays YouTube, so Drive is
// read only when someone downloads a recording for offline use (or an older app version streams it).
// The minute cron moves them: each file goes from R2 to Drive in streamed parts, is checked against the R2 copy,
// and only then is `media_drive.drive_id` set and the R2 copy deleted. Recordings keep their /api/media/content URL.
import {RequestError} from './common.js';
import {driveConnected,driveFetch,google,libraryFolder} from './library-drive.js';
import {contentPrefix,recordingType} from './recording-uploads.js';

const partSize=64*1024*1024;
const lease=5*60_000;
// The Worker keeps an uploaded copy only beside a YouTube link, so every R2 companion video belongs to a YouTube recording.
const candidates=`SELECT substr(m.companion_video,${contentPrefix.length+1}) AS key,min(m.title) AS title FROM media_items m
  WHERE m.companion_video LIKE '${contentPrefix}%' AND instr(m.video,'youtu')>0
  AND NOT EXISTS(SELECT 1 FROM media_drive d WHERE d.key=substr(m.companion_video,${contentPrefix.length+1})) GROUP BY 1`;
const referenced=`EXISTS(SELECT 1 FROM media_items m WHERE m.companion_video='${contentPrefix}'||media_drive.key
  OR m.video='${contentPrefix}'||media_drive.key OR m.audio='${contentPrefix}'||media_drive.key)`;

export const movedRecording=(db,key)=>db.prepare('SELECT key,size,mime,drive_id,md5 FROM media_drive WHERE key=? AND drive_id IS NOT NULL').bind(key).first();

// Streams a moved recording from Drive with the same headers R2 copies get, so downloads can resume.
export const serveDriveRecording=(request,env,row,fetcher=fetch)=>serveDriveFile(request,env,row,'Google Drive could not provide this recording right now. Try the download again later.',fetcher);
// Streams a file moved to Drive ({size,mime,drive_id,md5}), passing ranges through, with the Drive MD5 as a strong ETag.
export async function serveDriveFile(request,env,row,message,fetcher=fetch){
  const etag=row.md5?'"'+row.md5+'"':null,ifRange=request.headers.get('if-range');
  const range=request.method==='GET'&&(!ifRange||ifRange===etag)?request.headers.get('range'):null;
  const headers=new Headers({'Content-Type':row.mime,'Accept-Ranges':'bytes','Cache-Control':'private, no-store',
    'Content-Security-Policy':"default-src 'none'",'X-Content-Type-Options':'nosniff'});
  if(etag)headers.set('ETag',etag);
  if(request.method==='HEAD'){headers.set('Content-Length',String(row.size));return new Response(null,{headers});}
  const response=await driveFetch(env,fetcher,'/drive/v3/files/'+row.drive_id+'?alt=media',{headers:range?{Range:range}:{},signal:AbortSignal.timeout(300000)});
  if(response.status===416){response.body?.cancel();headers.set('Content-Range','bytes */'+row.size);return new Response(null,{status:416,headers});}
  if(!response.ok){
    response.body?.cancel();
    throw new RequestError(message,response.status===404?404:503);
  }
  for(const name of ['content-length','content-range'])if(response.headers.get(name))headers.set(name,response.headers.get(name));
  return new Response(response.body,{status:response.status,headers});
}

// The "Hear recordings" folder inside the Library's Drive folder, found by its app property or made.
async function mediaFolder(env,fetcher){
  const parent=await libraryFolder(env,fetcher);
  const query=`'${parent}' in parents and appProperties has { key='acsFolder' and value='hear' } and trashed=false`;
  const found=await driveFetch(env,fetcher,'/drive/v3/files?fields=files(id)&includeItemsFromAllDrives=true&q='+encodeURIComponent(query));
  const list=await found.json().catch(()=>({}));
  if(found.ok&&list.files?.[0]?.id)return list.files[0].id;
  const made=await driveFetch(env,fetcher,'/drive/v3/files?fields=id',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({name:'Hear recordings',mimeType:'application/vnd.google-apps.folder',parents:[parent],appProperties:{acsFolder:'hear'},
      description:'Video copies of ACS recordings that are on YouTube, kept for offline downloads in atlcs.app. Do not rename or delete them.'})});
  const folder=await made.json().catch(()=>({}));
  if(!made.ok||!folder.id)throw new Error('Google Drive could not make the Hear recordings folder');
  return folder.id;
}
// Whether the connected account has room for this many more bytes (shared drives and unlimited accounts report no limit).
export async function driveHasRoom(env,fetcher,size){
  const about=await driveFetch(env,fetcher,'/drive/v3/about?fields=storageQuota');
  const quota=about.ok?(await about.json().catch(()=>({}))).storageQuota:null;
  if(about.ok===false)about.body?.cancel();
  return !(quota?.limit&&Number(quota.limit)-Number(quota.usage??0)<size);
}
// The hex MD5 R2 keeps for single-request uploads, or null (multipart uploads have none).
export const r2md5=object=>object?.checksums?.md5?[...new Uint8Array(object.checksums.md5)].map(b=>b.toString(16).padStart(2,'0')).join(''):null;
const fileName=(title,key)=>(String(title||'Recording').replace(/[\\/:*?"<>|]+/g,' ').trim().slice(0,150)||'Recording')+' · Video.'+(key.split('.')[1]||'mp4');

// Sends the bytes after `row.sent` to the upload session, one part per request, until done or out of time.
// `table` is media_drive or shared_album_drive: both keep the R2 key in `key` and the progress in `sent` and `session`.
export async function sendParts(env,row,{deadline,fetcher,part,parts,table='media_drive'}){
  let sent=row.sent;
  while(sent<row.size&&Date.now()<deadline&&parts.left-->0){
    const end=Math.min(row.size,sent+part),length=end-sent;
    const object=await env.MEDIA_BUCKET.get(row.key,{range:{offset:sent,length}});
    if(!object)throw new Error('The R2 copy is missing');
    // Stream the part without holding it in memory where the runtime allows; otherwise read it.
    let body;
    if(typeof FixedLengthStream==='function'){
      const stream=new FixedLengthStream(length);
      object.body.pipeTo(stream.writable).catch(()=>{});
      body=stream.readable;
    }else body=await object.arrayBuffer();
    const response=await fetcher(row.session,{method:'PUT',headers:{'Content-Range':`bytes ${sent}-${end-1}/${row.size}`},body,signal:AbortSignal.timeout(240000)});
    if(response.status===308){
      response.body?.cancel();
      const range=response.headers.get('range')?.match(/bytes=0-(\d+)/);
      sent=range?Number(range[1])+1:0;
      await env.DB.prepare(`UPDATE ${table} SET sent=?,lease_until=? WHERE key=?`).bind(sent,Date.now()+lease,row.key).run();
      continue;
    }
    if(response.status===200||response.status===201)return (await response.json().catch(()=>({}))).id??null;
    response.body?.cancel();
    if(response.status===404||response.status===410){
      await env.DB.prepare(`UPDATE ${table} SET session=NULL,sent=0 WHERE key=?`).bind(row.key).run();
      throw new Error('The Google Drive upload session expired');
    }
    throw new Error('Google Drive answered '+response.status);
  }
  return null;
}

// Moves recordings until the deadline. Returns how many finished.
// `part` (a multiple of 256 KiB) and `parts` (most parts per run) exist for tests.
export async function moveRecordingsToDrive(env,now=Date.now(),{deadline=now+25_000,fetcher=fetch,part=partSize,parts=Infinity}={}){
  const budget={left:parts};
  const db=env.DB;
  if(!env.MEDIA_BUCKET||!await driveConnected(env))return 0;
  let moved=0;
  while(Date.now()<deadline){
    // Finish a move under way first; otherwise start the next file.
    let row=await db.prepare('SELECT * FROM media_drive WHERE drive_id IS NULL AND lease_until<? AND failures<5 ORDER BY started_at LIMIT 1').bind(Date.now()).first();
    if(!row){
      const next=await db.prepare(candidates+' LIMIT 1').first();
      if(!next)break;
      const type=recordingType(next.key),object=type&&await env.MEDIA_BUCKET.head(next.key);
      if(!object){
        // Nothing to move (no R2 copy, or not a recording file): record it so it is not picked again.
        await db.prepare('INSERT OR IGNORE INTO media_drive(key,size,mime,failures,error,started_at) VALUES(?,1,?,5,?,?)').bind(next.key,'application/octet-stream','No R2 copy to move',Date.now()).run();
        continue;
      }
      await db.prepare('INSERT OR IGNORE INTO media_drive(key,size,mime,started_at) VALUES(?,?,?,?)').bind(next.key,object.size,type==='legacy'?'video/mp4':type,Date.now()).run();
      row=await db.prepare('SELECT * FROM media_drive WHERE key=?').bind(next.key).first();
      row.title=next.title;
    }
    const claim=await db.prepare('UPDATE media_drive SET lease_until=? WHERE key=? AND drive_id IS NULL AND lease_until=?').bind(Date.now()+lease,row.key,row.lease_until).run();
    if(!claim.meta.changes)continue;
    try{
      if(!row.session){
        // Stop before starting a file that would not fit in the connected account.
        if(!await driveHasRoom(env,fetcher,row.size))throw new Error('The connected Google Drive does not have room for this recording');
        const title=row.title??(await db.prepare(`SELECT title FROM media_items WHERE companion_video=? LIMIT 1`).bind(contentPrefix+row.key).first())?.title;
        const folder=await mediaFolder(env,fetcher);
        const start=await driveFetch(env,fetcher,'/upload/drive/v3/files?uploadType=resumable&fields=id,size',{method:'POST',
          headers:{'Content-Type':'application/json; charset=UTF-8','X-Upload-Content-Length':String(row.size),'X-Upload-Content-Type':row.mime},
          body:JSON.stringify({name:fileName(title,row.key),parents:[folder],appProperties:{acsMedia:row.key}})});
        const session=start.headers.get('location');
        start.body?.cancel();
        if(!start.ok||!session||!session.startsWith(google(env,'api')))throw new Error(start.status===403?'The connected Google Drive is full or refused the file':'Google Drive could not start the upload');
        row.session=session;row.sent=0;
        await db.prepare('UPDATE media_drive SET session=?,sent=0 WHERE key=?').bind(session,row.key).run();
      }
      const id=await sendParts(env,row,{deadline,fetcher,part,parts:budget});
      if(!id){await db.prepare('UPDATE media_drive SET lease_until=0 WHERE key=?').bind(row.key).run();break;}
      // Check the Drive copy against the R2 copy before anything points at it.
      const [info,original]=await Promise.all([
        driveFetch(env,fetcher,'/drive/v3/files/'+id+'?fields=id,size,md5Checksum,trashed,appProperties').then(r=>r.json().catch(()=>({}))),
        env.MEDIA_BUCKET.head(row.key)]);
      const md5=r2md5(original);
      if(info.trashed||Number(info.size)!==row.size||info.appProperties?.acsMedia!==row.key||md5&&info.md5Checksum!==md5)
        throw new Error('The Google Drive copy does not match the R2 copy');
      await db.prepare('UPDATE media_drive SET drive_id=?,md5=?,session=NULL,sent=size,error=NULL,moved_at=?,lease_until=0 WHERE key=?').bind(id,info.md5Checksum??null,Date.now(),row.key).run();
      await env.MEDIA_BUCKET.delete(row.key);
      moved++;
    }catch(error){
      await db.prepare('UPDATE media_drive SET failures=failures+1,error=?,lease_until=? WHERE key=?').bind(String(error?.message??error).slice(0,300),Date.now()+lease,row.key).run();
      break;
    }
  }
  // Drive copies of recordings that were deleted or replaced are removed from Drive too.
  const {results:gone}=await db.prepare(`SELECT key,drive_id FROM media_drive WHERE drive_id IS NOT NULL AND NOT ${referenced} LIMIT 10`).all();
  for(const row of gone){
    const response=await driveFetch(env,fetcher,'/drive/v3/files/'+row.drive_id,{method:'DELETE'}).catch(()=>null);
    response?.body?.cancel();
    if(response&&(response.ok||response.status===404))await db.prepare('DELETE FROM media_drive WHERE key=? AND drive_id=?').bind(row.key,row.drive_id).run();
  }
  await db.prepare(`DELETE FROM media_drive WHERE drive_id IS NULL AND lease_until<? AND NOT ${referenced}`).bind(Date.now()).run();
  return moved;
}

// For the storage panel: moved recordings, and how many are still to move.
export async function mediaDriveSummary(db){
  const [done,waiting]=await Promise.all([
    db.prepare('SELECT count(*) AS files,coalesce(sum(size),0) AS bytes FROM media_drive WHERE drive_id IS NOT NULL').first(),
    db.prepare(`SELECT (SELECT count(*) FROM (${candidates}))+(SELECT count(*) FROM media_drive WHERE drive_id IS NULL AND failures<5) AS files,
      (SELECT count(*) FROM media_drive WHERE drive_id IS NULL AND failures>=5 AND error IS NOT 'No R2 copy to move') AS failed`).first()]);
  return {files:done.files,bytes:done.bytes,waiting:waiting.files,failed:waiting.failed};
}
