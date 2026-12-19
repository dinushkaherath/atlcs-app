import { RequestError } from './common.js';

export async function readUploadForm(request,max,tooLarge,missing) {
  const type=request.headers.get('content-type')??'';
  if (!type.startsWith('multipart/form-data;')||request.headers.get('sec-fetch-site')==='cross-site'||!request.body) {
    throw new RequestError(missing);
  }
  if (Number(request.headers.get('content-length'))>max) throw new RequestError(tooLarge,413);
  let size=0;
  const body=request.body.pipeThrough(new TransformStream({
    transform(chunk,controller) {
      size+=chunk.byteLength;
      if (size>max) controller.error(new Error('Upload too large'));
      else controller.enqueue(chunk);
    }
  }));
  try {return await new Response(body,{headers:{'Content-Type':type}}).formData();}
  catch {
    if (size>max) throw new RequestError(tooLarge,413);
    throw new RequestError('This upload could not be read.');
  }
}
function bytesFor(header,size) {
  if (!header) return null;
  const match=header.match(/^bytes=(\d*)-(\d*)$/);
  if (!match||(!match[1]&&!match[2])) return false;
  const suffix=Number(match[2]);
  if ((match[1]&&!Number.isSafeInteger(Number(match[1])))||(match[2]&&!Number.isSafeInteger(suffix))) return false;
  const start=match[1]?Number(match[1]):Math.max(0,size-suffix);
  const end=match[1]&&match[2]?Math.min(size-1,suffix):size-1;
  if (!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=size||end<start) return false;
  return {offset:start,length:end-start+1};
}
export async function serveMediaFile(request,bucket,id,data,missing) {
  const ifRange=request.headers.get('if-range');
  const range=request.method==='GET'&&(!ifRange||data.etag===ifRange)?bytesFor(request.headers.get('range'),data.size):null;
  const headers=new Headers({
    'Content-Type':data.mime,'Accept-Ranges':'bytes','Cache-Control':'private, no-store',
    'Content-Security-Policy':"default-src 'none'",'X-Content-Type-Options':'nosniff'
  });
  if(data.etag)headers.set('ETag',data.etag);
  // An unchanged file is answered without its bytes.
  if(data.etag&&!request.headers.has('range')&&request.headers.get('if-none-match')?.split(',').map(tag=>tag.trim().replace(/^W\//,'')).includes(data.etag.replace(/^W\//,''))){
    data.body?.cancel?.();
    return new Response(null,{status:304,headers});
  }
  if(data.mime==='application/pdf')headers.set('Content-Disposition','inline; filename="attachment.pdf"');
  if(data.mime==='text/plain')headers.set('Content-Disposition','inline; filename="attachment.txt"');
  if (range===false) {
    headers.set('Content-Range','bytes */'+data.size);
    return new Response(null,{status:416,headers});
  }
  if (range) headers.set('Content-Range','bytes '+range.offset+'-'+(range.offset+range.length-1)+'/'+data.size);
  headers.set('Content-Length',String(range?.length??data.size));
  if (request.method==='HEAD') return new Response(null,{headers});
  const body=data.body??(await bucket.get(id,range?{range}:undefined))?.body;
  if(!body)throw new RequestError(missing,404);
  return new Response(body,{status:range?206:200,headers});
}
// API responses are not stored, except images a route marks cacheable (thumbnails, Home photos, artwork):
// those stay in this browser only (`private`, never a shared cache), and only for successful reads without a cookie.
export function apiCacheControl(request,response,strict=false){
  const current=response.headers.get('Cache-Control')||'';
  const cacheable=['GET','HEAD'].includes(request.method)&&response.status===200&&!response.headers.has('Set-Cookie')
    &&(/max-age=\d+/i.test(current)||/no-cache/i.test(current)&&response.headers.has('ETag'))&&!/no-store/i.test(current);
  if(/no-store/i.test(current))return strict?'private, no-store':current;
  return cacheable?current.replace(/\bpublic\b/i,'private'):'private, no-store';
}
// A cacheable API answer whose ETag the browser already has goes back without its body.
export function notModified(request,response){
  const tag=response.headers.get('ETag'),asked=request.headers.get('if-none-match');
  if(!tag||!asked||response.status!==200||!['GET','HEAD'].includes(request.method)||request.headers.has('range'))return response;
  if(!asked.split(',').map(value=>value.trim().replace(/^W\//,'')).includes(tag.replace(/^W\//,'')))return response;
  response.body?.cancel?.();
  const headers=new Headers(response.headers);
  headers.delete('Content-Length');
  return new Response(null,{status:304,headers});
}
