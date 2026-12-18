import {api,sendUploadPart} from '../api.js';
import {jsonRequest} from './forms.js';

const path='staff/library';
const remembered=(file,name,parent)=>'acs:library-upload:'+[name,file.size,file.lastModified,parent??''].join('|');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

// Uploads one file. Small files go in one request; larger ones in parts, three at a time.
// An interrupted large upload resumes from the parts already sent when the same file is chosen again.
export async function uploadFile(file,{parent=null,name=file.name,signal,progress=()=>{},maxFile,maxLarge}){
  if(!file.size)throw new Error('Choose a nonempty file.');
  if(file.size<=maxFile){
    const body=new FormData();
    body.set('file',name===file.name?file:new File([file],name,{type:file.type}));
    if(parent)body.set('parent',parent);
    return api(path,{method:'POST',body,signal});
  }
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
