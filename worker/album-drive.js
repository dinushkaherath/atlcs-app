// Archived shared albums keep their original photos and videos in the connected Google Drive.
// Archiving an album (its owner or an administrator) lets the minute cron move each original from R2 to
// “Shared albums/<album title>” inside the Library's Drive folder, under its own file name, in streamed parts.
// Each copy is checked against R2 before `shared_album_drive.drive_id` is set and the R2 copy deleted. Previews and
// display copies stay in R2, so the album opens as before; originals stream from Drive through the Worker with the
// album's own access checks. Each album folder also gets an album.csv of captions, dates, tags and comments,
// rewritten at most hourly when it changes. Items removed from the album are deleted from Drive by the same cron.
import {RequestError} from './common.js';
import {cancelDriveSession,driveConnected,driveFetch,google,libraryFolder} from './library-drive.js';
import {driveHasRoom,r2md5,sendParts,serveDriveFile} from './media-drive.js';

const partSize=64*1024*1024,lease=5*60_000,hour=3600_000;
const extensions={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','video/mp4':'mp4','video/quicktime':'mov','video/webm':'webm'};
// The item's name with the extension its type needs, as downloads and Drive copies use it.
export function fileNameFor(name,mime){
  const extension=extensions[mime];
  return extension&&!name.toLowerCase().endsWith('.'+extension)&&!(extension==='jpg'&&/\.jpe?g$/i.test(name))?name+'.'+extension:name;
}
const folderName=title=>String(title||'Shared album').replace(/[\u0000-\u001f]/g,' ').trim().slice(0,120)||'Shared album';

export const movedAlbumItem=(db,key)=>db.prepare('SELECT key,size,mime,drive_id,md5 FROM shared_album_drive WHERE key=? AND drive_id IS NOT NULL').bind(key).first();
export const serveAlbumOriginal=(request,env,row,fetcher=fetch)=>serveDriveFile(request,env,row,'Google Drive could not provide this file right now. Try again later.',fetcher);

// The next item of an archived album still in R2, oldest archive first.
const candidates=`SELECT i.object_key AS key,i.album_id,i.mime FROM shared_album_items i JOIN shared_albums a ON a.id=i.album_id
  WHERE a.archived_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM shared_album_drive d WHERE d.key=i.object_key)`;
const itemExists='EXISTS(SELECT 1 FROM shared_album_items i WHERE i.object_key=shared_album_drive.key)';

async function findFolder(env,fetcher,parent,key,value){
  const query=`'${parent}' in parents and appProperties has { key='${key}' and value='${value}' } and trashed=false`;
  const found=await driveFetch(env,fetcher,'/drive/v3/files?fields=files(id)&includeItemsFromAllDrives=true&q='+encodeURIComponent(query));
  const list=await found.json().catch(()=>({}));
  return found.ok?list.files?.[0]?.id??null:null;
}
async function makeFolder(env,fetcher,meta){
  const made=await driveFetch(env,fetcher,'/drive/v3/files?fields=id',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({mimeType:'application/vnd.google-apps.folder',...meta})});
  const folder=await made.json().catch(()=>({}));
  if(!made.ok||!folder.id)throw new Error('Google Drive could not make the folder '+meta.name);
  return folder.id;
}
// “Shared albums” inside the Library's Drive folder, then one folder per album, found by app property or made.
async function albumFolder(env,fetcher,album){
  if(album.archive_folder)return album.archive_folder;
  const library=await libraryFolder(env,fetcher);
  const parent=await findFolder(env,fetcher,library,'acsFolder','albums')??await makeFolder(env,fetcher,{name:'Shared albums',parents:[library],
    appProperties:{acsFolder:'albums'},description:'Original photos and videos of archived ACS shared albums. They open in atlcs.app; do not rename or delete them.'});
  const id=await findFolder(env,fetcher,parent,'acsAlbum',album.id)??await makeFolder(env,fetcher,{name:folderName(album.title),parents:[parent],
    appProperties:{acsAlbum:album.id},description:'Originals of the ACS shared album “'+folderName(album.title)+'”. album.csv lists captions, dates, tags and comments.'});
  await env.DB.prepare('UPDATE shared_albums SET archive_folder=? WHERE id=?').bind(id,album.id).run();
  album.archive_folder=id;
  return id;
}

