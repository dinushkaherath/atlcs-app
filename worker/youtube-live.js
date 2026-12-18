import {youtubeLookup} from './youtube-playlists.js';
import {json,short} from './http.js';
import {sendPush} from './notifications.js';
import {inboxChoice} from './notification-delivery.js';

const handle='@atlantachrisitanstudents';
const searchInterval=20*60000;
const freshness=12*60000;
const validId=id=>/^[A-Za-z0-9_-]{11}$/.test(id||'');

// Read-only channel-owner OAuth avoids the small public search quota.
// A database claim shares the 10-second refresh budget across all Home visitors and cron.
const fastInterval=10000;
const fastFreshness=30000;
let accessTokenCache;
export function fastHomeLiveEnabled(env){
  return Boolean(env.ACS_YOUTUBE_LIVE_CLIENT_ID&&env.ACS_YOUTUBE_LIVE_CLIENT_SECRET&&
    env.ACS_YOUTUBE_LIVE_REFRESH_TOKEN&&/^UC[A-Za-z0-9_-]{22}$/.test(env.ACS_YOUTUBE_LIVE_CHANNEL_ID||''));
}
async function ownerToken(env,now,fetcher){
  if(accessTokenCache?.refreshToken===env.ACS_YOUTUBE_LIVE_REFRESH_TOKEN&&accessTokenCache.expires>now)
    return accessTokenCache.token;
  const response=await fetcher(new URL('https://oauth2.googleapis.com/token'),{
    method:'POST',body:new URLSearchParams({grant_type:'refresh_token',client_id:env.ACS_YOUTUBE_LIVE_CLIENT_ID,
      client_secret:env.ACS_YOUTUBE_LIVE_CLIENT_SECRET,refresh_token:env.ACS_YOUTUBE_LIVE_REFRESH_TOKEN}),
    signal:AbortSignal.timeout(8000)
  });
  if(!response.ok)throw new Error('YouTube live authorization failed');
  const data=await response.json();
  if(!data.access_token||!Number.isFinite(data.expires_in))throw new Error('Incomplete YouTube live authorization');
  accessTokenCache={refreshToken:env.ACS_YOUTUBE_LIVE_REFRESH_TOKEN,token:data.access_token,expires:now+Math.max(0,data.expires_in-60)*1000};
  return data.access_token;
}
export async function refreshFastHomeLive(env,now=Date.now(),fetcher=fetch){
  if(!fastHomeLiveEnabled(env))return;
  const claim=await env.DB.prepare('UPDATE home_youtube_live SET searched_at=? WHERE id=1 AND searched_at<=?')
    .bind(now,now-fastInterval).run();
  if(!claim.meta.changes)return;
  const token=await ownerToken(env,now,fetcher);
  const url=new URL('https://www.googleapis.com/youtube/v3/liveBroadcasts');
  url.search=new URLSearchParams({part:'snippet,status,contentDetails',broadcastStatus:'active',maxResults:'50'});
  const response=await fetcher(url,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(8000)});
  if(!response.ok){
    if(response.status===401)accessTokenCache=undefined;
    throw new Error('YouTube live broadcast lookup failed');
  }
  const result=await response.json();
  if(!Array.isArray(result.items))throw new Error('Incomplete YouTube live broadcast lookup');
  const streams=result.items.filter(item=>validId(item.id)&&item.snippet?.channelId===env.ACS_YOUTUBE_LIVE_CHANNEL_ID&&
    item.status?.privacyStatus==='public'&&item.status.lifeCycleStatus==='live'&&item.snippet.actualStartTime&&!item.snippet.actualEndTime)
    .map(item=>({id:item.id,title:short(item.snippet.title,200)||'ACS live stream',embeddable:item.contentDetails?.enableEmbed===true}));
  await env.DB.prepare('UPDATE home_youtube_live SET streams=?,checked_at=? WHERE id=1 AND checked_at<=?')
    .bind(JSON.stringify(streams),now,now).run();
}
export async function homeLiveForRequest(env,ctx){
  const fast=fastHomeLiveEnabled(env);
  if(fast){
    try{await refreshFastHomeLive(env);}catch(error){console.warn('Home YouTube live:',error.message);}
  }
  if((fast||env.ACS_YOUTUBE_API_KEY)&&ctx?.waitUntil)ctx.waitUntil(notifyHomeLive(env).catch(error=>console.warn('Home YouTube live notification:',error.message)));
  return publicHomeLive(env.DB,Date.now(),fast);
}

export async function liveDetails(get,channelId,ids){
  if(!ids.length)return [];
  const {items}=await get('videos',{part:'snippet,status,liveStreamingDetails',id:ids.join(',')});
  if(!Array.isArray(items))throw new Error('Incomplete YouTube live details');
  return items.filter(item=>validId(item.id)&&item.snippet?.channelId===channelId&&
    item.snippet.liveBroadcastContent==='live'&&item.status?.privacyStatus==='public'&&
    item.liveStreamingDetails?.actualStartTime&&!item.liveStreamingDetails.actualEndTime)
    .map(item=>({id:item.id,title:short(item.snippet.title,200)||'ACS live stream',embeddable:item.status.embeddable===true}));
}

