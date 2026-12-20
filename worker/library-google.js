import {RequestError} from './common.js';
import {json} from './http.js';
import {driveConnected,driveFetch} from './library-drive.js';

// Imports from Google Drive links that are shared as "Anyone with the link". Private items would need
// each person to connect their Google account, so they are refused with a note on how to share them.
export const maxGoogleFile=200_000_000;
// Photos and videos larger than this stay in Google Drive: the import makes a Library link to them instead.
export const maxGoogleMedia=25_000_000;
const media=/\.(jpe?g|png|gif|webp|heic|heif|avif|tiff?|bmp|raw|cr2|nef|arw|dng|mp4|m4v|mov|avi|mkv|webm|wmv|mpe?g|3gp|mts|m2ts)$/i;
const id='([A-Za-z0-9_-]{10,})';
const hosts=/^(?:docs|drive)\.google\.com$|^drive\.usercontent\.google\.com$|^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.googleusercontent\.com$/i;
// What each kind of Google file is exported as.
const exports={
  document:{path:'document',query:'export?format=docx',ext:'.docx'},
  spreadsheet:{path:'spreadsheets',query:'export?format=xlsx',ext:'.xlsx'},
  presentation:{path:'presentation',query:'export/pptx',ext:'.pptx'},
  drawing:{path:'drawings',query:'export/png',ext:'.png'}
};
const types={document:'document',spreadsheets:'spreadsheet',presentation:'presentation',drawings:'drawing',forms:'form'};
const notShared='Google would not share it. In Google Drive, set General access to “Anyone with the link”, then try again.';

// Reads a Drive, Docs, Sheets, Slides or Drawings link. Returns {type,id,key} or null.
export function googleLink(value){
  let url;
  try{url=new URL(String(value).trim());}catch{return null;}
  if(url.protocol!=='https:'||!/^(?:docs|drive)\.google\.com$|^drive\.usercontent\.google\.com$/i.test(url.hostname))return null;
  const key=url.searchParams.get('resourcekey')||'';
  let match=url.pathname.match(new RegExp('/(document|spreadsheets|presentation|drawings|forms)/(?:u/\\d+/)?d/'+id));
  if(match)return {type:types[match[1]],id:match[2],key};
  match=url.pathname.match(new RegExp('/folders/'+id));
  if(match)return {type:'folder',id:match[1],key};
  match=url.pathname.match(new RegExp('/file/(?:u/\\d+/)?d/'+id));
  if(match)return {type:'file',id:match[1],key};
  const query=url.searchParams.get('id');
  if(/^\/(?:open|uc|download)$/.test(url.pathname)&&query&&new RegExp('^'+id+'$').test(query))return {type:'file',id:query,key};
  return null;
}
export const linkFor=({type,id,key})=>{
  const suffix=key?'?resourcekey='+encodeURIComponent(key):'';
  if(type==='folder')return 'https://drive.google.com/drive/folders/'+id+suffix;
  if(type==='file')return 'https://drive.google.com/file/d/'+id+'/view'+suffix;
  return 'https://docs.google.com/'+(exports[type]?.path??'forms')+'/d/'+id+'/edit'+suffix;
};

// The Google link an imported item came from, written the same way every time, or null.
export function sourceLink(value){
  if(typeof value!=='string'||value.length>2000)return null;
  const link=googleLink(value);
  return link?linkFor(link):null;
}

const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
const decode=text=>text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,(all,code)=>code[0]==='#'
  ?String.fromCodePoint(code[1].toLowerCase()==='x'?parseInt(code.slice(2),16):Number(code.slice(1)))
  :entities[code.toLowerCase()]??all);

