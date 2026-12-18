import {youtubeId,youtubeVideoUrl} from '../public/youtube.js';
import {short} from './http.js';
import {collectionEntryLimit} from './curated-media.js';
import {youtubeLookup,youtubeVideoDetails} from './youtube-playlists.js';

const recentWindow=7*86400000;
const atlantaDate=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
const validVideoId=id=>/^[A-Za-z0-9_-]{11}$/.test(id||'');

function replayDetails(video,now){
  if(video?.snippet?.liveBroadcastContent!=='none'||video.status?.privacyStatus!=='public'||
    video.status.embeddable!==true||(video.status.uploadStatus&&video.status.uploadStatus!=='processed'))return;
  const start=Date.parse(video.liveStreamingDetails?.actualStartTime);
  const end=Date.parse(video.liveStreamingDetails?.actualEndTime);
  if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||end>now)return;
  const duration=/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(video.contentDetails?.duration||'');
  if(!duration)return;
  const seconds=Number(duration[1]||0)*86400+Number(duration[2]||0)*3600+Number(duration[3]||0)*60+Number(duration[4]||0);
  if(!Number.isSafeInteger(seconds)||seconds<=0)return;
  return {start,end,seconds};
}

async function recentUploads(get,channelId){
  const channel=await get('channels',{part:'contentDetails',id:channelId});
  const uploads=channel.items?.find(item=>item.id===channelId)?.contentDetails?.relatedPlaylists?.uploads;
  if(!uploads)throw new Error('ACS YouTube uploads playlist is unavailable');
  const page=await get('playlistItems',{part:'contentDetails',playlistId:uploads,maxResults:50});
  if(!Array.isArray(page.items))throw new Error('Incomplete ACS YouTube uploads listing');
  return page.items.map(item=>item.contentDetails?.videoId).filter(validVideoId);
}

