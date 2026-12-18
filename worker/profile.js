import { normalizePhone } from './message-phone.js';
import { isStaff,managementPermissions } from './roles.js';
import { RequestError } from './common.js';
import { json,short,payload } from './http.js';
import { readUploadForm,serveMediaFile } from './media-files.js';
import { validateMediaHeader } from './upload-validation.js';
import { requireCommunityMembership } from './community-membership.js';
import { communityLimit } from './rate-limits.js';
import { quietHoursFor } from './quiet-hours.js';

const previewLimit=512*1024;
const originalLimit=10*1024*1024;
const photoTypes=new Set(['image/jpeg','image/png','image/webp']);
const tooLarge='Profile photos must be 10 MB or smaller.';
const photoPath='/api/profile/photo';
const avatarFields=new Set(['name','emoji','photo','original','removePhoto','frame','phone']);
const graphemes=new Intl.Segmenter();

function appearance(row) {
  return {emoji:row?.emoji??'',photo:row?.has_photo?photoPath:'',frame:row?.has_photo&&row.frame?JSON.parse(row.frame):null};
}

export function readFrame(value) {
  if (typeof value==='string') {
    try {value=JSON.parse(value);} catch {throw new RequestError('Invalid profile photo framing.');}
  }
  const {x,y,zoom}=value??{};
  if (!Number.isInteger(x)||x<0||x>100||!Number.isInteger(y)||y<0||y>100||!Number.isInteger(zoom)||zoom<100||zoom>300) {
    throw new RequestError('Invalid profile photo framing.');
  }
  return JSON.stringify({x,y,zoom});
}

export function profilePhotoResponse(row,method) {
  if (!row) throw new RequestError('Profile photo unavailable.',404);
  const headers={'Content-Type':row.mime,'Cache-Control':'private, no-store','Content-Security-Policy':"default-src 'none'"};
  const bytes=method==='HEAD'?null:Uint8Array.from(atob(row.photo),character=>character.charCodeAt(0));
  return new Response(bytes,{headers});
}

// Callers select the original alongside the avatar under their existing access checks.
export function viewProfilePhoto(request,env,row) {
  if (row?.object_key&&new URL(request.url).searchParams.get('original')==='1') {
    if (!env.MEDIA_BUCKET) throw new RequestError('Profile photo unavailable.',503);
    return serveMediaFile(request,env.MEDIA_BUCKET,row.object_key,{mime:row.original_mime,size:row.size},'Profile photo unavailable.');
  }
  return profilePhotoResponse(row,request.method);
}