// Google's embeddable folder view lists a shared folder's items without an API key.
export function parseFolder(html){
  const title=decode(html.match(/<title>([^<]*)<\/title>/i)?.[1]??'').trim();
  const items=[];
  for(const part of html.split(/class="flip-entry"/).slice(1)){
    const href=decode(part.match(/href="([^"]+)"/)?.[1]??'');
    const name=decode(part.match(/class="flip-entry-title">([^<]*)</)?.[1]??'').trim();
    const link=googleLink(href);
    if(link&&name)items.push({name,type:link.type,link:linkFor(link)});
  }
  return {name:title,items};
}

// Follows Google's redirects by hand so a request never leaves Google's hosts.
export async function fetchGoogle(href,fetcher,accept,extra={}){
  let url=new URL(href);
  for(let hops=0;hops<6;hops++){
    if(url.protocol!=='https:'||url.username||url.password||url.port||!hosts.test(url.hostname))throw new RequestError(notShared,403);
    let response;
    try{response=await fetcher(url.href,{redirect:'manual',headers:{accept,...extra},signal:AbortSignal.timeout(60000)});}
    catch{throw new RequestError('Google Drive could not be reached. Try again.',502);}
    const next=response.status>=300&&response.status<400&&response.headers.get('location');
    if(next){response.body?.cancel();url=new URL(next,url);continue;}
    if(!response.ok){response.body?.cancel();throw new RequestError(response.status===404||response.status===401||response.status===403?notShared:'Google Drive could not provide it. Try again.',response.status===429?429:403);}
    return response;
  }
  throw new RequestError(notShared,403);
}

function fileName(header){
  const star=header.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if(star)try{return decodeURIComponent(star[1].trim());}catch{}
  return header.match(/filename\s*=\s*"([^"]*)"/i)?.[1]??header.match(/filename\s*=\s*([^;]+)/i)?.[1]?.trim()??'';
}
const clean=name=>name.normalize('NFC').replace(/[\x00-\x1f\x7f/\\]/g,' ').replace(/\s+/g,' ').trim().slice(0,170);