// Moves originals of archived albums until the deadline, then removes Drive copies of removed items and refreshes
// one album.csv. Returns how many moved. `part` (a multiple of 256 KiB) and `parts` (most parts per run) are for tests.
export async function moveAlbumsToDrive(env,now=Date.now(),{deadline=now+25_000,fetcher=fetch,part=partSize,parts=Infinity}={}){
  const db=env.DB,budget={left:parts};
  if(!env.MEDIA_BUCKET||!await driveConnected(env))return 0;
  let moved=0;
  while(Date.now()<deadline){
    let row=await db.prepare(`SELECT d.* FROM shared_album_drive d JOIN shared_albums a ON a.id=d.album_id
      WHERE d.drive_id IS NULL AND a.archived_at IS NOT NULL AND d.lease_until<? AND d.failures<5 ORDER BY d.started_at LIMIT 1`).bind(Date.now()).first();
    if(!row){
      const next=await db.prepare(candidates+' ORDER BY a.archived_at,i.created_at,i.id LIMIT 1').first();
      if(!next)break;
      const object=await env.MEDIA_BUCKET.head(next.key);
      if(!object){
        await db.prepare('INSERT OR IGNORE INTO shared_album_drive(key,album_id,size,mime,failures,error,started_at) VALUES(?,?,1,?,5,?,?)')
          .bind(next.key,next.album_id,next.mime,'No R2 copy to move',Date.now()).run();
        continue;
      }
      await db.prepare('INSERT OR IGNORE INTO shared_album_drive(key,album_id,size,mime,started_at) VALUES(?,?,?,?,?)').bind(next.key,next.album_id,object.size,next.mime,Date.now()).run();
      row=await db.prepare('SELECT * FROM shared_album_drive WHERE key=?').bind(next.key).first();
    }
    const claim=await db.prepare('UPDATE shared_album_drive SET lease_until=? WHERE key=? AND drive_id IS NULL AND lease_until=?').bind(Date.now()+lease,row.key,row.lease_until).run();
    if(!claim.meta.changes)continue;
    try{
      if(!row.session){
        if(!await driveHasRoom(env,fetcher,row.size))throw new Error('The connected Google Drive does not have room for this file');
        const [album,item]=await Promise.all([db.prepare('SELECT * FROM shared_albums WHERE id=?').bind(row.album_id).first(),
          db.prepare('SELECT name,mime FROM shared_album_items WHERE object_key=?').bind(row.key).first()]);
        if(!album||!item)throw new Error('The item is no longer in the album');
        const folder=await albumFolder(env,fetcher,album);
        const start=await driveFetch(env,fetcher,'/upload/drive/v3/files?uploadType=resumable&fields=id,size',{method:'POST',
          headers:{'Content-Type':'application/json; charset=UTF-8','X-Upload-Content-Length':String(row.size),'X-Upload-Content-Type':row.mime},
          body:JSON.stringify({name:fileNameFor(item.name,item.mime),parents:[folder],appProperties:{acsAlbumItem:row.key}})});
        const session=start.headers.get('location');
        start.body?.cancel();
        // The album's folder was deleted or moved out of reach: make it again on the next try.
        if(start.status===404)await db.prepare('UPDATE shared_albums SET archive_folder=NULL WHERE id=?').bind(album.id).run();
        if(!start.ok||!session||!session.startsWith(google(env,'api')))throw new Error(start.status===403?'The connected Google Drive is full or refused the file':'Google Drive could not start the upload');
        row.session=session;row.sent=0;
        await db.prepare('UPDATE shared_album_drive SET session=?,sent=0 WHERE key=?').bind(session,row.key).run();
      }
      const id=await sendParts(env,row,{deadline,fetcher,part,parts:budget,table:'shared_album_drive'});
      if(!id){await db.prepare('UPDATE shared_album_drive SET lease_until=0 WHERE key=?').bind(row.key).run();break;}
      const [info,original]=await Promise.all([
        driveFetch(env,fetcher,'/drive/v3/files/'+id+'?fields=id,size,md5Checksum,trashed,appProperties').then(r=>r.json().catch(()=>({}))),
        env.MEDIA_BUCKET.head(row.key)]);
      const md5=r2md5(original);
      if(info.trashed||Number(info.size)!==row.size||info.appProperties?.acsAlbumItem!==row.key||md5&&info.md5Checksum!==md5)
        throw new Error('The Google Drive copy does not match the R2 copy');
      await db.prepare('UPDATE shared_album_drive SET drive_id=?,md5=?,session=NULL,sent=size,error=NULL,moved_at=?,lease_until=0 WHERE key=?').bind(id,info.md5Checksum??null,Date.now(),row.key).run();
      await env.MEDIA_BUCKET.delete(row.key);
      moved++;
      // When the album's last original is in Drive, write its album.csv on the next pass.
      const left=await db.prepare(candidates+` AND i.album_id=? UNION ALL SELECT key,album_id,mime FROM shared_album_drive WHERE album_id=? AND drive_id IS NULL AND failures<5 LIMIT 1`).bind(row.album_id,row.album_id).first();
      if(!left)await db.prepare('UPDATE shared_albums SET archive_checked_at=0 WHERE id=?').bind(row.album_id).run();
    }catch(error){
      await db.prepare('UPDATE shared_album_drive SET failures=failures+1,error=?,lease_until=? WHERE key=?').bind(String(error?.message??error).slice(0,300),Date.now()+lease,row.key).run();
      break;
    }
  }
  // Drive copies of items removed from their album (or whose album or uploader's account was deleted) go too.
  const {results:gone}=await db.prepare(`SELECT key,drive_id FROM shared_album_drive WHERE drive_id IS NOT NULL AND NOT ${itemExists} LIMIT 10`).all();
  for(const row of gone){
    const response=await driveFetch(env,fetcher,'/drive/v3/files/'+row.drive_id,{method:'DELETE'}).catch(()=>null);
    response?.body?.cancel();
    if(response&&(response.ok||response.status===404))await db.prepare('DELETE FROM shared_album_drive WHERE key=? AND drive_id=?').bind(row.key,row.drive_id).run();
  }
  // Moves that will not finish: the item is gone or the album is no longer archived (moved files stay in Drive).
  const {results:stale}=await db.prepare(`SELECT key,session FROM shared_album_drive WHERE drive_id IS NULL AND lease_until<? AND (NOT ${itemExists}
    OR NOT EXISTS(SELECT 1 FROM shared_albums a WHERE a.id=shared_album_drive.album_id AND a.archived_at IS NOT NULL)) LIMIT 20`).bind(Date.now()).all();
  for(const row of stale){
    if(row.session)await cancelDriveSession(row.session,fetcher);
    await db.prepare('DELETE FROM shared_album_drive WHERE key=? AND drive_id IS NULL').bind(row.key).run();
  }
  if(Date.now()<deadline)await refreshIndex(env,fetcher).catch(error=>console.warn('Album archive index failed',error?.message));
  return moved;
}

