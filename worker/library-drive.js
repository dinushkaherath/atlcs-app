import {RequestError} from './common.js';
import {json,payload} from './http.js';
import {fetchGoogle,googleLink} from './library-google.js';

// Large Team Library uploads can be kept in Google Drive instead of ACS storage. An administrator connects one
// Google account once (scope drive.file: only files this app makes). Files over the simple upload limit then
// go from the browser straight to that account's “ACS Team Library” folder in resumable parts, and become
// ordinary Library files whose object_key is `gdrive:<Drive file id>`. They stay private in Drive: opening and
// downloading go through the Worker, so Library permissions, sharing, trash and the download log still apply.
// They do not count toward the 100 GB ACS storage budget.
export const drivePrefix='gdrive:';
export const isDriveKey=key=>typeof key==='string'&&key.startsWith(drivePrefix);
// Files imported from a Drive link that stay where they are: `gdrive-ref:<id>`. ACS opens them but never deletes them.
// With read access (drive.readonly) the Worker reads them as the connected account; otherwise from their public link,
// and when Google refuses that (its download limit for public files), it sends the person to the file in Drive.
export const refPrefix='gdrive-ref:';
export const isRefKey=key=>typeof key==='string'&&key.startsWith(refPrefix);
// Full Drive access lets ACS add files to a shared drive folder an administrator chooses; connections made before kept drive.file.
const scope='https://www.googleapis.com/auth/drive.file',readAll='https://www.googleapis.com/auth/drive.readonly',full='https://www.googleapis.com/auth/drive';
const grants=row=>String(row?.scope??'').split(' ');
const canRead=row=>grants(row).some(item=>item===readAll||item===full);
const encoder=new TextEncoder();
// A preview can point Google at a local stand-in; production never sets this.
export const google=(env,host)=>env.ACS_DRIVE_TEST_GOOGLE||{auth:'https://accounts.google.com',token:'https://oauth2.googleapis.com',api:'https://www.googleapis.com'}[host];
const client=env=>({id:env.ACS_DRIVE_CLIENT_ID||env.ACS_YOUTUBE_LIVE_CLIENT_ID,secret:env.ACS_DRIVE_CLIENT_SECRET||env.ACS_YOUTUBE_LIVE_CLIENT_SECRET});
export const driveConfigured=env=>Boolean(client(env).id&&client(env).secret&&env.ACS_SESSION_SECRET);
const unavailable=()=>{throw new RequestError('Google Drive is not connected for large Library files.',503);};