// A file Google will not hand out publicly (a large file's virus-scan or quota page) is read as the connected Drive account,
// which can open what was shared with it. Returns a response like Google's own download, or null.
async function driveCopy(link,env,fetcher){
  if(!env||!await driveConnected(env).catch(()=>false))return null;
  const id=encodeURIComponent(link.id);
  const about=await driveFetch(env,fetcher,'/drive/v3/files/'+id+'?fields=name,size,mimeType').catch(()=>null);
  if(!about?.ok){about?.body?.cancel();return null;}
  const meta=await about.json().catch(()=>({}));
  const size=Number(meta.size)||0,type=String(meta.mimeType||'application/octet-stream');
  if(!size||type.startsWith('application/vnd.google-apps.'))return null;
  const headers={'content-type':type,'content-length':String(size),'content-disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(meta.name||'Google file')};
  // Too large to copy here: answer with the size alone, and the file stays in Google Drive.
  if(size>maxGoogleMedia)return new Response(null,{headers});
  const body=await driveFetch(env,fetcher,'/drive/v3/files/'+id+'?alt=media',{signal:AbortSignal.timeout(300000)}).catch(()=>null);
  if(!body?.ok){body?.body?.cancel();return null;}
  return new Response(body.body,{headers});
}

async function download(link,fetcher,tab=null,env=null){
  const keyed=link.key?'&resourcekey='+encodeURIComponent(link.key):'';
  if(link.type==='form')throw new RequestError('Google Forms cannot be copied out of Google. Make a new form in the Library instead.');
  if(link.type==='folder')throw new RequestError('Choose a file, not a folder.');
  const format=exports[link.type];
  const href=format
    ?'https://docs.google.com/'+format.path+'/d/'+link.id+'/'+format.query+keyed+(tab&&link.type==='document'?'&tab='+encodeURIComponent(tab):'')
    :'https://drive.usercontent.google.com/download?id='+link.id+'&export=download&confirm=t'+keyed;
  let response=await fetchGoogle(href,fetcher,'*/*').catch(async error=>{
    if(format||error.status!==403)throw error;
    return await driveCopy(link,env,fetcher)??Promise.reject(error);
  });
  let type=(response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
  // A web page in place of a file means Google asked for a sign-in or showed a warning.
  if(type==='text/html'&&!format){
    response.body?.cancel();
    response=await driveCopy(link,env,fetcher);
    if(!response)throw new RequestError(notShared,403);
    type=(response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
  }
  if(type==='text/html'){response.body?.cancel();throw new RequestError(notShared,403);}
  const length=Number(response.headers.get('content-length'));
  let name=clean(fileName(response.headers.get('content-disposition')||''))||'Google file';
  if(format&&!name.toLowerCase().endsWith(format.ext))name+=format.ext;
  // A large photo or video is linked rather than copied, so it opens from Google Drive.
  // So is any other file too large to copy here, such as a long audio recording.
  if(!format&&(length>maxGoogleMedia&&(/^(image|video)\//.test(type)||media.test(name))||length>maxGoogleFile)){
    response.body?.cancel();
    return new Response(JSON.stringify({link:linkFor(link),name,size:length,type}),{headers:{'Content-Type':'application/json','Cache-Control':'no-store','X-Google-Link':'1'}});
  }
  if(length>maxGoogleFile){response.body?.cancel();throw new RequestError('Files from Google must be at most 200 MB here. Download it and upload it instead.',413);}
  let size=0;
  const limit=new TransformStream({transform(part,controller){
    size+=part.byteLength;
    if(size>maxGoogleFile)controller.error(new Error('Too large'));else controller.enqueue(part);
  }});
  const headers={'Content-Type':'application/octet-stream','Cache-Control':'no-store','X-File-Name':encodeURIComponent(name)};
  if(length)headers['Content-Length']=String(length);
  return new Response(response.body?.pipeThrough(limit)??null,{headers});
}

// GET ?google=<link> describes the item (a folder lists its items one level down).
// GET ?google=<link>&download=1 returns the file's bytes, with Google files exported to Office formats.
// For a photo or video over 25 MB it returns {link,name,size} with X-Google-Link: 1 instead.
// GET ?google=<link>&tabs=1 lists a Google Doc's tabs [{id,title}] through the Docs API, as the connected
// Google account (Library storage panel); an empty list means one tab, or that they could not be read.
// GET ?google=<link>&download=1&tab=<id> exports that one tab.
// The tabs of a Google Doc from its public page: the first tab ("mkch") and each later one ("ac") with its id.
// The first tab's id is t.0. Returns [] for a document with one tab or a page it cannot read.
export function pageTabs(html){
  const read=value=>{try{return JSON.parse('"'+value+'"');}catch{return '';}};
  const first=/\{"ty":"mkch","d":\[\[1,"((?:[^"\\]|\\.)*)"\]/.exec(html);
  const tabs=first?[{id:'t.0',title:read(first[1])}]:[];
  for(const match of html.matchAll(/\{"ty":"ac","d":\["((?:[^"\\]|\\.)*)",\[1,"((?:[^"\\]|\\.)*)"\]/g)){
    const id=read(match[1]);
    if(tabId.test(id)&&!tabs.some(tab=>tab.id===id)&&tabs.length<50)tabs.push({id,title:read(match[2])});
  }
  return tabs.length>1?tabs.map(tab=>({...tab,title:tab.title.trim().slice(0,100)})):[];
}
export async function documentTabs(link,env,fetcher=fetch){
  if(link.type!=='document')return json({tabs:[]});
  // Anyone with the link can open the page, so no Google account is needed.
  try{
    const keyed=link.key?'?resourcekey='+encodeURIComponent(link.key):'';
    const page=await fetchGoogle('https://docs.google.com/document/d/'+link.id+'/edit'+keyed,fetcher,'text/html');
    const tabs=pageTabs(await page.text());
    if(tabs.length)return json({tabs});
  }catch{}
  if(!env||!await driveConnected(env))return json({tabs:[]});
  const props='tabProperties(tabId,title)',fields='tabs('+props+',childTabs('+props+',childTabs('+props+',childTabs('+props+'))))';
  const base=env.ACS_DRIVE_TEST_GOOGLE||'https://docs.googleapis.com';
  let response;
  try{response=await driveFetch(env,fetcher,base+'/v1/documents/'+encodeURIComponent(link.id)+'?includeTabsContent=false&fields='+encodeURIComponent(fields));}
  catch{return json({tabs:[]});}
  if(!response.ok){response.body?.cancel();return json({tabs:[],unavailable:response.status});}
  const data=await response.json().catch(()=>({}));
  // Tabs inside tabs follow their parent, as they do in Google's own list.
  const tabs=[];
  const visit=list=>{for(const tab of Array.isArray(list)?list:[]){
    const id=tab?.tabProperties?.tabId;
    if(typeof id==='string'&&tabId.test(id)&&tabs.length<50)tabs.push({id,title:String(tab.tabProperties.title??'').slice(0,100)});
    visit(tab?.childTabs);
  }};
  visit(data.tabs);
  return json({tabs});
}
const tabId=/^[A-Za-z0-9._-]{1,60}$/;
export async function googleImport(request,identity,fetcher=fetch,env=null){
  if(!identity.email)throw new RequestError('Sign in to import from Google Drive.',401);
  const url=new URL(request.url),link=googleLink(url.searchParams.get('google'));
  if(!link)throw new RequestError('Paste a link to a Google Drive file or folder, or to a Google Doc, Sheet or Slides presentation.');
  if(url.searchParams.has('tabs'))return documentTabs(link,env,fetcher);
  const tab=url.searchParams.get('tab');
  if(tab!==null&&!tabId.test(tab))throw new RequestError('That tab could not be found.');
  if(url.searchParams.has('download'))return download(link,fetcher,tab,env);
  if(link.type==='folder'){
    const keyed=link.key?'&resourcekey='+encodeURIComponent(link.key):'';
    const response=await fetchGoogle('https://drive.google.com/embeddedfolderview?id='+link.id+keyed,fetcher,'text/html');
    const html=await response.text();
    if(!/flip-entry|folder-view|<title>/i.test(html))throw new RequestError(notShared,403);
    const folder=parseFolder(html);
    return json({type:'folder',name:clean(folder.name)||'Google Drive folder',link:linkFor(link),items:folder.items.map(item=>({...item,name:clean(item.name)}))});
  }
  return json({type:link.type,link:linkFor(link)});
}

// Copies a Google file for the Library to store, so it does not pass through the browser.
// Returns a File, or {link,name} for a large photo or video that stays in Google Drive.
// Files over `maxBytes` are refused with 413 so the browser uploads them in parts instead.
export async function googleCopy(value,maxBytes,fetcher=fetch,env=null){
  const link=googleLink(value);
  if(!link||link.type==='folder')throw new RequestError('Paste a link to a Google Drive file, or to a Google Doc, Sheet or Slides presentation.');
  const response=await download(link,fetcher,null,env);
  if(response.headers.get('x-google-link'))return response.json();
  const name=decodeURIComponent(response.headers.get('x-file-name')||'')||'Google file';
  const tooLarge=()=>new RequestError('Too large to copy in one piece.',413);
  if(Number(response.headers.get('content-length'))>maxBytes){response.body?.cancel();throw tooLarge();}
  const parts=[];let size=0;
  const reader=response.body.getReader();
  for(;;){
    let step;
    try{step=await reader.read();}catch{throw new RequestError('Google Drive could not provide it. Try again.',502);}
    if(step.done)break;
    size+=step.value.byteLength;
    if(size>maxBytes){reader.cancel();throw tooLarge();}
    parts.push(step.value);
  }
  if(!size)throw new RequestError('the file is empty in Google Drive');
  return new File(parts,name);
}
