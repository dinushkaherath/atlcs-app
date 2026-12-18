import {RequestError} from './common.js';
import {groupId,json,payload} from './http.js';
import {parseGetRootedReading} from '../public/bible-references.js';
import {resolveScripture} from '../public/scripture-schedule.js';
import {isGuidedRevivalCompletionId} from '../public/quiet-hours.js';
import {songMedia} from '../public/song-media.js';
import {communityUsersSQL,requireCommunityMembership} from './community-membership.js';
import {celebrateReadingProgress} from './group-reading-stats.js';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const datePattern=/^\d{4}-\d{2}-\d{2}$/;
const planPattern=/^(?:get-rooted|preset:[\s\S]{1,80}|custom:[a-f0-9-]{36})$/;
const text=(value,max)=>typeof value==='string'&&value.length<=max;
const day=value=>text(value,10)&&datePattern.test(value)&&
  Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
const kinds=new Set(['song','scripture','reading-plan','reading-progress','reading-selection','seven-minutes']);
const readingKinds=new Set(['reading-plan','reading-progress','reading-selection']);

async function validValue(kind,item,value,asset){
  if(kind==='seven-minutes')return (uuid.test(item)||isGuidedRevivalCompletionId(item))&&
    Number.isSafeInteger(value)&&value>0&&value<=8640000000000000;
  if(kind==='song')return uuid.test(item)&&(value===null||(object(value)&&text(value.title,160)&&value.title.trim()&&
    text(value.lyrics,16000)&&(value.lyrics.trim()||value.photo||value.recording)&&text(value.author,160)&&text(value.lang,48)&&value.lang.trim()&&
    (value.shared===undefined||typeof value.shared==='boolean')&&
    Object.entries(songMedia).every(([slot,{types}])=>value[slot]===undefined||
      object(value[slot])&&typeof value[slot].id==='string'&&groupId.test(value[slot].id)&&types.includes(value[slot].mime))));
  if(kind==='scripture'){
    if(item==='enabled')return typeof value==='boolean';
    if(!day(item)||value===null)return day(item);
    try{await resolveScripture(value,asset);return true;}
    catch(error){if(error instanceof RequestError)throw error;return false;}
  }
  if(kind==='reading-plan'){
    if(!planPattern.test(item)||!item.startsWith('custom:')||!object(value)||value.id!==item||
        !text(value.name,80)||!value.name.trim()||!Array.isArray(value.entries)||value.entries.length>1500)return false;
    const books=await asset('books');
    return value.entries.every(entry=>Array.isArray(entry)&&entry.length===2&&day(entry[0])&&text(entry[1],1000)&&
      (!entry[1]||parseGetRootedReading(entry[1],books,{strict:true}).length));
  }
  if(kind==='reading-selection')return item==='active'&&(value===null||(typeof value==='string'&&planPattern.test(value)));
  const split=item.lastIndexOf('|');
  return split>0&&planPattern.test(item.slice(0,split))&&day(item.slice(split+1))&&object(value)&&
    Object.entries(value).every(([mark,date])=>(mark==='previous'||/^\d{1,2}:\d{1,3}$/.test(mark))&&
      (date===true||text(date,35)&&Number.isFinite(Date.parse(date))));
}

async function importReadingProgress(request,db,user,asset,onProgress){
  const {entries}=await payload(request,1048576);
  const invalid=()=>new RequestError('This import contains invalid reading-plan progress.');
  if(!Array.isArray(entries)||!entries.some(entry=>entry?.kind==='reading-progress'&&object(entry.value)&&Object.keys(entry.value).length))throw invalid();
  const seen=new Set();
  let books;
  const readBooks=()=>books??=asset('books');
  for(const entry of entries){
    const {kind,item,value}=entry??{};
    const key=kind+':'+item;
    if(!readingKinds.has(kind)||!text(item,100)||seen.has(key)||!await validValue(kind,item,value,readBooks))throw invalid();
    seen.add(key);
  }
  // Check eligibility in the insert so another device's progress cannot race the import.
  const saved=await db.prepare(`WITH eligible AS MATERIALIZED (
    SELECT ? AS user_id WHERE NOT EXISTS (
      SELECT 1 FROM account_content WHERE user_id=? AND kind='reading-progress'
    )
  ) INSERT INTO account_content(user_id,kind,item,value,revision,mutation)
    SELECT eligible.user_id,entry.value ->> '$.kind',entry.value ->> '$.item',entry.value -> '$.value',1,?
    FROM eligible CROSS JOIN json_each(?) AS entry WHERE 1
    ON CONFLICT(user_id,kind,item) DO NOTHING`)
    .bind(user,user,crypto.randomUUID(),JSON.stringify(entries)).run();
  if(!saved.meta.changes)throw new RequestError('Your account already has reading progress.',409);
  onProgress(entries.filter(entry=>entry.kind==='reading-progress').map(entry=>entry.item));
  return json({ok:true});
}

