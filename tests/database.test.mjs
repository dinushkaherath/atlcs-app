import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdir,readFile} from 'node:fs/promises';
test('all migrations apply and database integrity is valid',async()=>{const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');try{for(const file of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort())db.exec(await readFile('drizzle/'+file,'utf8'));assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='index' AND name='glimmer_views_reel'").get().n,1);}finally{db.close();}});

test('the release upgrades baseline data and preserves the previous Worker write shapes',async()=>{
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  const apply=file=>readFile('drizzle/'+file,'utf8').then(sql=>db.exec(sql));
  try{
    const files=(await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort();
    for(const file of files.filter(f=>f<'0034'))await apply(file);
    const now=Date.now();
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run('member','member@example.test','salt','hash');
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run('admin','admin@example.test','salt','hash');
    db.prepare('INSERT INTO media_admins VALUES (?)').run('admin');
    db.prepare('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)').run('member',now);
    db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run('session','member',now+3600000);
    db.prepare('INSERT INTO groups VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run('group','Synthetic group','','English','John','','[1]','2026-12-01','18:00','America/New_York',30,'In person','','listed',10,'member',now);
    db.prepare('INSERT INTO members VALUES (?,?,?)').run('group','member',now);
    const legacyMessage=db.prepare('INSERT INTO messages(group_id,user_id,body,created) VALUES (?,?,?,?)');
    const original=legacyMessage.run('group','member','Existing pinned message',now).lastInsertRowid;
    db.prepare('INSERT INTO group_pins VALUES (?,?)').run('group',original);
    db.prepare(`INSERT INTO media_items (id,title,description,collection,video,audio,artwork,duration,reel,created,updated)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run('media','Synthetic recording','','ACS Media','','https://example.test/audio.mp3','',12,0,now,now);
    db.prepare('INSERT INTO direct_conversations(id,first_user,second_user) VALUES (?,?,?)').run('conversation','admin','member');
    db.prepare('INSERT INTO direct_messages(conversation_id,sender_id,body,created) VALUES (?,?,?,?)').run('conversation','member','synthetic message',now);
    db.prepare("INSERT INTO community_reels(id,user_id,caption,mime,size,soundtrack_url,created) VALUES ('post','member','','image/jpeg',3,'',?)").run(now);
    db.prepare('INSERT INTO glimmer_views VALUES (?,?)').run('member','post');
    db.prepare('INSERT INTO reel_reactions VALUES (?,?,?)').run('post','member','❤️');
    for(const file of files.filter(f=>f>='0034'))await apply(file);
    assert.equal(db.prepare('SELECT email FROM accounts WHERE user_id=?').get('member').email,'member@example.test');
    assert.ok(db.prepare("SELECT 1 FROM application_roles WHERE user_id='admin' AND role='administrator'").get());
    assert.ok(db.prepare("SELECT 1 FROM account_sessions WHERE token_hash='session'").get());
    assert.equal(db.prepare("SELECT title FROM groups WHERE id='group'").get().title,'Synthetic group');
    assert.equal(db.prepare("SELECT message_id FROM group_message_pins WHERE group_id='group'").get().message_id,original);
    const replacement=legacyMessage.run('group','member','Pinned by previous Worker',now).lastInsertRowid;
    db.prepare('INSERT INTO group_pins VALUES (?,?) ON CONFLICT(group_id) DO UPDATE SET message_id=excluded.message_id').run('group',replacement);
    assert.deepEqual(db.prepare("SELECT message_id FROM group_message_pins WHERE group_id='group'").all().map(row=>row.message_id),[replacement]);
    assert.equal(db.prepare("SELECT title FROM media_items WHERE id='media'").get().title,'Synthetic recording');
    assert.equal(db.prepare("SELECT body FROM direct_messages WHERE conversation_id='conversation'").get().body,'synthetic message');
    db.prepare('INSERT OR IGNORE INTO glimmer_views VALUES (?,?)').run('admin','post');
    db.prepare("INSERT INTO reel_reactions VALUES (?,?,?) ON CONFLICT(reel_id,user_id) DO UPDATE SET emoji=excluded.emoji").run('post','admin','❤️');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM glimmer_views').get().count,2);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM reel_reactions').get().count,2);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  }finally{db.close();}
});
