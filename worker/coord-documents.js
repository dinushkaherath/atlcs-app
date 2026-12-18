import {apply} from '../public/vendor/ot-text.js';
import {RequestError} from './common.js';
import {groupId,payload} from './http.js';

const fields=['notes','learnings'];
const integer=value=>Number.isSafeInteger(value)&&value>=0;
const reject=(message,status=400)=>{throw new RequestError(message,status);};
const response=value=>Response.json(value,{headers:{'Cache-Control':'private, no-store'}});

export async function coordDocuments(request,db,project,user){
  const query=new URL(request.url).searchParams;
  const sql=(statement,...args)=>db.prepare(statement).bind(...args);
  const rows=async(statement,...args)=>(await sql(statement,...args).all()).results;
  const head=field=>sql('SELECT version,content FROM staff_coord_versions WHERE project=? AND field=? ORDER BY version DESC LIMIT 1',project,field).first();
  const metadata=await sql('SELECT archived_at FROM staff_coord_projects WHERE id=?',project).first();
  if(!metadata)reject('Project not found.',404);
  if(query.has('history')&&request.method==='GET'){
    const field=query.get('history'),before=Number(query.get('before')??Number.MAX_SAFE_INTEGER);
    if(!fields.includes(field)||!integer(before))reject('Invalid history request.');
    return response(await rows('SELECT version,content,author,saved_at FROM staff_coord_versions WHERE project=? AND field=? AND version<? ORDER BY version DESC LIMIT 10',project,field,before));
  }
  if(request.method==='POST'){
    if(metadata.archived_at)reject('Restore the project first.',423);
    const {field,version,edit,operation,session,position}=await payload(request,240000);
    if(!fields.includes(field)||!integer(version)||!groupId.test(session))reject('Invalid editor session.');
    if(position!==undefined&&(!integer(position)||position>20000))reject('Invalid cursor.');
    const now=Date.now();
    const cursor=(savedVersion,acceptedEdit)=>sql(`INSERT INTO staff_coord_cursors(project,author,session,field,version,position,updated_at)
      SELECT ?,?,?,?,?,?,? WHERE ? IS NULL OR EXISTS(SELECT 1 FROM staff_coord_versions WHERE project=? AND field=? AND version=? AND edit_id=? AND author=?)
      ON CONFLICT(project,author,session) DO UPDATE SET field=excluded.field,version=excluded.version,position=excluded.position,updated_at=excluded.updated_at`,
      project,user,session,field,savedVersion,position,now,acceptedEdit,project,field,savedVersion,acceptedEdit,user);
    const expire=()=>sql('DELETE FROM staff_coord_cursors WHERE updated_at<?',now-20000);
    if(edit!==undefined){
      if(!groupId.test(edit)||!Array.isArray(operation))reject('Invalid edit.');
      const current=await head(field);
      if(current.version===version){
        let consumed=0;
        for(const part of operation){
          if(typeof part==='string'&&part.length)continue;
          const count=typeof part==='number'?part:part?.d;
          if(!integer(count)||!count||typeof part!=='number'&&(typeof part!=='object'||Array.isArray(part)||Object.keys(part).length!==1))reject('Invalid edit range.');
          consumed+=count;
        }
        if(consumed>current.content.length)reject('Invalid edit range.');
        let content;
        try{content=apply(current.content,operation);}catch{reject('Invalid edit.');}
        if(content.length>20000)reject('This field holds up to 20,000 characters.');
        const save=sql(`INSERT INTO staff_coord_versions(project,field,version,content,operation,edit_id,author,saved_at,project_revision)
          SELECT ?,?,?,?,?,?,?,?,(SELECT revision+1 FROM staff_coord_projects WHERE id=?) WHERE (SELECT MAX(version) FROM staff_coord_versions WHERE project=? AND field=?)=?
          AND EXISTS(SELECT 1 FROM staff_coord_projects WHERE id=? AND archived_at IS NULL)
          ON CONFLICT DO NOTHING`,project,field,version+1,content,JSON.stringify(operation),edit,user,now,project,project,field,version,project);
        if(position===undefined)await save.run();
        else await db.batch([save,expire(),cursor(version+1,edit)]);
      }
    }else{
      if(position===undefined)reject('Invalid cursor.');
      await db.batch([expire(),cursor(version,null)]);
    }
  }else if(request.method!=='GET')reject('Unsupported method.',405);
  const result={};
  for(const field of fields){
    if(!query.has(field)){result[field]=await head(field);continue;}
    const after=Number(query.get(field));
    if(!integer(after))reject('Invalid document version.');
    result[field]=await rows(`SELECT version,project_revision,operation,edit_id,author,CASE WHEN operation IS NULL THEN content END AS content
      FROM staff_coord_versions WHERE project=? AND field=? AND version>? ORDER BY version LIMIT 64`,project,field,after);
  }
  result.cursors=await rows('SELECT author,session,field,version,position FROM staff_coord_cursors WHERE project=? AND updated_at>?',project,Date.now()-20000);
  return response(result);
}