export async function profileRoute(request,env,identity,id,emailAvailable=false) {
  const db=env.DB;
  const user=identity.userId;
  if (id==='photo'&&['GET','HEAD'].includes(request.method)) {
    const row=await db.prepare(`SELECT a.photo,a.mime,o.object_key,o.mime AS original_mime,o.size FROM profile_avatars a
      LEFT JOIN profile_photo_originals o USING(user_id) WHERE a.user_id=? AND a.photo<>''`).bind(user).first();
    return viewProfilePhoto(request,env,row);
  }
  if (id==='keyboard-prompt'&&request.method==='POST') {
    if(!identity.email)throw new RequestError('Sign in first.',401);
    if(request.headers.get('X-ACS-Account')!==user)throw new RequestError('Account changed. Reload and try again.',409);
    await db.prepare('DELETE FROM pending_keyboard_prompts WHERE user_id=?').bind(user).run();
    return json({ok:true});
  }
  if (!id&&request.method==='GET') {
    const row=await db.prepare("SELECT p.name,a.emoji,a.frame,a.photo<>'' AS has_photo FROM profiles p LEFT JOIN profile_avatars a USING(user_id) WHERE p.user_id=?").bind(user).first();
    const account=identity.email?await db.prepare(`SELECT
      (SELECT phone FROM account_phones WHERE user_id=?) AS phone,
      EXISTS(SELECT 1 FROM pending_keyboard_prompts WHERE user_id=?) AS keyboard_prompt`).bind(user,user).first():null;
    const quietHours=await quietHoursFor(db,user);
    return json({name:row?.name??'',...appearance(row),phone:account?.phone??'',keyboardPromptPending:Boolean(account?.keyboard_prompt),email:identity.email??'',
      emailAvailable,communityApproved:Boolean(identity.communityApproved),storageId:identity.email?user:null,
      admin:Boolean(identity.admin),...(isStaff(identity)?{staff:true}:{}),permissions:managementPermissions(identity),quietHours});
  }
  if (id||request.method!=='POST') throw new RequestError('This endpoint could not be found.',404);
  const multipart=request.headers.get('content-type')?.startsWith('multipart/form-data;');
  const body=multipart?Object.create(null):await payload(request);
  if (multipart) {
    requireCommunityMembership(identity);
    await communityLimit(request,db,user,'profile-photo',12,60);
    const form=await readUploadForm(request,previewLimit+originalLimit+8192,tooLarge,'Choose a profile photo.');
    for (const [key,value] of form) {
      if (!avatarFields.has(key)||Object.hasOwn(body,key)||(typeof value==='string')===(key==='photo'||key==='original')) {
        throw new RequestError('This profile update contains invalid or repeated fields.');
      }
      body[key]=value;
    }
  }
  const phone=body.phone===undefined?null:body.phone===''?'':normalizePhone(body.phone);
  if(phone!==null&&!identity.email)throw new RequestError('Sign in to save a phone number.',401);
  const name=short(body.name,60);
  if (!name) throw new RequestError('Enter a display name.');
  const emoji=typeof body.emoji==='string'?body.emoji.trim():null;
  if (emoji&&(emoji.length>32||[...graphemes.segment(emoji)].length!==1||
    !/^(?=.*(?:\p{Extended_Pictographic}|\p{Emoji_Presentation}|[0-9#*]\uFE0F?\u20E3))[\p{Emoji}\uFE0F\u200D\u20E3\u{E0020}-\u{E007F}]+$/u.test(emoji))) {
    throw new RequestError('Enter one emoji for your profile.');
  }
  let photo=body.removePhoto===true||body.removePhoto==='true'?'':null;
  let mime='';
  if (multipart&&body.photo) {
    if (body.photo.size>previewLimit) throw new RequestError('Profile photo previews must be 512 KB or smaller.',413);
    if (!body.photo.size||!photoTypes.has(body.photo.type)) throw new RequestError('Choose a JPEG, PNG, or WebP photo.');
    mime=await validateMediaHeader(body.photo);
    const bytes=new Uint8Array(await body.photo.arrayBuffer());
    let binary='';
    for (let offset=0;offset<bytes.length;offset+=8192) binary+=String.fromCharCode(...bytes.subarray(offset,offset+8192));
    photo=btoa(binary);
  }
  const frame=photo===''?'':body.frame!==undefined?readFrame(body.frame):photo===null?null:'';
  const saveName=db.prepare('INSERT INTO profiles(user_id,name) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET name=excluded.name').bind(user,name);
  const writes=[saveName];
  if (emoji!==null||photo!==null||frame!==null) writes.push(db.prepare(`INSERT INTO profile_avatars(user_id,emoji,photo,mime,frame)
    VALUES (?,COALESCE(?,''),COALESCE(?,''),?,?)
    ON CONFLICT(user_id) DO UPDATE SET emoji=COALESCE(?,emoji),photo=COALESCE(?,photo),
      mime=CASE WHEN ? IS NULL THEN mime ELSE excluded.mime END,
      frame=CASE WHEN COALESCE(?,photo)='' THEN '' ELSE COALESCE(?,frame) END`)
    .bind(user,emoji,photo,mime,photo?frame:'',emoji,photo,photo,photo,frame));
  // Also clear the old original when two different files have an identical thumbnail.
  if (photo!==null) writes.push(db.prepare('DELETE FROM profile_photo_originals WHERE user_id=?').bind(user));
  const original=multipart&&body.original;
  if (original) {
    if (!photo||!original.size||!photoTypes.has(original.type)) throw new RequestError('Choose a JPEG, PNG, or WebP photo and its preview.');
    if (original.size>originalLimit) throw new RequestError(tooLarge,413);
    const originalMime=await validateMediaHeader(original);
    if (!env.MEDIA_BUCKET) throw new RequestError('Profile photo uploads are unavailable.',503);
    const key='profile-photo-'+crypto.randomUUID();
    writes.push(db.prepare('INSERT INTO profile_photo_originals(user_id,object_key,mime,size) VALUES (?,?,?,?)')
      .bind(user,key,originalMime,original.size));
    try {
      await env.MEDIA_BUCKET.put(key,await original.arrayBuffer(),{httpMetadata:{contentType:originalMime}});
      await db.batch(writes);
    } catch (error) {
      await db.prepare(`INSERT OR IGNORE INTO pending_media_deletions SELECT ?
        WHERE NOT EXISTS (SELECT 1 FROM profile_photo_originals WHERE object_key=?)`).bind(key,key).run();
      throw error;
    }
  } else if (writes.length===1) await saveName.run();
  else await db.batch(writes);
  const row=await db.prepare("SELECT emoji,frame,photo<>'' AS has_photo FROM profile_avatars WHERE user_id=?").bind(user).first();
  if(phone!==null){if(phone)await db.prepare('INSERT INTO account_phones(user_id,phone) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET phone=excluded.phone').bind(user,phone).run();else await db.prepare('DELETE FROM account_phones WHERE user_id=?').bind(user).run();}
  const savedPhone=identity.email?(await db.prepare('SELECT phone FROM account_phones WHERE user_id=?').bind(user).first())?.phone??'':'';
  return json({name,...appearance(row),phone:savedPhone,email:identity.email??''});
}
