import {api} from '../api.js';
import {jsonRequest} from './forms.js';

const palette=['#a32b62','#006b58','#7241ac','#1761b0','#a7450e','#306526','#ad2640','#4057a4'];
const color=peer=>palette[peer.tint%palette.length];
const cellId=field=>Number(field.dataset.r)*26+Number(field.dataset.c);
const cellSelector=id=>'[data-r="'+Math.floor(id/26)+'"][data-c="'+id%26+'"]';
const initials=name=>name.split(/\s+/).slice(0,2).map(word=>[...word][0]).join('').toUpperCase();

// Measure using the same font, wrapping width and padding as the native control.
// The mirror is outside the scroll area so it never affects editing or undo.
function measure(field,peer,mirror){
  const style=getComputedStyle(field);
  for(const key of ['font','lineHeight','letterSpacing','textAlign','textIndent','padding','tabSize','wordBreak','direction'])
    mirror.style[key]=style[key];
  mirror.style.whiteSpace=field.tagName==='TEXTAREA'?'pre-wrap':'pre';
  mirror.style.width=field.clientWidth+'px';
  mirror.textContent=field.value+'\u200b';
  const node=mirror.firstChild,range=document.createRange(),length=field.value.length;
  const start=Math.min(peer.start,length),end=Math.min(peer.end,length);
  range.setStart(node,start);range.setEnd(node,end);
  const boxes=start!==end?[...range.getClientRects()]:[];
  const caret=peer.backward?start:end;
  range.setStart(node,caret);range.collapse(true);
  let rect=range.getBoundingClientRect();
  if(!rect.height){
    range.setEnd(node,caret+1);
    rect=range.getClientRects()[0]||rect;
  }
  const origin=mirror.getBoundingClientRect(),target=field.getBoundingClientRect();
  const offset=box=>({left:target.left+field.clientLeft+box.left-origin.left-field.scrollLeft,
    top:target.top+field.clientTop+box.top-origin.top-field.scrollTop,width:box.width,height:box.height});
  return {caret:offset(rect),boxes:boxes.map(offset)};
}

