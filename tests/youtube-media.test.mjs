import test from 'node:test';
import assert from 'node:assert/strict';
import {youtubeId,YouTubeMedia} from '../public/youtube.js';
import {downloadSource} from '../public/offline-media.js';
import {createMediaViews} from '../public/features/media.js';
const id='4J-Dxb586Ck';
test('recognizes actual shared YouTube URL and common variants',()=>{
 for(const url of [`https://youtu.be/${id}?is=fnNgmylD23D86jkp`,`https://www.youtube.com/watch?v=${id}`,`https://m.youtube.com/shorts/${id}`,`https://www.youtube-nocookie.com/embed/${id}`,`https://youtube.com/live/${id}`])assert.equal(youtubeId(url),id);
 for(const url of [`https://youtube.com.evil.test/watch?v=${id}`,`https://youtu.be.evil.test/${id}`,`https://user@youtu.be/${id}`,`http://youtu.be/${id}`,`https://youtu.be/short`,`https://example.com/video.mp4`])assert.equal(youtubeId(url),null);
});
test('YouTube-linked recordings download their separately hosted source',()=>{
 const item={video:`https://youtu.be/${id}`};
 assert.throws(()=>downloadSource(item,'video','https://acs.example/'),/hosted video or audio file/);
 const companionVideo='https://media.example/recording.mp4';
 assert.equal(downloadSource({...item,companionVideo},'video','https://acs.example/').href,companionVideo);
 assert.equal(downloadSource({...item,audio:'https://media.example/recording.mp3'},'audio','https://acs.example/').href,'https://media.example/recording.mp3');
});
test('recording titles identify YouTube links without marking ordinary hosted video',()=>{
 const media=createMediaViews({catalog:[],collections:[],streams:[]},{history:()=>({})});
 const recording={id:'recording',title:'Talk & study'};
 assert.match(media.episodeRow({...recording,video:`https://youtu.be/${id}`}),/<h3>Talk &amp; study<svg class="youtube-mark"[^>]+aria-label="YouTube"/);
 assert.doesNotMatch(media.episodeRow({...recording,video:'https://media.example/talk.mp4'}),/youtube-mark/);
});
test('player adapter exposes timestamp and transport methods',async()=>{
 const adapter=new YouTubeMedia({replaceChildren(){}});let sought,played=false,paused=false;adapter.readyState=2;adapter.player={getCurrentTime:()=>24,getDuration:()=>120,seekTo(value){sought=value;},playVideo(){played=true;},pauseVideo(){paused=true;}};
 assert.equal(adapter.currentTime,24);assert.equal(adapter.duration,120);adapter.currentTime=70;assert.equal(sought,70);await adapter.play();assert.equal(played,true);adapter.pause();assert.equal(paused,true);adapter.destroy();assert.equal(adapter.readyState,0);
});
