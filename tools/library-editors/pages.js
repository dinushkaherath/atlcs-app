import {Extension} from '@tiptap/core';
import {Plugin,PluginKey} from '@tiptap/pm/state';
import {Decoration,DecorationSet} from '@tiptap/pm/view';

// US Letter at 96 dots per inch, with one-inch margins.
export const page={width:816,height:1056,margin:96,gap:24};
const pitch=page.height+page.gap,room=page.height-2*page.margin;
const key=new PluginKey('pages');
// Breaks are display-only spacers between blocks, lines or table rows. They are never saved.
export const Pages=Extension.create({
  name:'pages',
  addProseMirrorPlugins:()=>[new Plugin({key,
    state:{init:()=>DecorationSet.empty,apply:(tr,set)=>tr.getMeta(key)??set.map(tr.mapping,tr.doc)},
    props:{decorations:state=>key.getState(state)}
  })]
});
function spacer({height,type,columns}){
  const node=document.createElement(type==='row'?'tr':type==='line'?'span':'div');
  node.className='page-gap';node.contentEditable='false';node.setAttribute('aria-hidden','true');
  if(type==='row'){
    const cell=node.appendChild(document.createElement('td'));
    cell.colSpan=columns;cell.style.height=height+'px';
  }else node.style.height=height+'px';
  return node;
}