const csvCell=value=>{
  const text=value==null?'':String(value);
  return /[",\r\n]/.test(text)||/^[=+\-@]/.test(text)?'"'+(/^[=+\-@]/.test(text)?"'":'')+text.replace(/"/g,'""')+'"':text;
};
const when=ms=>ms?new Date(ms).toISOString().replace('T',' ').slice(0,16)+' UTC':'';
// The album's items with their details, tags, reactions and comments, one row each, oldest taken first.
export async function albumIndex(db,album){
  const [{results:items},{results:tags},{results:comments},{results:reactions}]=await Promise.all([
    db.prepare(`SELECT i.id,i.name,i.mime,i.size,i.width,i.height,i.duration,i.taken_at,i.created_at,i.camera,i.caption,coalesce(p.name,'') AS uploader,d.drive_id
      FROM shared_album_items i LEFT JOIN profiles p ON p.user_id=i.uploader_id
      LEFT JOIN shared_album_drive d ON d.key=i.object_key AND d.drive_id IS NOT NULL
      WHERE i.album_id=? ORDER BY coalesce(i.taken_at,i.created_at),i.id`).bind(album.id).all(),
    db.prepare(`SELECT t.item_id,coalesce(p.name,'ACS member') AS name FROM shared_album_tags t JOIN shared_album_items i ON i.id=t.item_id
      LEFT JOIN profiles p ON p.user_id=t.user_id WHERE i.album_id=? ORDER BY t.created_at`).bind(album.id).all(),
    db.prepare(`SELECT c.item_id,coalesce(p.name,'ACS member') AS name,c.body,c.created_at FROM shared_album_comments c JOIN shared_album_items i ON i.id=c.item_id
      LEFT JOIN profiles p ON p.user_id=c.user_id WHERE i.album_id=? ORDER BY c.created_at,c.id`).bind(album.id).all(),
    db.prepare(`SELECT r.item_id,count(*) AS n FROM shared_album_reactions r JOIN shared_album_items i ON i.id=r.item_id WHERE i.album_id=? GROUP BY r.item_id`).bind(album.id).all()]);
  const group=(rows,shape)=>rows.reduce((map,row)=>map.set(row.item_id,[...(map.get(row.item_id)??[]),shape(row)]),new Map());
  const tagged=group(tags,row=>row.name),said=group(comments,row=>row.name+' ('+when(row.created_at)+'): '+row.body.replace(/\s+/g,' '));
  const counts=new Map(reactions.map(row=>[row.item_id,row.n]));
  const header=['File name','Type','Size (bytes)','Width','Height','Length (seconds)','Date taken','Date added','Added by','Camera','Caption','People tagged','Reactions','Comments','Google Drive file','In ACS'];
  const rows=items.map(item=>[fileNameFor(item.name,item.mime),item.mime,item.size,item.width,item.height,item.duration?Math.round(item.duration/1000):'',
    when(item.taken_at),when(item.created_at),item.uploader||'ACS member',item.camera,item.caption,(tagged.get(item.id)??[]).join('; '),counts.get(item.id)??0,
    (said.get(item.id)??[]).join(' | '),item.drive_id?'https://drive.google.com/file/d/'+item.drive_id+'/view':'','https://atlcs.app/#albums/'+album.id+'/'+item.id]);
  // A byte order mark so Excel reads the names as UTF-8.
  return '\ufeff'+[header,...rows].map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n';
}
const sha256=async text=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))].map(b=>b.toString(16).padStart(2,'0')).join('');