export async function refreshHomeLive(env,now=Date.now(),fetcher=fetch){
  if(fastHomeLiveEnabled(env))return refreshFastHomeLive(env,now,fetcher);
  if(!env.ACS_YOUTUBE_API_KEY)return;
  const db=env.DB;
  const state=await db.prepare('SELECT * FROM home_youtube_live WHERE id=1').first();
  const get=youtubeLookup(env.ACS_YOUTUBE_API_KEY,'live',fetcher);
  let channelId=state.channel_id;
  let ids=JSON.parse(state.streams).map(item=>item.id).filter(validId);
  if(!state.searched_at||now-state.searched_at>=searchInterval){
    // Claim before making an external request, including failed attempts.
    const claim=await db.prepare('UPDATE home_youtube_live SET searched_at=? WHERE id=1 AND searched_at=?').bind(now,state.searched_at).run();
    if(!claim.meta.changes)return;
    if(!channelId){
      const result=await get('channels',{part:'id',forHandle:handle});
      channelId=result.items?.[0]?.id;
      if(!/^UC[A-Za-z0-9_-]{22}$/.test(channelId||''))throw new Error('ACS YouTube channel not found');
      await db.prepare('UPDATE home_youtube_live SET channel_id=? WHERE id=1').bind(channelId).run();
    }
    const result=await get('search',{part:'snippet',channelId,type:'video',eventType:'live',maxResults:50});
    if(!Array.isArray(result.items))throw new Error('Incomplete YouTube live search');
    ids=[...new Set(result.items.map(item=>item.id?.videoId).filter(validId))];
  }else if(!ids.length)return;
  const streams=await liveDetails(get,channelId,ids);
  await db.prepare('UPDATE home_youtube_live SET streams=?,checked_at=? WHERE id=1 AND checked_at<=?')
    .bind(JSON.stringify(streams),now,now).run();
}

export async function publicHomeLive(db,now=Date.now(),fast=false){
  const state=await db.prepare('SELECT streams,checked_at FROM home_youtube_live WHERE id=1').first();
  return json({streams:state&&now-state.checked_at<(fast?fastFreshness:freshness)?JSON.parse(state.streams):[],...(fast?{refreshMs:5000}:{})});
}

// A broadcast claim and its opted-in account inbox rows commit together. Even
// simultaneous Home refreshes and cron runs cannot send the same alert twice.
export async function notifyHomeLive(env,now=Date.now(),send=sendPush){
  const db=env.DB;
  const maxAge=fastHomeLiveEnabled(env)?fastFreshness:freshness;
  const state=await db.prepare('SELECT streams,checked_at FROM home_youtube_live WHERE id=1').first();
  if(!state||state.checked_at<=now-maxAge)return 0;
  let count=0;
  for(const stream of JSON.parse(state.streams)){
    if(!validId(stream.id))continue;
    const title='ACS is live on YouTube';
    const body='Watch the ACS livestream.';
    const broadcastKey=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('acs-live:'+stream.id))),byte=>byte.toString(16).padStart(2,'0')).join('');
    const path='#home',tag='acs-youtube-live-'+stream.id;
    const inboxPrefix='youtube-live:'+broadcastKey+':';
    const nonce=crypto.randomUUID();
    const [claim]=await db.batch([
      db.prepare(`INSERT OR IGNORE INTO youtube_live_notices(broadcast_key,created,nonce)
        SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM home_youtube_live h,json_each(h.streams) AS s
          WHERE h.id=1 AND h.checked_at>? AND json_extract(s.value,'$.id')=?) RETURNING broadcast_key`)
        .bind(broadcastKey,now,nonce,now-maxAge,stream.id),
      db.prepare(`INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created,read_at)
        SELECT ?||user_id,user_id,?,?,?,?,NULL FROM accounts WHERE ${inboxChoice('youtube_live','accounts.user_id')}
        AND EXISTS(SELECT 1 FROM youtube_live_notices WHERE broadcast_key=? AND nonce=?)`)
        .bind(inboxPrefix,title,body,path,now,broadcastKey,nonce)
    ]);
    if(!claim.results.length)continue;
    count++;
    await send(env,'youtube_live',{sender:'',skipInbox:true,inboxPrefix},{title,body:short(stream.title,200)||body,path,tag})
      .catch(error=>console.warn('YouTube live push failed',error.name));
  }
  return count;
}
export async function runHomeLive(env,now=Date.now()){
  if(!fastHomeLiveEnabled(env)&&!env.ACS_YOUTUBE_API_KEY)return;
  await refreshHomeLive(env,now);
  await notifyHomeLive(env,now);
}
