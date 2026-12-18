import assert from 'node:assert/strict';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import worker from '../../worker/index.js';

// An in-memory ACS database with every migration, a memory R2 bucket and named accounts.
// Roles: admin (administrator), coach (player-coach), staff and otherStaff (staff), member and outsider (no role).
export function libraryFixture(){
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for(const file of readdirSync('drizzle').filter(file=>file.endsWith('.sql')).sort())db.exec(readFileSync('drizzle/'+file,'utf8'));
  const prepare=(sql,values=[])=>({
    bind:(...args)=>prepare(sql,args),
    first:async()=>db.prepare(sql).get(...values)??null,
    all:async()=>({results:db.prepare(sql).all(...values),meta:{size_after:4096}}),
    run(){
      const prepared=db.prepare(sql);
      return prepared.columns().length?{results:prepared.all(...values),meta:{changes:0}}:{meta:prepared.run(...values)};
    }
  });
  const adapter={prepare,batch:async queries=>{
    db.exec('BEGIN');
    try{const results=queries.map(query=>query.run());db.exec('COMMIT');return results;}
    catch(error){db.exec('ROLLBACK');throw error;}
  }};
  const roles={admin:null,coach:'staff_coach',staff:'staff',otherStaff:'staff',member:null,outsider:null};
  const accounts=Object.fromEntries(Object.keys(roles).map(name=>{
    const id=randomUUID(),token=randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,name+'@example.test','salt','hash');
    db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('base64url'),id,Date.now()+3600000);
    db.prepare('INSERT INTO profiles VALUES (?,?)').run(id,name[0].toUpperCase()+name.slice(1)+' Person');
    if(name==='admin')db.prepare('INSERT INTO media_admins VALUES (?)').run(id);
    if(roles[name])db.prepare('INSERT INTO account_roles VALUES (?,?)').run(id,roles[name]);
    return [name,{id,token}];
  }));
  const objects=new Map(),uploads=new Map();
  const MEDIA_BUCKET={
    list:async()=>({objects:[...objects].map(([key,value])=>({key,size:value.byteLength??value.size??0})),truncated:false}),
    put:async(key,body)=>{objects.set(key,body instanceof ArrayBuffer?body:body instanceof Uint8Array?body.buffer:await new Response(body).arrayBuffer());return {key};},
    get:async(key,options)=>{
      if(!objects.has(key))return null;
      const all=objects.get(key),range=options?.range,bytes=range?all.slice(range.offset,range.offset+range.length):all;
      return {body:new Response(bytes).body,size:all.byteLength,arrayBuffer:async()=>bytes};
    },
    head:async key=>objects.has(key)?{key,size:objects.get(key).byteLength}:null,
    delete:async key=>{for(const k of [key].flat())objects.delete(k);},
    createMultipartUpload:async key=>{const uploadId=randomUUID();uploads.set(uploadId,{key,parts:new Map()});return {key,uploadId};},
    resumeMultipartUpload:(key,uploadId)=>({key,uploadId,
      uploadPart:async(number,body)=>{
        const upload=uploads.get(uploadId);
        if(!upload)throw new Error('No such upload');
        const bytes=await new Response(body).arrayBuffer();
        upload.parts.set(number,bytes);
        return {partNumber:number,etag:'etag-'+number+'-'+bytes.byteLength};
      },
      complete:async parts=>{
        const upload=uploads.get(uploadId);
        if(!upload)throw new Error('No such upload');
        const chunks=parts.sort((a,b)=>a.partNumber-b.partNumber).map(part=>new Uint8Array(upload.parts.get(part.partNumber)));
        const total=new Uint8Array(chunks.reduce((n,c)=>n+c.byteLength,0));
        let offset=0;for(const chunk of chunks){total.set(chunk,offset);offset+=chunk.byteLength;}
        objects.set(upload.key,total.buffer);uploads.delete(uploadId);
        return {key:upload.key,size:total.byteLength};
      },
      abort:async()=>{uploads.delete(uploadId);}
    })
  };
  const songbase={list:async()=>({objects:[],truncated:false})};
  const background=[];
  const env={DB:adapter,MEDIA_BUCKET,SONGBASE_BUCKET:songbase,ACS_SESSION_SECRET:'test-only'};
  // person: an account name, or null for a visitor who is not signed in. `cookie` adds raw cookies, such as a link.
  const library=(person,id='',method='GET',data,{cookie='',headers={}}={})=>{
    const form=data instanceof FormData;
    const cookies=[person?'acs_account='+accounts[person].token:'',cookie].filter(Boolean).join('; ');
    return worker.fetch(new Request('https://example.test/api/staff/library'+(!id||id.startsWith('?')?id:'/'+id),{
      method,headers:{...(cookies?{cookie:cookies}:{}),...(data&&!form&&!(data instanceof Blob)?{'content-type':'application/json'}:{}),...headers},
      body:form||data instanceof Blob?data:data===undefined?undefined:JSON.stringify(data)
    }),env,{waitUntil:work=>background.push(work)});
  };
  const settle=()=>Promise.allSettled(background.splice(0));
  return {db,accounts,library,objects,MEDIA_BUCKET,background,settle,env};
}
export async function expect(response,status=200){
  const result=await response,text=await result.text();
  let value;
  try{value=JSON.parse(text);}catch{value=text;}
  assert.equal(result.status,status,typeof value==='string'?value:JSON.stringify(value));
  return value;
}
export function upload(name,body,parent){
  const form=new FormData();
  form.set('file',new File([body],name));
  if(parent)form.set('parent',parent);
  return form;
}
