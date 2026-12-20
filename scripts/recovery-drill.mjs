import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {copyFile,mkdir,rm,stat,writeFile} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {join} from 'node:path';
import {decryptBackup} from './encrypted-backup.mjs';
import {privateDirectory} from './backup-publish.mjs';
import {restoreMedia} from './media-backup.mjs';
import {verifySet} from './recovery-set.mjs';
import {paymentIntegritySQL} from '../worker/payment-integrity.js';

export async function drillRecoverySet(source,destination,password,{now=Date.now()}={}){
  if(!destination)throw Error('Choose a new private recovery drill directory outside the checkout.');
  const result=await verifySet(source,password);
  const sql=await decryptBackup(join(source,'database.enc'),password);
  // Create exclusively before writing plaintext. Resolve symlinks via the private-directory guard.
  await mkdir(destination,{mode:0o700});
  let ready=false;
  try{
    const root=await privateDirectory(destination);
    const database=join(root,'recovered.sqlite');
    await writeFile(database,'',{mode:0o600,flag:'wx'});
    const db=new DatabaseSync(database,{allowExtension:false});
    let tables, references;
    try{
      db.exec('PRAGMA foreign_keys=OFF;');
      db.exec(sql.toString('utf8'));
      if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok'||db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Recovered SQLite integrity check failed.');
      tables=new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row=>row.name));
      if(tables.has('payment_activity')&&tables.has('event_external_refunds')&&db.prepare(paymentIntegritySQL).get().mismatches!==0)throw Error('Recovered payment activity does not match retained payment records.');
      // Include unreleased recordings. Expired Glimmers can legitimately have no object.
      references=[
        ...(tables.has('asset_library')?db.prepare('SELECT object_key key FROM asset_library WHERE object_key IS NOT NULL').all():[]),
        ...(tables.has('profile_photo_originals')?db.prepare('SELECT object_key key,size FROM profile_photo_originals').all():[]),
        ...(tables.has('home_photos')&&db.prepare('PRAGMA table_info(home_photos)').all().some(c=>c.name==='object_key')?
          db.prepare('SELECT object_key key FROM home_photos WHERE object_key IS NOT NULL').all():[]),
        ...(tables.has('media_items')?db.prepare(`SELECT substr(video,20) key FROM media_items WHERE video GLOB '/api/media/content/*'
          UNION SELECT substr(audio,20) key FROM media_items WHERE audio GLOB '/api/media/content/*'`).all():[]),
        ...(tables.has('direct_messages')&&db.prepare('PRAGMA table_info(direct_messages)').all().some(c=>c.name==='attachment_key')?
          db.prepare('SELECT attachment_key key,attachment_size size FROM direct_messages WHERE attachment_key IS NOT NULL').all():[]),
        ...(tables.has('messages')&&db.prepare('PRAGMA table_info(messages)').all().some(c=>c.name==='attachment_key')?
          db.prepare('SELECT attachment_key key,attachment_size size FROM messages WHERE attachment_key IS NOT NULL').all():[]),
        ...(tables.has('community_reels')?db.prepare('SELECT id key,size FROM community_reels WHERE created>? AND archived=0 AND (expires IS NULL OR expires>?)').all(now-86400000,now):[]),
        ...(tables.has('library_versions')?db.prepare(`SELECT coalesce(object_key,'staff-library-'||id) key FROM staff_library
          WHERE (object_key IS NOT NULL OR (kind IS NULL AND bytes IS NOT NULL)) AND coalesce(object_key,'') NOT LIKE 'gdrive%'
          UNION SELECT object_key FROM library_versions WHERE object_key IS NOT NULL`).all():[]),
        ...(tables.has('shared_album_items')?db.prepare(`SELECT object_key key,size FROM shared_album_items${tables.has('shared_album_drive')?
            ' WHERE object_key NOT IN (SELECT key FROM shared_album_drive WHERE drive_id IS NOT NULL)':''}
          UNION ALL SELECT thumb_key key,NULL size FROM shared_album_items WHERE thumb_key IS NOT NULL
          UNION ALL SELECT display_key key,NULL size FROM shared_album_items WHERE display_key IS NOT NULL`).all():[]),
        ...(tables.has('media_documents')?db.prepare("SELECT 'media-document-'||id AS key,size FROM media_documents").all():[]),
        ...(tables.has('personal_song_media')?db.prepare(`SELECT 'personal-song-'||m.id AS key,m.size FROM personal_song_media m
          JOIN account_content s ON s.user_id=m.user_id AND s.kind='song' AND s.item=m.song_id
          WHERE m.ready=1 AND m.id=CASE m.slot WHEN 'photo' THEN json_extract(s.value,'$.photo.id')
            ELSE json_extract(s.value,'$.recording.id') END`).all():[])
      ];
    }finally{db.close();}
    const media=join(root,'objects');
    await mkdir(media,{mode:0o700});
    const saved=new Map();
    await restoreMedia({
      list:async()=>[...saved.values()],
      async putFile(entry,path){
        const file=createHash('sha256').update(entry.key).digest('hex');
        await copyFile(path,join(media,file));
        saved.set(entry.key,{key:entry.key,file,size:entry.size,contentType:entry.contentType});
      },
      async get({key}){
        const entry=saved.get(key);
        return {contentType:entry.contentType,body:createReadStream(join(media,entry.file))};
      }
    },join(source,'media'),password);
    for(const {key,size} of references){
      const entry=saved.get(key);
      if(!entry||(size!=null&&size!==(await stat(join(media,entry.file))).size))throw Error('A referenced media object is missing or has the wrong size.');
    }
    await writeFile(join(root,'objects.json'),JSON.stringify([...saved.values()]),{mode:0o600,flag:'wx'});
    ready=true;
    return {...result,tables:tables.size,references:references.length};
  }finally{
    if(!ready)await rm(destination,{recursive:true,force:true});
  }
}
