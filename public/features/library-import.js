import {api} from '../api.js';
import {jsonRequest} from './forms.js';
import {officeKind,baseName,readWord,readWorkbook,readPresentation,readCsv,blocksToMarkdown,fitRows,fitSlides,fitWorkbook,limits} from '../office-import.js';
import {openZip} from '../unzip.js';
import {uploadFile} from './library-upload.js';

const path='staff/library';
const skip=name=>/(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini)(\/|$)|(^|\/)\._/.test(name);
// Google Takeout puts Drive under Takeout/Drive. Start the folders below it.
const takeout=names=>names.every(name=>/^Takeout\/Drive\//.test(name))?'Takeout/Drive/':names.every(name=>/^Takeout\//.test(name))?'Takeout/':'';
const freeName=(name,taken)=>{
  if(!taken.has(name.toLowerCase()))return name;
  const dot=name.lastIndexOf('.'),[stem,ext]=dot>0&&!/\s/.test(name.slice(dot))?[name.slice(0,dot),name.slice(dot)]:[name,''];
  for(let i=2;;i++){const next=stem+' ('+i+')'+ext;if(!taken.has(next.toLowerCase()))return next;}
};

// Converts one Office or CSV file into what a new Library file holds. Pictures are uploaded beside it first.
export async function convertFile(name,bytes,{parent,signal,upload}){
  const kind=officeKind(name),notes=[];
  if(kind==='document'){
    const {blocks,pictures,page}=await readWord(bytes);
    const ids=await uploadPictures(pictures,baseName(name),{parent,signal,upload,notes});
    let text=blocksToMarkdown(blocks,ids);
    if(text.length>limits.text){text=text.slice(0,limits.text);notes.push('the document was shortened to '+limits.text.toLocaleString()+' characters');}
    return [{kind,name:baseName(name),content:{text,...(page?{page}:{})},notes}];
  }
  if(kind==='presentation'){
    const {slides,pictures}=await readPresentation(bytes);
    const used=new Map([...pictures].filter(([path])=>slides.slice(0,limits.slides).some(slide=>slide.images[0]===path)));
    const ids=await uploadPictures(used,baseName(name),{parent,signal,upload,notes});
    return [{kind,name:baseName(name),content:{slides:fitSlides(slides,ids,notes)},notes:[...new Set(notes)]}];
  }
  if(kind==='spreadsheet'){
    if(/\.(csv|tsv)$/i.test(name)){
      const text=new TextDecoder().decode(bytes);
      return [{kind,name:baseName(name),content:{rows:fitRows(readCsv(text,/\.tsv$/i.test(name)?'\t':undefined),notes)},notes}];
    }
    const {sheets,styles}=await readWorkbook(bytes);
    return [{kind,name:baseName(name),content:fitWorkbook(sheets,notes,styles),notes}];
  }
  throw new Error('Only Word, Excel, PowerPoint and CSV files can be converted.');
}
async function uploadPictures(pictures,stem,{parent,signal,upload,notes}){
  const ids=new Map();
  let index=0;
  for(const [path,picture] of pictures){
    if(++index>40){notes.push('only the first 40 pictures were imported');break;}
    try{
      const ext=picture.name.split('.').pop();
      const result=await upload(new File([picture.bytes],stem+' picture '+index+'.'+ext,{type:picture.type}),parent,signal);
      ids.set(path,result.id);
    }catch{notes.push('some pictures could not be imported');}
  }
  return ids;
}

// Imports files and ZIP archives into a folder, keeping the folders inside archives.
// `convert` turns Office and CSV files into Library files; otherwise they are uploaded as they are.
export async function importFiles(files,{parent,convert=true,signal,progress=()=>{},names=()=>[],maxFile,maxLarge}){
  const report={created:[],folders:0,links:0,failed:[],notes:[]};
  const takenIn=new Map();
  const taken=(folder,kind)=>{
    const key=(folder??'')+'/'+(kind??'upload');
    if(!takenIn.has(key))takenIn.set(key,new Set(names(folder,kind).map(name=>name.toLowerCase())));
    return takenIn.get(key);
  };
  async function upload(file,folder,stop){
    const set=taken(folder,null);
    for(let attempt=0;;attempt++){
      const name=freeName(file.name,set);
      try{
        const result=await uploadFile(file,{parent:folder,name,signal:stop,maxFile,maxLarge,progress:percent=>{if(file.size>maxFile)progress('Uploading '+name+' · '+percent+'%');}});
        set.add(name.toLowerCase());
        return {...result,name};
      }catch(error){if(error.status!==409||attempt>4)throw error;set.add(name.toLowerCase());}
    }
  }
  async function create(entry,folder){
    const set=taken(folder,entry.kind);
    for(let attempt=0;;attempt++){
      const name=freeName(entry.name.slice(0,170),set);
      try{
        const result=await api(path,{...jsonRequest('POST',{name,parent:folder,kind:entry.kind,...(entry.url?{url:entry.url}:{content:entry.content})}),signal});
        set.add(name.toLowerCase());
        return {...result,name};
      }catch(error){if(error.status!==409||attempt>4)throw error;set.add(name.toLowerCase());}
    }
  }
  const folders=new Map();
  async function folderFor(dirs){
    let current=parent;
    for(let i=0;i<dirs.length;i++){
      const key=dirs.slice(0,i+1).join('/');
      if(!folders.has(key)){
        const set=taken(current,'folder'),name=dirs[i].slice(0,170);
        // Reuse a folder of the same name that this import made or that is already there.
        const existing=names(current,'folder',true).find(row=>row.name.toLowerCase()===name.toLowerCase());
        let id=existing?.id;
        if(!id){
          const result=await api(path,{...jsonRequest('POST',{name:freeName(name,set),parent:current}),signal});
          set.add(name.toLowerCase());id=result.id;report.folders++;
        }
        folders.set(key,id);
      }
      current=folders.get(key);
    }
    return current;
  }
  async function one(name,read,folder,label){
    try{
      if(convert&&officeKind(name)){
        const bytes=await read();
        for(const entry of await convertFile(name,bytes,{parent:folder,signal,upload:(file,at,stop)=>upload(file,at,stop??signal)})){
          const result=await create(entry,folder);
          report.created.push({id:result.id,name:result.name,revision:0});
          if(entry.notes.length)report.notes.push(result.name+': '+[...new Set(entry.notes)].join(', '));
        }
      }else{
        const bytes=await read();
        const result=await upload(new File([bytes],name.split('/').pop()),folder,signal);
        report.created.push({id:result.id,name:result.name,revision:0});
      }
    }catch(error){if(signal?.aborted)throw error;report.failed.push(label+' — '+error.message);}
  }
  let done=0;
  const total=files.length;
  for(const file of files){
    if(signal?.aborted)break;
    if(file instanceof Blob&&/\.zip$/i.test(file.name)){
      let zip;
      try{zip=await openZip(file);}catch(error){report.failed.push(file.name+' — '+error.message);continue;}
      const entries=zip.entries.filter(entry=>!entry.dir&&!skip(entry.name));
      const prefix=takeout(entries.map(entry=>entry.name));
      for(const [i,entry] of entries.entries()){
        if(signal?.aborted)break;
        const relative=entry.name.slice(prefix.length),parts=relative.split('/').filter(Boolean);
        progress('Importing '+file.name+' · '+(i+1)+' of '+entries.length+' · '+parts.at(-1));
        // Entries are read into memory to upload, so very large ones inside an archive are left for a direct upload.
        if(entry.size>Math.min(maxLarge??maxFile,500_000_000)){report.failed.push(relative+' — too large to upload from inside an archive; extract it and upload it directly');continue;}
        let folder;
        try{folder=await folderFor(parts.slice(0,-1));}catch(error){report.failed.push(relative+' — '+error.message);continue;}
        await one(parts.at(-1),()=>zip.read(entry),folder,relative);
      }
    }else{
      progress('Importing '+(++done)+' of '+total+' · '+file.name);
      // A folder picked with webkitdirectory keeps its folders too.
      const parts=(file.relativePath||file.webkitRelativePath||file.name).split('/').filter(Boolean);
      let folder=parent;
      try{folder=await folderFor(parts.slice(0,-1));}catch(error){report.failed.push(file.name+' — '+error.message);continue;}
      if(!file.google){await one(parts.at(-1),async()=>new Uint8Array(await file.arrayBuffer()),folder,parts.join('/'));continue;}
      // Files from Google Drive download here, unless Google Drive keeps them and sends a link (large photos and videos).
      let got;
      try{got=await file.google();}catch(error){if(signal?.aborted)throw error;report.failed.push(parts.join('/')+' — '+error.message);continue;}
      if(!got.url){await one(parts.at(-1),async()=>got.bytes,folder,parts.join('/'));continue;}
      try{
        const result=await create({kind:'link',name:parts.at(-1),url:got.url},folder);
        report.created.push({id:result.id,name:result.name,revision:0});report.links++;
      }catch(error){if(signal?.aborted)throw error;report.failed.push(parts.join('/')+' — '+error.message);}
    }
  }
  return report;
}

// Google Drive links shared as "Anyone with the link". The Worker fetches from Google, since browsers cannot.
const googleExt={document:'.docx',spreadsheet:'.xlsx',presentation:'.pptx',drawing:'.png'};
const googleUrl=(link,download)=>'/api/'+path+'?google='+encodeURIComponent(link)+(download?'&download=1':'');
async function googleBytes(link,signal){
  const response=await fetch(googleUrl(link,true),{cache:'no-store',signal});
  if(!response.ok){
    const body=await response.json().catch(()=>null);
    throw Object.assign(new Error(body?.error||'Google Drive could not provide it.'),{status:response.status});
  }
  // Large photos and videos stay in Google Drive and come back as a link to them.
  if(response.headers.get('x-google-link')){
    const {link:url,name}=await response.json();
    return {name:name||'Google file',url};
  }
  const name=decodeURIComponent(response.headers.get('x-file-name')||'')||'Google file';
  const bytes=new Uint8Array(await response.arrayBuffer());
  if(!bytes.length)throw new Error('the file is empty in Google Drive');
  return {name,bytes};
}
// Describes a pasted link: a file, or a folder with its items one level down.
export const describeGoogle=(link,signal)=>api(path+'?google='+encodeURIComponent(link),{signal});

// Files to hand to importFiles. A single file is downloaded now, since only Google knows its name.
// A folder's files download one at a time as they are imported, under the folder's own name.
export async function googleFiles(found,{recursive,signal,progress=()=>{}}){
  if(found.type!=='folder'){
    progress('Downloading from Google Drive…');
    const got=await googleBytes(found.link,signal);
    return {files:[got.url?{name:got.name,relativePath:got.name,size:0,google:async()=>got}:new File([got.bytes],got.name)],skipped:[]};
  }
  const files=[],skipped=[],seen=new Set();
  async function walk(folder,trail){
    if(seen.has(folder.link))return;
    seen.add(folder.link);
    for(const item of folder.items){
      if(signal?.aborted)return;
      if(item.type==='folder'){
        if(!recursive)continue;
        if(files.length>=5000)return;
        progress('Reading '+[...trail,item.name].join(' › ')+'…');
        try{await walk(await describeGoogle(item.link,signal),[...trail,item.name]);}
        catch(error){if(signal?.aborted)throw error;skipped.push([...trail,item.name].join('/')+' — '+error.message);}
        continue;
      }
      if(item.type==='form'){skipped.push([...trail,item.name].join('/')+' — Google Forms cannot be copied out of Google');continue;}
      const ext=googleExt[item.type],name=ext&&!item.name.toLowerCase().endsWith(ext)?item.name+ext:item.name;
      files.push({name,relativePath:[...trail,name].join('/'),size:0,google:()=>googleBytes(item.link,signal)});
    }
  }
  progress('Reading '+found.name+'…');
  await walk(found,[found.name]);
  return {files,skipped};
}