export async function accountContent(request,db,identity,kind,asset,ctx){
  if(!identity.email)throw new RequestError('Sign in to use personal content.',401);
  if(!kinds.has(kind))throw new RequestError('Content type not found.',404);
  const user=identity.userId;
  const onProgress=items=>{
    if(items.length&&(identity.communityApproved||identity.admin))ctx?.waitUntil(celebrateReadingProgress(db,user,items,asset)
      .catch(error=>console.warn('Reading celebrations unavailable.',error.name)));
  };
  if(request.method==='POST'&&kind==='reading-progress')return importReadingProgress(request,db,user,asset,onProgress);
  if(request.method==='GET'){
    const {results}=await db.prepare('SELECT item,value,revision,mutation,shared_id FROM account_content WHERE user_id=? AND kind=?')
      .bind(user,kind).all();
    return json({items:results.map(({value,shared_id,...row})=>{
      const content=JSON.parse(value);
      return {...row,value:content,...(kind==='song'&&content?.shared&&shared_id?{sharedId:shared_id}:{})};
    })});
  }
  if(request.method!=='PUT')throw new RequestError('Use PUT to save personal content.',405);
  const {item,value,revision,mutation}=await payload(request,196608);
  if(!text(item,100)||!uuid.test(mutation??'')||!Number.isSafeInteger(revision)||revision<0||
    !await validValue(kind,item,value,asset))throw new RequestError('This change contains invalid personal content.');
  const encoded=JSON.stringify(value);
  const publish=kind==='song'&&value?.shared===true;
  if(publish)requireCommunityMembership(identity);
  const sharingGuard=publish?` AND ? IN (${communityUsersSQL})`:'';
  const slots=kind==='song'&&value?Object.keys(songMedia).filter(slot=>value[slot]):[];
  const ownedFiles=slots.map(()=>` AND EXISTS (SELECT 1 FROM personal_song_media
    WHERE id=? AND user_id=? AND song_id=? AND slot=? AND mime=? AND ready=1)`).join('');
  const result=await db.prepare(`INSERT INTO account_content(user_id,kind,item,value,revision,mutation,shared_id)
    SELECT ?,?,?,?,1,?,${publish?'lower(hex(randomblob(16)))':'NULL'} WHERE (?=0 OR EXISTS(
      SELECT 1 FROM account_content WHERE user_id=? AND kind=? AND item=?))${ownedFiles}${sharingGuard}
    ON CONFLICT(user_id,kind,item) DO UPDATE SET value=excluded.value,revision=account_content.revision+1,mutation=excluded.mutation,
      shared_id=COALESCE(account_content.shared_id,excluded.shared_id)
    WHERE account_content.revision=? AND account_content.mutation<>excluded.mutation
    RETURNING revision,shared_id`).bind(user,kind,item,encoded,mutation,revision,user,kind,item,
      ...slots.flatMap(slot=>[value[slot].id,user,item,slot,value[slot].mime]),...(publish?[user]:[]),revision).first();
  const saved=row=>json({revision:row.revision,...(publish&&row.shared_id?{sharedId:row.shared_id}:{})});
  if(result){
    if(kind==='reading-progress'&&Object.keys(value).some(mark=>mark!=='previous'))onProgress([item]);
    return saved(result);
  }
  const current=await db.prepare('SELECT revision,mutation,shared_id FROM account_content WHERE user_id=? AND kind=? AND item=?')
    .bind(user,kind,item).first();
  if(current?.mutation===mutation){
    if(kind==='reading-progress'&&Object.keys(value).some(mark=>mark!=='previous'))onProgress([item]);
    return saved(current);
  }
  if(slots.length&&(current?.revision??0)===revision)throw new RequestError('A song file is unavailable. Upload it again.');
  throw new RequestError('This item changed on another device.',409);
}
