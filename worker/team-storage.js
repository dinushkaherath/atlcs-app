import {groupId} from './http.js';
import {publishedRecording} from './media-visibility.js';
import {contentPrefix,recordingType} from './recording-uploads.js';
import {mediaDriveSummary} from './media-drive.js';
import {albumDriveSummary} from './album-drive.js';

const limit=100_000_000_000;
// Google Drive files are tracked against their own budget, separate from ACS storage.
const driveLimit=10_000_000_000_000;
const maxAge=15*60_000;
const pending=new WeakMap();

async function sumObjects(bucket,include){
  let total=0,cursor;
  do{
    const page=await bucket.list({limit:1000,...(cursor?{cursor}:{})});
    for(const object of page.objects)if(include(object))total+=object.size;
    if(!page.truncated)return total;
    if(!page.cursor||page.cursor===cursor)throw new Error('Incomplete R2 inventory');
    cursor=page.cursor;
  }while(true);
}

async function scan(env,now){
  const sizes={};
  const candidates=await env.DB.prepare(`SELECT audio,video,companion_video FROM media_items
    WHERE audio LIKE '/api/media/content/%' OR video LIKE '/api/media/content/%' OR companion_video LIKE '/api/media/content/%'`).all();
  const recordings=new Set(candidates.results.flatMap(row=>Object.values(row)).filter(url=>url?.startsWith(contentPrefix)).map(url=>url.slice(contentPrefix.length)));
  // The ledger counts Library uploads immediately, including recoverable trash.
  // Include unreferenced storage in other media without disclosing object names.
  const library=await env.DB.prepare(`SELECT id,object_key FROM staff_library WHERE object_key IS NOT NULL OR (kind IS NULL AND bytes IS NOT NULL)
    UNION ALL SELECT NULL,object_key FROM library_versions WHERE object_key IS NOT NULL`).all();
  const known=new Set(library.results.map(row=>row.object_key||'staff-library-'+row.id));
  const [media,songbase]=await Promise.all([
    sumObjects(env.MEDIA_BUCKET,object=>{
      if(known.has(object.key))return false;
      if((recordings.has(object.key)&&recordingType(object.key))||object.key.startsWith('media-document-'))sizes[object.key]=object.size;
      return true;
    }),
    env.SONGBASE_BUCKET?sumObjects(env.SONGBASE_BUCKET,()=>true):0
  ]);
  const snapshot={scanned_at:now,media_bytes:media,songbase_bytes:songbase,recording_sizes:JSON.stringify(sizes)};
  await env.DB.prepare(`INSERT INTO team_storage_snapshot VALUES (1,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET scanned_at=excluded.scanned_at,media_bytes=excluded.media_bytes,
    songbase_bytes=excluded.songbase_bytes,recording_sizes=excluded.recording_sizes
    WHERE excluded.scanned_at>team_storage_snapshot.scanned_at`).bind(now,media,songbase,snapshot.recording_sizes).run();
  return snapshot;
}

// With `ctx`, an old snapshot is returned at once and replaced in the background.
export async function refreshStorage(env,now=Date.now(),ctx){
  const cached=await env.DB.prepare('SELECT * FROM team_storage_snapshot WHERE id=1').first();
  if(cached&&now-cached.scanned_at<maxAge)return cached;
  if(!pending.has(env.DB))pending.set(env.DB,scan(env,now).finally(()=>pending.delete(env.DB)));
  const scanning=pending.get(env.DB);
  if(!cached||!ctx)return scanning;
  ctx.waitUntil(scanning.catch(()=>{}));
  return cached;
}

