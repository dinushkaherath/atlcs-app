import {RequestError} from './common.js';
import {readContent} from './library-editors.js';
import {json} from './http.js';
import {readWord,readWorkbook,readPresentation,blocksToMarkdown} from '../public/office-import.js';
import {tabsAsWords} from '../public/document-tabs.js';

// The words in each Library file, lowercased and without accents, for searching contents.
// Saving indexes a file soon after; a scheduled pass catches anything left over.
const keep=100000,maxUpload=10_000_000;
export const normalize=text=>String(text).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
const textUpload=/\.(txt|text|md|markdown|csv|tsv|json|log|html?|xml|ya?ml|sh|bash|zsh|js|mjs|ts|css|py|rb|sql|ini|toml|conf|srt|vtt|tex)$/i;
// Markdown and tags read as words, without their syntax or picture addresses.
const plainMarkdown=text=>text.replace(/!\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/<[^>]+>/g,' ').replace(/[\\*_`#>|~]/g,' ');
// Every string in a native file, leaving out formatting such as colors and layout.
function strings(value,out=[],depth=0){
  if(depth>12||out.length>50000)return out;
  if(typeof value==='string')out.push(value);
  else if(Array.isArray(value))for(const each of value)strings(each,out,depth+1);
  else if(value&&typeof value==='object')for(const [key,each] of Object.entries(value))
    if(!['grid','layout','theme','accent','tint','color','colour','styles','id','type'].includes(key))strings(each,out,depth+1);
  return out;
}
export async function fileText(env,row){
  if(row.kind){
    const content=await readContent(env,row);
    if(typeof content?.text==='string')return plainMarkdown(tabsAsWords(content.text));
    return strings(content).join(' ');
  }
  if(row.bytes>maxUpload||!row.object_key)return '';
  const ext=row.name.split('.').pop().toLowerCase();
  const office=['docx','xlsx','xlsm','pptx'].includes(ext);
  if(!office&&!textUpload.test(row.name))return '';
  const object=await env.MEDIA_BUCKET.get(row.object_key);
  if(!object)return '';
  const bytes=new Uint8Array(await new Response(object.body).arrayBuffer());
  if(ext==='docx')return plainMarkdown(blocksToMarkdown((await readWord(bytes)).blocks));
  if(ext==='pptx')return (await readPresentation(bytes)).slides.map(slide=>[slide.title,slide.body,slide.notes].join(' ')).join(' ');
  if(office)return (await readWorkbook(bytes)).sheets.map(sheet=>sheet.name+' '+sheet.rows.flat().filter(cell=>!cell.startsWith('=')).join(' ')).join(' ');
  const text=new TextDecoder().decode(bytes.subarray(0,2_000_000));
  return /\.html?$/i.test(row.name)?text.replace(/<(script|style)[\s\S]*?<\/\1>/gi,' ').replace(/<[^>]+>/g,' '):text;
}
// Pictures a document or presentation holds, beside it, with the names the Library gives the pictures it makes for one:
// imported ("<name> picture 3.png"), pasted ("Pasted picture 1a2b3c4d.png") or added with Insert photo ("photo-1a2b3c4d.jpg").
// They are marked as its own, which hides them from folder lists. A photo chosen from the Library keeps its own name and stays listed.
const madeFor=(picture,owner)=>{
  // Spaces are collapsed: a Word file named "Week 10 " gave its pictures two spaces before "picture".
  const stem=owner.replace(/\.[^.]*$/,'').toLowerCase().replace(/\s+/g,' ').trim(),name=picture.toLowerCase().replace(/\s+/g,' ');
  return name.startsWith(stem+' picture ')||/^pasted picture [0-9a-f]{8}\.\w+$/.test(name)||/-[0-9a-f]{8}\.jpg$/.test(name);
};
export async function markPictures(env,row,content){
  if(!['document','presentation'].includes(row.kind)||!content)return;
  // Copies left from earlier imports ("<name> picture 2 (2).png") are no longer in the document but are kept for its history,
  // so they are marked too, by name alone.
  const stem=row.name.replace(/\.[^.]*$/,'').toLowerCase().replace(/\s+/g,' ').trim()+' picture ';
  const copy=new RegExp('^'+stem.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\d+( \\(\\d+\\))?\\.\\w+$');
  const {results:left}=await env.DB.prepare(`SELECT id,name FROM staff_library WHERE kind IS NULL AND bytes IS NOT NULL AND attached_to IS NULL AND trashed_at IS NULL
    AND ifnull(parent,'')=ifnull((SELECT parent FROM staff_library WHERE id=?),'') AND lower(name) LIKE ? ESCAPE '\\'`).bind(row.id,stem.split(' ')[0].replace(/[%_\\]/g,'\\$&')+'%').all();
  const copies=left.filter(picture=>copy.test(picture.name.toLowerCase().replace(/\s+/g,' '))).map(picture=>picture.id);
  if(copies.length)await env.DB.prepare(`UPDATE staff_library SET attached_to=? WHERE id IN (SELECT value FROM json_each(?)) AND attached_to IS NULL`).bind(row.id,JSON.stringify(copies)).run();
  const ids=[...new Set([...JSON.stringify(content).matchAll(/(?:acs:|staff\/library\/)([a-f0-9-]{36})/g)].map(match=>match[1]))].filter(each=>each!==row.id).slice(0,500);
  if(!ids.length)return;
  const {results}=await env.DB.prepare(`SELECT id,name FROM staff_library WHERE id IN (SELECT value FROM json_each(?)) AND kind IS NULL AND bytes IS NOT NULL
    AND attached_to IS NULL AND trashed_at IS NULL AND ifnull(parent,'')=ifnull((SELECT parent FROM staff_library WHERE id=?),'')`).bind(JSON.stringify(ids),row.id).all();
  const mine=results.filter(picture=>madeFor(picture.name,row.name)).map(picture=>picture.id);
  if(mine.length)await env.DB.prepare(`UPDATE staff_library SET attached_to=? WHERE id IN (SELECT value FROM json_each(?)) AND attached_to IS NULL`).bind(row.id,JSON.stringify(mine)).run();
}
export async function indexItem(env,id){
  const row=await env.DB.prepare(`SELECT id,name,kind,format,content,object_key,revision,bytes FROM staff_library WHERE id=? AND bytes IS NOT NULL AND trashed_at IS NULL`).bind(id).first();
  if(!row)return;
  let body='';
  // A file that cannot be read is indexed as empty, so it is not retried on every pass.
  try{body=normalize(await fileText(env,row)).slice(0,keep);}catch{}
  if(['document','presentation'].includes(row.kind))try{await markPictures(env,row,await readContent(env,row));}catch{}
  // A PDF's words come from a browser (savePdfText), so reading it again here keeps them.
  await env.DB.prepare(`INSERT INTO library_text(item_id,revision,body,indexed_at) VALUES(?,?,?,?)
    ON CONFLICT(item_id) DO UPDATE SET revision=excluded.revision,body=CASE WHEN excluded.body='' AND ? THEN library_text.body ELSE excluded.body END,indexed_at=excluded.indexed_at
    WHERE excluded.revision>=library_text.revision`)
    .bind(row.id,row.revision,body,Date.now(),/\.pdf$/i.test(row.name)?1:0).run();
}
// Stores the words of a PDF upload. A PDF without words (a scan) is stored as a space, so it is not read again.
export async function savePdfText(env,id,text){
  const row=await env.DB.prepare(`SELECT revision,name FROM staff_library WHERE id=? AND kind IS NULL AND bytes IS NOT NULL AND trashed_at IS NULL`).bind(id).first();
  if(!row||!/\.pdf$/i.test(row.name))throw new RequestError('Only PDFs are read this way.');
  const body=normalize(text).slice(0,keep)||' ';
  await env.DB.prepare(`INSERT INTO library_text(item_id,revision,body,indexed_at) VALUES(?,?,?,?)
    ON CONFLICT(item_id) DO UPDATE SET revision=max(library_text.revision,excluded.revision),body=excluded.body,indexed_at=excluded.indexed_at`)
    .bind(id,row.revision,body,Date.now()).run();
}
// After a save: index now unless this file was indexed in the last half minute. The scheduled pass catches up.
export async function indexSoon(env,id){
  const last=await env.DB.prepare('SELECT indexed_at FROM library_text WHERE item_id=?').bind(id).first();
  if(!last||Date.now()-last.indexed_at>30000)await indexItem(env,id);
}
export async function indexPending(env,max=40){
  const {results}=await env.DB.prepare(`SELECT l.id FROM staff_library l LEFT JOIN library_text t ON t.item_id=l.id
    WHERE l.bytes IS NOT NULL AND l.trashed_at IS NULL AND (t.item_id IS NULL OR t.revision<l.revision) ORDER BY coalesce(l.modified_at,l.created_at) DESC LIMIT ?`).bind(max).all();
  for(const row of results)await indexItem(env,row.id);
  return results.length;
}
const like=term=>'%'+term.replace(/[\\%_]/g,'\\$&')+'%';
// Files whose contents hold every word searched for, with a little of the text around the first one.
export async function searchText(db,query,visible){
  const terms=[...new Set(normalize(query).split(' ').filter(term=>term.length>=2))].slice(0,6);
  if(!terms.length)return json({matches:[]});
  const {results}=await db.prepare(`SELECT t.item_id AS id,substr(t.body,max(1,instr(t.body,?)-50),170) AS snippet,instr(t.body,?)>50 AS cut
    FROM library_text t JOIN staff_library l ON l.id=t.item_id WHERE l.trashed_at IS NULL AND ${terms.map(()=>"t.body LIKE ? ESCAPE '\\'").join(' AND ')}
    ORDER BY coalesce(l.modified_at,l.created_at) DESC LIMIT 400`).bind(terms[0],terms[0],...terms.map(like)).all();
  return json({matches:results.filter(row=>visible.has(row.id)).slice(0,100).map(row=>({id:row.id,snippet:(row.cut?'…':'')+row.snippet.trim()+'…'})),terms});
}
