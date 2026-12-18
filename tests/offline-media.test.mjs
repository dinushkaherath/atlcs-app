import {test} from 'node:test';
import assert from 'node:assert/strict';
import {downloadRecording,downloadSource,localRecording,resumeMatches} from '../public/offline-media.js';
import {uploadRecording} from '../public/admin.js';
import {serveMediaFile} from '../worker/media-files.js';

function offlineBrowser(t){
  const stores=new Map();
  const files=new Map();
  const directory={
    getFileHandle:async(name,{create=false}={})=>{
      if(create&&!files.has(name))files.set(name,new Uint8Array());
      if(!files.has(name))throw new DOMException('File evicted','NotFoundError');
      return new Handle(name);
    },
    removeEntry:async name=>files.delete(name)
  };
  class Handle {
    constructor(name){this.name=name;}
    async getFile(){return new Blob([files.get(this.name)]);}
    async createWritable({keepExistingData}){
      const name=this.name;
      const bytes=keepExistingData?[...files.get(name)]:[];
      let position=0;
      return {
        seek:async value=>position=value,
        write:async chunk=>{for(const byte of chunk)bytes[position++]=byte;},
        close:async()=>{files.set(name,Uint8Array.from(bytes));},
        abort:async()=>{}
      };
    }
  }
  const database={
    objectStoreNames:{contains:name=>stores.has(name)},
    createObjectStore:name=>stores.set(name,new Map()),
    transaction(name){
      const transaction={objectStore:()=>{
        const map=stores.get(name);
        function request(operation){
          const result={};
          queueMicrotask(()=>{result.result=operation();result.onsuccess?.();});
          return result;
        }
        return {
          get:key=>request(()=>map.get(key)),
          put:record=>request(()=>map.set(record.key,record)),
          delete:key=>request(()=>map.delete(key))
        };
      }};
      setImmediate(()=>transaction.oncomplete());
      return transaction;
    }
  };
  const globals={
    location:new URL('https://example.test/'),
    FileSystemFileHandle:Handle,
    navigator:{storage:{getDirectory:async()=>({getDirectoryHandle:async()=>directory})}},
    indexedDB:{open(){
      const request={result:database};
      queueMicrotask(()=>{if(!stores.size)request.onupgradeneeded();request.onsuccess();});
      return request;
    }}
  };
  for(const [key,value] of Object.entries(globals)){
    const original=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>original?Object.defineProperty(globalThis,key,original):delete globalThis[key]);
  }
  return {stores,files};
}
const publicItem={id:'recording',title:'Test recording',collection:'Test series',audio:'/test.wav'};
const mediaHeaders={'Content-Type':'audio/wav','Content-Length':'6','Accept-Ranges':'bytes',ETag:'"content-v1"'};

test('an interrupted download resumes using the identical validated range and avoids duplicates',async t=>{
  const {stores}=offlineBrowser(t);
  const calls=[];
  t.mock.method(globalThis,'fetch',async(_url,options)=>{
    calls.push(new Headers(options.headers));
    if(calls.length===1){
      let sent=false;
      return new Response(new ReadableStream({
        async pull(controller){
          if(!sent){sent=true;controller.enqueue(Uint8Array.from([1,2,3]));return;}
          await new Promise(resolve=>setTimeout(resolve,5));
          controller.error(new TypeError('Connection cut'));
        }
      }),{headers:mediaHeaders});
    }
    return new Response(Uint8Array.from([4,5,6]),{
      status:206,headers:{...mediaHeaders,'Content-Range':'bytes 3-5/6','Content-Length':'3'}
    });
  });
  await assert.rejects(downloadRecording(publicItem,'audio'),/Connection cut/);
  assert.equal(await localRecording(publicItem,'audio'),null);
  assert.equal(stores.get('partials').get('recording:audio').size,3);
  assert.equal(await downloadRecording(publicItem,'audio'),'Saved');
  assert.equal(calls[1].get('range'),'bytes=3-');
  assert.equal(calls[1].get('if-range'),'"content-v1"');
  assert.equal(stores.get('partials').size,0);
  const cached=await localRecording(publicItem,'audio');
  assert.equal(cached.type,'audio/wav');
  assert.deepEqual([...new Uint8Array(await cached.arrayBuffer())],[1,2,3,4,5,6]);
  assert.equal(await downloadRecording(publicItem,'audio'),'Already downloaded');
  assert.equal(calls.length,2);
  assert.equal(await localRecording({...publicItem,community:true},'audio'),null);
  assert.equal(await localRecording({...publicItem,restricted:true},'audio'),null);
});

test('a download requires public access and resume metadata rejects different representations',()=>{
  assert.throws(()=>downloadSource({...publicItem,restricted:true},'audio','https://example.test/'),/Only public/);
  assert.throws(()=>downloadSource({...publicItem,audio:'http://other.test/a.wav'},'audio','https://example.test/'),/secure media/);
  const partial={size:3,total:6,etag:'"content-v1"'};
  assert.equal(resumeMatches(new Response(null,{status:206,headers:{...mediaHeaders,ETag:'"other"','Content-Range':'bytes 3-5/6','Content-Length':'3'}}),partial),false);
  assert.equal(resumeMatches(new Response(null,{status:206,headers:{...mediaHeaders,'Content-Range':'bytes 2-4/6','Content-Length':'3'}}),partial),false);
});

test('media responses honor strong If-Range without serving mismatched partial bodies',async()=>{
  const bytes=Uint8Array.from([1,2,3,4,5,6]);
  const metadata={mime:'audio/wav',size:bytes.length,etag:'"matching"'};
  const bucket={get:async(_id,options)=>({body:options?.range?bytes.slice(options.range.offset,options.range.offset+options.range.length):bytes})};
  const request=(headers,method)=>new Request('https://example.test/api/media/content/test.wav',{headers,method});
  const head=await serveMediaFile(request({},'HEAD'),bucket,'test',metadata,'Missing');
  assert.equal(head.headers.get('etag'),'"matching"');
  const resume=await serveMediaFile(request({Range:'bytes=3-','If-Range':'"matching"'}),bucket,'test',metadata,'Missing');
  assert.equal(resume.status,206);
  assert.deepEqual([...new Uint8Array(await resume.arrayBuffer())],[4,5,6]);
  const fresh=await serveMediaFile(request({Range:'bytes=3-','If-Range':'"old"'}),bucket,'test',metadata,'Missing');
  assert.equal(fresh.status,200);
  assert.deepEqual([...new Uint8Array(await fresh.arrayBuffer())],[1,2,3,4,5,6]);
});

test('recording part retries resend only the same idempotent part and count bytes once',async t=>{
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push([url,options.method,options.body instanceof Blob?await options.body.text():null]);
    if(calls.length===1)return Response.json({key:'test-key',partSize:2});
    if(calls.length===2)return Response.json({error:'Temporary failure'},{status:503});
    return Response.json({etag:'etag-'+calls.length});
  });
  const progress=[],staged=[];
  const result=await uploadRecording('audio',new File(['1234'],'test.wav'),value=>progress.push(value),new AbortController().signal,staged);
  assert.deepEqual(result,{key:'test-key',parts:['etag-3','etag-4']});
  assert.deepEqual(staged,['test-key']);
  assert.deepEqual(progress,[2,2]);
  assert.deepEqual(calls.map(([,method])=>method),['POST','PUT','PUT','PUT']);
  assert.deepEqual(calls[1],calls[2]);
  assert.equal(calls[3][2],'34');
});
