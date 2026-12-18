import {publishedRecording} from './media-visibility.js';
import {RequestError} from './common.js';
import {canManage,requireManagement} from './roles.js';
import {groupId,json} from './http.js';
import {readUploadForm,serveMediaFile} from './media-files.js';
import {drainMediaDeletions} from './media-cleanup.js';

const maxSize=10*1024*1024;
const key=id=>'media-document-'+id;
export async function mediaDocuments(request,env,ctx,identity,handle,id,action){
  const {DB:db,MEDIA_BUCKET:bucket}=env;
  const method=request.method;
  const missing='Document or recording not found.';
  if(!id||!groupId.test(id)||(action&&!groupId.test(action)))throw new RequestError(missing,404);
  if(!['GET','HEAD'].includes(method))requireManagement(identity,'media');
  const visible=await db.prepare(`SELECT 1 FROM media_items WHERE id=? AND (?=1 OR ${publishedRecording()})`)
    .bind(id,Number(canManage(identity,'media')),Date.now()).first();
  if(!visible)throw new RequestError(missing,404);
  if(method==='GET'&&!action){
    const {results}=await db.prepare('SELECT id,name,size FROM media_documents WHERE media_id=? ORDER BY created,id').bind(id).all();
    return json({items:results});
  }
  if(['GET','HEAD'].includes(method)&&action){
    const document=await db.prepare('SELECT size,name FROM media_documents WHERE media_id=? AND id=?').bind(id,action).first();
    const object=document&&await bucket?.head(key(action));
    if(!object)throw new RequestError(missing,404);
    const response=await serveMediaFile(request,bucket,key(action),{size:object.size,mime:'application/pdf',etag:object.httpEtag},missing);
    response.headers.set('Content-Disposition',"inline; filename*=UTF-8''"+encodeURIComponent(document.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16)));
    return response;
  }
  if(method==='POST'&&!action){
    if(!bucket)throw new RequestError('Document uploads are unavailable.',503);
    const form=await readUploadForm(request,maxSize+65536,'PDF files must be at most 10 MB.','Choose a PDF.');
    const file=form.get('file');
    if(form.getAll('file').length!==1||!file||typeof file==='string'||!file.size||file.size>maxSize||
      !/\.pdf$/i.test(file.name)||new TextDecoder().decode(await file.slice(0,5).arrayBuffer())!=='%PDF-')
      throw new RequestError('Choose a valid PDF file up to 10 MB.');
    const name=file.name.replace(/[\x00-\x1f\x7f/\\]/g,'_').slice(0,180);
    const documentId=crypto.randomUUID();
    try{
      await bucket.put(key(documentId),await file.arrayBuffer(),{httpMetadata:{contentType:'application/pdf'}});
      await db.prepare('INSERT INTO media_documents(id,media_id,name,size,created) VALUES (?,?,?,?,?)').bind(documentId,id,name,file.size,Date.now()).run();
    }catch(error){
      await db.prepare('INSERT OR IGNORE INTO pending_media_deletions(id) SELECT ? WHERE NOT EXISTS (SELECT 1 FROM media_documents WHERE id=?)').bind(key(documentId),documentId).run();
      ctx.waitUntil(drainMediaDeletions(env));
      throw error;
    }
    return json({id:documentId,name,size:file.size});
  }
  if(method==='DELETE'&&action){
    const result=await db.prepare('DELETE FROM media_documents WHERE media_id=? AND id=?').bind(id,action).run();
    if(!result.meta.changes)throw new RequestError(missing,404);
    ctx.waitUntil(drainMediaDeletions(env));
    return json({ok:true});
  }
  throw new RequestError(missing,404);
}
