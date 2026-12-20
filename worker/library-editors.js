import {afterResponse,formSettings} from './library-forms.js';
import {apply} from '../public/vendor/ot-text.js';
import {newSchedule,validSchedule} from '../public/schedule-calc.js';
import {RequestError} from './common.js';
import {json,payload} from './http.js';
import {teamStorage} from './team-storage.js';
import {notifyFollowers} from './library-comments.js';
import {indexSoon} from './library-search.js';
import {keepVersion,logEdited,logReverted,needsVersion,pruneVersions,versionRow} from './library-activity.js';

// Only web addresses, so opening a link can never run script or carry a password.
export function webLink(value){
  const address=typeof value==='string'?value.trim():'';
  let url;
  try{url=new URL(/^[a-z][a-z\d+.-]*:(?!\d)/i.test(address)?address:'https://'+address);}catch{throw new RequestError('Enter a valid web address.');}
  if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.href.length>4096)
    throw new RequestError('Enter an HTTP or HTTPS address without a username or password.');
  return url.href;
}
const text=(value,max)=>typeof value==='string'&&value.length<=max;
const list=(rows,max)=>Array.isArray(rows)&&rows.length>0&&rows.length<=max;
const conflict=()=>{throw new RequestError('The file changed or is unavailable. Keep a copy of your work and reopen it.',409);};
export function initialContent(kind,url){
  switch(kind){
    case 'link':return {url:webLink(url)};
    case 'document':case 'text':return {text:''};
    case 'spreadsheet':return {rows:Array.from({length:15},()=>Array(6).fill(''))};
    case 'presentation':return {slides:[{title:'',body:'',theme:'blue'}]};
    case 'form':return {description:'',questions:[{title:'',type:'text',required:false,options:''}]};
    case 'schedule':return newSchedule();
    default:throw new RequestError('Choose a valid file type.');
  }
}
function safeGrid(grid){
  if(!grid)return true;
  if(typeof grid!=='object'||Array.isArray(grid))return false;
  const safe=(object,depth=0)=>depth<14&&(!object||typeof object!=='object'||
    Object.entries(object).every(([key,value])=>!['__proto__','constructor','prototype'].includes(key)&&safe(value,depth+1)));
  if(!safe(grid))return false;
  if(!Object.keys(grid).every(k=>['styles','columns','heights','format','merges','freeze','filters'].includes(k)))return false;
  if(!Array.isArray(grid.filters)||!grid.filters.every(f=>f.name==='SHEET_FILTER_PLUGIN'&&text(f.data,100000)))return false;
  try{return grid.filters.every(f=>safe(JSON.parse(f.data)));}catch{return false;}
}
// A document's header, footer and page numbers, shown in Pages view, printing and Word copies.
const pageSetup=page=>page===undefined||Boolean(page)&&typeof page==='object'&&!Array.isArray(page)&&
  Object.keys(page).every(key=>['header','footer','numbers'].includes(key))&&(page.header===undefined||text(page.header,200))&&
  (page.footer===undefined||text(page.footer,200))&&(page.numbers===undefined||typeof page.numbers==='boolean');
