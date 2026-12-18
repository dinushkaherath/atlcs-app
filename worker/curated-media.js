import {RequestError} from './common.js';
import {groupId,json,payload,short} from './http.js';
import {validateMediaHeader} from './upload-validation.js';

export const collectionEntryLimit=1000;

const artFor=(imageId,admin)=>imageId?{art:(admin?'/api/admin/media-collections/':'/api/media/collection-art/')+imageId}:{};
const collectionRow=({id,title,description,entries,revision,sort_mode,image_id})=>({id,title,description,entries:JSON.parse(entries),revision,sortMode:sort_mode,...artFor(image_id,true)});

export async function decodeCollectionImage(image){
  const match=typeof image==='string'&&/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(image);
  if(!match)throw new RequestError('Choose a JPEG, PNG or WebP image.');
  let bytes;
  try{bytes=Uint8Array.from(atob(match[2]),c=>c.charCodeAt(0));}catch{throw new RequestError('Invalid image.');}
  if(!bytes.length||bytes.length>256*1024)throw new RequestError('Thumbnail must be at most 256 KB.');
  await validateMediaHeader(new Blob([bytes],{type:match[1]}));
  return [crypto.randomUUID(),match[1],match[2]];
}
const conflict=()=>new RequestError('This collection changed. Refresh and try again.',409);

export async function curatedMediaCatalog(db,media,admin) {
  const {results}=await db.prepare('SELECT id,title,description,entries,revision,sort_mode,image_id FROM curated_media_collections ORDER BY title COLLATE NOCASE,id').all();
  if (admin) return results.map(collectionRow);
  const series=new Set(media.map(item=>item.collection));
  const recordings=new Set(media.map(item=>item.id));
  return results.map(row=>{
    const {id,title,description,entries,sortMode}=collectionRow(row);
    return {id,title,description,sortMode,...artFor(row.image_id,false),entries:entries.filter(entry=>(entry.kind==='series'?series:recordings).has(entry.value))};
  }).filter(collection=>collection.entries.length);
}

function collectionEntries(input) {
  if (!Array.isArray(input)||input.length>collectionEntryLimit) throw new RequestError('Choose up to '+collectionEntryLimit+' series or recordings.');
  const entries=input.map(entry=>{
    const {kind,value}=entry??{};
    const valid=typeof value==='string'&&(kind==='series'?value.length<=60&&value.trim()===value&&value.length>0:kind==='recording'&&groupId.test(value));
    if (!valid) throw new RequestError('Choose a valid series or recording.');
    return {kind,value};
  });
  if (new Set(entries.map(({kind,value})=>kind+':'+value)).size!==entries.length) throw new RequestError('Each entry can appear only once.');
  return entries;
}

