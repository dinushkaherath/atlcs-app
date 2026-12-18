import {RequestError} from './common.js';
import {json} from './http.js';
import {logCreated} from './library-activity.js';
import {packContent,readContent,valid} from './library-editors.js';
import {notifyLibrary} from './library-notify.js';
import {libraryRoom} from './library-live.js';

const header=questions=>['Submitted',...questions.map(q=>q.title)].slice(0,52).map(value=>String(value).slice(0,4000));
const width=rows=>rows[0]?.length??1;
const pad=(row,n)=>[...row,...Array(Math.max(0,n-row.length)).fill('')].slice(0,n);

export async function formSettings(db,id){
  const row=await db.prepare(`SELECT s.notify,s.sheet_id,l.name AS sheet_name FROM library_form_settings s
    LEFT JOIN staff_library l ON l.id=s.sheet_id AND l.trashed_at IS NULL WHERE s.form_id=?`).bind(id).first();
  return {notify:Boolean(row?.notify),sheet:row?.sheet_id&&row.sheet_name?{id:row.sheet_id,name:row.sheet_name}:null};
}

// The form's owner turns response alerts on or off, and creates or unlinks the responses spreadsheet.
export async function saveFormSettings(env,identity,file,body,ctx){
  const db=env.DB,now=Date.now();
  if(file.kind!=='form')throw new RequestError('Only forms have response settings.');
  if(!identity.admin&&identity.userId!==file.creator)throw new RequestError('Only the form owner and administrators can change response settings.',403);
  let sheet=(await formSettings(db,file.id)).sheet?.id??null;
  if(body.sheet===null)sheet=null;
  else if(body.sheet==='new'){
    const {questions}=await readContent(env,file);
    const {results}=await db.prepare('SELECT id,submitted_at,answers FROM staff_library_responses WHERE file_id=? ORDER BY id LIMIT 999').bind(file.id).all();
    const cols=header(questions),rows=[cols,...results.map(row=>pad([new Date(row.submitted_at).toISOString(),...JSON.parse(row.answers).map(pair=>pair[1])],cols.length))];
    while(rows.length<10)rows.push(Array(cols.length).fill(''));
    const content={rows},encoded=JSON.stringify(content);
    if(!valid('spreadsheet',content)||encoded.length>400000)throw new RequestError('These responses are too large for a linked spreadsheet. Export them as CSV instead.');
    const taken=new Set((await db.prepare(`SELECT name FROM staff_library WHERE parent IS ? AND kind='spreadsheet' AND format IS NULL AND trashed_at IS NULL`).bind(file.parent).all()).results.map(row=>row.name.toLowerCase()));
    let name=file.name+' (Responses)';
    for(let n=2;taken.has(name.toLowerCase());n++)name=file.name+' (Responses '+n+')';
    sheet=crypto.randomUUID();
    await db.batch([db.prepare(`INSERT INTO staff_library(id,parent,name,bytes,creator,created_at,kind,content) VALUES(?,?,?,?,?,?,'spreadsheet',?)`)
      .bind(sheet,file.parent,name,new TextEncoder().encode(encoded).length,identity.userId,now,encoded),logCreated(db,identity.userId,sheet,name,'create',now)]);
  }
  await db.prepare(`INSERT INTO library_form_settings(form_id,notify,sheet_id,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(form_id) DO UPDATE SET notify=excluded.notify,sheet_id=excluded.sheet_id,updated_at=excluded.updated_at`)
    .bind(file.id,body.notify?1:0,sheet,now).run();
  ctx?.waitUntil?.(libraryRoom(env).fetch(new Request('https://library.internal/',{method:'POST',body:'list'})).catch(()=>{}));
  return json(await formSettings(db,file.id));
}

// After a response: tell the owner when they asked, and add a row to the linked spreadsheet.
export async function afterResponse(env,ctx,file,questions,answers,submitted){
  const db=env.DB,settings=await db.prepare('SELECT notify,sheet_id FROM library_form_settings WHERE form_id=?').bind(file.id).first();
  if(!settings)return;
  if(settings.notify&&file.creator){
    const first=answers.find(pair=>pair[1])?.[1]??'';
    await notifyLibrary(env,ctx,[file.creator],{title:'New response · '+file.name,body:first?first.slice(0,120):'Someone answered your form.',
      path:'#team/coord/library/'+file.id,key:'response:'+file.id+':'+submitted});
  }
  if(!settings.sheet_id)return;
  for(let attempt=0;attempt<4;attempt++){
    const sheet=await db.prepare(`SELECT * FROM staff_library WHERE id=? AND kind='spreadsheet' AND format IS NULL AND trashed_at IS NULL`).bind(settings.sheet_id).first();
    if(!sheet)return;
    const content=await readContent(env,sheet),rows=content.rows.map(row=>[...row]);
    if(rows.every(cell=>cell.every(value=>!value)))rows[0]=header(questions);
    // Fill the first empty row after the last used one, adding rows as needed.
    let at=rows.length;
    while(at>1&&rows[at-1].every(value=>!value))at--;
    const cols=Math.min(52,Math.max(width(rows),answers.length+1));
    const line=pad([new Date(submitted).toISOString(),...answers.map(pair=>pair[1])],cols);
    const next=rows.map(row=>pad(row,cols));
    if(at>=1000)return;
    if(at<next.length)next[at]=line;else next.push(line);
    const updated={...content,rows:next},encoded=JSON.stringify(updated),bytes=new TextEncoder().encode(encoded).length;
    if(!valid('spreadsheet',updated)||bytes>2000000)return;
    // Larger sheets are stored compressed in R2, like any other Library file.
    const {objectKey,packed}=await packContent(encoded,bytes);
    if(packed)await env.MEDIA_BUCKET.put(objectKey,packed);
    const result=await db.prepare(`UPDATE staff_library SET content=?,bytes=?,object_key=?,packed_bytes=?,modified_at=?,revision=revision+1 WHERE id=? AND revision=? AND trashed_at IS NULL`)
      .bind(objectKey?null:encoded,bytes,objectKey,packed?.byteLength??null,submitted,sheet.id,sheet.revision).run();
    if(!result.meta.changes&&objectKey)await env.MEDIA_BUCKET.delete(objectKey);
    if(result.meta.changes){
      // Earlier versions keep their own copies, so the replaced object can go unless a version still uses it.
      if(sheet.object_key&&!await db.prepare('SELECT 1 FROM library_versions WHERE object_key=? LIMIT 1').bind(sheet.object_key).first())
        await env.MEDIA_BUCKET.delete(sheet.object_key).catch(()=>{});
      ctx?.waitUntil?.(libraryRoom(env).fetch(new Request('https://library.internal/',{method:'POST',body:'edit'})).catch(()=>{}));
      return;
    }
  }
}