export function editorPresence(dialog,path,kind,user,signal,state,goToSlide){
  const life=new AbortController(),listen={signal:life.signal},session=crypto.randomUUID();
  const endpoint=path+'?presence=1',body=dialog.querySelector('[data-body]');
  const strip=document.createElement('div'),layer=document.createElement('div'),mirror=document.createElement('div');
  strip.className='editor-peers staff-row';strip.setAttribute('aria-label','Active editors');
  strip.setAttribute('role','group');
  layer.className='editor-marks';mirror.className='editor-mirror';
  for(const el of [layer,mirror])el.setAttribute('aria-hidden','true');
  dialog.querySelector('[data-peers]').append(strip);dialog.append(layer,mirror);
  let source,peers=[],following='',field=null,anchor=null,extended=false,activeAt=Date.now(),typedAt=0;
  let lastRoster='',last='',lastSent=0,timer,frame,heartbeat,sending=false,again=false,disposed=false;
  const visible=()=>!disposed&&dialog.open&&!document.hidden&&state().edit;
  const key=p=>p.actor+'/'+p.session;
  const selected=()=>peers.find(p=>key(p)===following);
  function avatars(){
    if(!selected())following='';
    const existing=new Map([...strip.children].map(node=>[node.dataset.peer,node]));
    for(const peer of peers){
      const id=key(peer),on=id===following;
      let button=existing.get(id);
      existing.delete(id);
      if(!button){
        button=document.createElement('button');button.type='button';button.dataset.peer=id;
        button.innerHTML='<b></b><span></span>';
        button.style.setProperty('--peer',color(peer));
        button.onclick=()=>{
          following=following===id?'':id;
          avatars();paint(true);
        };
        strip.append(button);
      }
      const label=peer.name+(peer.actor===user?' (other session)':'');
      const status=peer.idle?'Idle':peer.typing?'Typing…':on?'Following':'Active';
      button.firstChild.textContent=initials(peer.name);
      button.lastChild.textContent=on?'Following':peer.typing?'Typing…':'';
      button.dataset.idle=String(peer.idle);
      button.title=(on?'Stop following ':'Follow ')+label;
      button.setAttribute('aria-label',button.title+' · '+status);
      button.setAttribute('aria-pressed',String(on));
    }
    for(const node of existing.values())node.remove();
    strip.hidden=!peers.length;
    dialog.classList.toggle('has-peers',!!peers.length);
  }
  function stopFollowing(){
    if(following){following='';avatars();}
  }
  // A position can describe text that has not arrived here yet. Until it does,
  // keep the newest position that fits the text on this screen.
  function placed(peer){
    const {revision}=state(),at=peer.reports.findLastIndex(report=>report.revision<=revision);
    if(at>0)peer.reports.splice(0,at);
    return {...peer.reports[0],idle:peer.idle};
  }
  function mark(type,peer,left,top,width,height){
    const node=document.createElement('span');
    node.className='peer-'+type;node.dataset.idle=String(peer.idle);
    node.style.cssText='--peer:'+color(peer)+';left:'+left+'px;top:'+top+'px;width:'+width+'px;height:'+height+'px';
    layer.append(node);return node;
  }
  function paint(follow=false){
    if(!visible())return;
    const leader=selected();
    if(follow&&leader&&kind==='presentation'&&leader.index!==state().index)goToSlide(leader.index);
    cancelAnimationFrame(frame);
    frame=requestAnimationFrame(()=>{
      layer.replaceChildren();
      if(!visible())return;
      const {book,rich}=state();
      if(book){
        book.highlight(peers.filter(p=>p.field==='cell').map(p=>({...p,color:color(p)})),follow?leader?.session:null);
        return;
      }
      const bounds=body.getBoundingClientRect(),host=dialog.getBoundingClientRect();
      layer.style.cssText='left:'+(bounds.left-host.left-dialog.clientLeft)+'px;top:'+(bounds.top-host.top-dialog.clientTop)+'px;width:'+body.clientWidth+'px;height:'+body.clientHeight+'px';
      for(const latest of peers){
        const peer=placed(latest);
        if(!peer.field)continue;
        // Slides and document tabs: only people on the same one.
        if((kind==='presentation'||kind==='document')&&peer.index!==state().index)continue;
        const cell=peer.field==='cell',prefix=kind==='form'&&peer.field!=='description'?'[data-question="'+peer.index+'"] ':'';
        const target=rich?body.querySelector('[data-rich],[data-plan]'):body.querySelector(cell?cellSelector(peer.end):prefix+'[data-field="'+peer.field+'"]');
        if(!target)continue;
        const track=follow&&latest===leader;
        if(track&&!rich)target.scrollIntoView({block:'nearest',inline:'nearest'});
        const rect=target.getBoundingClientRect();
        let caret=rect,boxes=[rect];
        if(rich){
          ({caret,boxes}=rich.measure(peer));
          if(track&&rich.reveal)rich.reveal(peer);
          else if(track&&(caret.top<bounds.top+24||caret.bottom>bounds.bottom))body.scrollTop+=caret.top-bounds.top-bounds.height/2;
        }else if(cell){
          const first=body.querySelector(cellSelector(peer.start))?.getBoundingClientRect()||rect;
          boxes=[{left:Math.min(rect.left,first.left),top:Math.min(rect.top,first.top),
            width:Math.abs(rect.left-first.left)+rect.width,height:Math.abs(rect.top-first.top)+rect.height}];
        }else if(target.matches('textarea,input:not([type=checkbox])')){
          ({caret,boxes}=measure(target,peer,mirror));
          if(track){
            if(caret.top<rect.top+16||caret.top+caret.height>rect.bottom-4)target.scrollTop+=caret.top-rect.top-rect.height/2;
            if(caret.left<rect.left||caret.left>rect.right)target.scrollLeft+=caret.left-rect.left-rect.width/2;
            ({caret,boxes}=measure(target,peer,mirror));
          }
        }
        // The document editor gives some positions as edges only.
        const tall=caret.height??caret.bottom-caret.top;
        for(const box of boxes){
          const x=Math.max(box.left,cell?bounds.left:rect.left),y=Math.max(box.top,cell?bounds.top:rect.top);
          const w=Math.min(box.left+box.width,cell?bounds.right:rect.right)-x,h=Math.min(box.top+box.height,cell?bounds.bottom:rect.bottom)-y;
          if(w>0&&h>0&&y+h>=bounds.top&&y<bounds.bottom)mark(cell?'cells':'range',peer,x-bounds.left,y-bounds.top,w,h);
        }
        if(caret.top+tall<rect.top||caret.top>=rect.bottom||caret.left<rect.left||caret.left>rect.right)continue;
        const x=caret.left-bounds.left,y=caret.top-bounds.top;
        if(y+tall<0||y>body.clientHeight||x<0||x>body.clientWidth)continue;
        mark('cursor',peer,x,y,2,tall);
        const flag=mark('name',peer,Math.max(0,Math.min(x,body.clientWidth-108)),y>=17?y-17:y+tall,108,17);
        flag.textContent=peer.name;
      }
      mirror.textContent='';
    });
  }
  function position(){
    const {index,revision,ahead}=state();
    const data={session,revision:revision+ahead,index:kind==='presentation'||kind==='document'?index:0,field:'',start:0,end:0,
      typing:Date.now()-typedAt<1500,idle:Date.now()-activeAt>=45000};
    if(state().book&&state().range)return {...data,...state().range};
    if(state().rich)return {...data,field:'text',...state().rich.selection()};
    if(!field||!body.contains(field))return data;
    if(field.matches('[data-cell]')){
      data.end=cellId(field);data.start=anchor??data.end;data.field='cell';
    }else{
      data.field=field.dataset.field;
      if(kind==='form')data.index=Number(field.closest('[data-question]')?.dataset.question||0);
      data.start=field.selectionStart??0;data.end=field.selectionEnd??0;data.backward=field.selectionDirection==='backward';
    }
    return data;
  }
  async function send(){
    timer=null;
    if(!visible())return;
    if(sending){again=true;return;}
    const data=position(),encoded=JSON.stringify(data);
    if(last===encoded&&Date.now()-lastSent<9000)return;
    sending=true;lastSent=Date.now();
    try{await api(endpoint,jsonRequest('POST',data));last=encoded;}
    catch{last='';}
    finally{sending=false;if(again){again=false;schedule();}}
  }
  function schedule(){
    if(!timer&&visible())timer=setTimeout(send,Math.max(0,120-(Date.now()-lastSent)));
  }
  function showRange(){
    for(const el of body.querySelectorAll('.local-cells'))el.classList.remove('local-cells');
    if(!field?.matches('[data-cell]')||anchor==null||anchor===cellId(field))return;
    const end=cellId(field);
    const rows=[Math.floor(anchor/26),Math.floor(end/26)],columns=[anchor%26,end%26];
    const table=field.closest('tbody');
    for(let r=Math.min(...rows);r<=Math.max(...rows);r++){
      for(let c=Math.min(...columns);c<=Math.max(...columns);c++)
        table.rows[r]?.cells[c+1]?.classList.add('local-cells');
    }
  }
  function activity(event){
    if(!visible())return;
    // Typing here moves the text under other people's cursors.
    if(event.type==='input'){typedAt=Date.now();if(peers.length)paint();}
    if(event.type!=='selectionchange')activeAt=Date.now();
    const el=event.type==='selectionchange'?document.activeElement:event.target;
    if(body.contains(el)&&el.matches('[data-field],[data-cell]')){
      if(el.matches('[data-cell]')&&el!==field&&!extended)anchor=cellId(el);
      field=el;
      if(kind==='spreadsheet'&&(event.type==='focusin'||event.type==='pointerup'))showRange();
    }
    schedule();
  }
  body.addEventListener('pointerdown',event=>{
    stopFollowing();
    extended=event.shiftKey;
    if(event.target.matches('[data-cell]')&&!extended)anchor=cellId(event.target);
  },listen);
  body.addEventListener('keydown',event=>{
    stopFollowing();
    extended=event.shiftKey;
    if(!event.target.matches('[data-cell]'))return;
    if(!extended){if(anchor!==cellId(event.target)){anchor=cellId(event.target);showRange();}return;}
    const step={ArrowUp:-26,ArrowDown:26,ArrowLeft:-1,ArrowRight:1}[event.key];
    if(!step)return;
    event.preventDefault();event.stopPropagation();
    const from=cellId(event.target),next=from+step;
    if(Math.abs(step)===1&&Math.floor(next/26)!==Math.floor(from/26))return;
    body.querySelector(cellSelector(next))?.focus();
  },{capture:true,...listen});
  for(const type of ['focusin','input','select','keyup','pointerup','change'])body.addEventListener(type,activity,listen);
  document.addEventListener('selectionchange',activity,listen);
  dialog.querySelector('[data-bar]').addEventListener('pointerdown',stopFollowing,listen);
  body.addEventListener('wheel',stopFollowing,{passive:true,...listen});
  let scrollFrame=0;
  body.addEventListener('scroll',()=>{
    if(!peers.length||scrollFrame)return;
    scrollFrame=requestAnimationFrame(()=>{scrollFrame=0;paint();});
  },{capture:true,passive:true,...listen});
  const observer=new ResizeObserver(()=>paint(!!following));observer.observe(body);
  function leave(){
    if(!source)return;
    source.close();source=null;clearInterval(heartbeat);clearTimeout(timer);timer=null;
    peers=[];avatars();layer.replaceChildren();last=lastRoster='';
    void api(endpoint,{...jsonRequest('POST',{session,leave:true}),keepalive:true}).catch(()=>{});
  }
  function refresh(){
    if(!visible()){leave();return;}
    if(!window.EventSource)return;
    if(!source){
      activeAt=Date.now();lastSent=typedAt=0;
      source=new EventSource('/api/'+endpoint+'&session='+session);
      source.onmessage=event=>{
        const now=Date.now();
        const others=JSON.parse(event.data).filter(p=>p.session!==session||p.actor!==user);
        const signature=JSON.stringify(others);
        if(signature===lastRoster)return;
        lastRoster=signature;
        peers=others.map(p=>{
          const prev=peers.find(each=>key(each)===key(p));
          if(prev?.seen===p.seen)return {...p,received:prev.received,reports:prev.reports};
          return {...p,received:now,reports:[...(prev?.reports??[]).slice(-60),p]};
        });
        avatars();paint(true);
      };
      source.onopen=()=>{last='';schedule();};
      heartbeat=setInterval(()=>{
        schedule();
        const remaining=peers.filter(p=>Date.now()-p.received<30000);
        if(remaining.length!==peers.length){peers=remaining;avatars();paint();}
      },1000);
    }
    schedule();if(peers.length)paint(!!following);
  }
  function destroy(){
    disposed=true;leave();life.abort();observer.disconnect();cancelAnimationFrame(frame);
    signal.removeEventListener('abort',destroy);
  }
  dialog.addEventListener('close',destroy,{once:true});
  signal.addEventListener('abort',destroy,{once:true});
  document.addEventListener('visibilitychange',refresh,listen);
  window.addEventListener('pagehide',leave,listen);
  window.addEventListener('pageshow',refresh,listen);
  refresh();
  return refresh;
}
