import {test} from 'node:test';
import assert from 'node:assert/strict';
import {playThreshold,playbackMeasurement} from '../public/media-analytics.js';
import {recordMediaAnalytics,mediaAnalyticsReport} from '../worker/media-analytics.js';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';

test('short and long media qualify after actual playback; pauses, seeks and repeats are measured separately',()=>{
  assert.equal(playThreshold(8),4);
  assert.equal(playThreshold(100),10);
  assert.equal(playThreshold(Infinity),10);
  const reports=[],m=playbackMeasurement('id','youtube',s=>reports.push(s));
  for(let i=0;i<=3;i++)m.sample(i,8,1,i*1000);
  assert.equal(reports.length,0);
  m.pause();
  m.sample(3,8,1,50000);m.sample(4,8,1,51000);
  assert.equal(reports.at(-1).seconds,4);
  assert.equal(reports.at(-1).played,true);
  m.pause();
  m.sample(4,8,1,60000);m.sample(8,8,1,61000);
  m.end();
  assert.equal(reports.at(-1).completed,false);
  const first=reports.at(-1).id;
  for(let i=0;i<=8;i++)m.sample(i,8,1,70000+i*1000);
  m.end();
  assert.notEqual(reports.at(-1).id,first);
  assert.equal(reports.at(-1).completed,true);
});

test('analytics snapshots deduplicate and reports aggregate distinct browsers and collection membership',async()=>{
  const sql=new DatabaseSync(':memory:');
  sql.exec("CREATE TABLE media_items(id TEXT PRIMARY KEY,title TEXT,collection TEXT,release_at INTEGER,video TEXT); CREATE TABLE curated_media_collections(id TEXT,title TEXT,entries TEXT);");
  sql.exec(readFileSync('drizzle/0088_media_analytics.sql','utf8'));
  sql.exec(readFileSync('drizzle/0123_youtube_live_replays.sql','utf8'));
  const prepare=(statement,args=[])=>({bind:(...values)=>prepare(statement,values),run:async()=>sql.prepare(statement).run(...args),all:async()=>({results:sql.prepare(statement).all(...args)})});
  const db={prepare,batch:async statements=>Promise.all(statements.map(s=>s.all()))};
  const recording=randomUUID(),device=randomUUID(),id=randomUUID();
  sql.prepare('INSERT INTO media_items(id,title,collection,release_at) VALUES (?,?,?,NULL)').run(recording,'Test recording','Series');
  sql.prepare('INSERT INTO curated_media_collections VALUES (?,?,?)').run('collection','Collection',JSON.stringify([{kind:'recording',value:recording},{kind:'series',value:'Series'}]));
  const stat={id,recording,device,source:'youtube',started:Date.now(),seconds:12,played:true,completed:false};
  const send=body=>recordMediaAnalytics(new Request('https://example.test/api/media-analytics',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),db);
  await send(stat);await send({...stat,seconds:30,completed:true});await send(stat);
  await send({...stat,id:randomUUID(),seconds:15});
  await send({...stat,id:randomUUID(),source:'audio',seconds:0,played:false,download:true});
  const request=new Request('https://example.test/api/admin/media-analytics');
  await assert.rejects(mediaAnalyticsReport(request,db,{email:'test',roles:[]}),/permission/);
  await assert.rejects(mediaAnalyticsReport(request,db,{email:'test',roles:['media_manager']}),/permission/);
  const report=await (await mediaAnalyticsReport(request,db,{email:'test',admin:true})).json();
  assert.deepEqual(report.summary,{plays:2,listeners:1,seconds:45,completed:1,downloads:1});
  assert.equal(report.collections[0].plays,2);
  assert.equal(report.recordings.length,1);
  assert.equal(report.sources.length,2);
  assert.equal(report.days[0].plays,2);
  sql.close();
});

test('dashboard timeline preserves zero activity gaps and single-day ranges',async()=>{
  const {trendPoints}=await import('../public/features/media-analytics-admin.js');
  const days=[{label:'2026-01-03',plays:4},{label:'2026-01-09',plays:2}];
  const points=trendPoints(days,'2026-01-01','2026-01-12');
  assert.deepEqual(points.map(r=>[r.label,r.plays]),[
    ['2026-01-01',0],['2026-01-02',0],['2026-01-03',4],['2026-01-04',0],['2026-01-08',0],['2026-01-09',2],['2026-01-10',0],['2026-01-12',0]
  ]);
  assert.deepEqual(trendPoints(days,'2026-01-03','2026-01-03').map(r=>r.plays),[4]);
  assert.equal(trendPoints(days).length,4);
  assert.deepEqual(trendPoints([]),[]);
  assert.equal(trendPoints([],'2020-01-01','2026-01-01').length,2);
});

test('dashboard format totals sum playback and downloads without double-counting unique browser estimates',async()=>{
  const {formatBreakdown}=await import('../public/features/media-analytics-admin.js');
  const rows=formatBreakdown([
    {source:'audio',plays:8,seconds:240,completed:2,downloads:1,listeners:3},
    {source:'audio',plays:2,seconds:60,completed:1,downloads:4,listeners:2},
    {source:'youtube',plays:3,seconds:100,completed:0,downloads:0,listeners:2},
    {source:'video',plays:0,seconds:0,downloads:5}
  ]);
  assert.deepEqual(rows,[
    {label:'Audio',plays:10,seconds:300,completed:3,downloads:5},
    {label:'YouTube',plays:3,seconds:100,completed:0,downloads:0},
    {label:'Video',plays:0,seconds:0,completed:0,downloads:5}
  ]);
});