// Rewrites one archived album's album.csv when it changed, checking each album at most hourly.
async function refreshIndex(env,fetcher){
  const db=env.DB,now=Date.now();
  const album=await db.prepare('SELECT * FROM shared_albums WHERE archived_at IS NOT NULL AND archive_folder IS NOT NULL AND archive_checked_at<? ORDER BY archive_checked_at LIMIT 1').bind(now-hour).first();
  if(!album)return;
  await db.prepare('UPDATE shared_albums SET archive_checked_at=? WHERE id=?').bind(now,album.id).run();
  const csv=await albumIndex(db,album),hash=await sha256(csv);
  if(hash===album.archive_hash&&album.archive_index)return;
  let id=album.archive_index;
  if(id){
    const updated=await driveFetch(env,fetcher,'/upload/drive/v3/files/'+id+'?uploadType=media&fields=id',{method:'PATCH',headers:{'Content-Type':'text/csv; charset=UTF-8'},body:csv});
    updated.body?.cancel();
    if(updated.status===404)id=null;
    else if(!updated.ok)throw new Error('Google Drive answered '+updated.status);
  }
  if(!id){
    const boundary='acs-'+crypto.randomUUID();
    const body='--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+
      JSON.stringify({name:'album.csv',mimeType:'text/csv',parents:[album.archive_folder],appProperties:{acsAlbumIndex:album.id}})+
      '\r\n--'+boundary+'\r\nContent-Type: text/csv; charset=UTF-8\r\n\r\n'+csv+'\r\n--'+boundary+'--';
    const made=await driveFetch(env,fetcher,'/upload/drive/v3/files?uploadType=multipart&fields=id',{method:'POST',headers:{'Content-Type':'multipart/related; boundary='+boundary},body});
    const file=await made.json().catch(()=>({}));
    if(made.status===404){await db.prepare('UPDATE shared_albums SET archive_folder=NULL WHERE id=?').bind(album.id).run();return;}
    if(!made.ok||!file.id)throw new Error('Google Drive answered '+made.status);
    id=file.id;
  }
  await db.prepare('UPDATE shared_albums SET archive_index=?,archive_hash=? WHERE id=?').bind(id,hash,album.id).run();
}