async function addToCollections(request,db) {
  const body=await payload(request,256000);
  const entries=collectionEntries(body.entries),ids=body.collections;
  if (!entries.length) throw new RequestError('Select recordings or a series.');
  if (!Array.isArray(ids)||!ids.length||ids.some(id=>typeof id!=='string'||!groupId.test(id))||new Set(ids).size!==ids.length) {
    throw new RequestError('Choose the destination collections.');
  }
  // Append to the current rows. Validate the whole selection before changing any destination.
  const {results}=await db.prepare(`WITH requested AS MATERIALIZED (
      SELECT key AS position,value AS entry,value->>'kind' AS kind,value->>'value' AS target FROM json_each(?)
    ), destinations AS MATERIALIZED (
      SELECT id,entries FROM curated_media_collections WHERE id IN (SELECT value FROM json_each(?))
    ), existing AS MATERIALIZED (
      SELECT d.id,e.value->>'kind' AS kind,e.value->>'value' AS target FROM destinations d,json_each(d.entries) e
    ), additions AS MATERIALIZED (
      SELECT d.id,r.position,r.entry FROM destinations d CROSS JOIN requested r
      LEFT JOIN existing e ON e.id=d.id AND e.kind=r.kind AND e.target=r.target WHERE e.id IS NULL
    ), ready AS MATERIALIZED (
      SELECT (SELECT COUNT(*) FROM destinations)=?
        AND NOT EXISTS (SELECT 1 FROM requested r WHERE
          (r.kind='recording' AND NOT EXISTS (SELECT 1 FROM media_items WHERE id=r.target)) OR
          (r.kind='series' AND NOT EXISTS (SELECT 1 FROM media_items WHERE collection=r.target)))
        AND NOT EXISTS (SELECT 1 FROM destinations d WHERE json_array_length(d.entries)+
          (SELECT COUNT(*) FROM additions a WHERE a.id=d.id)>?) AS ok
    )
    UPDATE curated_media_collections AS c SET entries=(
      SELECT json_group_array(json(entry)) FROM (
        SELECT 0 AS appended,key AS position,value AS entry FROM json_each(c.entries)
        UNION ALL SELECT 1,position,entry FROM additions WHERE id=c.id ORDER BY appended,position
      )
    ),revision=CASE WHEN EXISTS (SELECT 1 FROM additions WHERE id=c.id) THEN ? ELSE revision END
    WHERE id IN (SELECT id FROM destinations) AND (SELECT ok FROM ready)
    RETURNING id,title,description,entries,revision,sort_mode,image_id`).bind(JSON.stringify(entries),JSON.stringify(ids),ids.length,collectionEntryLimit,crypto.randomUUID()).all();
  if (!results.length) throw new RequestError('Check that the selected media and collections still exist and each collection fits up to '+collectionEntryLimit+' entries.',409);
  return json({collections:results.map(collectionRow)});
}

export async function manageCuratedMedia(request,db,id) {
  const {method}=request;
  if (id==='entries'&&method==='POST') return addToCollections(request,db);
  if (id&&!groupId.test(id)) throw new RequestError('Collection not found.',404);
  if (method==='DELETE'&&id) {
    const revision=new URL(request.url).searchParams.get('revision');
    if (!groupId.test(revision??'')) throw new RequestError('Refresh the collection before deleting it.');
    const result=await db.prepare('DELETE FROM curated_media_collections WHERE id=? AND revision=?').bind(id,revision).run();
    if (!result.meta.changes) throw conflict();
    return json({ok:true});
  }
  if (!((method==='POST'&&!id)||(method==='PUT'&&id))) throw new RequestError('Collection endpoint not found.',404);
  const body=await payload(request,620000);
  const title=short(body.title,120),description=short(body.description,600);
  if (!title) throw new RequestError('Enter a collection title.');
  if (body.sortMode!==undefined&&!['manual','newest','oldest','title_asc','title_desc'].includes(body.sortMode)) {
    throw new RequestError('Choose a valid collection sort order.');
  }
  const entries=collectionEntries(body.entries);
  const encoded=JSON.stringify(entries),revision=crypto.randomUUID();
  const image=body.image===undefined||body.image===null?[null,null,null]:await decodeCollectionImage(body.image);
  const replaceImage=body.image!==undefined;
  if (!id) {
    id=crypto.randomUUID();
    const sortMode=body.sortMode??'manual';
    await db.prepare('INSERT INTO curated_media_collections(id,title,description,entries,revision,sort_mode,image_id,image_mime,image_base64) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(id,title,description,encoded,revision,sortMode,...image).run();
    return json({id,title,description,entries,revision,sortMode,...artFor(image[0],true)},201);
  }
  if (!groupId.test(body.revision??'')) throw new RequestError('Refresh the collection before editing it.');
  const result=await db.prepare(`UPDATE curated_media_collections SET title=?,description=?,entries=?,revision=?,sort_mode=COALESCE(?,sort_mode),
    image_id=CASE WHEN ? THEN ? ELSE image_id END,
    image_mime=CASE WHEN ? THEN ? ELSE image_mime END,
    image_base64=CASE WHEN ? THEN ? ELSE image_base64 END
    WHERE id=? AND revision=? RETURNING sort_mode,image_id`).bind(title,description,encoded,revision,body.sortMode??null,
      ...image.flatMap(value=>[replaceImage?1:0,value]),id,body.revision).first();
  if (!result) throw conflict();
  return json({id,title,description,entries,revision,sortMode:result.sort_mode,...artFor(result.image_id,true)});
}
