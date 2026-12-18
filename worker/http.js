import { RequestError } from './common.js';

export const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
export const short=(value,max)=>typeof value==='string'?value.trim().slice(0,max):'';
export const groupId=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export async function payload(request,limit=7000) {
  if (request.headers.get('content-type')?.split(';',1)[0].trim().toLowerCase()!=='application/json') throw new RequestError('Expected a JSON request.',415);
  if (request.headers.get('sec-fetch-site')==='cross-site') throw new RequestError('Cross-site requests are unavailable.',403);
  const reader=request.body?.getReader();let length=0;const chunks=[];if(reader){try{while(true){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;if(length>limit){await reader.cancel().catch(()=>{});throw new RequestError('This request is too large.',413);}chunks.push(value);}}finally{reader.releaseLock();}}
  const content=await new Blob(chunks).text();
  try {
    const value=JSON.parse(content);
    if (!value||typeof value!=='object'||Array.isArray(value)) throw new Error();
    return value;
  } catch {throw new RequestError('This request was invalid.');}
}