// Saved charts: a type, a title and a cell range on one sheet, drawn from the current values.
function charts(list,sheets){
  if(list===undefined)return true;
  if(!Array.isArray(list)||list.length>10||new Set(list.map(c=>c?.id)).size!==list.length)return false;
  return list.every(c=>c&&typeof c==='object'&&Object.keys(c).every(k=>['id','type','title','sheet','r1','c1','r2','c2'].includes(k))&&
    typeof c.id==='string'&&/^[a-z0-9]{1,12}$/.test(c.id)&&['bar','line','pie'].includes(c.type)&&text(c.title??'',80)&&
    Number.isInteger(c.sheet)&&c.sheet>=0&&c.sheet<sheets&&[c.r1,c.r2].every(n=>Number.isInteger(n)&&n>=0&&n<1000)&&
    [c.c1,c.c2].every(n=>Number.isInteger(n)&&n>=0&&n<52)&&c.r1<=c.r2&&c.c1<=c.c2);
}
const inside=b=>[b.x,b.y,b.w,b.h].every(Number.isInteger)&&b.x>=0&&b.y>=0&&b.w>=16&&b.h>=16&&b.x+b.w<=960&&b.y+b.h<=540;
// Free text boxes and shapes on a slide, up to 20.
function boxes(list){
  if(list===undefined)return true;
  if(!Array.isArray(list)||list.length>20||new Set(list.map(b=>b?.id)).size!==list.length)return false;
  return list.every(b=>b&&typeof b==='object'&&typeof b.id==='string'&&/^[a-z0-9]{1,12}$/.test(b.id)&&inside(b)&&
    (b.color===undefined||/^#[0-9a-f]{6}$/i.test(b.color))&&
    (b.type==='text'?text(b.text,1000)&&(b.size===undefined||Number.isInteger(b.size)&&b.size>=10&&b.size<=120)&&Object.keys(b).every(k=>['id','type','x','y','w','h','text','size','color'].includes(k)):
     b.type==='shape'?['rect','ellipse'].includes(b.shape)&&Object.keys(b).every(k=>['id','type','x','y','w','h','shape','color'].includes(k)):false));
}
function layout(slide){
  if(slide.accent&&!/^#[0-9a-f]{6}$/i.test(slide.accent))return false;
  return !slide.layout||typeof slide.layout==='object'&&Object.entries(slide.layout).every(([key,b])=>
    /^(?:title|body|shape|image[2-8]?)$/.test(key)&&b&&[b.x,b.y,b.w,b.h].every(Number.isInteger)&&
    b.x>=0&&b.y>=0&&b.w>=16&&b.h>=16&&b.x+b.w<=960&&b.y+b.h<=540);
}
export const libraryMaxBytes=2000000;
export function valid(kind,value){
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  switch(kind){
    case 'document':return text(value.text,maxText)&&pageSetup(value.page)&&Object.keys(value).every(key=>key==='text'||key==='page');
    case 'spreadsheet':return cells(value.rows)&&safeGrid(value.grid)&&(value.sheet===undefined||text(value.sheet,60)&&value.sheet.trim()!=='')&&
      (value.sheets===undefined||list(value.sheets,19)&&new Set(value.sheets.map(tab=>tab?.id)).size===value.sheets.length&&value.sheets.every(tab=>
        tab&&typeof tab.id==='string'&&/^[A-Za-z0-9_-]{1,40}$/.test(tab.id)&&tab.id!=='main'&&text(tab.name,60)&&tab.name.trim()&&cells(tab.rows)&&safeGrid(tab.grid)))&&charts(value.charts,(value.sheets?.length??0)+1);
    case 'presentation':return list(value.slides,100)&&value.slides.every(s=>text(s?.title,200)&&layout(s)&&text(s.body,5000)&&['blue','paper','forest'].includes(s.theme)&&
      (s.notes===undefined||text(s.notes,5000))&&boxes(s.boxes));
    case 'schedule':return validSchedule(value);
    case 'link':return typeof value.url==='string';
    case 'form':return JSON.stringify(value)===JSON.stringify(initialContent('form'))||text(value.description,3000)&&list(value.questions,60)&&value.questions.every((q,i)=>
      text(q?.title,300)&&q.title.trim()&&typeof q.required==='boolean'&&['text','long','choice','date','email'].includes(q.type)&&text(q.options,3000)&&
      (q.type!=='choice'||choices(q).length>=2)&&(!q.when||Number.isInteger(q.when.index)&&q.when.index>=0&&q.when.index<i&&
        value.questions[q.when.index]?.type==='choice'&&Number.isInteger(q.when.choice)&&q.when.choice>=0&&q.when.choice<choices(value.questions[q.when.index]).length));
  }
}
const choices=q=>q.options.split('\n').map(v=>v.trim()).filter(Boolean);
// A sheet holds up to A1:AZ1000.
const cells=rows=>list(rows,1000)&&rows.every(row=>list(row,52)&&row.length===rows[0].length&&row.every(cell=>text(cell,4000)));
// With `ctx`, a storage total older than 15 minutes is used at once and recounted in the background,
// so a small edit never waits for a full bucket scan. Uploads still wait for an exact count.
export async function checkCapacity(env,bytes,ctx){
  const storage=await teamStorage(env,false,ctx).catch(()=>null);
  if(!storage)throw new RequestError('Could not verify available storage. Try again later.',503);
  if(bytes>storage.available)throw new RequestError('This change would exceed the 100 GB storage budget.',409);
}

// An uploaded text file keeps its original bytes, in its first version too.
const isUpload=key=>key.startsWith('staff-library-');
// Library documents hold up to a million characters. Uploaded text files open as text up to 600 KB.
const maxText=1000000,maxUploadText=600000,maxBytes=2000000;
export function attachment(name){
  return {'Content-Type':'application/octet-stream',
    'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16)),
    'Content-Security-Policy':"default-src 'none'; sandbox",'Cache-Control':'private, no-store'};
}
function notText(){throw new RequestError('This file cannot be edited as text. Download it instead.',415);}
function plainText(bytes){
  try{
    const value=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    if(value.length<=maxUploadText&&!value.includes('\0'))return value;
  }catch{/* Not text in a supported encoding. */}
  return notText();
}

export async function readContent(env,file){
  if(!file.object_key)return JSON.parse(file.content);
  const object=await env.MEDIA_BUCKET.get(file.object_key);
  if(!object)throw new RequestError('File contents are temporarily unavailable.',503);
  if(isUpload(file.object_key))return {text:plainText(await new Response(object.body).arrayBuffer())};
  return new Response(new Response(object.body).body.pipeThrough(new DecompressionStream('gzip'))).json();
}

export async function packContent(encoded,bytes){
  if(bytes<32768)return {objectKey:null,packed:null};
  return {objectKey:'staff-native-'+crypto.randomUUID(),
    packed:await new Response(new Blob([encoded]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()};
}

function editOperation(before,after){
  if(before===after)return '[]';
  let start=0,end=0;
  while(start<before.length&&before[start]===after[start])start++;
  while(end<Math.min(before.length,after.length)-start&&before.at(-1-end)===after.at(-1-end))end++;
  const remove=before.length-start-end,insert=after.slice(start,after.length-end);
  if(insert.length>8192)return 'null';
  return JSON.stringify([...(start?[start]:[]),...(remove?[{d:remove}]:[]),...(insert?[insert]:[])]);
}

export async function nativeFile(request,env,identity,file,ctx,access={role:'editor'}){
  const editable=(access.role==='editor'||access.role==='owner'),role=access.role;
  const db=env.DB,upload=!file.kind,prose=upload||file.kind==='document',kind=upload?'text':file.format||file.kind,owner=Boolean(identity.admin||identity.userId===file.creator);
  if(upload&&file.bytes>maxUploadText)notText();
  if(request.method==='GET'){
    const params=new URL(request.url).searchParams;
    if(params.has('responses')){
      if(!owner||file.kind!=='form')throw new RequestError('Only the form owner and administrators can review responses.',403);
      const before=Number(params.get('before'))||Number.MAX_SAFE_INTEGER;
      const {results}=await db.prepare('SELECT id,submitted_at,answers FROM staff_library_responses WHERE file_id=? AND id<? ORDER BY id DESC LIMIT 51').bind(file.id,before).all();
      const settings=params.has('before')?undefined:await formSettings(db,file.id);
      return json({rows:results.slice(0,50).map(row=>({...row,answers:JSON.parse(row.answers)})),more:results.length>50,settings});
    }
    if(params.has('version')){
      const version=await versionRow(db,file.id,Number(params.get('version')));
      return json({kind,name:file.name,revision:file.revision,editable:false,edited_at:version.edited_at,content:await readContent(env,version)});
    }
    if(params.has('edit')&&params.get('since')===String(file.revision))return json({revision:file.revision});
    const data={kind,name:file.name,revision:file.revision};
    if(params.has('since')&&prose){
      const from=Number(params.get('since'));
      if(Number.isSafeInteger(from)&&from>=0&&file.revision-from<=32){
        const history=await db.prepare('SELECT op FROM library_text_changes WHERE file_id=? AND revision>? AND revision<=? ORDER BY revision').bind(file.id,from,file.revision).all();
        data.ops=history.results.map(entry=>JSON.parse(entry.op));
        if(params.has('delta')&&params.has('edit')&&data.ops.length===file.revision-from&&data.ops.every(Array.isArray))
          return json({...data,editable,role,owner});
      }
    }
    data.content=await readContent(env,file);
    if(params.has('edit'))return json({...data,editable,role,owner});
    // Browsers and desktops open this shortcut format.
    if(kind==='link')return new Response('[InternetShortcut]\r\nURL='+data.content.url+'\r\n',{headers:attachment(file.name+'.url')});
    if(kind==='text')return new Response(data.content.text,{headers:attachment(file.name)});
    return new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json','Content-Disposition':'attachment; filename="ACS-file.json"'}});
  }
  const body=await payload(request,maxBytes+100000);
  if(body.revision!==file.revision)conflict();
  if(request.method==='POST'&&file.kind==='form'){
    const questions=(await readContent(env,file)).questions;
    if(!Array.isArray(body.answers)||body.answers.length!==questions.length)throw new RequestError('Check your responses.');
    const answers=questions.map((q,i)=>{
      const answer=body.answers[i];
      if(q.when&&body.answers[q.when.index]!==choices(questions[q.when.index])[q.when.choice]){
        if(answer!=='')throw new RequestError('Hidden questions cannot receive an answer.');
        return [q.title,''];
      }
      if((q.type==='email'&&answer&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(answer))||!q.title.trim()||!text(answer,4000)||(q.required&&!answer.trim())||(q.type==='choice'&&answer&&!choices(q).includes(answer))||
        (q.type==='date'&&answer&&!/^\d{4}-\d{2}-\d{2}$/.test(answer)))throw new RequestError('Check question '+(i+1)+'.');
      return [q.title,answer];
    });
    const encoded=JSON.stringify(answers);
    await checkCapacity(env,new TextEncoder().encode(encoded).length,ctx);
    const submitted=Date.now();
    const result=await db.prepare(`INSERT INTO staff_library_responses(file_id,submitted_at,answers)
      SELECT id,?,? FROM staff_library WHERE id=? AND revision=? AND trashed_at IS NULL`).bind(submitted,encoded,file.id,file.revision).run();
    if(!result.meta.changes)conflict();
    ctx?.waitUntil?.(afterResponse(env,ctx,file,questions,answers,submitted).catch(error=>console.error('Form follow-up failed',error.name)));
    return json({ok:true},201);
  }
  if(request.method!=='PATCH')throw new RequestError('Unsupported action.',405);
  const version=body.version===undefined?null:await versionRow(db,file.id,body.version);
  if(version)body.content=await readContent(env,version);
  const current=prose?await readContent(env,file):null,before=current?.text??null;
  if(before!==null&&!version&&Array.isArray(body.op)){
    let count=0;
    if(body.op.length>3||!body.op.every(part=>{
      if(typeof part==='string')return part.length>0;
      const n=typeof part==='number'?part:part?.d;
      return Number.isSafeInteger(n)&&n>0&&(count+=n)<=before.length;
    }))throw new RequestError('Invalid document change.');
    try{body.content={text:apply(before,body.op),...(current.page?{page:current.page}:{})};}catch{throw new RequestError('Invalid document change.');}
    // Page settings travel beside the text change; null removes them.
    if(body.page===null)delete body.content.page;
    else if(body.page!==undefined)body.content.page=body.page;
  }
  const pageChanged=prose&&JSON.stringify(current?.page??null)!==JSON.stringify(body.content?.page??null);
  if(kind==='link')body.content={url:webLink(body.content?.url)};
  if(!valid(prose?'document':kind,body.content))throw new RequestError('Check the file contents and limits. Forms need a title for every question and at least two options per choice question.');
  const encoded=JSON.stringify(body.content),bytes=new TextEncoder().encode(encoded).length;
  if(bytes>maxBytes)throw new RequestError('This file is too large. Export a copy and shorten the content.');
  // A page settings change has no text operation, so collaborators reload the whole document.
  const op=prose?(pageChanged?'null':editOperation(before,body.content.text)):null;
  const {objectKey,packed}=await packContent(encoded,bytes);
  const modified=Date.now(),user=identity.userId;
  // A link has no autosave, so every earlier address is worth keeping.
  // Updating from the Google file it came from replaces everything, so the file as it was is kept too.
  const keeping=upload||kind==='link'||Boolean(version&&file.revision)||body.refresh===true||needsVersion(file,user,bytes,modified);
  const delta=(packed?.byteLength??bytes)-(keeping?0:file.packed_bytes??(objectKey?0:file.bytes));
  if(delta>0)await checkCapacity(env,delta,ctx);
  if(packed)await env.MEDIA_BUCKET.put(objectKey,packed);
  // Never overwrite an existing object. Only the winning revision may retire it.
  const results=await db.batch([...(keeping?[keepVersion(db,file,modified)]:[]),db.prepare(`UPDATE staff_library SET kind=coalesce(kind,'document'),format=CASE WHEN kind IS NULL THEN 'text' ELSE format END,digest=NULL,content=?,bytes=?,object_key=?,packed_bytes=?,edit_op=?,modified_at=?,modified_by=?,edited_at=?,edited_by=?,revision=revision+1
    WHERE id=? AND revision=? AND trashed_at IS NULL`).bind(objectKey?null:encoded,bytes,objectKey,packed?.byteLength??null,op,modified,user,modified,user,file.id,file.revision),
    version?logReverted(db,user,file.id,version.edited_at,modified):logEdited(db,user,file.id,modified),
    ...(body.refresh===true?[db.prepare('UPDATE library_sources SET updated_at=? WHERE file_id=?').bind(modified,file.id)]:[])]);
  if(!results[Number(keeping)].meta.changes){
    if(objectKey)await env.MEDIA_BUCKET.delete(objectKey);
    conflict();
  }
  // Tell people following the file, at most once an hour each. Never delays the save.
  ctx?.waitUntil?.(notifyFollowers(env,ctx,file,identity).catch(()=>{}));
  ctx?.waitUntil?.(indexSoon(env,file.id).catch(()=>{}));
  if(keeping)await pruneVersions(env,file.id).catch(()=>{});
  else if(file.object_key)await env.MEDIA_BUCKET.delete(file.object_key).catch(()=>{});
  return json({revision:file.revision+1,bytes,modified_at:modified});
}
