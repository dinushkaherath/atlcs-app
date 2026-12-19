import {apply,compose,transform,transformSelection} from '../vendor/ot-text.js';
import {esc,showDialog} from '../ui.js';
import {protectInput} from './forms.js';
import {modal} from './staff-ui.js';

const fields=['notes','learnings'];
const label=field=>field==='notes'?'Notes':'Learnings';
const colors=['#a83960','#187151','#6951b4','#2672a0','#a24c19'];

export function difference(before,after,caret=Infinity){
  let start=0,end=0;
  while(start<caret&&start<before.length&&start<after.length&&before[start]===after[start])start++;
  while(end<before.length-start&&end<after.length-start&&before[before.length-1-end]===after[after.length-1-end])end++;
  const removed=before.length-start-end,insert=after.slice(start,after.length-end);
  return [...(start?[start]:[]),...(removed?[{d:removed}]:[]),...(insert?[insert]:[])];
}

export function projectDocuments({project,me,dialogs,active,read,write,onEdit,onRevision}){
  const root=document.createElement('div'),docs={},session=crypto.randomUUID();
  const path='coord/projects/'+project.id+'/documents';
  let timer,due=Infinity,busy=false,lastCursor='',lastSeen=0,peers=[],retry=0;
  const person=id=>me.staff?.find(row=>row.id===id)?.name??(id===me.user?'You':'Former staff member');
  const visible=()=>active()&&root.isConnected;
  const pending=d=>Boolean(d.flight||d.buffer.length);
  const value=d=>apply(apply(d.base,d.flight?.op??[]),d.buffer);
  function persist(d){
    try{
      if(pending(d))sessionStorage.setItem(d.key,JSON.stringify({version:d.version,base:d.base,flight:d.flight,buffer:d.buffer}));
      else sessionStorage.removeItem(d.key);
      d.stored=true;
    }catch{d.stored=false;}
  }
  function schedule(ms){
    if(!visible()||Date.now()+ms>=due)return;
    clearTimeout(timer);
    due=Date.now()+ms;
    timer=setTimeout(()=>{due=Infinity;void sync();},ms);
  }
  function cursors(d){
    const mirror=d.mirror,area=d.area;
    mirror.style.width=area.clientWidth+'px';
    mirror.replaceChildren();
    let index=0;
    const marks=peers.filter(p=>p.field===d.field&&p.session!==session&&p.version===d.version)
      .map(p=>({...p,pos:transformSelection(transformSelection(p.position,d.flight?.op??[],false),d.buffer,false)}))
      .sort((a,b)=>a.pos-b.pos);
    for(const p of marks){
      const pos=Math.min(area.value.length,p.pos);
      mirror.append(area.value.slice(index,pos));
      const marker=document.createElement('span');
      marker.className='coord-caret';
      marker.style.setProperty('--caret-color',colors[parseInt(p.session.slice(0,4),16)%colors.length]);
      marker.dataset.name=person(p.author);
      mirror.append(marker);
      index=pos;
    }
    mirror.append(area.value.slice(index),'\u200b');
    mirror.style.transform='translate('+(-area.scrollLeft)+'px,'+(-area.scrollTop)+'px)';
    d.people.textContent=[...new Set(marks.map(p=>person(p.author)))].join(', ');
  }
  async function history(d){
    const dialog=modal(dialogs,label(d.field)+' history','<div class="stack" data-versions></div><button class="button outline" data-older>Load older versions</button>');
    dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
    const list=dialog.querySelector('[data-versions]'),more=dialog.querySelector('[data-older]');
    let before='';
    async function load(){
      more.disabled=true;
      try{
        const versions=await read(path+'?history='+d.field+before);
        for(const row of versions){
          const detail=document.createElement('details');
          detail.innerHTML='<summary>'+esc(new Date(row.saved_at).toLocaleString()+' · '+(row.version?person(row.author):'Starting version'))+'</summary><p class="staff-coord-prewrap"></p>';
          detail.querySelector('p').textContent=row.content||'(Empty)';
          list.append(detail);
        }
        before='&before='+versions.at(-1)?.version;
        more.hidden=versions.length<10||versions.at(-1)?.version===0;
      }catch(error){more.textContent=error.message+' · Retry';}
      finally{more.disabled=false;}
    }
    more.onclick=load;
    showDialog(dialog);
    await load();
  }
  for(const field of fields){
    const section=document.createElement('section');
    section.className='staff-section';
    section.dataset.projectDocument=field;
    section.tabIndex=-1;
    section.innerHTML='<div class="staff-row staff-between"><h3>'+label(field)+'</h3><button type="button" class="button outline" data-history>History</button></div>'+
      '<div class="coord-editor"><textarea readonly rows="5" maxlength="20000" aria-label="'+label(field)+'"></textarea><div aria-hidden="true" class="coord-mirror"></div></div>'+
      '<div class="staff-row staff-between"><small role="status">Connecting…</small><small class="muted" data-people></small></div>';
    root.append(section);
    const d=docs[field]={field,area:section.querySelector('textarea'),mirror:section.querySelector('.coord-mirror'),status:section.querySelector('[role=status]'),
      people:section.querySelector('[data-people]'),key:'atlcs:coord-edit:'+me.user+':'+project.id+':'+field,base:project[field],version:null,flight:null,buffer:[],stored:true};
    try{const draft=JSON.parse(sessionStorage.getItem(d.key));if(draft)Object.assign(d,draft);}catch{}
    d.area.placeholder=field==='notes'?'Decisions, contacts, budget…':'What should next year’s committee do differently?';
    d.area.value=value(d);
    d.area.readOnly=project.archived_at!=null||d.version===null;
    protectInput(section,{changed:()=>pending(d)});
    section.querySelector('[data-history]').onclick=()=>history(d);
    d.area.oninput=()=>{
      const before=value(d),after=d.area.value;
      if(before!==after){
        // The post-edit caret disambiguates repeated letters during insertion or deletion.
        const start=Math.max(0,d.area.selectionStart-Math.max(0,after.length-before.length));
        d.buffer=compose(d.buffer,difference(before,after,start));
        persist(d);
        d.status.textContent='Saving…';
        schedule(220);
      }
    };
    d.area.oncompositionstart=()=>{d.composing=true;};
    d.area.oncompositionend=()=>{d.composing=false;schedule(100);};
    d.area.onselect=d.area.onfocus=()=>schedule(100);
    d.area.onscroll=()=>{if(d.scrollFrame)return;d.scrollFrame=requestAnimationFrame(()=>{d.scrollFrame=0;cursors(d);});};
  }
  function receive(d,row){
    if(d.flight&&row.edit_id===d.flight.id&&row.author===me.user){
      d.base=apply(d.base,d.flight.op);
      d.flight=null;
    }else{
      let remote=row.operation===null?difference(d.base,row.content):JSON.parse(row.operation);
      d.base=apply(d.base,remote);
      // Server order breaks ties. Transform each local layer and carry the
      // corresponding remote change forward to the text actually on screen.
      const rebase=op=>{
        const local=transform(op,remote,'right');
        remote=transform(remote,op,'left');
        return local;
      };
      if(d.flight)d.flight.op=rebase(d.flight.op);
      d.buffer=rebase(d.buffer);
      const area=d.area,next=apply(area.value,remote);
      if(area.value!==next){
        const selection=transformSelection([area.selectionStart,area.selectionEnd],remote,false);
        const direction=area.selectionDirection,scroll=area.scrollTop;
        area.value=next;
        area.setSelectionRange(...selection,direction);
        area.scrollTop=scroll;
      }
    }
    d.version=row.version;
    persist(d);
    onEdit(d.field,d.base);
  }
  let nextField=0;
  async function sync(){
    if(busy||!visible())return;
    if(document.hidden||fields.some(f=>docs[f].composing)){schedule(800);return;}
    busy=true;
    let delay=1000,editing;
    try{
      const params=new URLSearchParams();
      for(const d of Object.values(docs))if(d.version!==null)params.set(d.field,d.version);
      const url=path+'?'+params;
      let body;
      for(let i=0;i<fields.length;i++){
        const d=docs[fields[(nextField+i)%fields.length]];
        if(!pending(d))continue;
        if(!d.flight){d.flight={id:crypto.randomUUID(),op:d.buffer};d.buffer=[];persist(d);}
        body={session,field:d.field,version:d.version,edit:d.flight.id,operation:d.flight.op};
        if(d.area===document.activeElement&&!d.buffer.length)body.position=d.area.selectionDirection==='backward'?d.area.selectionStart:d.area.selectionEnd;
        editing=d;
        nextField=(fields.indexOf(d.field)+1)%fields.length;
        break;
      }
      const focused=Object.values(docs).find(d=>d.area===document.activeElement&&!d.area.readOnly);
      let cursor='';
      if(!body&&focused){
        const {field,version,area}=focused,position=area.selectionDirection==='backward'?area.selectionStart:area.selectionEnd;
        cursor=[field,version,position].join('/');
        if(lastCursor!==cursor||Date.now()-lastSeen>8000)body={session,field,version,position};
      }
      const data=body?await write(url,body,'POST'):await read(url);
      if(!visible()||fields.some(f=>docs[f].composing))return;
      const revisions=[];
      if(body&&cursor){lastCursor=cursor;lastSeen=Date.now();}
      peers=data.cursors;
      retry=0;
      for(const d of Object.values(docs)){
        const changes=data[d.field];
        if(d.version===null){
          d.version=changes.version;d.base=changes.content;d.area.value=d.base;
          d.area.readOnly=project.archived_at!=null;
        }else for(const row of changes){receive(d,row);if(row.project_revision)revisions.push(row.project_revision); }
        d.status.textContent=d.area.readOnly?'Read only':pending(d)?'Saving…':'Saved';
        cursors(d);
        if(pending(d)||changes.length===64)delay=80;
      }
      for(const revision of revisions.sort((a,b)=>a-b))onRevision(revision);
    }catch(error){
      if(!visible())return;
      if(editing&&error.status===400&&editing.flight){
        editing.buffer=compose(editing.flight.op,editing.buffer);editing.flight=null;persist(editing);
      }
      delay=Math.min(15000,1000*2**Math.min(4,++retry));
      peers=[];
      for(const d of Object.values(docs)){
        cursors(d);
        d.status.textContent=error.status?error.message:pending(d)&&d.stored?'Draft saved in this tab · reconnecting…':'Reconnecting…';
      }
    }finally{busy=false;schedule(delay);}
  }
  return {root,start:()=>schedule(0)};
}
