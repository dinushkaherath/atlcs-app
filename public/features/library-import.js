import {api} from '../api.js';
import {jsonRequest} from './forms.js';
import {officeKind,baseName,readWord,readWorkbook,readPresentation,readCsv,blocksToMarkdown,fitRows,fitSlides,fitWorkbook,limits} from '../office-import.js';
import {openZip} from '../unzip.js';
import {uploadFile} from './library-upload.js';
import {writeTabs} from '../document-tabs.js';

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
// A Google Doc with tabs carries a loader for each tab's own Word copy (see `tabbed`); they become Library tabs.
export async function convertFile(name,bytes,{parent,signal,upload}){
  const kind=officeKind(name),notes=[];
  if(kind==='document'){
    const {blocks,pictures,page}=await readWord(bytes);
    let text=null;
    const parts=await tabbed.get(bytes)?.().catch(error=>{if(signal?.aborted)throw error;notes.push('its tabs could not be read separately, so they are in one tab');return null;});
    if(parts){
      const tabs=[];
      let first=1;
      for(const part of parts){
        const word=await readWord(part.bytes);
        const ids=await uploadPictures(word.pictures,baseName(name),{parent,signal,upload,notes,first});
        first+=Math.min(word.pictures.size,40);
        tabs.push({id:Math.random().toString(36).slice(2,8)||'t',title:part.title||'Tab '+(tabs.length+1),text:blocksToMarkdown(word.blocks,ids)});
      }
      // Google answers every tab with the whole document when it does not export tabs one at a time.
      if(new Set(tabs.map(tab=>tab.text)).size>1)text=writeTabs(tabs);
    }
    if(text===null)text=blocksToMarkdown(blocks,await uploadPictures(pictures,baseName(name),{parent,signal,upload,notes}));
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
// `first` numbers the pictures on from an earlier tab, so pictures in different tabs never share a name.
async function uploadPictures(pictures,stem,{parent,signal,upload,notes,first=1}){
  const ids=new Map();
  let index=first-1;
  for(const [path,picture] of pictures){
    if(++index-first>=40){notes.push('only the first 40 pictures of each tab were imported');break;}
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
// `parallel` files are imported at once. With `skipExisting`, a file whose name is already in a folder that
// was there before this import is left alone, so importing the same folder again finishes an earlier import.
// `sources` maps a folder path inside the import ("A/B") to the Google folder link it came from.
export async function importFiles(files,{parent,convert=true,signal,progress=()=>{},names=()=>[],maxFile,maxLarge,drive=null,skipExisting=false,parallel=1,sources=null}){
  const report={created:[],folders:0,links:0,failed:[],notes:[],existing:0};
  const takenIn=new Map();
  const taken=(folder,kind)=>{
    const key=(folder??'')+'/'+(kind??'upload');
    if(!takenIn.has(key))takenIn.set(key,new Set(names(folder,kind).map(name=>name.toLowerCase())));
    return takenIn.get(key);
  };
  // Holds a free name while its request is out, so files imported at the same time never pick the same one.
  async function named(set,base,send){
    for(let attempt=0;;attempt++){
      const name=freeName(base,set),lower=name.toLowerCase();
      set.add(lower);
      try{return {...await send(name),name};}
      catch(error){if(error.status!==409||attempt>4){set.delete(lower);throw error;}}
    }
  }
  const upload=(file,folder,stop,source=null)=>named(taken(folder,null),file.name,name=>uploadFile(file,{parent:folder,name,signal:stop,maxFile,maxLarge,drive,source,
    progress:percent=>{if(file.size>maxFile)progress('Uploading '+name+' · '+percent+'%');}}));
  const create=(entry,folder,source=null)=>named(taken(folder,entry.kind),entry.name.slice(0,170),name=>
    api(path,{...jsonRequest('POST',{name,parent:folder,kind:entry.kind,...(entry.url?{url:entry.url}:{content:entry.content}),...(source?{source}:{})}),signal}));
  // Folders this import made, whose contents are all new.
  const fresh=new Set(),folders=new Map();
  function folderFor(dirs){
    let at=Promise.resolve(parent);
    for(let i=0;i<dirs.length;i++){
      const key=dirs.slice(0,i+1).join('/');
      if(!folders.has(key)){
        const name=dirs[i].slice(0,170);
        const made=at.then(async current=>{
          // Reuse a folder of the same name that this import made or that is already there.
          const existing=fresh.has(current)?null:names(current,'folder',true).find(row=>row.name.toLowerCase()===name.toLowerCase());
          if(existing)return existing.id;
          const set=taken(current,'folder');
          const source=sources?.get(key);
          const result=await api(path,{...jsonRequest('POST',{name:freeName(name,set),parent:current,...(source?{source}:{})}),signal});
          set.add(name.toLowerCase());fresh.add(result.id);report.folders++;
          return result.id;
        });
        made.catch(()=>folders.delete(key));
        folders.set(key,made);
      }
      at=folders.get(key);
    }
    return at;
  }
  // What a folder held before this import touched it, and how often each name has come up in it since.
  const before=new Map(),seen=new Map();
  const kinds=[null,'document','spreadsheet','presentation','link'];
  function already(folder,name,google){
    if(!skipExisting||fresh.has(folder))return false;
    if(!before.has(folder))before.set(folder,new Map(kinds.map(kind=>[kind,new Set(names(folder,kind).map(item=>item.toLowerCase()))])));
    const kind=convert&&officeKind(name)?officeKind(name):null,base=(kind?baseName(name):name).slice(0,170);
    const key=folder+'/'+kind+'/'+base.toLowerCase(),count=(seen.get(key)??0)+1;
    seen.set(key,count);
    // The second file with a name was imported as “name (2)”, and so on.
    const dot=base.lastIndexOf('.'),[stem,ext]=!kind&&dot>0&&!/\s/.test(base.slice(dot))?[base.slice(0,dot),base.slice(dot)]:[base,''];
    const expected=(count===1?base:stem+' ('+count+')'+ext).toLowerCase(),held=before.get(folder);
    // Large Google photos and videos used to arrive as links, and now as files that may have gained an extension.
    return held.get(kind).has(expected)||!kind&&google&&(held.get('link').has(expected)||!ext&&['.mov','.mp4','.webm','.jpg','.png','.heic'].some(add=>held.get(null).has(expected+add)));
  }
  async function one(name,read,folder,label,source=null){
    try{
      if(convert&&officeKind(name)){
        const bytes=await read();
        for(const entry of await convertFile(name,bytes,{parent:folder,signal,upload:(file,at,stop)=>upload(file,at,stop??signal)})){
          const result=await create(entry,folder,source);
          report.created.push({id:result.id,name:result.name,revision:0});
          if(entry.notes.length)report.notes.push(result.name+': '+[...new Set(entry.notes)].join(', '));
        }
      }else{
        const bytes=await read();
        const result=await upload(new File([bytes],name.split('/').pop()),folder,signal,source);
        report.created.push({id:result.id,name:result.name,revision:0});
      }
    }catch(error){if(signal?.aborted)throw error;report.failed.push(label+' — '+error.message);}
  }
  async function linkTo(url,name,folder,label,source=null){
    try{
      const result=await create({kind:'link',name,url},folder,source);
      report.created.push({id:result.id,name:result.name,revision:0});report.links++;
    }catch(error){if(signal?.aborted)throw error;report.failed.push(label+' — '+error.message);}
  }
  // Files from Google Drive. Files that stay as they are, the Worker copies straight from Google.
  async function fromGoogle(file,name,folder,label){
    if(file.link&&!(convert&&officeKind(name))){
      try{
        const result=await retry(()=>named(taken(folder,null),name,free=>api(path,{...jsonRequest('POST',{google:file.link,name:free,parent:folder}),signal})),signal);
        if(!result.google_link){report.created.push({id:result.id,name:result.name,revision:0});return;}
        // Older Workers answer a large photo or video with a link to make.
        taken(folder,null).delete(result.name.toLowerCase());
        return linkTo(result.google_link.link,name,folder,label,file.link);
      }catch(error){
        if(signal?.aborted)throw error;
        // Too large for one request: download it here and upload it in parts.
        if(error.status!==413){report.failed.push(label+' — '+error.message);return;}
      }
    }
    let got;
    try{got=await file.google();}catch(error){if(signal?.aborted)throw error;report.failed.push(label+' — '+error.message);return;}
    const source=file.link??file.source??null;
    if(got.url)return linkTo(got.url,name,folder,label,source);
    return one(name,async()=>got.bytes,folder,label,source);
  }
  // Every file to import, with the folders it goes in.
  const tasks=[];
  for(const file of files){
    if(signal?.aborted)break;
    if(file instanceof Blob&&/\.zip$/i.test(file.name)){
      let zip;
      try{zip=await openZip(file);}catch(error){report.failed.push(file.name+' — '+error.message);continue;}
      const entries=zip.entries.filter(entry=>!entry.dir&&!skip(entry.name));
      const prefix=takeout(entries.map(entry=>entry.name));
      for(const entry of entries){
        const relative=entry.name.slice(prefix.length),parts=relative.split('/').filter(Boolean);
        // Entries are read into memory to upload, so very large ones inside an archive are left for a direct upload.
        if(entry.size>Math.min(maxLarge??maxFile,500_000_000)){report.failed.push(relative+' — too large to upload from inside an archive; extract it and upload it directly');continue;}
        tasks.push({name:parts.at(-1),dirs:parts.slice(0,-1),label:relative,run:folder=>one(parts.at(-1),()=>zip.read(entry),folder,relative)});
      }
    }else{
      // A folder picked with webkitdirectory keeps its folders too.
      const parts=(file.relativePath||file.webkitRelativePath||file.name).split('/').filter(Boolean),name=parts.at(-1),label=parts.join('/');
      tasks.push({name,dirs:parts.slice(0,-1),label,google:Boolean(file.google),run:folder=>file.google
        ?fromGoogle(file,name,folder,label)
        :one(name,async()=>{const bytes=new Uint8Array(await file.arrayBuffer());if(tabbed.has(file))tabbed.set(bytes,tabbed.get(file));return bytes;},folder,label,file.source??null)});
    }
  }
  let next=0,done=0;
  const total=tasks.length;
  const tell=name=>progress('Importing '+Math.min(total,done+1)+' of '+total+(report.existing?' · '+report.existing+' already there':'')+' · '+name);
  async function lane(){
    while(next<total&&!signal?.aborted){
      const task=tasks[next++];
      tell(task.name);
      let folder;
      try{folder=await folderFor(task.dirs);}
      catch(error){if(signal?.aborted)return;report.failed.push(task.label+' — '+error.message);done++;continue;}
      if(already(folder,task.name,task.google))report.existing++;
      else try{await task.run(folder);}catch(error){if(signal?.aborted)return;throw error;}
      done++;
    }
  }
  await Promise.all(Array.from({length:Math.max(1,Math.min(parallel,total))},lane));
  return report;
}

// Google answers busy or briefly fails when many files are fetched; try again after a pause.
async function retry(work,signal){
  for(let attempt=0;;attempt++){
    try{return await work();}
    catch(error){
      if(signal?.aborted||attempt>=3||![429,500,502,503,504].includes(error.status))throw error;
      await new Promise(resolve=>setTimeout(resolve,2000*2**attempt));
    }
  }
}

// Google Drive links shared as "Anyone with the link". The Worker fetches from Google, since browsers cannot.
const googleExt={document:'.docx',spreadsheet:'.xlsx',presentation:'.pptx',drawing:'.png'};
const googleUrl=(link,download)=>'/api/'+path+'?google='+encodeURIComponent(link)+(download?'&download=1':'');
// Google Docs with tabs: the Worker lists them and exports each one; the loader runs only when converting.
const tabbed=new WeakMap();
const googleBytes=async(link,signal)=>{
  const got=await retry(()=>googleBytesOnce(link,signal),signal);
  if(got.bytes&&/docs\.google\.com\/document\//.test(link))tabbed.set(got.bytes,()=>googleTabs(link,signal));
  return got;
};
async function googleTabs(link,signal){
  const {tabs}=await api(path+'?google='+encodeURIComponent(link)+'&tabs=1',{signal});
  if(!tabs?.length||tabs.length<2)return null;
  const parts=[];
  for(const tab of tabs){
    const got=await retry(()=>googleBytesOnce(link,signal,tab.id),signal);
    parts.push({title:tab.title,bytes:got.bytes});
  }
  return parts;
}
async function googleBytesOnce(link,signal,tab){
  const response=await fetch(googleUrl(link,true)+(tab?'&tab='+encodeURIComponent(tab):''),{cache:'no-store',signal});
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
    const file=got.url?{name:got.name,relativePath:got.name,size:0,google:async()=>got}:new File([got.bytes],got.name);
    if(tabbed.has(got.bytes))tabbed.set(file,tabbed.get(got.bytes));
    // Kept with the Library file, so it can be updated from Google later.
    file.source=found.link;
    return {files:[file],skipped:[],folders:new Map()};
  }
  const files=[],skipped=[],seen=new Set(),folders=new Map();
  async function walk(folder,trail){
    if(seen.has(folder.link))return;
    seen.add(folder.link);
    folders.set(trail.join('/'),folder.link);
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
      files.push({name,relativePath:[...trail,name].join('/'),size:0,link:item.link,google:()=>googleBytes(item.link,signal)});
    }
  }
  progress('Reading '+found.name+'…');
  await walk(found,[found.name]);
  return {files,skipped,folders};
}

// What a Library file made from a Google file holds now: the file is downloaded and converted again,
// with its tabs and pictures. `upload` stores each picture beside it, as an import does.
export const updatable=new Set(['document','spreadsheet','presentation']);
export async function googleSource(link,kind,name,{parent,signal,upload}){
  if(!updatable.has(kind))throw new Error('Only documents, spreadsheets and presentations can be updated from Google Drive.');
  const got=await googleBytes(link,signal);
  if(!got.bytes)throw new Error('Google Drive keeps this as a link, so it cannot be copied into the Library.');
  // Keep Google's own extension when it is a different file of the same kind, such as a CSV.
  const file=officeKind(got.name||'')===kind?baseName(name)+'.'+got.name.split('.').pop():baseName(name)+googleExt[kind];
  const [entry]=await convertFile(file,got.bytes,{parent,signal,upload});
  if(!entry||entry.kind!==kind)throw new Error('The Google file is no longer a '+(kind==='document'?'document':kind)+'.');
  return entry;
}
