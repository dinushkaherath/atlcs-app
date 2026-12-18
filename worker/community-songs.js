import {RequestError} from './common.js';
import {groupId,json,short} from './http.js';
import {communityUsersSQL,requireCommunityMembership} from './community-membership.js';
import {serveMediaFile} from './media-files.js';
import {linkedSongMedia,songObjectKey} from './personal-song-media.js';

const missing='This community song is unavailable.';
const sharedId=/^[0-9a-f]{32}$/;
const visible=`s.kind='song' AND s.shared_id IS NOT NULL AND json_type(s.value,'$.shared')='true'
  AND s.user_id IN (${communityUsersSQL}) AND ? IN (${communityUsersSQL})`;

export async function communitySongs(request,env,identity,id,attachment){
  requireCommunityMembership(identity);
  const {DB:db,MEDIA_BUCKET:bucket}=env;
  if(!id&&request.method==='GET'){
    const query=new URL(request.url).searchParams;
    const term=short(query.get('q'),150).toLowerCase();
    const language=short(query.get('language'),48);
    const ids=query.getAll('id');
    if(ids.length>30||ids.some(id=>!sharedId.test(id)))throw new RequestError('Invalid song selection.');
    const page=Number(query.get('page')??1);
    if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger((page-1)*30))throw new RequestError('Invalid song page.');
    const {results}=await db.prepare(`SELECT s.shared_id AS id,json_extract(s.value,'$.title') AS title,
      json_extract(s.value,'$.author') AS author,json_extract(s.value,'$.lang') AS language
      FROM account_content s WHERE ${visible} AND
      (?='' OR instr(lower(json_extract(s.value,'$.title')),?)>0 OR instr(lower(json_extract(s.value,'$.author')),?)>0)
      AND (?='' OR json_extract(s.value,'$.lang')=? COLLATE NOCASE)
      ${ids.length?'AND s.shared_id IN (SELECT value FROM json_each(?))':''}
      ORDER BY title COLLATE NOCASE,s.shared_id LIMIT 31 OFFSET ?`)
      .bind(identity.userId,term,term,term,language,language,...(ids.length?[JSON.stringify(ids)]:[]),(page-1)*30).all();
    let languages;
    if(query.get('languages')==='1'){
      const {results}=await db.prepare(`SELECT DISTINCT json_extract(s.value,'$.lang') AS language
        FROM account_content s WHERE ${visible}`).bind(identity.userId).all();
      languages=results.map(row=>row.language);
    }
    return json({songs:results.slice(0,30),hasMore:results.length>30,...(languages?{languages}:{})});
  }
  if(!sharedId.test(id??''))throw new RequestError(missing,404);
  if(!attachment&&request.method==='GET'){
    const row=await db.prepare(`SELECT s.value FROM account_content s WHERE ${visible} AND s.shared_id=?`)
      .bind(identity.userId,id).first();
    if(!row)throw new RequestError(missing,404);
    const {title,lyrics,author,lang:language,photo,recording}=JSON.parse(row.value);
    const attachmentInfo=({id,mime})=>({id,mime});
    return json({song:{title,lyrics,author,language,
      ...(photo?{photo:attachmentInfo(photo)}:{}),...(recording?{recording:attachmentInfo(recording)}:{})}});
  }
  if(['GET','HEAD'].includes(request.method)&&groupId.test(attachment??'')&&bucket){
    const file=await db.prepare(`SELECT m.mime,m.size FROM account_content s JOIN personal_song_media m
      ON m.user_id=s.user_id AND m.song_id=s.item WHERE ${visible}
      AND s.shared_id=? AND m.id=? AND m.ready=1 AND m.id=${linkedSongMedia}`)
      .bind(identity.userId,id,attachment).first();
    if(file)return serveMediaFile(request,bucket,songObjectKey(attachment),file,missing);
  }
  throw new RequestError(missing,404);
}
