import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdir,readFile} from 'node:fs/promises';
import {youtubeChannelLookup} from '../public/youtube.js';
import {createCatalog} from '../public/features/catalog.js';
import {runYoutubeChannelSync} from '../worker/youtube-channels.js';
import {adminRoute,mediaCatalog} from '../worker/media.js';

const channelId='UC'+('a'.repeat(22));
const channelUrl='https://www.youtube.com/@acs/videos';
const ids={first:'aaaaaaaaaaa',second:'bbbbbbbbbbb',standalone:'ccccccccccc',private:'ddddddddddd',other:'eeeeeeeeeee'};

test('channel import accepts channel links, IDs and handles',()=>{
  assert.deepEqual(youtubeChannelLookup(channelUrl),{forHandle:'@acs'});
  assert.deepEqual(youtubeChannelLookup(' @한글 '),{forHandle:'@한글'});
  assert.deepEqual(youtubeChannelLookup('https://m.youtube.com/channel/'+channelId+'/shorts'),{id:channelId});
  assert.deepEqual(youtubeChannelLookup(channelId),{id:channelId});
  assert.deepEqual(youtubeChannelLookup('https://youtube.com/user/legacy'),{forUsername:'legacy'});
  for(const url of ['https://youtube.com.evil.test/@acs','https://youtu.be/aaaaaaaaaaa','https://youtube.com/@acs%2Fvideos','https://youtube.com/playlist?list=PL123','http://youtube.com/@acs']){
    assert.equal(youtubeChannelLookup(url),null);
  }
});

