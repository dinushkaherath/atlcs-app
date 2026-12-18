import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {refreshHomeLive,publicHomeLive} from '../worker/youtube-live.js';

test('Home live discovery is quota-bounded and only returns confirmed public active broadcasts',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(await readFile('drizzle/0083_home_youtube_live.sql','utf8'));
  const prepare=(sql,args=[])=>({
    bind:(...values)=>prepare(sql,values),
    first:async()=>db.prepare(sql).get(...args),
    run:async()=>({meta:db.prepare(sql).run(...args)})
  });
  const env={DB:{prepare},ACS_YOUTUBE_API_KEY:'mock'};
  const channelId='UC'+'a'.repeat(22);
  const entries=['a','b','c','d','e','f'].map(letter=>letter.repeat(11));
  let ended=false,fail=false,searches=0,lookups=0;
  const fetcher=async url=>{
    assert.equal(url.hostname,'www.googleapis.com');
    switch(url.pathname.split('/').at(-1)){
      case 'channels':
        lookups++;
        assert.equal(url.searchParams.get('forHandle'),'@atlantachrisitanstudents');
        return Response.json({items:[{id:channelId}]});
      case 'search':
        searches++;
        assert.equal(url.searchParams.get('eventType'),'live');
        assert.equal(url.searchParams.get('channelId'),channelId);
        return Response.json({items:entries.map(videoId=>({id:{videoId}}))});
      case 'videos':
        if(fail)return new Response('',{status:503});
        return Response.json({items:entries.filter(id=>url.searchParams.get('id').split(',').includes(id)).map((id)=>({
          id,snippet:{channelId:id===entries[5]?'other':channelId,title:'Live '+id,liveBroadcastContent:id===entries[4]?'upcoming':'live'},
          status:{privacyStatus:id===entries[2]?'unlisted':'public',embeddable:id!==entries[1]},
          liveStreamingDetails:{actualStartTime:'2026-12-08T00:00:00Z',...(ended||id===entries[3]?{actualEndTime:'2026-12-08T01:00:00Z'}:{})}
        }))});
    }
    assert.fail('Unexpected endpoint');
  };
  const now=Date.now(),minute=60000;
  const streams=async at=>(await (await publicHomeLive(env.DB,at)).json()).streams;
  await refreshHomeLive(env,now,fetcher);
  assert.deepEqual(await streams(now),[
    {id:entries[0],title:'Live '+entries[0],embeddable:true},
    {id:entries[1],title:'Live '+entries[1],embeddable:false}
  ]);
  await refreshHomeLive(env,now+5*minute,fetcher);
  assert.equal(searches,1);
  fail=true;
  await assert.rejects(refreshHomeLive(env,now+10*minute,fetcher));
  assert.deepEqual(await streams(now+18*minute),[]);
  fail=false;ended=true;
  await refreshHomeLive(env,now+20*minute,fetcher);
  assert.equal(searches,2);
  assert.equal(lookups,1);
  assert.deepEqual(await streams(now+20*minute),[]);
  await refreshHomeLive(env,now+25*minute,fetcher);
  assert.equal(searches,2);
});

test('Fast owner-authorized discovery shares one request per ten seconds and excludes nonpublic and ended broadcasts',async t=>{
  const {refreshFastHomeLive}=await import('../worker/youtube-live.js');
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(await readFile('drizzle/0083_home_youtube_live.sql','utf8'));
  const prepare=(sql,args=[])=>({
    bind:(...values)=>prepare(sql,values),first:async()=>db.prepare(sql).get(...args),
    run:async()=>({meta:db.prepare(sql).run(...args)})
  });
  const channelId='UC'+'b'.repeat(22);
  const env={DB:{prepare},ACS_YOUTUBE_LIVE_CLIENT_ID:'client',ACS_YOUTUBE_LIVE_CLIENT_SECRET:'secret',
    ACS_YOUTUBE_LIVE_REFRESH_TOKEN:'refresh',ACS_YOUTUBE_LIVE_CHANNEL_ID:channelId};
  let requests=0,tokens=0,ended=false;
  const fetcher=async(url,options)=>{
    if(url.hostname==='oauth2.googleapis.com'){
      tokens++;assert.equal(options.body.get('grant_type'),'refresh_token');
      return Response.json({access_token:'token',expires_in:3600});
    }
    requests++;assert.equal(options.headers.Authorization,'Bearer token');
    assert.equal(url.searchParams.get('broadcastStatus'),'active');
    return Response.json({items:['a','b','c','d'].map((letter,i)=>({
      id:letter.repeat(11),snippet:{channelId:i===3?'other':channelId,title:'Live',actualStartTime:'2026-12-10T00:00:00Z',
        ...(ended?{actualEndTime:'2026-12-10T01:00:00Z'}:{})},
      status:{privacyStatus:i===1?'unlisted':'public',lifeCycleStatus:i===2?'testing':'live'},
      contentDetails:{enableEmbed:true}
    }))});
  };
  const now=Date.now();
  await Promise.all([refreshFastHomeLive(env,now,fetcher),refreshFastHomeLive(env,now,fetcher)]);
  await refreshFastHomeLive(env,now+9999,fetcher);
  assert.equal(requests,1);
  assert.deepEqual(await (await publicHomeLive(env.DB,now,true)).json(),{
    streams:[{id:'aaaaaaaaaaa',title:'Live',embeddable:true}],refreshMs:5000});
  assert.deepEqual((await (await publicHomeLive(env.DB,now+30000,true)).json()).streams,[]);
  ended=true;
  await refreshFastHomeLive(env,now+10000,fetcher);
  assert.equal(requests,2);assert.equal(tokens,1);
  assert.deepEqual((await (await publicHomeLive(env.DB,now+10000,true)).json()).streams,[]);
});
