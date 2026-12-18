import {youtubeChannelLookup,youtubeId} from '../public/youtube.js';
import {RequestError} from './common.js';
import {json,payload,short} from './http.js';
import {youtubeLookup,youtubeVideoDetails,importedVideoUrl} from './youtube-playlists.js';
import {collectionEntryLimit as importLimit} from './curated-media.js';

const tooLarge=()=>new RequestError('This channel exceeds the '+importLimit.toLocaleString('en-US')+'-recording import limit.');
const videoId=/^[A-Za-z0-9_-]{11}$/;
const seriesNames=`SELECT collection FROM media_items
  UNION SELECT collection FROM media_collection_artwork
  UNION SELECT collection FROM media_collection_sort`;

async function allPages(get,resource,params){
  const items=[];
  let pageToken;
  for(let index=0;index<20;index++){
    const page=await get(resource,{...params,maxResults:50,...(pageToken?{pageToken}:{})});
    if(!Array.isArray(page.items))throw new RequestError('YouTube returned an incomplete channel listing. Try again.',502);
    items.push(...page.items);
    if(pageToken&&page.nextPageToken===pageToken)throw new RequestError('YouTube returned a repeated channel page. Try again.',502);
    pageToken=page.nextPageToken;
    if(!pageToken)return items;
  }
  throw tooLarge();
}

async function playlistVideoIds(get,playlistId){
  const items=await allPages(get,'playlistItems',{part:'contentDetails',playlistId});
  return [...new Set(items.map(item=>item.contentDetails?.videoId).filter(id=>videoId.test(id||'')))];
}

async function channelContent(get,channel,{skipBroadcasts=false}={}){
  const uploadsId=channel.contentDetails?.relatedPlaylists?.uploads;
  if(!uploadsId)throw new RequestError('The YouTube channel has no accessible uploads list.',404);
  const [uploads,playlists]=await Promise.all([
    playlistVideoIds(get,uploadsId),
    allPages(get,'playlists',{part:'snippet,status',channelId:channel.id})
  ]);
  const publicPlaylists=playlists.filter(item=>item.id!==uploadsId&&item.status?.privacyStatus==='public');
  const inPlaylists=new Set();
  const series=[];
  let playlistEntries=0;
  for(let index=0;index<publicPlaylists.length;index+=4){
    const batch=await Promise.all(publicPlaylists.slice(index,index+4).map(async playlist=>({
      id:playlist.id,title:short(playlist.snippet?.title,60)||'YouTube playlist',
      ids:await playlistVideoIds(get,playlist.id)
    })));
    for(const playlist of batch){
      playlistEntries+=playlist.ids.length;
      if(playlistEntries>importLimit)throw tooLarge();
      series.push(playlist);
      for(const id of playlist.ids)inPlaylists.add(id);
    }
  }
  const ids=[...new Set([...uploads,...inPlaylists])];
  if(ids.length>importLimit)throw tooLarge();
  const videos=new Map();
  const details=await youtubeVideoDetails(get,ids);
  for(const item of details.values()){
    if(item.status?.privacyStatus!=='public'||item.status.embeddable!==true)continue;
    if(skipBroadcasts&&(item.liveStreamingDetails||['live','upcoming'].includes(item.snippet?.liveBroadcastContent)))continue;
    videos.set(item.id,{
      title:short(item.snippet?.title,110)||'YouTube video '+item.id,
      description:short(item.snippet?.description,600),
      video:importedVideoUrl(item),
      art:'https://i.ytimg.com/vi/'+item.id+'/hqdefault.jpg'
    });
  }
  const standalone=uploads.filter(id=>!inPlaylists.has(id)&&videos.has(id)).map(id=>videos.get(id));
  const playableSeries=series.map(({id,title,ids})=>({id,title,videos:ids.filter(id=>videos.has(id)).map(id=>videos.get(id))}))
    .filter(playlist=>playlist.videos.length);
  return {series:playableSeries,standalone,skipped:ids.length-videos.size};
}

// Derive the collection ID from the canonical YouTube channel ID so a retry or
// a different channel URL cannot create a second collection.
async function collectionId(channelId){
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('youtube-channel:'+channelId));
  const bytes=new Uint8Array(digest,0,16);
  bytes[6]=(bytes[6]&15)|64;
  bytes[8]=(bytes[8]&63)|128;
  const hex=Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}