test('channel import publishes complete ordered series and direct recordings atomically',async t=>{
  const sqlite=new DatabaseSync(':memory:');
  t.after(()=>sqlite.close());
  for(const file of (await readdir('drizzle')).filter(name=>name.endsWith('.sql')).sort())sqlite.exec(await readFile('drizzle/'+file,'utf8'));
  const prepare=(sql,args=[])=>({
    bind:(...values)=>prepare(sql,values),
    all:async()=>({results:sqlite.prepare(sql).all(...args)}),
    first:async()=>sqlite.prepare(sql).get(...args)??null,
    run:()=>({meta:sqlite.prepare(sql).run(...args)})
  });
  const DB={prepare,batch:async statements=>{
    sqlite.exec('BEGIN');
    try {
      const results=statements.map(statement=>statement.run());
      sqlite.exec('COMMIT');
      return results;
    } catch(error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  }};
  const playlist=(id,privacyStatus='public')=>({id,snippet:{title:'Conference'},status:{privacyStatus}});
  const item=id=>({contentDetails:{videoId:id}});
  const collectionsQuery=sqlite.prepare('SELECT COUNT(*) AS count FROM curated_media_collections');
  const mediaQuery=sqlite.prepare('SELECT COUNT(*) AS count FROM media_items');
  const add=sqlite.prepare(`INSERT INTO media_items(id,title,description,collection,video,audio,artwork,duration,reel,created,updated)
    VALUES(?,'Existing','','Conference','https://example.test/video.mp4','','',0,0,?,1)`);
  add.run('existing',1);
  let failPlaylist=true,extra=false;
  const mock=t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url.origin,'https://www.googleapis.com');
    const query=url.searchParams,token=query.get('pageToken');
    switch(url.pathname.split('/').at(-1)){
    case 'channels':
      assert.ok(query.get('forHandle')==='@acs'||query.get('id')===channelId);
      return Response.json({items:[{id:channelId,snippet:{title:'ACS Channel'},contentDetails:{relatedPlaylists:{uploads:'uploads'}}}]});
    case 'playlists':
      assert.equal(query.get('channelId'),channelId);
      return Response.json(token?{items:[playlist('empty'),playlist('unlisted','unlisted'),...(extra?[{...playlist('new'),snippet:{title:'New playlist'}}]:[])]}:
        {items:[playlist('playlist1'),playlist('playlist2')],nextPageToken:'next'});
    case 'playlistItems':
      switch(query.get('playlistId')){
      case 'uploads':return Response.json(token?{items:[item(ids.standalone),item(ids.private)]}:
        {items:[item(ids.first),item(ids.second),...(extra?[item('fffffffffff'),item('iiiiiiiiiii')]:[])],nextPageToken:'next'});
      case 'playlist1':return Response.json({items:[item(ids.second),item(ids.first),item(ids.first),...(extra?[item('ggggggggggg')]:[])]});
      case 'playlist2':return failPlaylist?new Response(null,{status:500}):Response.json({items:[item(ids.first),item(ids.other)]});
      case 'new':return Response.json({items:[item('hhhhhhhhhhh')]});
      case 'empty':return Response.json({items:[item(ids.private)]});
      default:throw new Error('Unexpected playlist');
      }
    case 'videos':
      return Response.json({items:query.get('id').split(',').map(id=>({id,snippet:{channelId,title:Object.keys(ids).find(key=>ids[key]===id),
        thumbnails:id===ids.standalone?{shortsAspectRatio:{url:'short.jpg'}}:{}},
        status:{privacyStatus:id===ids.private?'private':'public',embeddable:true},
        ...(id==='iiiiiiiiiii'?{liveStreamingDetails:{actualStartTime:'2026-12-11T04:00:00Z'}}:{})}))});
    default:throw new Error('Unexpected API resource');
    }
  });
  const env={DB,ACS_YOUTUBE_API_KEY:'fixture',ACS_YOUTUBE_LIVE_CHANNEL_ID:channelId};
  const manager={email:'manager@example.test',roles:['media_manager']};
  const call=(url=channelUrl,identity=manager,bindings=env)=>adminRoute(new Request('https://example.test/api/admin/youtube-channel',
    {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url})}),bindings,{},identity,'youtube-channel');
  await assert.rejects(call(channelUrl,{email:'member@example.test',roles:[]}),{status:403});
  await assert.rejects(call(channelUrl,manager,{DB}),{status:503});
  assert.equal(mock.mock.callCount(),0);
  await assert.rejects(call(),{status:502});
  assert.equal(collectionsQuery.get().count,0);
  assert.equal(mediaQuery.get().count,1);

  failPlaylist=false;
  sqlite.exec(`CREATE TRIGGER reject_fixture_video BEFORE INSERT ON media_items
    WHEN NEW.title='standalone' BEGIN SELECT RAISE(ABORT,'fixture write failed'); END;`);
  await assert.rejects(call(),/fixture write failed/);
  assert.equal(collectionsQuery.get().count,0);
  assert.equal(mediaQuery.get().count,1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM media_collection_sort').get().count,0);
  sqlite.exec('DROP TRIGGER reject_fixture_video');

  const responses=await Promise.all([call(),call(channelId)]);
  assert.deepEqual(responses.map(response=>response.status).sort(),[200,201]);
  const {id,title,series,standalone,recordings,skipped}=await responses.find(response=>response.status===201).json();
  assert.deepEqual({title,series,standalone,recordings,skipped},{title:'ACS Channel',series:2,standalone:1,recordings:5,skipped:1});
  assert.deepEqual(await (await call(channelId)).json(),{id,title,alreadyImported:true});
  assert.equal(collectionsQuery.get().count,1);
  assert.equal(mediaQuery.get().count,6);

  const catalog=async()=>(await mediaCatalog(DB)).json();
  const store=createCatalog({request:catalog,includeGlimmers:false,hash:()=>''});
  await store.load();
  const [collection]=store.curatedCollections;
  assert.equal(collection.link,'#collections/'+id);
  assert.deepEqual(collection.entries.map(({kind,title})=>[kind,title]),[
    ['series','Conference (2)'],['series','Conference (3)'],['recording','standalone']
  ]);
  assert.deepEqual(collection.entries[0].item.items.map(item=>item.title),['second','first']);
  assert.deepEqual(collection.entries[1].item.items.map(item=>item.title),['first','other']);
  assert.equal(collection.entries[2].item.collection,'');
  assert.equal(collection.entries[2].item.video,'https://www.youtube.com/shorts/'+ids.standalone);
  assert.ok(!store.collections.some(item=>item.title===''));

  sqlite.exec('BEGIN');
  for(let index=0;index<1001;index++)add.run('new-'+index,Date.now()+1000);
  sqlite.exec('COMMIT');
  await store.load();
  assert.equal(store.curatedCollections[0].entries.length,3);
  const direct=collection.entries[2].item;
  const edit=await adminRoute(new Request('https://example.test/api/admin/media/'+direct.id,{
    method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'Updated',collection:null,video:direct.video})
  }),env,{waitUntil(){}},manager,'media',direct.id);
  assert.equal(edit.status,200);
  await store.load();
  assert.equal(store.curatedCollections[0].entries[2].title,'Updated');
  assert.equal(store.curatedCollections[0].entries[2].item.collection,'');
  assert.equal(store.curatedCollections[0].entries[2].item.video,direct.video);
  // Earlier imports saved this Short as a watch URL.
  sqlite.prepare('UPDATE media_items SET video=? WHERE id=?').run('https://www.youtube.com/watch?v='+ids.standalone,direct.id);
  const refresh=identity=>adminRoute(new Request('https://example.test/api/admin/youtube-formats',{method:'POST'}),env,{},identity,'youtube-formats');
  await assert.rejects(refresh({email:'reader@example.test',roles:[]}),{status:403});
  assert.deepEqual(await (await refresh(manager)).json(),{changed:[{id:direct.id,video:direct.video}],next:null});
  assert.deepEqual(await (await refresh(manager)).json(),{changed:[],next:null});
  const imported=(await (await mediaCatalog(DB,true)).json()).curatedCollections[0];
  const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=';
  const photographed=await (await adminRoute(new Request('https://example.test/api/admin/collections/'+id,{
    method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({...imported,image})
  }),env,{},manager,'collections',id)).json();
  assert.ok(photographed.art.startsWith('/api/admin/media-collections/'));
  // Simulate an import predating channel tracking; discover it from existing videos.
  sqlite.exec('DELETE FROM youtube_channel_imports');
  extra=true;
  const now=Date.now()+7*3600000;
  await runYoutubeChannelSync(env,now);
  assert.equal(sqlite.prepare('SELECT channel_id FROM youtube_channel_imports').get().channel_id,channelId);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM media_items WHERE video LIKE '%ffffffffff%'").get().n,1);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM media_items WHERE video LIKE '%iiiiiiiiiii%'").get().n,0);
  assert.equal(sqlite.prepare("SELECT collection FROM media_items WHERE video LIKE '%gggggggggg%'").get().collection,'Conference (2)');
  assert.equal(sqlite.prepare('SELECT title FROM media_items WHERE id=?').get(direct.id).title,'Updated');
  assert.equal(sqlite.prepare("SELECT collection FROM media_items WHERE video LIKE '%hhhhhhhhhh%'").get().collection,'New playlist');
  const count=mediaQuery.get().count;
  failPlaylist=true;
  await assert.rejects(runYoutubeChannelSync(env,now+7*3600000),{status:502});
  assert.equal(mediaQuery.get().count,count);
  assert.equal(sqlite.prepare('SELECT checked_at FROM youtube_channel_imports').get().checked_at,now);
  failPlaylist=false;
  await runYoutubeChannelSync(env,now+8*3600000);
  assert.equal(mediaQuery.get().count,count);

});
