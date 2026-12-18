import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile,readdir} from 'node:fs/promises';
import {pruneOrphanViews} from '../worker/maintenance.js';

test('orphan view cleanup is bounded and preserves all restorable media',async()=>{
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
 try{
  for(const file of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort())db.exec(await readFile('drizzle/'+file,'utf8'));
  const now=Date.now();
  for(const [id,expires,archived] of [['active',null,0],['expired',now-1,0],['archived',null,1]])db.prepare('INSERT INTO community_reels(id,user_id,caption,mime,size,soundtrack_media,soundtrack_url,created,expires,archived) VALUES (?,?,?,?,?,?,?,?,?,?)').run(id,'owner','Test','image/jpeg',100,null,'',now,expires,archived);
  for(const [id,reel] of [['catalog',1],['disabled',0]])db.prepare('INSERT INTO media_items (id,title,description,collection,video,audio,artwork,duration,reel,created,updated) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(id,'Title','','Series','https://example.test/video.mp4','','',10,reel,now,now);
  const insert=db.prepare('INSERT INTO glimmer_views(user_id,reel_id) VALUES (?,?)');
  const retained=['active','expired','archived','catalog','disabled'];
  for(const id of retained)insert.run('user',id);
  for(let i=0;i<503;i++)insert.run('user','orphan'+i);
  const adapter={prepare:sql=>({run:async()=>({meta:db.prepare(sql).run()})})};
  assert.equal((await pruneOrphanViews(adapter)).meta.changes,500);
  assert.equal((await pruneOrphanViews(adapter)).meta.changes,3);
  assert.equal((await pruneOrphanViews(adapter)).meta.changes,0);
  assert.deepEqual(db.prepare('SELECT reel_id FROM glimmer_views ORDER BY reel_id').all().map(r=>r.reel_id),retained.sort());
 }finally{db.close();}
});