async function publishedFiles(db,sizes,moved={}){
  const recordings=db.prepare(`SELECT title,audio,video,companion_video,coalesce(release_at,created) AS created
    FROM media_items WHERE ${publishedRecording()} AND
    (audio LIKE '/api/media/content/%' OR video LIKE '/api/media/content/%' OR companion_video LIKE '/api/media/content/%')
    ORDER BY created DESC,id`).bind(Date.now()).all();
  const outlines=db.prepare(`SELECT d.id,d.media_id,d.name,d.created,m.title FROM media_documents d
    JOIN media_items m ON m.id=d.media_id WHERE ${publishedRecording('m')}`).bind(Date.now()).all();
  const [{results},documents]=await Promise.all([recordings,outlines]);
  const files=new Map();
  for(const row of results)for(const field of ['audio','video','companion_video']){
    const url=row[field];
    if(!url?.startsWith(contentPrefix))continue;
    const key=url.slice(contentPrefix.length),type=recordingType(key);
    const bytes=sizes[key]??moved[key];
    if(!type||!bytes||files.has(key))continue;
    const audio=type==='legacy'?field==='audio':type.startsWith('audio/');
    const extension=type==='legacy'?(audio?'mp3':'mp4'):key.split('.').pop();
    files.set(key,{id:key,name:row.title+' · '+(audio?'Audio':'Video')+'.'+extension,bytes,
      created_at:row.created,url,kind:audio?'audio':'video',...(sizes[key]?{}:{drive:true})});
  }
  for(const doc of documents.results){
    const key='media-document-'+doc.id;
    if(!sizes[key]||!groupId.test(doc.id)||!groupId.test(doc.media_id))continue;
    files.set(key,{id:key,name:doc.title+' · '+doc.name,bytes:sizes[key],created_at:doc.created,
      url:'/api/media-documents/'+doc.media_id+'/'+doc.id});
  }
  return [...files.values()];
}

export async function teamStorage(env,withFiles=false,ctx){
  const totals=env.DB.prepare(`SELECT
    coalesce(sum(bytes) FILTER(WHERE kind IS NULL),0) AS total,
    coalesce(sum(bytes) FILTER(WHERE kind IS NOT NULL),0) AS native,
    coalesce(sum(bytes) FILTER(WHERE kind IS NOT NULL AND object_key IS NOT NULL),0) AS external,
    (SELECT coalesce(sum(packed_bytes),0) FROM library_versions WHERE object_key IS NOT NULL) AS versions
    FROM (SELECT kind,coalesce(packed_bytes,bytes) AS bytes,object_key FROM staff_library WHERE bytes IS NOT NULL AND coalesce(object_key,'') NOT LIKE 'gdrive%'
      GROUP BY coalesce(object_key,id))`).all();
  // Large files kept in Google Drive do not use ACS storage; they are reported on their own.
  // `gdrive:` files were uploaded to the connected Drive; `gdrive-ref:` files stay in the Drive they were imported from.
  const drive=env.DB.prepare(`SELECT coalesce(sum(bytes) FILTER(WHERE object_key LIKE 'gdrive:%'),0) AS bytes,
    coalesce(sum(bytes) FILTER(WHERE object_key LIKE 'gdrive-ref:%'),0) AS linked
    FROM (SELECT object_key,max(bytes) AS bytes FROM staff_library WHERE object_key LIKE 'gdrive%' GROUP BY object_key)`).first();
  const [snapshot,{results,meta},driveRow,driveMedia,driveAlbums]=await Promise.all([refreshStorage(env,Date.now(),ctx),totals,drive,mediaDriveSummary(env.DB),albumDriveSummary(env.DB)]);
  const database=meta?.size_after;
  if(!Number.isSafeInteger(database))throw new Error('Database size unavailable');
  const uploads=results[0].total,songbase=snapshot.songbase_bytes,media=snapshot.media_bytes;
  const versions=results[0].versions;
  const used=uploads+versions+results[0].external+media+songbase+database;
  const storage={drive:driveRow?.bytes??0,driveLinked:driveRow?.linked??0,driveMedia,driveAlbums,driveLimit,versions,external:results[0].external,native:results[0].native,used,limit,uploads,database,songbase,media,available:Math.max(0,limit-used),scannedAt:snapshot.scanned_at,local:!env.SONGBASE_BUCKET};
  if(withFiles){
    const {results:moved}=await env.DB.prepare('SELECT key,size FROM media_drive WHERE drive_id IS NOT NULL').all();
    storage.files=await publishedFiles(env.DB,JSON.parse(snapshot.recording_sizes),Object.fromEntries(moved.map(row=>[row.key,row.size])));
    // Only recordings still in R2 use ACS storage; moved ones are in the Google Drive bar.
    storage.hear=storage.files.reduce((sum,row)=>sum+(row.drive?0:row.bytes),0);
  }
  return storage;
}
