import {RequestError} from './common.js';
import {json} from './http.js';
import {youtubeId,youtubePlaylistId,youtubeVideoUrl} from '../public/youtube.js';

// Only call fixed Google endpoints; never fetch a user-supplied URL.
export function youtubeLookup(key,source,fetcher=fetch){
  if(!key)throw new RequestError('YouTube '+source+' imports require a configured YouTube Data API key.',503);
  return async (resource,params)=>{
    const url=new URL('https://www.googleapis.com/youtube/v3/'+resource);
    url.search=new URLSearchParams({...params,key});
    let response;
    try{response=await fetcher(url,{signal:AbortSignal.timeout(12000)});}catch{throw new RequestError('YouTube could not be reached. Try again.',502);}
    if(!response.ok)throw new RequestError(response.status===404?'YouTube '+source+' content not found.':'YouTube '+source+' lookup failed. Check API configuration, quota and visibility.',response.status===404?404:502);
    return response.json();
  };
}
// maxWidth asks YouTube for proportional embed dimensions when it knows them.
export async function youtubeVideoDetails(get,ids){
  const videos=new Map();
  for(let offset=0;offset<ids.length;offset+=50){
    const page=await get('videos',{part:'snippet,status,contentDetails,player,liveStreamingDetails',maxWidth:640,id:ids.slice(offset,offset+50).join(',')});
    if(!Array.isArray(page.items))throw new RequestError('YouTube returned incomplete video details. Try again.',502);
    for(const item of page.items)videos.set(item.id,item);
  }
  return videos;
}
export function importedVideoUrl(item){
  const {snippet={},contentDetails={},player={}}=item;
  let isShort=Boolean(snippet.thumbnails?.shortsAspectRatio?.url);
  if(!isShort&&!item.liveStreamingDetails&&Number(player.embedWidth)>0&&Number(player.embedHeight)>=Number(player.embedWidth)&&
    (!snippet.liveBroadcastContent||snippet.liveBroadcastContent==='none')){
    const duration=/^PT(?:(\d+)M)?(?:(\d+)S)?$/.exec(contentDetails.duration);
    const seconds=duration?Number(duration[1]||0)*60+Number(duration[2]||0):0;
    const published=Date.parse(snippet.publishedAt);
    // Music uploads can belong to artist channels, whose three-minute rollout came later.
    const threeMinuteStart=snippet.categoryId==='10'?Date.UTC(2025,11,8):Date.UTC(2024,9,15);
    const limit=published>=threeMinuteStart?180:60;
    isShort=seconds>0&&seconds<=limit&&published>=Date.UTC(2020,8,14);
  }
  return youtubeVideoUrl(item.id,isShort?'short':'video');
}

export async function refreshYoutubeFormats(request,env){
  const cursor=new URL(request.url).searchParams.get('after')||'';
  const {results}=await env.DB.prepare("SELECT id,video FROM media_items WHERE id>? AND video LIKE 'https://www.youtube.com/watch?v=%' ORDER BY id LIMIT 50").bind(cursor).all();
  const ids=[...new Set(results.map(row=>youtubeId(row.video)).filter(Boolean))];
  let changed=[];
  if(ids.length){
    const videos=await youtubeVideoDetails(youtubeLookup(env.ACS_YOUTUBE_API_KEY,'format'),ids);
    const updates=[];
    for(const row of results){
      const video=videos.get(youtubeId(row.video));
      if(!video)continue;
      const url=importedVideoUrl(video);
      if(url.includes('/shorts/'))updates.push({...row,url});
    }
    if(updates.length){
      const writes=updates.map(row=>env.DB.prepare('UPDATE media_items SET video=?,updated=? WHERE id=? AND video=?')
        .bind(row.url,Date.now(),row.id,row.video));
      const results=await env.DB.batch(writes);
      changed=updates.filter((_,index)=>results[index].meta.changes).map(({id,url})=>({id,video:url}));
    }
  }
  return json({changed,next:results.length===50?results.at(-1).id:null});
}
export async function playlistContents(id,key,fetcher=fetch){
  if(!/^[A-Za-z0-9_-]{2,150}$/.test(id||''))throw new RequestError('Enter a valid YouTube playlist.',400);
  const get=youtubeLookup(key,'playlist',fetcher);
  const meta=await get('playlists',{part:'snippet',id});
  const title=meta.items?.[0]?.snippet?.title;
  if(!title)throw new RequestError('Playlist not found or not accessible.',404);
  const videos=[],seen=new Set();let pageToken='',skipped=0;
  for(let page=0;page<20;page++){
    const data=await get('playlistItems',{part:'snippet,status',playlistId:id,maxResults:'50',...(pageToken?{pageToken}:{})});
    for(const item of data.items||[]){
      const s=item.snippet||{},video=s.resourceId?.videoId;
      if(!/^[A-Za-z0-9_-]{11}$/.test(video||'')||item.status?.privacyStatus==='private'||/^(private|deleted) video$/i.test(s.title||'')){skipped++;continue;}
      if(seen.has(video))continue;seen.add(video);
      videos.push({id:video,title:String(s.title||'YouTube video '+video).slice(0,110)});
    }
    pageToken=data.nextPageToken;
    if(!pageToken){
      const details=await youtubeVideoDetails(get,videos.map(video=>video.id));
      for(const video of videos){
        const item=details.get(video.id);
        video.url=item?importedVideoUrl(item):youtubeVideoUrl(video.id,'video');
      }
      return {title:String(title).trim().slice(0,60),videos,skipped};
    }
  }
  throw new RequestError('This playlist exceeds the 1,000-entry import limit. Split it into smaller playlists.',400);
}
export async function playlistRoute(request,env){
  const id=youtubePlaylistId(new URL(request.url).searchParams.get('url'));
  if(!id)throw new RequestError('Enter a valid YouTube playlist link.');
  const result=await playlistContents(id,env.ACS_YOUTUBE_API_KEY);
  const {results}=await env.DB.prepare('SELECT video FROM media_items WHERE collection=?').bind(result.title).all();
  return json({...result,existing:results.map(row=>youtubeId(row.video)).filter(Boolean)});
}