export async function runYoutubeReplaySync(env,now=Date.now(),fetcher=fetch){
  const channelId=env.ACS_YOUTUBE_LIVE_CHANNEL_ID;
  if(!env.ACS_YOUTUBE_API_KEY||!/^UC[A-Za-z0-9_-]{22}$/.test(channelId||''))return 0;
  const db=env.DB,get=youtubeLookup(env.ACS_YOUTUBE_API_KEY,'livestream replay',fetcher);
  const [{results:tracked},{results:olderImports},uploads]=await Promise.all([
    db.prepare(`SELECT y.video_id FROM youtube_live_replays y JOIN media_items m ON m.id=y.recording_id
      WHERE m.video='https://www.youtube.com/watch?v='||y.video_id AND y.checked_at<?
      ORDER BY y.checked_at,y.video_id LIMIT 50`).bind(now).all(),
    // Earlier channel syncs could add a broadcast while it was still live.
    // Verify these recent links directly, even if the uploads list dropped them.
    db.prepare(`SELECT m.id,m.video FROM youtube_channel_imports y
      JOIN curated_media_collections c ON c.id=y.collection_id JOIN json_each(c.entries) e
      JOIN media_items m ON m.id=e.value->>'value'
      WHERE y.channel_id=? AND e.value->>'kind'='recording' AND m.created>=?
      AND m.video LIKE 'https://www.youtube.com/watch?v=%'
      AND NOT EXISTS (SELECT 1 FROM youtube_live_replays r WHERE r.recording_id=m.id)
      ORDER BY m.created DESC,m.id LIMIT 50`).bind(channelId,now-recentWindow).all(),
    recentUploads(get,channelId)
  ]);
  const legacy=new Map(olderImports.map(row=>[youtubeId(row.video),row.id]).filter(([id])=>id));
  const ids=[...new Set([...uploads,...legacy.keys(),...tracked.map(row=>row.video_id)])];
  if(!ids.length)return 0;
  const videos=await youtubeVideoDetails(get,ids);
  const channelVideos=new Map([...videos].filter(([,video])=>video.snippet?.channelId===channelId));
  const eligible=new Map(ids.map(id=>[id,replayDetails(channelVideos.get(id),now)]));
  const checks=JSON.stringify(ids.map(id=>({id,playable:Number(Boolean(eligible.get(id)))})));
  const refresh=db.prepare(`UPDATE youtube_live_replays SET checked_at=?,playable=(
    SELECT value->>'playable' FROM json_each(?) WHERE value->>'id'=video_id)
    WHERE checked_at<? AND video_id IN (SELECT value->>'id' FROM json_each(?))`).bind(now,checks,now,checks);
  const recent=new Set(uploads.filter(id=>eligible.get(id)?.end>=now-recentWindow));
  for(const id of legacy.keys()){
    const video=channelVideos.get(id);
    if(Number.isFinite(Date.parse(video?.liveStreamingDetails?.actualStartTime)))recent.add(id);
  }
  if(!recent.size){await refresh.run();return 0;}
  const {results:registered}=await db.prepare(
    'SELECT video_id FROM youtube_live_replays WHERE video_id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify([...recent])).all();
  const handled=new Set(registered.map(row=>row.video_id));
  const pending=[...recent].filter(id=>!handled.has(id));
  if(!pending.length){await refresh.run();return 0;}
  const {results:existing}=await db.prepare("SELECT video FROM media_items WHERE video LIKE '%youtu%'").all();
  const known=new Set(existing.map(row=>youtubeId(row.video)));
  const candidates=[];
  for(const id of pending){
    const previous=legacy.get(id);
    const details=eligible.get(id);
    if(previous){
      candidates.push({id,recording:previous,adopted:1,playable:Number(Boolean(details))});
      continue;
    }
    if(!details||known.has(id))continue;
    const {snippet}=channelVideos.get(id);
    const {start,end,seconds}=details;
    candidates.push({id,recording:crypto.randomUUID(),adopted:0,playable:1,
      title:short(snippet.title,110)||'ACS livestream replay',description:short(snippet.description,600),
      video:youtubeVideoUrl(id,'video'),art:'https://i.ytimg.com/vi/'+id+'/hqdefault.jpg',start:atlantaDate.format(start),end,seconds});
  }
  if(!candidates.length){await refresh.run();return 0;}
  // Claim and insert in one transaction. The recording UUID identifies the
  // winning claim even when two runs see the same replay before either writes.
  const rows=JSON.stringify(candidates);
  const [, , saved]=await db.batch([
    refresh,
    db.prepare(`INSERT INTO youtube_live_replays (video_id,recording_id,checked_at,playable)
      SELECT value->>'id',value->>'recording',?,value->>'playable' FROM json_each(?) c
      WHERE c.value->>'adopted'=1 OR NOT EXISTS (SELECT 1 FROM media_items WHERE video=c.value->>'video')
      ON CONFLICT(video_id) DO NOTHING`).bind(now,rows),
    db.prepare(`INSERT INTO media_items(id,title,description,collection,video,audio,artwork,duration,reel,created,updated,recorded_on)
      SELECT value->>'recording',value->>'title',value->>'description','',value->>'video','',value->>'art',
        value->>'seconds',0,value->>'end',?,value->>'start' FROM json_each(?)
      JOIN youtube_live_replays y ON y.recording_id=value->>'recording' WHERE value->>'adopted'=0`).bind(now,rows),
    db.prepare(`WITH added AS MATERIALIZED (
      SELECT json_object('kind','recording','value',y.recording_id) AS entry
      FROM json_each(?) c JOIN youtube_live_replays y ON y.recording_id=c.value->>'recording'
      WHERE c.value->>'adopted'=0 ORDER BY c.value->>'end' DESC,y.recording_id
    )
    UPDATE curated_media_collections SET revision=?,entries=(
      SELECT json_group_array(json(entry)) FROM (
        SELECT value AS entry FROM json_each(entries) UNION ALL SELECT entry FROM added
      ))
    WHERE id=(SELECT collection_id FROM youtube_channel_imports WHERE channel_id=?)
      AND EXISTS (SELECT 1 FROM added)
      AND json_array_length(entries)+(SELECT COUNT(*) FROM added)<=?`)
      .bind(rows,crypto.randomUUID(),channelId,collectionEntryLimit)
  ]);
  return saved.meta.changes;
}
