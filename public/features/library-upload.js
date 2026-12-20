import {api,sendUploadPart} from '../api.js';
import {jsonRequest} from './forms.js';

const path='staff/library';
const remembered=(file,name,parent)=>'acs:library-upload:'+[name,file.size,file.lastModified,parent??''].join('|');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

// Uploads one file. Small files go in one request; larger ones in parts, three at a time.
// An interrupted large upload resumes from the parts already sent when the same file is chosen again.
// With `drive` (an administrator connected Google Drive), files over the simple limit go to Drive instead.
// `source` is the Google link the file was imported from, kept with it.
export async function uploadFile(file,{source=null,...options}){
  const result=await sendFile(file,{...options,source});
  // A PDF's words are read here, since the Worker cannot, so search finds what is inside it.
  if(result?.id&&/\.pdf$/i.test(options.name??file.name))import('./library-pdf-text.js').then(m=>m.indexUploadedPdf(file,result.id)).catch(()=>{});
  // A file sent in parts is made at the end, so its source is recorded after it.
  if(source&&file.size>options.maxFile&&result?.id)
    await api(path+'/'+result.id,jsonRequest('PUT',{action:'source',link:source})).catch(()=>{});
  return result;
}
async function sendFile(file,{parent=null,name=file.name,signal,progress=()=>{},maxFile,maxLarge,drive=null,source=null}){
  if(!file.size)throw new Error('Choose a nonempty file.');
  if(file.size<=maxFile){
    const body=new FormData();
    body.set('file',name===file.name?file:new File([file],name,{type:file.type}));
    if(parent)body.set('parent',parent);
    if(source)body.set('source',source);
    return api(path,{method:'POST',body,signal});
  }
  if(drive?.connected)return driveUpload(file,{parent,name,signal,progress,max:drive.max});
  if(!maxLarge||file.size>maxLarge)throw new Error('Files can be up to '+Math.round((maxLarge||maxFile)/1073741824*10)/10+' GB.');
  const key=remembered(file,name,parent);
  let info=null;
  try{
    const saved=JSON.parse(localStorage.getItem(key)??'null');
    if(saved?.id)info=await api(path+'?upload='+saved.id,{signal}).catch(error=>{if(signal?.aborted)throw error;return null;});
  }catch(error){if(signal?.aborted)throw error;}
  if(!info||info.size!==file.size){
    info=await api(path+'?upload=new',{...jsonRequest('POST',{name,size:file.size,parent}),signal});
    try{localStorage.setItem(key,JSON.stringify({id:info.id}));}catch{}
  }
  const total=Math.ceil(file.size/info.partSize),done=new Set(info.done);
  const waiting=Array.from({length:total},(_,i)=>i+1).filter(part=>!done.has(part));
  let sent=[...done].reduce((sum,part)=>sum+Math.min(info.partSize,file.size-(part-1)*info.partSize),0);
  const report=()=>progress(Math.min(99,Math.floor(sent/file.size*100)));
  report();
  async function worker(){
    while(waiting.length){
      if(signal?.aborted)throw signal.reason??new Error('Upload cancelled.');
      const part=waiting.shift(),start=(part-1)*info.partSize,blob=file.slice(start,Math.min(file.size,start+info.partSize));
      for(let attempt=0;;attempt++){
        try{await sendUploadPart(path+'?upload='+info.id+'&part='+part,blob,signal);break;}
        catch(error){
          // A lost connection or a busy server gets a few tries; a refusal does not.
          if(signal?.aborted||error.status&&error.status<500&&error.status!==429||attempt>=4)throw error;
          await pause(1000*2**attempt);
        }
      }
      sent+=blob.size;report();
    }
  }
  await Promise.all(Array.from({length:Math.min(3,waiting.length)},worker));
  const result=await api(path+'?upload='+info.id+'&complete=1',{...jsonRequest('POST',{}),signal});
  try{localStorage.removeItem(key);}catch{}
  progress(100);
  return result;
}

// Sends a large file straight to the connected Google Drive in parts. The Worker starts the upload, says how much
// Google has when the browser cannot read it, and makes the Library file at the end. Choosing the same file again
// after an interruption continues from what Google already has.
async function driveUpload(file,{parent,name,signal,progress,max}){
  if(max&&file.size>max)throw new Error('Files can be up to '+Math.round(max/1e9)+' GB.');
  const key=remembered(file,name,parent)+'|drive';
  let info=null;
  try{
    const saved=JSON.parse(localStorage.getItem(key)??'null');
    if(saved?.id)info=await api(path+'?upload='+saved.id,{signal}).catch(error=>{if(signal?.aborted)throw error;return null;});
  }catch(error){if(signal?.aborted)throw error;}
  if(!info?.drive||info.size!==file.size){
    info=await api(path+'?upload=new',{...jsonRequest('POST',{name,size:file.size,parent,type:file.type,drive:true}),signal});
    try{localStorage.setItem(key,JSON.stringify({id:info.id}));}catch{}
  }
  const status=async()=>(await api(path+'?upload='+info.id,{signal})).received;
  let offset=info.received??0,failures=0;
  const report=()=>progress(Math.min(99,Math.floor(offset/file.size*100)));
  report();
  while(offset<file.size){
    if(signal?.aborted)throw signal.reason??new Error('Upload cancelled.');
    const end=Math.min(file.size,offset+info.chunk);
    let response=null;
    try{response=await fetch(info.drive,{method:'PUT',headers:{'Content-Range':'bytes '+offset+'-'+(end-1)+'/'+file.size},body:file.slice(offset,end),signal});}
    catch(error){if(signal?.aborted)throw error;}
    if(response?.ok){offset=file.size;break;}
    if(response?.status===308){
      failures=0;
      const range=response.headers.get('range')?.match(/bytes=0-(\d+)/);
      offset=range?Number(range[1])+1:await status();
      report();continue;
    }
    // A lost connection or a busy Google gets a few tries, then picks up from what arrived.
    if(response&&response.status<500&&response.status!==429)throw new Error(response.status===404||response.status===410?'This upload expired. Choose the file again to start over.':'Google Drive refused the file.');
    if(++failures>5)throw new Error('Google Drive could not be reached. Choose the file again to continue the upload.');
    await pause(1000*2**failures);
    offset=await status();report();
  }
  const result=await api(path+'?upload='+info.id+'&complete=1',{...jsonRequest('POST',{}),signal});
  try{localStorage.removeItem(key);}catch{}
  progress(100);
  return result;
}