async function saveChannel(db,id,channelId,title,description,{series,standalone,skipped}){
  const count=series.reduce((total,playlist)=>total+playlist.videos.length,standalone.length);
  if(!count)throw new RequestError('No public, embeddable videos were found for this channel.',404);
  if(count>importLimit)throw tooLarge();
  const {results:existing}=await db.prepare(seriesNames).all();
  const taken=new Set(['acs media',...existing.map(row=>row.collection.toLowerCase())]);
  const entries=[],recordings=[],names=[],mapping={};
  for(const playlist of series){
    let name=playlist.title;
    for(let number=2;taken.has(name.toLowerCase());number++){
      const suffix=' ('+number+')';
      name=playlist.title.slice(0,60-suffix.length).trimEnd()+suffix;
    }
    taken.add(name.toLowerCase());
    names.push(name);
    mapping[playlist.id]=name;
    entries.push({kind:'series',value:name});
    playlist.videos.forEach((video,index)=>recordings.push({...video,id:crypto.randomUUID(),series:name,position:index+1}));
  }
  for(const video of standalone){
    const recordingId=crypto.randomUUID();
    entries.push({kind:'recording',value:recordingId});
    recordings.push({...video,id:recordingId,series:'',position:0});
  }
  const now=Date.now(),revision=crypto.randomUUID();
  const create=db.prepare(`INSERT INTO curated_media_collections(id,title,description,entries,revision,sort_mode)
    SELECT ?,?,?,?,?,'manual'
    WHERE NOT EXISTS (SELECT 1 FROM (${seriesNames}) AS existing
      JOIN json_each(?) AS names ON existing.collection=names.value COLLATE NOCASE)
    ON CONFLICT(id) DO NOTHING`).bind(id,title,description,JSON.stringify(entries),revision,JSON.stringify(names));
  const statements=[create];
  // The revision identifies this attempt. If a concurrent import wins or takes
  // a series name first, none of the dependent statements insert anything.
  const created='EXISTS (SELECT 1 FROM curated_media_collections WHERE id=? AND revision=?)';
  statements.push(db.prepare(`INSERT INTO media_collection_sort(collection,sort_mode,updated)
    SELECT value,'manual',? FROM json_each(?) WHERE ${created}`).bind(now,JSON.stringify(names),id,revision));
  for(let index=0;index<recordings.length;index+=100){
    const batch=recordings.slice(index,index+100);
    statements.push(db.prepare(`INSERT INTO media_items(id,title,description,collection,video,audio,artwork,duration,reel,created,updated,sort_order)
      SELECT value->>'id',value->>'title',value->>'description',value->>'series',value->>'video','',value->>'art',0,0,?,?,value->>'position'
      FROM json_each(?) WHERE ${created}`).bind(now,now,JSON.stringify(batch),id,revision));
  }
  statements.push(db.prepare(`INSERT INTO youtube_channel_imports(collection_id,channel_id,playlists,checked_at)
    SELECT ?,?,?,? WHERE ${created}`).bind(id,channelId,JSON.stringify(mapping),now,id,revision));
  const [saved]=await db.batch(statements);
  if(!saved.meta.changes){
    const existing=await db.prepare('SELECT title FROM curated_media_collections WHERE id=?').bind(id).first();
    if(existing)return json({id,title:existing.title,alreadyImported:true});
    throw new RequestError('A series changed during the import. Try again.',409);
  }
  return json({id,title,series:series.length,standalone:standalone.length,recordings:count,skipped},201);
}

export async function channelRoute(request,env,fetcher=fetch){
  const {url}=await payload(request);
  const filter=youtubeChannelLookup(url);
  if(!filter)throw new RequestError('Enter a YouTube channel link, channel ID, or @handle.');
  const get=youtubeLookup(env.ACS_YOUTUBE_API_KEY,'channel',fetcher);
  const result=await get('channels',{part:'snippet,contentDetails',...filter});
  const channel=result.items?.[0];
  if(!channel?.id)throw new RequestError('YouTube channel not found or not accessible.',404);
  const id=await collectionId(channel.id);
  const existing=await env.DB.prepare('SELECT title FROM curated_media_collections WHERE id=?').bind(id).first();
  if(existing){
    const tracked=await env.DB.prepare('SELECT collection_id FROM youtube_channel_imports WHERE collection_id=?').bind(id).first();
    if(!tracked)await registerLegacy(env.DB,id,channel.id);
    return json({id,title:existing.title,alreadyImported:true});
  }
  const content=await channelContent(get,channel);
  return saveChannel(env.DB,id,channel.id,short(channel.snippet?.title,120)||'YouTube channel',short(channel.snippet?.description,600),content);
}