const b64=bytes=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const unb64=text=>Uint8Array.from(atob(text.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
const cipherKey=async env=>crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',encoder.encode('acs-library-drive-v1:'+env.ACS_SESSION_SECRET)),'AES-GCM',false,['encrypt','decrypt']);
async function seal(env,text){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  return b64(iv)+'.'+b64(new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},await cipherKey(env),encoder.encode(text))));
}
async function open(env,value){
  const [iv,data]=String(value).split('.');
  return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(iv)},await cipherKey(env),unb64(data)));
}
async function mac(env,body){
  const key=await crypto.subtle.importKey('raw',encoder.encode(env.ACS_SESSION_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return b64(new Uint8Array(await crypto.subtle.sign('HMAC',key,encoder.encode('library-drive:'+body))));
}
async function signState(env,data){
  const body=b64(encoder.encode(JSON.stringify(data)));
  return body+'.'+await mac(env,body);
}
async function readState(env,value){
  const [body,signature]=String(value??'').split('.');
  if(!body||!signature||await mac(env,body)!==signature)return null;
  return JSON.parse(new TextDecoder().decode(unb64(body)));
}

const connection=db=>db.prepare('SELECT refresh_cipher,email,folder_id,folder_name,folder_drive,connected_at,scope FROM library_drive WHERE id=1 AND refresh_cipher IS NOT NULL').first().catch(()=>null);
export async function driveConnected(env){return driveConfigured(env)&&Boolean(await connection(env.DB));}

let tokenCache=null;
async function accessToken(env,fetcher){
  const row=await connection(env.DB);
  if(!row||!driveConfigured(env))unavailable();
  if(tokenCache?.cipher===row.refresh_cipher&&tokenCache.expires>Date.now())return {token:tokenCache.token,row};
  const {id,secret}=client(env);
  const response=await fetcher(google(env,'token')+'/token',{method:'POST',body:new URLSearchParams({grant_type:'refresh_token',client_id:id,client_secret:secret,refresh_token:await open(env,row.refresh_cipher)}),signal:AbortSignal.timeout(15000)});
  const data=await response.json().catch(()=>({}));
  if(!response.ok||!data.access_token)throw new RequestError('Google Drive refused the ACS connection. An administrator needs to connect it again.',503);
  tokenCache={cipher:row.refresh_cipher,token:data.access_token,expires:Date.now()+Math.max(0,(data.expires_in??3600)-60)*1000};
  return {token:data.access_token,row};
}
export async function driveFetch(env,fetcher,path,init={}){
  const {token}=await accessToken(env,fetcher);
  // Shared drives answer only requests that say they support them.
  const url=path.startsWith('http')?path:google(env,'api')+path+(path.includes('?')?'&':'?')+'supportsAllDrives=true';
  let response;
  try{response=await fetcher(url,{...init,headers:{...init.headers,Authorization:'Bearer '+token},signal:init.signal??AbortSignal.timeout(30000)});}
  catch{throw new RequestError('Google Drive could not be reached. Try again.',502);}
  return response;
}
// The folder in the connected account that holds the Library's files, made on first use.
export async function libraryFolder(env,fetcher){
  const {row}=await accessToken(env,fetcher);
  if(row.folder_id)return row.folder_id;
  const response=await driveFetch(env,fetcher,'/drive/v3/files?fields=id',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({name:'ACS Team Library',mimeType:'application/vnd.google-apps.folder',description:'Large files uploaded to the ACS Team Library. Open them from atlcs.app.'})});
  const folder=await response.json().catch(()=>({}));
  if(!response.ok||!folder.id)throw new RequestError('Google Drive could not make the ACS Team Library folder.',502);
  await env.DB.prepare('UPDATE library_drive SET folder_id=? WHERE id=1').bind(folder.id).run();
  return folder.id;
}

// Starts a resumable upload in Drive. The browser sends the bytes to the returned session address itself.
export async function startDriveUpload(env,{name,size,type,origin,upload},fetcher=fetch){
  const folder=await libraryFolder(env,fetcher);
  const response=await driveFetch(env,fetcher,'/upload/drive/v3/files?uploadType=resumable&fields=id,size',{method:'POST',
    headers:{'Content-Type':'application/json; charset=UTF-8','X-Upload-Content-Length':String(size),'X-Upload-Content-Type':type||'application/octet-stream',Origin:origin},
    body:JSON.stringify({name,parents:[folder],appProperties:{acsUpload:upload}})});
  const session=response.headers.get('location');
  response.body?.cancel();
  if(!response.ok||!session)throw new RequestError(response.status===403?'The connected Google Drive is full or refused the file.':'Google Drive could not start the upload. Try again.',response.status===403?409:502);
  return session;
}
// How much of an upload Google has, or the finished Drive file.
export async function driveUploadStatus(env,session,size,fetcher=fetch){
  let response;
  try{response=await fetcher(session,{method:'PUT',headers:{'Content-Range':'bytes */'+size},signal:AbortSignal.timeout(30000)});}
  catch{throw new RequestError('Google Drive could not be reached. Try again.',502);}
  if(response.status===200||response.status===201){
    const file=await response.json().catch(()=>({}));
    return {received:size,file};
  }
  response.body?.cancel();
  if(response.status===308){
    const range=response.headers.get('range')?.match(/bytes=0-(\d+)/);
    return {received:range?Number(range[1])+1:0};
  }
  if(response.status===404||response.status===410)throw new RequestError('This upload expired or was cancelled. Start it again.',404);
  throw new RequestError('Google Drive could not report the upload. Try again.',502);
}
// Confirms the finished file is the one this upload made, with the right size.
export async function checkDriveFile(env,fileId,{size,upload},fetcher=fetch){
  if(!/^[A-Za-z0-9_-]{10,}$/.test(fileId??''))throw new RequestError('Google Drive did not return the file.',502);
  const response=await driveFetch(env,fetcher,'/drive/v3/files/'+fileId+'?fields=id,size,trashed,appProperties');
  const file=await response.json().catch(()=>({}));
  if(!response.ok||file.trashed||Number(file.size)!==size||file.appProperties?.acsUpload!==upload)
    throw new RequestError('The file in Google Drive does not match this upload. Upload it again.',409);
  return drivePrefix+file.id;
}
export async function cancelDriveSession(session,fetcher=fetch){
  await fetcher(session,{method:'DELETE',signal:AbortSignal.timeout(10000)}).catch(()=>{});
}
// Streams a Drive file for the Library, passing a Range request through.
export async function driveDownload(env,key,request,headers,fetcher=fetch){
  const range=request.headers.get('range');
  if(isRefKey(key))return referenceDownload(env,key.slice(refPrefix.length),range,headers,fetcher);
  const response=await driveFetch(env,fetcher,'/drive/v3/files/'+key.slice(drivePrefix.length)+'?alt=media',{headers:range?{Range:range}:{},signal:AbortSignal.timeout(300000)});
  if(!response.ok){response.body?.cancel();throw new RequestError(response.status===404?'This file is no longer in the connected Google Drive.':'Google Drive could not provide this file. Try again.',response.status===404?404:502);}
  return passThrough(response,headers);
}
async function referenceDownload(env,id,range,headers,fetcher){
  if(!/^[A-Za-z0-9_-]{10,}$/.test(id))throw new RequestError('This file is unavailable.',404);
  const row=await connection(env.DB);
  if(row&&driveConfigured(env)&&canRead(row)){
    const response=await driveFetch(env,fetcher,'/drive/v3/files/'+id+'?alt=media',{headers:range?{Range:range}:{},signal:AbortSignal.timeout(300000)}).catch(()=>null);
    if(response?.ok)return passThrough(response,headers);
    response?.body?.cancel();
  }
  try{
    const response=await fetchGoogle('https://drive.usercontent.google.com/download?id='+id+'&export=download&confirm=t',fetcher,'*/*',range?{Range:range}:{});
    // A web page in place of the file means Google's limit for public downloads, or a sign-in.
    if(!(response.headers.get('content-type')??'').startsWith('text/html'))return passThrough(response,headers);
    response.body?.cancel();
  }catch{}
  return Response.redirect('https://drive.google.com/file/d/'+id+'/view',302);
}
function passThrough(response,headers){
  const out=new Headers(headers);
  for(const name of ['content-length','content-range'])if(response.headers.get(name))out.set(name,response.headers.get(name));
  // Keep a media type worked out from the name; otherwise use Google's.
  if(out.get('content-type')==='application/octet-stream'&&response.headers.get('content-type'))out.set('content-type',response.headers.get('content-type'));
  out.set('Accept-Ranges','bytes');
  return new Response(response.body,{status:response.status,headers:out});
}
export async function deleteDriveFile(env,key,fetcher=fetch){
  const response=await driveFetch(env,fetcher,'/drive/v3/files/'+key.slice(drivePrefix.length),{method:'DELETE'}).catch(()=>null);
  response?.body?.cancel();
}

// Connecting and disconnecting, for administrators. GET ?drive=connect sends them to Google; Google returns to /drive-callback.
// Register https://atlcs.app/api/staff/library/drive-callback as a redirect URI of the OAuth client.
export async function driveSettings(request,env,identity,{callback=false,fetcher=fetch}={}){
  const url=new URL(request.url),action=callback?'callback':url.searchParams.get('drive'),db=env.DB;
  const back=to=>Response.redirect(url.origin+'/?drive='+to+'#team/coord/library',302);
  if(!identity.admin)throw new RequestError('Only administrators can connect Google Drive.',403);
  if(!driveConfigured(env))throw new RequestError('Google sign-in is not set up for this deployment.',503);
  const redirect=url.origin+'/api/staff/library/drive-callback';
  if(action==='status'&&request.method==='GET'){
    const row=await connection(db);
    return json({connected:Boolean(row),email:row?.email??null,connected_at:row?.connected_at??null,read_all:canRead(row),folder:row?.folder_name?{name:row.folder_name,drive:row.folder_drive}:null});
  }
  // Moves a large file already in ACS storage into the connected Drive, 32 MiB a request, so no request runs long.
  // The browser repeats the call with the signed session until the file is moved.
  if(action==='folder'&&request.method==='POST')return chooseFolder(env,await payload(request,10000),fetcher);
  if(action==='move'&&request.method==='POST')return moveToDrive(env,await payload(request,10000),url.origin,fetcher);
  if(action==='connect'&&request.method==='GET'){
    const state=await signState(env,{user:identity.userId,expires:Date.now()+600000,nonce:b64(crypto.getRandomValues(new Uint8Array(12)))});
    const auth=new URL(google(env,'auth')+'/o/oauth2/v2/auth');
    for(const [key,value] of Object.entries({client_id:client(env).id,redirect_uri:redirect,response_type:'code',scope:full+' openid email',access_type:'offline',prompt:'consent',include_granted_scopes:'true',state}))auth.searchParams.set(key,value);
    return Response.redirect(auth.href,302);
  }
  if(action==='callback'&&request.method==='GET'){
    const state=await readState(env,url.searchParams.get('state')).catch(()=>null);
    if(!state||state.user!==identity.userId||state.expires<Date.now())return back('expired');
    if(!url.searchParams.get('code'))return back('cancelled');
    const response=await fetcher(google(env,'token')+'/token',{method:'POST',signal:AbortSignal.timeout(15000),
      body:new URLSearchParams({grant_type:'authorization_code',code:url.searchParams.get('code'),client_id:client(env).id,client_secret:client(env).secret,redirect_uri:redirect})});
    const data=await response.json().catch(()=>({}));
    const granted=String(data.scope??'').split(' ');
    if(!response.ok||!data.refresh_token||!granted.includes(scope)&&!granted.includes(full))return back('refused');
    let email=null;
    try{email=JSON.parse(new TextDecoder().decode(unb64(data.id_token.split('.')[1]))).email??null;}catch{}
    const now=Date.now();
    await db.prepare(`INSERT INTO library_drive(id,refresh_cipher,email,folder_id,connected_at,connected_by,scope) VALUES(1,?,?,NULL,?,?,?)
      ON CONFLICT(id) DO UPDATE SET refresh_cipher=excluded.refresh_cipher,folder_id=CASE WHEN library_drive.email IS excluded.email THEN library_drive.folder_id END,
        folder_name=CASE WHEN library_drive.email IS excluded.email THEN library_drive.folder_name END,folder_drive=CASE WHEN library_drive.email IS excluded.email THEN library_drive.folder_drive END,
        email=excluded.email,connected_at=excluded.connected_at,connected_by=excluded.connected_by,scope=excluded.scope`)
      .bind(await seal(env,data.refresh_token),email,now,identity.userId,granted.filter(item=>item===scope||item===readAll||item===full).join(' ')).run();
    tokenCache=null;
    return back('connected');
  }
  if(action==='disconnect'&&request.method==='POST'){
    await payload(request).catch(()=>({}));
    // Files already in Drive stay there and keep opening only if the same account is connected again.
    await db.prepare('UPDATE library_drive SET refresh_cipher=NULL WHERE id=1').run();
    tokenCache=null;
    return json({connected:false});
  }
  throw new RequestError('Unsupported Google Drive action.',405);
}

const moveChunk=32*1024*1024;
async function moveToDrive(env,body,origin,fetcher){
  const db=env.DB;
  if(!await connection(db))unavailable();
  // Without an id, the next large file still in ACS storage.
  if(body.id!==undefined&&(typeof body.id!=='string'||!/^[a-f0-9-]{36}$/.test(body.id)))throw new RequestError('Choose a file to move.');
  const file=body.id===undefined
    ?await db.prepare(`SELECT id,name,bytes,object_key FROM staff_library WHERE kind IS NULL AND packed_bytes IS NULL AND bytes>? AND object_key LIKE 'staff-library-%' ORDER BY bytes LIMIT 1`).bind(25*1000*1000).first()
    :await db.prepare(`SELECT id,name,bytes,object_key FROM staff_library WHERE id=? AND kind IS NULL AND packed_bytes IS NULL AND object_key LIKE 'staff-library-%'`).bind(body.id).first();
  if(!file&&body.id===undefined)return json({none:true});
  if(!file)throw new RequestError('This file is not stored in ACS storage, or was already moved.',404);
  const named={id:file.id,name:file.name};
  const size=file.bytes,upload='move:'+file.object_key;
  if(body.session===undefined){
    const session=await startDriveUpload(env,{name:file.name,size,type:'application/octet-stream',origin,upload},fetcher);
    return json({...named,session,sig:await mac(env,'move|'+file.id+'|'+session),offset:0,size});
  }
  const {session,sig}=body,offset=Number(body.offset);
  if(typeof session!=='string'||!session.startsWith(google(env,'api')+'/upload/drive/v3/files')&&!session.startsWith(google(env,'api')+'/session/')
    ||sig!==await mac(env,'move|'+file.id+'|'+session)||!Number.isSafeInteger(offset)||offset<0||offset>=size)
    throw new RequestError('This move is no longer valid. Start it again.',409);
  const end=Math.min(size,offset+moveChunk);
  const part=await env.MEDIA_BUCKET.get(file.object_key,{range:{offset,length:end-offset}});
  if(!part)throw new RequestError('The file is missing from ACS storage.',404);
  const bytes=await part.arrayBuffer();
  let response;
  try{response=await fetcher(session,{method:'PUT',headers:{'Content-Range':'bytes '+offset+'-'+(end-1)+'/'+size},body:bytes,signal:AbortSignal.timeout(120000)});}
  catch{throw new RequestError('Google Drive could not be reached. Try again.',502);}
  if(response.status===308){
    response.body?.cancel();
    const range=response.headers.get('range')?.match(/bytes=0-(\d+)/);
    return json({...named,session,sig,offset:range?Number(range[1])+1:end,size});
  }
  if(response.status!==200&&response.status!==201){
    response.body?.cancel();
    throw new RequestError(response.status===403?'The connected Google Drive is full or refused the file.':'Google Drive did not accept part of the file. Try again.',response.status===403?409:502);
  }
  const made=await response.json().catch(()=>({}));
  const key=await checkDriveFile(env,made.id,{size,upload},fetcher);
  // Every row and earlier version that held the ACS copy now points at Drive; then the ACS copy is removed.
  await db.batch([
    db.prepare('UPDATE staff_library SET object_key=? WHERE object_key=?').bind(key,file.object_key),
    db.prepare('UPDATE library_versions SET object_key=? WHERE object_key=?').bind(key,file.object_key)]);
  await env.MEDIA_BUCKET.delete(file.object_key);
  return json({...named,done:true,offset:size,size});
}

// An administrator chooses where large files go, such as a folder in a shared drive, by pasting its link.
async function chooseFolder(env,body,fetcher){
  const row=await connection(env.DB);
  if(!row)unavailable();
  if(!grants(row).includes(full))throw new RequestError('Choose Reconnect Google Drive first, so ACS can add files to folders it did not make.',409);
  const link=googleLink(body.link);
  const id=link?.type==='folder'?link.id:/^[A-Za-z0-9_-]{10,}$/.test(String(body.link??'').trim())?String(body.link).trim():null;
  if(!id)throw new RequestError('Paste a link to a Google Drive folder or shared drive.');
  const response=await driveFetch(env,fetcher,'/drive/v3/files/'+id+'?fields=id,name,mimeType,driveId,trashed,capabilities(canAddChildren)');
  const folder=await response.json().catch(()=>({}));
  if(!response.ok||folder.mimeType!=='application/vnd.google-apps.folder'||folder.trashed)
    throw new RequestError('That folder could not be found in '+(row.email??'the connected account')+'’s Google Drive. Check the link, and that the account is a member of the shared drive.',404);
  if(!folder.capabilities?.canAddChildren)throw new RequestError('The connected account cannot add files to that folder. Give it Contributor access or more.',403);
  let drive=null;
  if(folder.driveId){
    const named=await driveFetch(env,fetcher,'/drive/v3/drives/'+folder.driveId+'?fields=name');
    drive=(await named.json().catch(()=>({}))).name??'Shared drive';
  }
  // A shared drive's top level reports the drive's ID as its own; show the drive's name then.
  const name=folder.id===folder.driveId?drive:folder.name;
  await env.DB.prepare('UPDATE library_drive SET folder_id=?,folder_name=?,folder_drive=? WHERE id=1').bind(folder.id,name,drive).run();
  return json({folder:{name,drive}});
}
