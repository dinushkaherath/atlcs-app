// A stand-in for Google sign-in and Google Drive, for tests of large Library files kept in Drive.
// Import fakeDrive() to answer requests in Node tests, or run this file with a port to serve it for a browser fixture:
//   node tools/fake-google-drive.mjs 8790
// Like Google, upload sessions answer the browser with CORS but do not expose the Range header.
import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';

const b64=text=>Buffer.from(text).toString('base64url');
export function fakeDrive({email='acs@example.test',scope='https://www.googleapis.com/auth/drive openid email'}={}){
  const state={made:[],folderInfo:new Map(),drives:new Map(),files:new Map(),sessions:new Map(),deleted:[],tokens:0,folders:0,refresh:'refresh-'+Math.random().toString(36).slice(2)};
  let next=0;
  const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'PUT,DELETE,OPTIONS','Access-Control-Allow-Headers':'Content-Range,Content-Type'};
  const reply=(body,init={})=>new Response(typeof body==='string'||body instanceof Uint8Array||body===null?body:JSON.stringify(body),
    {...init,headers:{...(typeof body==='object'&&!(body instanceof Uint8Array)&&body!==null?{'Content-Type':'application/json'}:{}),...init.headers}});
  async function handle(request){
    const url=new URL(request.url),path=url.pathname,method=request.method;
    if(path==='/o/oauth2/v2/auth'){
      const back=new URL(url.searchParams.get('redirect_uri'));
      back.searchParams.set('code','code-1');back.searchParams.set('state',url.searchParams.get('state'));
      return new Response(null,{status:302,headers:{Location:back.href}});
    }
    if(path==='/token'&&method==='POST'){
      const form=new URLSearchParams(await request.text());
      state.tokens++;
      if(form.get('grant_type')==='authorization_code')
        return reply({access_token:'access-'+state.tokens,expires_in:3600,refresh_token:state.refresh,scope,id_token:b64('{}')+'.'+b64(JSON.stringify({email}))+'.x'});
      if(form.get('refresh_token')!==state.refresh)return reply({error:'invalid_grant'},{status:400});
      return reply({access_token:'access-'+state.tokens,expires_in:3600});
    }
    // Tests put files that already exist in the account (such as ones shared with it) here.
    // Folders the account can see, such as ones in a shared drive: {id,name,driveId,canAdd,driveName}.
    if(path==='/test/folders'&&method==='POST'){
      const folder=await request.json();
      state.folderInfo.set(folder.id,folder);
      if(folder.driveId)state.drives.set(folder.driveId,folder.driveName);
      return reply({id:folder.id});
    }
    if(path==='/test/files'&&method==='POST'){
      const {id,name,type,size}=await request.json();
      state.files.set(id,{id,name,type,bytes:new Uint8Array(size).map((_,i)=>i%256)});
      return reply({id});
    }
    const authorized=/^Bearer access-/.test(request.headers.get('authorization')??'');
    if(path==='/drive/v3/files'&&method==='POST'){
      if(!authorized)return reply({},{status:401});
      state.folders++;
      const id='folder'+String(state.folders).padStart(8,'0'),meta=await request.json().catch(()=>({}));
      state.made.push({id,...meta});
      return reply({id});
    }
    // Lists folders this app made, matched by parent and an app property, as ACS asks for them.
    if(path==='/drive/v3/files'&&method==='GET'){
      if(!authorized)return reply({},{status:401});
      const q=url.searchParams.get('q')??'',parent=q.match(/'([\w-]+)' in parents/)?.[1],prop=q.match(/key='(\w+)' and value='([\w-]+)'/);
      return reply({files:state.made.filter(f=>(!parent||f.parents?.includes(parent))&&(!prop||f.appProperties?.[prop[1]]===prop[2])).map(f=>({id:f.id}))});
    }
    // Small files in one request (multipart: metadata, then the bytes), as ACS writes album.csv.
    if(path==='/upload/drive/v3/files'&&method==='POST'&&url.searchParams.get('uploadType')==='multipart'){
      if(!authorized)return reply({},{status:401});
      const boundary=request.headers.get('content-type')?.match(/boundary=(.+)$/)?.[1],text=await request.text();
      const [, metaPart,bodyPart]=text.split('--'+boundary);
      const meta=JSON.parse(metaPart.split('\r\n\r\n')[1]),content=bodyPart.slice(bodyPart.indexOf('\r\n\r\n')+4,-2);
      if(meta.parents?.some(parent=>!state.made.some(folder=>folder.id===parent)&&!state.folderInfo.has(parent)))return reply({error:'parent not found'},{status:404});
      const id='file'+String(++next).padStart(12,'0');
      state.files.set(id,{id,name:meta.name,parents:meta.parents,appProperties:meta.appProperties,type:meta.mimeType,bytes:new TextEncoder().encode(content)});
      return reply({id});
    }
    const replaced=path.match(/^\/upload\/drive\/v3\/files\/([\w-]+)$/)?.[1];
    if(replaced&&method==='PATCH'){
      if(!authorized)return reply({},{status:401});
      const item=state.files.get(replaced);
      if(!item)return reply({error:'not found'},{status:404});
      item.bytes=new Uint8Array(await request.arrayBuffer());
      return reply({id:item.id});
    }
    if(path==='/upload/drive/v3/files'&&method==='POST'){
      if(!authorized)return reply({},{status:401});
      const meta=await request.json(),id='session'+(++next);
      state.sessions.set(id,{meta,size:Number(request.headers.get('x-upload-content-length')),type:request.headers.get('x-upload-content-type'),parts:[],received:0,origin:request.headers.get('origin')});
      return new Response(null,{headers:{Location:url.origin+'/session/'+id}});
    }
    const session=path.match(/^\/session\/(\w+)$/)?.[1];
    if(session){
      if(method==='OPTIONS')return new Response(null,{status:204,headers:cors});
      const upload=state.sessions.get(session);
      if(!upload)return reply({},{status:404,headers:cors});
      if(method==='DELETE'){state.sessions.delete(session);return new Response(null,{status:204,headers:cors});}
      const range=request.headers.get('content-range')??'';
      const finished=()=>reply({kind:'drive#file',id:upload.file,name:upload.meta.name},{status:200,headers:cors});
      const incomplete=()=>new Response(null,{status:308,headers:{...cors,...(upload.received?{Range:'bytes=0-'+(upload.received-1)}:{})}});
      if(/^bytes \*\//.test(range)){await request.arrayBuffer();return upload.file?finished():incomplete();}
      const [,start,end,total]=range.match(/^bytes (\d+)-(\d+)\/(\d+)$/)??[];
      const bytes=new Uint8Array(await request.arrayBuffer());
      if(Number(total)!==upload.size||Number(start)!==upload.received||bytes.length!==Number(end)-Number(start)+1)return reply({error:'bad range'},{status:400,headers:cors});
      upload.parts.push(bytes);upload.received+=bytes.length;
      if(upload.received<upload.size)return incomplete();
      const id='file'+String(++next).padStart(12,'0'),all=new Uint8Array(upload.size);
      let at=0;for(const part of upload.parts){all.set(part,at);at+=part.length;}
      state.files.set(id,{id,name:upload.meta.name,parents:upload.meta.parents,appProperties:upload.meta.appProperties,type:upload.type,bytes:all});
      upload.file=id;
      return finished();
    }
    if(path==='/drive/v3/about'){
      if(!authorized)return reply({},{status:401});
      return reply({storageQuota:state.quota??{usage:'0'}});
    }
    const shared=path.match(/^\/drive\/v3\/drives\/([\w-]+)$/)?.[1];
    if(shared){
      if(!authorized)return reply({},{status:401});
      return state.drives.has(shared)?reply({name:state.drives.get(shared)}):reply({error:'not found'},{status:404});
    }
    const file=path.match(/^\/drive\/v3\/files\/([\w-]+)$/)?.[1];
    if(file&&state.folderInfo.has(file)&&method==='GET'){
      if(!authorized)return reply({},{status:401});
      const folder=state.folderInfo.get(file);
      return reply({id:folder.id,name:folder.name,mimeType:'application/vnd.google-apps.folder',driveId:folder.driveId,trashed:false,capabilities:{canAddChildren:folder.canAdd!==false}});
    }
    if(file){
      if(!authorized)return reply({},{status:401});
      const item=state.files.get(file);
      if(method==='DELETE'){
        // Deleting a folder this app made deletes what is in it.
        const folder=state.made.findIndex(made=>made.id===file);
        if(folder>=0){
          state.made.splice(folder,1);state.deleted.push(file);
          for(const [id,child] of state.files)if(child.parents?.includes(file)){state.files.delete(id);state.deleted.push(id);}
          return new Response(null,{status:204});
        }
        state.deleted.push(file);state.files.delete(file);return new Response(null,{status:item?204:404});
      }
      if(!item)return reply({error:'not found'},{status:404});
      if(url.searchParams.get('alt')==='media'){
        const range=request.headers.get('range')?.match(/^bytes=(\d+)-(\d*)$/);
        if(range){
          const start=Number(range[1]),end=range[2]?Number(range[2]):item.bytes.length-1;
          return new Response(item.bytes.slice(start,end+1),{status:206,headers:{'Content-Type':item.type,'Content-Length':String(end-start+1),'Content-Range':`bytes ${start}-${end}/${item.bytes.length}`}});
        }
        return new Response(item.bytes,{headers:{'Content-Type':item.type,'Content-Length':String(item.bytes.length)}});
      }
      return reply({id:item.id,name:item.name,mimeType:item.type,size:String(item.bytes.length),trashed:false,appProperties:item.appProperties,md5Checksum:createHash('md5').update(item.bytes).digest('hex')});
    }
    return reply({error:'unknown '+method+' '+path},{status:404});
  }
  return {state,handle,fetch:(input,init)=>handle(input instanceof Request?input:new Request(input,init))};
}

if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
  const port=Number(process.argv[2]||8790),drive=fakeDrive();
  createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const request=new Request('http://127.0.0.1:'+port+req.url,{method:req.method,headers:req.headers,body:['GET','HEAD'].includes(req.method)?undefined:Buffer.concat(chunks)});
    const response=await drive.handle(request);
    res.writeHead(response.status,Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  }).listen(port,'127.0.0.1',()=>console.log('fake Google Drive on',port));
}
