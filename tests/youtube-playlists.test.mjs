import test from 'node:test';
import assert from 'node:assert/strict';
import {youtubeId,youtubePlaylistId} from '../public/youtube.js';
import {importedVideoUrl,playlistContents} from '../worker/youtube-playlists.js';
test('playlist links preserve list ID but ignore tracking parameters',()=>{
 const id='PLabc_123';
 for(const url of [`https://www.youtube.com/playlist?si=test&list=${id}`,`https://youtu.be/4J-Dxb586Ck?is=test&list=${id}&t=12`,`https://youtube.com/watch?v=4J-Dxb586Ck&list=${id}&index=2`,`https://youtube.com/embed/videoseries?list=${id}`])assert.equal(youtubePlaylistId(url),id);
 assert.equal(youtubeId('https://youtu.be/4J-Dxb586Ck?is=fnNgmylD23D86jkp'),'4J-Dxb586Ck');
 assert.equal(youtubePlaylistId('https://youtube.com.evil.test/playlist?list='+id),null);
 assert.equal(youtubePlaylistId('https://youtu.be/4J-Dxb586Ck?si=abc'),null);
});
test('playlist metadata, pagination, deduplication and unavailable entries',async()=>{
 const item=(id,title)=>({snippet:{title,resourceId:{videoId:id}}});
 const pages=[{items:[{snippet:{title:'Conference'}}]},{items:[item('4J-Dxb586Ck','One'),item('aaaaaaaaaaa','Private video')],nextPageToken:'page2'},{items:[item('4J-Dxb586Ck','One'),item('bbbbbbbbbbb','Two')]},{items:[{id:'bbbbbbbbbbb',snippet:{thumbnails:{shortsAspectRatio:{url:'short.jpg'}}}}]}];
 const result=await playlistContents('PLabc','fake-key',async url=>{assert.equal(url.hostname,'www.googleapis.com');return Response.json(pages.shift());});
 assert.deepEqual(result,{title:'Conference',videos:[{id:'4J-Dxb586Ck',title:'One',url:'https://www.youtube.com/watch?v=4J-Dxb586Ck'},{id:'bbbbbbbbbbb',title:'Two',url:'https://www.youtube.com/shorts/bbbbbbbbbbb'}],skipped:1});
 await assert.rejects(()=>playlistContents('PLabc',''),/API key/);
});
test('import distinguishes eligible square and portrait videos from regular videos and streams',()=>{
 const item={id:'bbbbbbbbbbb',snippet:{publishedAt:'2025-04-02'},contentDetails:{duration:'PT3M'},player:{embedWidth:'360',embedHeight:'640'}};
 const short='https://www.youtube.com/shorts/'+item.id,video='https://www.youtube.com/watch?v='+item.id;
 assert.equal(importedVideoUrl(item),short);
 assert.equal(importedVideoUrl({...item,player:{embedWidth:'360',embedHeight:'360'}}),short);
 for(const fields of [{player:{}},{player:{embedWidth:640,embedHeight:360}},{snippet:{publishedAt:'2024-09-02'}},{contentDetails:{duration:'PT3M1S'}},{liveStreamingDetails:{}}]){
   assert.equal(importedVideoUrl({...item,...fields}),video);
 }
});
