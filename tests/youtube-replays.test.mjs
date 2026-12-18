import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdir,readFile} from 'node:fs/promises';
import {mediaCatalog} from '../worker/media.js';
import {runYoutubeReplaySync} from '../worker/youtube-replays.js';

test('only recent playable ACS livestream archives import, and their visibility follows YouTube',async t=>{
  const sqlite=new DatabaseSync(':memory:');
  t.after(()=>sqlite.close());
  for(const file of (await readdir('drizzle')).filter(name=>name.endsWith('.sql')).sort()){
    sqlite.exec(await readFile('drizzle/'+file,'utf8'));
  }
  const prepare=(sql,args=[])=>({
    bind:(...values)=>prepare(sql,values),
    all:async()=>({results:sqlite.prepare(sql).all(...args)}),
    run:()=>({meta:sqlite.prepare(sql).run(...args)})
  });
  const db={prepare,batch:async statements=>{
    sqlite.exec('BEGIN');
    try{
      const results=statements.map(statement=>statement.run());
      sqlite.exec('COMMIT');
      return results;
    }catch(error){
      sqlite.exec('ROLLBACK');
      throw error;
    }
  }};
  const now=Date.parse('2026-12-11T08:00:00Z');
  const channelId='UC'+'a'.repeat(22);
  const env={DB:db,ACS_YOUTUBE_API_KEY:'test',ACS_YOUTUBE_LIVE_CHANNEL_ID:channelId};
  const ids=Object.fromEntries(['replay','duplicate','unlisted','private','active','old','upload','disabled','other','processing']
    .map((name,index)=>[name,String(index).repeat(11)]));
  ids.legacy='abcdefghijk';
  ids.restrictedLegacy='abcdefghijm';
  const replay={
    snippet:{channelId,title:'ACS meeting',description:'Meeting replay',liveBroadcastContent:'none'},
    status:{privacyStatus:'public',embeddable:true,uploadStatus:'processed'},
    contentDetails:{duration:'PT1H2M3S'},
    liveStreamingDetails:{actualStartTime:'2026-12-11T03:30:00Z',actualEndTime:'2026-12-11T04:32:03Z'}
  };
  const videos=new Map(Object.entries(ids).map(([key,id])=>[id,{id,...structuredClone(replay)}]));
  videos.get(ids.unlisted).status.privacyStatus='unlisted';
  videos.get(ids.private).status.privacyStatus='private';
  videos.get(ids.active).snippet.liveBroadcastContent='live';
  delete videos.get(ids.active).liveStreamingDetails.actualEndTime;
  videos.get(ids.old).liveStreamingDetails={actualStartTime:'2026-12-01T03:00:00Z',actualEndTime:'2026-12-01T04:00:00Z'};
  delete videos.get(ids.upload).liveStreamingDetails;
  videos.get(ids.disabled).status.embeddable=false;
  videos.get(ids.other).snippet.channelId='UC'+'b'.repeat(22);
  videos.get(ids.processing).status.uploadStatus='uploaded';
  const uploads=new Set(videos.keys());
  uploads.delete(ids.restrictedLegacy);
  videos.get(ids.restrictedLegacy).status.privacyStatus='unlisted';
  let fail=false;
  const fetcher=async url=>{
    assert.equal(url.hostname,'www.googleapis.com');
    switch(url.pathname.split('/').at(-1)){
      case 'channels':
        assert.equal(url.searchParams.get('id'),channelId);
        return Response.json({items:[{id:channelId,contentDetails:{relatedPlaylists:{uploads:'uploads'}}}]});
      case 'playlistItems':
        assert.equal(url.searchParams.get('playlistId'),'uploads');
        return Response.json({items:[...uploads].map(videoId=>({contentDetails:{videoId}}))});
      case 'videos':
        if(fail)return new Response('',{status:503});
        return Response.json({items:url.searchParams.get('id').split(',').map(id=>videos.get(id)).filter(Boolean)});
    }
    assert.fail('Unexpected YouTube endpoint');
  };
  sqlite.prepare(`INSERT INTO media_items(id,title,description,collection,video,audio,artwork,duration,reel,created,updated)
    VALUES('manual','Manager title','','','https://youtu.be/'||?,'','',0,0,0,0)`).run(ids.duplicate);
  const addLegacy=sqlite.prepare(`INSERT INTO media_items(id,title,description,collection,video,audio,artwork,duration,reel,created,updated)
    VALUES(?,'Saved channel replay','','','https://www.youtube.com/watch?v='||?,'','',0,0,?,1)`);
  addLegacy.run('legacy',ids.legacy,now-86400000);
  addLegacy.run('restricted',ids.restrictedLegacy,now-86400000);
  sqlite.prepare('INSERT INTO curated_media_collections(id,title,description,entries,revision) VALUES (?,?,?,?,?)')
    .run('acs','ACS','','[{"kind":"recording","value":"legacy"},{"kind":"recording","value":"restricted"}]','original');
  sqlite.prepare('INSERT INTO youtube_channel_imports(collection_id,channel_id,playlists) VALUES (?,?,?)').run('acs',channelId,'{}');
  const sync=at=>runYoutubeReplaySync(env,at,fetcher);
  const catalog=async (admin=false,all=false)=>(await (await mediaCatalog(db,admin,all)).json()).items;
  sqlite.exec(`CREATE TRIGGER reject_replay BEFORE INSERT ON media_items BEGIN SELECT RAISE(ABORT,'fixture error'); END;`);
  await assert.rejects(sync(now),/fixture error/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM youtube_live_replays').get().count,0);
  sqlite.exec('DROP TRIGGER reject_replay');
  assert.equal((await Promise.all([sync(now),sync(now)])).reduce((a,b)=>a+b),1);
  const [item,legacy,manual]=await catalog();
  assert.equal(item.title,'ACS meeting');
  assert.equal(item.duration,3723);
  assert.equal(item.recordedOn,'2026-12-10');
  assert.equal(item.created,Date.parse(replay.liveStreamingDetails.actualEndTime));
  assert.equal(item.video,'https://www.youtube.com/watch?v='+ids.replay);
  assert.equal(manual.title,'Manager title');
  assert.equal(legacy.title,'Saved channel replay');
  assert.deepEqual(JSON.parse(sqlite.prepare("SELECT entries FROM curated_media_collections WHERE id='acs'").get().entries),
    [{kind:'recording',value:'legacy'},{kind:'recording',value:'restricted'},{kind:'recording',value:item.id}]);

  // An archive that has fallen off the recent uploads page is still checked.
  uploads.delete(ids.replay);
  videos.get(ids.replay).status.privacyStatus='unlisted';
  videos.delete(ids.legacy);
  fail=true;
  await assert.rejects(sync(now+300000),/lookup failed/);
  assert.equal((await catalog()).length,3);
  fail=false;
  await sync(now+300000);
  assert.deepEqual((await catalog(false,true)).map(row=>row.id),['manual']);
  assert.equal((await catalog(true)).length,4);
  videos.get(ids.replay).status.privacyStatus='public';
  await sync(now+600000);
  assert.equal((await catalog())[0].id,item.id);
  sqlite.prepare('DELETE FROM media_items WHERE id=?').run(item.id);
  uploads.add(ids.replay);
  videos.get(ids.processing).status.uploadStatus='processed';
  assert.equal(await sync(now+900000),1);
  assert.deepEqual((await catalog()).map(row=>row.video),['https://www.youtube.com/watch?v='+ids.processing,manual.video]);
});