export function paginate(editor,paper,sheets,host,moved){
  let paged=false,frame,last='',count=0,settling=0,fitted=0,setup={};
  const view=editor.view;
  function show(breaks){
    const signature=breaks.map(each=>each.pos+':'+Math.round(each.height)+each.type+each.columns).join();
    const shown=key.getState(view.state).find();
    if(signature===last&&shown.length===breaks.length&&shown.every((each,i)=>each.from===breaks[i].pos))return;
    last=signature;
    view.dispatch(view.state.tr.setMeta(key,DecorationSet.create(view.state.doc,breaks.map(each=>
      Decoration.widget(each.pos,()=>spacer(each),{side:-1,ignoreSelection:true,key:each.type+Math.round(each.height)+'/'+each.columns})))).setMeta('addToHistory',false));
    moved?.();
  }
  // The box of the character after a position. At a wrap, Safari reports the end of the line above instead.
  function letter(pos){
    const {node,offset}=view.domAtPos(pos,1);
    if(node.nodeType===3&&offset<node.length){
      const range=document.createRange();
      range.setStart(node,offset);range.setEnd(node,offset+1);
      const box=[...range.getClientRects()].at(-1);
      if(box?.height)return box;
    }
    return view.coordsAtPos(pos,1);
  }
  function measure(scale){
    const origin=paper.getBoundingClientRect().top,gaps=[...view.dom.querySelectorAll('.page-gap')].map(node=>{
      const box=node.getBoundingClientRect();return {end:(box.bottom-origin)/scale,height:box.height/scale};
    });
    // Positions as they would be without the current spacers.
    const natural=value=>{
      const at=(value-origin)/scale;
      let sum=0;
      for(const gap of gaps)if(gap.end<=at+1)sum+=gap.height;
      return at-sum;
    };
    const breaks=[];
    let start=page.margin,sheet=0,added=0;
    function cut(pos,top,type,columns){
      if(top<=start+2)return false;
      sheet=Math.max(sheet+1,Math.ceil((top+added-page.margin)/pitch));
      const height=sheet*pitch+page.margin-top-added;
      breaks.push({pos,height,type,columns});added+=height;start=top;
      return true;
    }
    const limit=()=>start+room+1;
    function visit(node,pos,before){
      const dom=view.nodeDOM(pos);
      if(!dom?.getBoundingClientRect)return;
      const box=dom.getBoundingClientRect(),top=natural(box.top);
      if(natural(box.bottom)<=limit())return;
      if(node.type.name==='table'){
        let columns=0;
        node.firstChild.forEach(cell=>{columns+=cell.attrs.colspan;});
        node.forEach((row,offset,i)=>{
          const el=view.nodeDOM(pos+1+offset)?.getBoundingClientRect();
          if(el&&natural(el.bottom)>limit())cut(i?pos+1+offset:before,natural(el.top),i?'row':'block',columns);
        });
      }else if(node.isTextblock&&node.content.size){
        const line=parseFloat(getComputedStyle(dom).lineHeight)||0,end=pos+1+node.content.size;
        for(let from=pos+1;from<end&&natural(box.bottom)>limit();){
          let low=from,high=end;
          while(low<high){
            const middle=low+high>>1;
            if(natural(letter(middle).bottom)>limit())high=middle;else low=middle+1;
          }
          if(low>=end)break;
          const text=letter(low),height=(text.bottom-text.top)/scale;
          if(low===pos+1){if(!cut(before,top,'block'))break;}
          else if(!cut(low,natural(text.top)-Math.max(0,(line-height)/2),'line'))break;
          from=low+1;
        }
      }else if(!node.isLeaf&&!node.isTextblock){
        node.forEach((child,offset,i)=>visit(child,pos+1+offset,i?pos+1+offset:before));
      }else{
        // A floated or overlapping picture sits its top margin below the place it is anchored, where the page must break.
        const style=getComputedStyle(dom),offset=style.float==='none'&&style.position!=='absolute'?0:parseFloat(style.marginTop)||0;
        cut(before,top-offset,'block');
      }
    }
    view.state.doc.forEach((node,offset)=>visit(node,offset,offset));
    const bottom=natural(view.dom.lastElementChild?.getBoundingClientRect().bottom??origin)+added;
    return {breaks,pages:Math.max(sheet+1,Math.ceil((bottom-page.margin-room-1)/pitch)+1)};
  }
  function draw(){
    frame=null;
    if(editor.isDestroyed||!host.isConnected)return;
    // A change during composition would interrupt it.
    if(view.composing){view.dom.addEventListener('compositionend',()=>setTimeout(schedule),{once:true});return;}
    if(!paged){
      paper.style.transform=host.style.height='';
      view.dom.style.minHeight='';sheets.replaceChildren();count=0;
      show([]);return;
    }
    const width=host.clientWidth;
    if(!width)return;
    if(width!==fitted){fitted=width;settling=0;}
    const scale=Math.min(1,width/page.width);
    paper.style.transform=scale===1?'':'scale('+scale+')';
    const {breaks,pages}=measure(scale),height=pages*pitch-page.gap;
    show(breaks);
    if(count!==pages){
      count=pages;
      // Each sheet shows the header at the top and the footer with the page number at the bottom.
      sheets.replaceChildren(...Array.from({length:pages},(_,i)=>{
        const node=document.createElement('div'),head=document.createElement('span'),foot=document.createElement('span');
        node.style.top=i*pitch+'px';head.className='page-head';foot.className='page-foot';
        head.textContent=setup.header||'';
        foot.textContent=[setup.footer,setup.numbers===false?'':i+1+' / '+pages].filter(Boolean).join('  ·  ');
        node.append(head,foot);
        return node;
      }));
    }
    view.dom.style.minHeight=height+'px';
    host.style.height=height*scale+'px';
  }
  const schedule=()=>{settling=0;frame??=requestAnimationFrame(draw);};
  editor.on('transaction',({transaction})=>{if(transaction.docChanged)schedule();});
  // Text also moves when a font or image arrives. Stop after a few passes in case two layouts alternate.
  const observer=new ResizeObserver(()=>{if(paged&&settling++<4)frame??=requestAnimationFrame(draw);});
  observer.observe(host);observer.observe(view.dom);
  document.fonts?.addEventListener('loadingdone',schedule);
  return {
    set(value){paged=value;host.classList.toggle('paged',paged);last='';schedule();},
    layout(value){setup=value||{};count=0;schedule();},
    destroy(){cancelAnimationFrame(frame);observer.disconnect();document.fonts?.removeEventListener('loadingdone',schedule);}
  };
}
