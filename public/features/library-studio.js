import {builds} from './editor-builds.js';
import {esc} from '../ui.js';

const url=(engine,ext='js')=>'/vendor/editors/'+engine+'.'+ext+'?v='+builds[engine];
export const loadEngine=engine=>import(url(engine));
const engines={document:'rich',spreadsheet:'sheet',presentation:'deck',form:'form',text:'plain'};
// Download editors ahead of time, without running them. The service worker keeps verified copies.
const warmed=new Set();
export async function warmEditor(kind){
  const file=engines[kind]&&url(engines[kind]);
  if(!file||warmed.has(file))return;
  warmed.add(file);
  try{
    if(globalThis.caches&&await caches.match(file))return;
    await (await fetch(file,{priority:'low'})).arrayBuffer();
  }catch{warmed.delete(file);}
}

export function openSheet(frame,content,editable,changed,select,ready,failed){
  const timeout=setTimeout(()=>{if(frame.isConnected)failed(new Error('Workbook loading timed out.'));},20000);
  frame.startBook=mount=>{
    clearTimeout(timeout);
    if(!frame.isConnected)return;
    try{ready(mount(structuredClone(content),editable,changed,select));}
    catch(error){failed(error);}
  };
  frame.srcdoc='<!doctype html><html lang="en"><head><meta charset="utf-8">'+
    '<meta http-equiv="Content-Security-Policy" content="connect-src \'none\'; img-src data: blob:; font-src data:; object-src \'none\'; form-action \'none\'">'+
    '<link rel="stylesheet" href="'+url('sheet','css')+'"><style>body{font-family:system-ui,sans-serif}html,body,#book{margin:0;width:100%;height:100%;overflow:hidden}</style>'+
    '</head><body><div id="book"></div><script type="module" src="'+url('sheet')+'"></script></body></html>';
}

export function conditions(questions,i){
  const current=questions[i].when;
  const options=questions.slice(0,i).flatMap((q,index)=>q.type==='choice'?q.options.split('\n').map(s=>s.trim()).filter(Boolean).map((value,n)=>
    '<option value="'+index+':'+n+'" '+(current?.index===index&&current.choice===n?'selected':'')+'>'+esc((index+1)+'. '+q.title+' = '+value)+'</option>'):[]);
  return options.length?'<label class="field">Show this question<select data-condition><option value="">Always</option>'+options.join('')+'</select></label>':'';
}

export function reorder(questions,from,to){
  const refs=questions.map(q=>[q,q.when&&questions[q.when.index]]);
  const next=[...questions];next.splice(to,0,...next.splice(from,1));
  if(refs.some(([q,source])=>source&&next.indexOf(source)>=next.indexOf(q)))return false;
  for(const [q,source] of refs)if(source)q.when.index=next.indexOf(source);
  questions.splice(0,questions.length,...next);return true;
}

export function dragQuestions(body,move,bar,add){
  let from;
  bar.addEventListener('dragstart',event=>{
    const chip=event.target.closest('[data-add-kind]');
    if(!chip)return;
    from=chip.dataset.addKind;event.dataTransfer.setData('text/plain',from);event.dataTransfer.effectAllowed='copy';
  });
  bar.addEventListener('dragend',()=>{from=undefined;clear();});
  body.addEventListener('dragstart',event=>{
    const grip=event.target.closest('[data-grip]');
    if(!grip)return;
    from=Number(grip.closest('[data-question]').dataset.question);
    event.dataTransfer.setData('text/plain',String(from+1));
    event.dataTransfer.effectAllowed='move';
  });
  const clear=()=>body.querySelectorAll('.drop-question').forEach(el=>el.classList.remove('drop-question'));
  body.addEventListener('dragover',event=>{
    if(from===undefined)return;
    event.preventDefault();clear();event.target.closest('[data-question]')?.classList.add('drop-question');
  });
  body.addEventListener('drop',event=>{
    if(from===undefined)return;
    event.preventDefault();clear();
    const target=event.target.closest('[data-question]');
    const start=from;from=undefined;
    if(typeof start==='string')add(start,target?Number(target.dataset.question):undefined);
    else if(target)move(start,Number(target.dataset.question));
  });
  body.addEventListener('dragend',()=>{from=undefined;clear();});
}
