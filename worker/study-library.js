import {json} from './http.js';
import {serveMediaFile} from './media-files.js';
export async function studyLibrary(request,env,url){
  const {DB:db,MEDIA_BUCKET:bucket}=env;
  const missing='Study resource unavailable.';
  const pdf=/^\/api\/study-pdf\/([a-f0-9-]{36})$/.exec(url.pathname);
  if(pdf){
    const row=await db.prepare("SELECT id FROM study_library WHERE json_extract(data,'$.pdf')=? AND NOT coalesce(json_extract(data,'$.hidden'),0)").bind(url.pathname).first();
    const key='media-document-'+pdf[1];
    const meta=row&&await bucket.head(key);
    if(!meta)return json({error:missing},404);
    return serveMediaFile(request,bucket,key,{size:meta.size,mime:'application/pdf',etag:meta.httpEtag},missing);
  }
  const id=url.searchParams.get('id');
  if(id){
    const row=await db.prepare('SELECT data FROM study_library WHERE id=?').bind(id).first();
    const page=row&&JSON.parse(row.data);
    return page&&!page.hidden?json(page):json({error:missing},404);
  }
  const {results}=await db.prepare("SELECT json_remove(data,'$.body') AS summary FROM study_library WHERE NOT coalesce(json_extract(data,'$.hidden'),0) ORDER BY rowid").all();
  return json({items:results.map(r=>JSON.parse(r.summary))});
}