// Older imports used a deterministic collection ID but did not store the channel ID.
// Only register when that ID matches exactly; never infer ownership from a title.
async function registerLegacy(db,id,channelId){
  await db.prepare(`INSERT INTO youtube_channel_imports(collection_id,channel_id,playlists)
    SELECT id,?,'{}' FROM curated_media_collections WHERE id=? ON CONFLICT DO NOTHING`).bind(channelId,id).run();
}

async function discoverLegacy(db,get,now){
  const {results:pending}=await db.prepare(`SELECT id FROM curated_media_collections
    WHERE id NOT IN (SELECT collection_id FROM youtube_channel_imports)`).all();
  if(!pending.length)return;
  const eligible=new Set(pending.map(row=>row.id));
  const state=await db.prepare('SELECT cursor,completed_at FROM youtube_channel_discovery WHERE id=1').first();
  if(state?.completed_at>now-86400000)return;
  const {results}=await db.prepare(`SELECT id,video FROM media_items WHERE id>? AND video LIKE '%youtu%'
    ORDER BY id LIMIT 50`).bind(state?.cursor||'').all();
  const ids=[...new Set(results.map(row=>youtubeId(row.video)).filter(Boolean))];
  if(ids.length){
    const details=await youtubeVideoDetails(get,ids);
    const channels=new Set([...details.values()].map(item=>item.snippet?.channelId).filter(Boolean));
    for(const channel of channels){
      const id=await collectionId(channel);
      if(eligible.has(id))await registerLegacy(db,id,channel);
    }
  }
  await db.prepare('UPDATE youtube_channel_discovery SET cursor=?,completed_at=? WHERE id=1').bind(results.length===50?results.at(-1).id:'',results.length===50?0:now).run();
}