// A deleted album's Drive folder goes too (its files are also removed one by one by the cron, in case this fails).
export async function deleteAlbumFolder(env,folder,fetcher=fetch){
  if(!folder||!await driveConnected(env))return;
  const response=await driveFetch(env,fetcher,'/drive/v3/files/'+folder,{method:'DELETE'}).catch(()=>null);
  response?.body?.cancel();
}

// Where an album's archive stands, for its managers.
export async function archiveState(env,album){
  const db=env.DB;
  const [row,total,connected]=await Promise.all([
    db.prepare(`SELECT count(*) FILTER(WHERE d.drive_id IS NOT NULL) AS moved,coalesce(sum(d.size) FILTER(WHERE d.drive_id IS NOT NULL),0) AS bytes,
      count(*) FILTER(WHERE d.drive_id IS NULL AND d.failures>=5 AND d.error IS NOT 'No R2 copy to move') AS failed
      FROM shared_album_drive d JOIN shared_album_items i ON i.object_key=d.key WHERE d.album_id=?`).bind(album.id).first(),
    db.prepare('SELECT count(*) AS n FROM shared_album_items WHERE album_id=?').bind(album.id).first(),
    driveConnected(env)]);
  return {archivedAt:album.archived_at??null,moved:row.moved,bytes:row.bytes,failed:row.failed,
    waiting:album.archived_at?Math.max(0,total.n-row.moved-row.failed):0,driveConnected:connected,
    folder:album.archive_folder?'https://drive.google.com/drive/folders/'+album.archive_folder:null};
}

// Archives an album (or stops archiving it). Moved originals stay in Drive either way.
export async function setArchived(env,identity,album,archive){
  if(typeof archive!=='boolean')throw new RequestError('Choose whether to archive the album.');
  if(archive&&!await driveConnected(env))throw new RequestError('Google Drive is not connected. An administrator can connect it from the Team Library storage panel.',409);
  const now=Date.now();
  if(archive)await env.DB.prepare('UPDATE shared_albums SET archived_at=coalesce(archived_at,?),archived_by=coalesce(archived_by,?),archive_checked_at=? WHERE id=?')
    .bind(now,identity.userId,now,album.id).run();
  else await env.DB.prepare('UPDATE shared_albums SET archived_at=NULL,archived_by=NULL WHERE id=?').bind(album.id).run();
  return archiveState(env,await env.DB.prepare('SELECT * FROM shared_albums WHERE id=?').bind(album.id).first());
}

// For the storage panel: originals of archived albums in Drive, and how many are still to move.
export async function albumDriveSummary(db){
  const [done,waiting]=await Promise.all([
    db.prepare('SELECT count(*) AS files,coalesce(sum(size),0) AS bytes FROM shared_album_drive WHERE drive_id IS NOT NULL').first(),
    db.prepare(`SELECT (SELECT count(*) FROM (${candidates}))+(SELECT count(*) FROM shared_album_drive WHERE drive_id IS NULL AND failures<5) AS files,
      (SELECT count(*) FROM shared_album_drive WHERE drive_id IS NULL AND failures>=5 AND error IS NOT 'No R2 copy to move') AS failed`).first()]);
  return {files:done.files,bytes:done.bytes,waiting:waiting.files,failed:waiting.failed};
}
