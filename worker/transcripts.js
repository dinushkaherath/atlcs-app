import {publishedRecording} from './media-visibility.js';
import { RequestError } from './common.js';
import { canManage,requireManagement } from './roles.js';
import { json,short,groupId,payload } from './http.js';

export async function transcriptRoute(request,env,ctx,identity,handle,id,action) {
  const db=env.DB;
  const method=request.method;
  if(handle==='transcripts') {
    if(method==='GET'&&!id){const q=short(new URL(request.url).searchParams.get('q'),120);if(q.length<2)return json({items:[]});const {results}=await db.prepare(`SELECT m.id,m.title,substr(t.body,max(1,instr(lower(t.body),lower(?))-50),180) AS snippet FROM media_transcripts t JOIN media_items m ON m.id=t.media_id WHERE instr(lower(t.body),lower(?))>0 AND ${publishedRecording('m')} ORDER BY COALESCE(m.release_at,m.created) DESC LIMIT 30`).bind(q,q,Date.now()).all();return json({items:results});}
    if(!id||!groupId.test(id)||action)throw new RequestError('Transcript not found.',404);
    if(method==='PUT') requireManagement(identity,'media');
    if(!await db.prepare(`SELECT 1 FROM media_items WHERE id=? AND (?=1 OR ${publishedRecording()})`).bind(id,Number(canManage(identity,'media')),Date.now()).first())throw new RequestError('Recording not found.',404);
    if(method==='GET')return json({body:(await db.prepare('SELECT body FROM media_transcripts WHERE media_id=?').bind(id).first())?.body||''});
    if(method==='PUT'){const d=await payload(request);if(typeof d.body!=='string'||d.body.length>5000)throw new RequestError('Transcript must be at most 5000 characters.');if(!d.body.trim())await db.prepare('DELETE FROM media_transcripts WHERE media_id=?').bind(id).run();else await db.prepare('INSERT INTO media_transcripts VALUES (?,?,?) ON CONFLICT(media_id) DO UPDATE SET body=excluded.body,updated=excluded.updated').bind(id,d.body.trim(),Date.now()).run();return json({ok:true});}
    throw new RequestError('Transcript endpoint not found.',404);
  }
  throw new RequestError('This endpoint could not be found.',404);
}