// Add new content without overwriting manager-edited recordings or removing
// existing references (including videos saved or downloaded by members).
async function syncChannel(db,get,tracked,now,replayChannelId){
  const response=await get('channels',{part:'snippet,contentDetails',id:tracked.channel_id});
  const channel=response.items?.find(item=>item.id===tracked.channel_id);
  if(!channel)throw new RequestError('Imported YouTube channel is not accessible.',404);
  const {series,standalone}=await channelContent(get,channel,{skipBroadcasts:channel.id===replayChannelId});
  const collection=await db.prepare('SELECT entries,revision FROM curated_media_collections WHERE id=?').bind(tracked.collection_id).first();
  if(!collection)return;
  const entries=JSON.parse(collection.entries),mapping=JSON.parse(tracked.playlists);
  const {results:existing}=await db.prepare(seriesNames).all();
  const taken=new Set(['acs media',...existing.map(row=>row.collection.toLowerCase())]);
  const {results:rows}=await db.prepare(`SELECT id,collection,video,sort_order FROM media_items
    WHERE collection IN (SELECT value->>'value' FROM json_each(?) WHERE value->>'kind'='series')
    OR id IN (SELECT value->>'value' FROM json_each(?) WHERE value->>'kind'='recording')`).bind(collection.entries,collection.entries).all();
  const writes=[],recordings=[],names=[];
  const used=new Set(Object.values(mapping));
  for(const playlist of series){
    let name=mapping[playlist.id];
    if(!name){
      // Recover old playlist mappings by matching existing series content.
      const ids=new Set(playlist.videos.map(video=>youtubeId(video.video)));
      const candidate=entries.find(entry=>entry.kind==='series'&&!used.has(entry.value)&&
        rows.some(row=>row.collection===entry.value&&ids.has(youtubeId(row.video)))&&
        (entry.value===playlist.title||entry.value.startsWith(playlist.title.slice(0,54))));
      name=candidate?.value;
      if(!name){
        name=playlist.title;
        for(let n=2;taken.has(name.toLowerCase());n++){
          const suffix=' ('+n+')';
          name=playlist.title.slice(0,60-suffix.length).trimEnd()+suffix;
        }
        taken.add(name.toLowerCase());
        names.push(name);
        entries.push({kind:'series',value:name});
      }
      mapping[playlist.id]=name;
      used.add(name);
    }
    if(!entries.some(entry=>entry.kind==='series'&&entry.value===name))continue;
    const members=rows.filter(row=>row.collection===name);
    const known=new Set(members.map(row=>youtubeId(row.video)));
    let position=Math.max(0,...members.map(row=>row.sort_order||0));
    for(const video of playlist.videos)if(!known.has(youtubeId(video.video))){
      recordings.push({...video,id:crypto.randomUUID(),series:name,position:++position});
    }
  }
  const known=new Set(rows.map(row=>youtubeId(row.video)));
  for(const video of standalone)if(!known.has(youtubeId(video.video))){
    const id=crypto.randomUUID();
    entries.push({kind:'recording',value:id});
    recordings.push({...video,id,series:'',position:0});
  }
  if(entries.length>importLimit||recordings.length>importLimit)throw tooLarge();
  const id=tracked.collection_id,revision=crypto.randomUUID();
  if(!recordings.length&&!names.length){
    await db.prepare('UPDATE youtube_channel_imports SET playlists=?,checked_at=? WHERE collection_id=? AND checked_at=? AND EXISTS (SELECT 1 FROM curated_media_collections WHERE id=? AND revision=?)')
      .bind(JSON.stringify(mapping),now,id,tracked.checked_at,id,collection.revision).run();
    return;
  }
  writes.push(db.prepare(`UPDATE curated_media_collections SET entries=?,revision=?
    WHERE id=? AND revision=? AND EXISTS (SELECT 1 FROM youtube_channel_imports WHERE collection_id=? AND checked_at=?)
    AND NOT EXISTS (SELECT 1 FROM (${seriesNames}) AS existing
      JOIN json_each(?) AS names ON existing.collection=names.value COLLATE NOCASE)`)
    .bind(JSON.stringify(entries),revision,id,collection.revision,id,tracked.checked_at,JSON.stringify(names)));
  const won='EXISTS (SELECT 1 FROM curated_media_collections WHERE id=? AND revision=?)';
  writes.push(db.prepare(`INSERT INTO media_collection_sort(collection,sort_mode,updated)
    SELECT value,'manual',? FROM json_each(?) WHERE ${won}`).bind(now,JSON.stringify(names),id,revision));
  for(let offset=0;offset<recordings.length;offset+=100){
    writes.push(db.prepare(`INSERT INTO media_items(id,title,description,collection,video,audio,artwork,duration,reel,created,updated,sort_order)
      SELECT value->>'id',value->>'title',value->>'description',value->>'series',value->>'video','',value->>'art',0,0,?,?,value->>'position'
      FROM json_each(?) WHERE ${won}`).bind(now,now,JSON.stringify(recordings.slice(offset,offset+100)),id,revision));
  }
  writes.push(db.prepare(`UPDATE youtube_channel_imports SET playlists=?,checked_at=? WHERE collection_id=? AND ${won}`)
    .bind(JSON.stringify(mapping),now,id,id,revision));
  await db.batch(writes);
}

export async function runYoutubeChannelSync(env,now=Date.now(),fetcher=fetch){
  if(!env.ACS_YOUTUBE_API_KEY)return;
  const get=youtubeLookup(env.ACS_YOUTUBE_API_KEY,'channel',fetcher);
  await discoverLegacy(env.DB,get,now);
  // One channel per five-minute tick, targeting a refresh every six hours.
  const tracked=await env.DB.prepare('SELECT * FROM youtube_channel_imports WHERE checked_at<=? AND attempted_at<=? ORDER BY checked_at,collection_id LIMIT 1')
    .bind(now-6*3600000,now-3600000).first();
  if(tracked){
    await env.DB.prepare('UPDATE youtube_channel_imports SET attempted_at=? WHERE collection_id=?').bind(now,tracked.collection_id).run();
    await syncChannel(env.DB,get,tracked,now,env.ACS_YOUTUBE_LIVE_CHANNEL_ID);
  }
}
