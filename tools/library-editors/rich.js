import {Editor,Node} from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {Markdown} from '@tiptap/markdown';
import {Table,TableKit} from '@tiptap/extension-table';
// The stock version adds a blank line that comes back as an empty paragraph.
const PlainTable=Table.extend({renderMarkdown:(...args)=>Table.config.renderMarkdown(...args).trim()});
import Image from '@tiptap/extension-image';
import {NodeSelection,TextSelection} from '@tiptap/pm/state';
import {Slice} from '@tiptap/pm/model';
import {Aligned,Look,Tags,Scripts,useParser,StyledHeading,StyledParagraph,cleanPaste,fonts} from './styles.js';
import {Pages,paginate} from './pages.js';
import {changeLog} from './follow.js';
import {Find,finder} from './find.js';
export {fonts};
const libraryId=src=>/^acs:([a-f0-9-]{36})$/.exec(src||'')?.[1];
// Pictures pasted or dropped here are copied into the Team Library. Until then they are shown from where they came.
const copying=new Map(),copied=new Map(),changes=new EventTarget();
const picture=src=>copying.get(src)||'';
function setPicture(src,state){copying.set(src,state);changes.dispatchEvent(new Event(src));}
const local=src=>/^(?:blob|data):/.test(src||'');
const notes={copying:'Copying picture to the Team Library…',failed:'This picture could not be copied. Use Insert photo or file to add it.'};
// A picture's width is a share of the text column, so it looks the same on a phone, on pages and in Word.
export const positions=['center','right','wrap-left','wrap-right','free','front','behind'];
// In front of and behind text, a picture takes no room: the text lays out as if it were not there.
const overlaps=position=>position==='front'||position==='behind';
// Free, in front and behind are all placed by an offset from the block they are anchored to.
const placed=position=>position==='free'||overlaps(position);
export const pictureSizes={small:25,medium:50,large:75,full:100};
const textWidth=624; // A US Letter line with one-inch margins, in CSS pixels.
const share=value=>Math.max(10,Math.min(100,Math.round(value)));
const across=value=>Math.max(0,Math.min(90,Math.round(value)||0));
function readWidth(el){
  const given=(el.getAttribute('width')||el.style.width||'').trim();
  const percent=/^(\d+(?:\.\d+)?)%$/.exec(given),pixels=/^(\d+(?:\.\d+)?)(?:px)?$/.exec(given);
  // Google Docs gives pixels on its 6.5-inch line, the same as ours.
  return percent?share(+percent[1]):pixels&&+pixels[1]?share(+pixels[1]/textWidth*100):null;
}
const fromAddress=value=>{const id=/\/api\/staff\/library\/([a-f0-9-]{36})$/.exec(value||'');return id?'acs:'+id[1]:value;};
const quote=value=>String(value??'').replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
const unquote=value=>value.replace(/&quot;/g,'"').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
// A freely placed picture stays anchored to its place in the text. `x` is its left edge as a share of the column and
// `y` is how far below the anchor's top it sits, in CSS pixels. It floats toward the nearer edge, so text runs on the wider side.
const freeWidth=width=>width??50;
const offset=value=>Math.max(0,Math.min(2000,Math.round(value)||0));
function freeSpot({width,x,y}){
  const w=freeWidth(width),left=Math.max(0,Math.min(100-w,x??0));
  return {w,left,side:left+w/2<=50?'left':'right',y:offset(y)};
}
// Put the free picture at `pos` so its top lands at the screen position `top`. It is anchored to the last block that starts
// above that point. Moving a float reflows the text above where it lands, so the result is measured and corrected.
function settle(editor,pos,{x,top,scale}){
  for(let pass=0;pass<3;pass++){
    const {state,view}=editor,node=state.doc.nodeAt(pos);
    if(node?.type.name!=='image')return;
    let anchor=null,anchorTop=0,first=null,firstTop=0;
    state.doc.forEach((child,at)=>{
      if(child.type.name==='image')return;
      const box=view.nodeDOM(at)?.getBoundingClientRect?.();
      if(!box)return;
      if(first===null){first=at;firstTop=box.top;}
      if(box.top<=top+1){anchor=at;anchorTop=box.top;}
    });
    if(anchor===null){anchor=first;anchorTop=firstTop;}
    if(anchor===null)return;
    const attrs={...node.attrs,x,y:offset((top-anchorTop)/scale)};
    const tr=state.tr;
    if(anchor===pos+node.nodeSize)tr.setNodeMarkup(pos,undefined,attrs);
    else{
      tr.delete(pos,pos+node.nodeSize);
      pos=tr.mapping.map(anchor);
      tr.insert(pos,node.type.create(attrs));
    }
    if(tr.docChanged)view.dispatch(tr.setSelection(NodeSelection.create(tr.doc,pos)));
    const now=view.nodeDOM(pos)?.getBoundingClientRect?.().top;
    if(now==null||Math.abs(now-top)<=2)return;
  }
}
function placeFigure(dom,attrs){
  const {width,position}=attrs;
  dom.dataset.position=position||'left';
  // An overlapping picture is sized from --share-w in the stylesheet, since it is measured against the column, not its own box.
  dom.style.width=overlaps(position)||width==null&&position!=='free'?'':(position==='free'?freeWidth(width):width)+'%';
  dom.classList.toggle('sized',width!=null||placed(position));
  if(placed(position)){
    const {w,left,side,y}=freeSpot(attrs);
    if(position==='free')dom.dataset.side=side;else delete dom.dataset.side;
    dom.style.setProperty('--x',left+'%');dom.style.setProperty('--from-right',(100-left-w)+'%');dom.style.setProperty('--y',y+'px');
    dom.style.setProperty('--share-x',left);dom.style.setProperty('--share-w',w);
  }else{
    delete dom.dataset.side;
    for(const name of ['--x','--from-right','--y','--share-x','--share-w'])dom.style.removeProperty(name);
  }
}
const privateImage=Image.extend({
  addAttributes(){
    return {...this.parent?.(),
      src:{default:null,parseHTML:el=>fromAddress(el.getAttribute('src'))},
      width:{default:null,parseHTML:readWidth,renderHTML:()=>({})},
      height:{default:null,parseHTML:()=>null,renderHTML:()=>({})},
      position:{default:null,parseHTML:el=>positions.includes(el.dataset.position)?el.dataset.position:null,renderHTML:()=>({})},
      x:{default:null,parseHTML:el=>el.dataset.x==null?null:across(+el.dataset.x),renderHTML:()=>({})},
      y:{default:null,parseHTML:el=>el.dataset.y==null?null:offset(+el.dataset.y),renderHTML:()=>({})}};
  },
  renderHTML({node}){
    const {src,alt,width,position,x,y}=node.attrs,id=libraryId(src);
    return id?['img',{src:'/api/staff/library/'+id,alt:alt||'',...width!=null?{width:width+'%'}:{},...position?{'data-position':position}:{},
      ...placed(position)?{'data-x':String(x??0),'data-y':String(y??0)}:{}}]:['span',{},alt||'External image'];
  },
  // Markdown has no picture size, so a sized or placed picture is written as an img tag on its own line.
  renderMarkdown:node=>{
    const {src='',alt='',title,width,position,x,y}=node.attrs??{};
    if(width==null&&!position){
      const text=String(alt??'').replace(/[[\]\\]/g,'\\$&');
      return title?`![${text}](${src} "${String(title).replace(/"/g,'\\"')}")`:`![${text}](${src})`;
    }
    return '<img src="'+quote(src)+'" alt="'+quote(alt)+'"'+(width!=null?' width="'+width+'%"':'')+(position?' data-position="'+position+'"':'')+
      (placed(position)?' data-x="'+(x??0)+'" data-y="'+(y??0)+'"':'')+'>';
  },
  addNodeView:()=>({node,editor,getPos})=>{
    const {src,alt}=node.attrs,id=libraryId(src);
    if(id){
      const dom=document.createElement('div'),img=dom.appendChild(document.createElement('img'));
      dom.className='library-picture';img.src='/api/staff/library/'+id;img.alt=alt||'';img.draggable=false;
      placeFigure(dom,node.attrs);
      if(editor.isEditable)for(const corner of ['nw','ne','sw','se']){
        const handle=dom.appendChild(document.createElement('span'));
        handle.className='picture-handle';handle.dataset.corner=corner;handle.setAttribute('aria-hidden','true');
        handle.addEventListener('pointerdown',event=>resize(event,corner));
      }
      // The text column in screen pixels. Pages view scales the paper on narrow screens.
      function measureColumn(){
        const column=dom.parentElement,style=getComputedStyle(column),box=column.getBoundingClientRect();
        const scale=box.width/column.offsetWidth||1;
        return {scale,left:box.left+parseFloat(style.paddingLeft)*scale,
          room:(column.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight))*scale};
      }
      const commit=attrs=>{
        const pos=getPos();
        if(typeof pos!=='number')return;
        const tr=editor.state.tr.setNodeMarkup(pos,undefined,{...node.attrs,...attrs});
        editor.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc,pos)));
      };
      // Drag a corner. The far side stays put, or both sides move for a centered picture.
      function resize(event,corner){
        if(event.button)return;
        event.preventDefault();event.stopPropagation();
        const handle=event.currentTarget,{room}=measureColumn(),free=placed(node.attrs.position);
        const start=dom.getBoundingClientRect().width,x=event.clientX,spot=freeSpot(node.attrs);
        const sign=corner.endsWith('w')?-1:1,factor=(node.attrs.position==='center'?2:1);
        let width=share(start/room*100),left=spot.left;
        handle.setPointerCapture(event.pointerId);dom.classList.add('resizing');
        const move=next=>{
          width=share((start+sign*(next.clientX-x)*factor)/room*100);
          if(free){
            if(sign<0)width=Math.min(width,spot.left+spot.w);else width=Math.min(width,100-spot.left);
            left=sign<0?spot.left+spot.w-width:spot.left;
          }
          placeFigure(dom,{...node.attrs,width,...free?{x:left}:{}});
        };
        const done=()=>{
          handle.removeEventListener('pointermove',move);dom.classList.remove('resizing');
          if(width!==node.attrs.width||free&&left!==node.attrs.x)commit({width,...free?{x:left}:{}});
        };
        handle.addEventListener('pointermove',move);
        handle.addEventListener('pointerup',done,{once:true});handle.addEventListener('pointercancel',done,{once:true});
      }
      // A selected placed picture follows the pointer. It is dropped beside the paragraph under its top edge.
      let moving=false;
      function startMove(event){
        if(!placed(node.attrs.position)||event.button||!editor.isEditable||event.target.closest('.picture-handle')||!dom.classList.contains('ProseMirror-selectednode'))return;
        const sx=event.clientX,sy=event.clientY;
        dom.setPointerCapture(event.pointerId);
        const move=next=>{
          const dx=next.clientX-sx,dy=next.clientY-sy;
          if(!moving&&Math.hypot(dx,dy)<5)return;
          moving=true;dom.classList.add('moving');
          dom.style.translate=dx+'px '+dy+'px';
        };
        const done=()=>{
          dom.removeEventListener('pointermove',move);
          if(!moving)return;
          const box=dom.getBoundingClientRect();
          dom.style.translate='';dom.classList.remove('moving');
          setTimeout(()=>{moving=false;});
          drop(box);
        };
        dom.addEventListener('pointermove',move);
        dom.addEventListener('pointerup',done,{once:true});dom.addEventListener('pointercancel',done,{once:true});
      }
      function drop(box){
        const {left,room,scale}=measureColumn(),pos=getPos();
        if(typeof pos!=='number')return;
        const spot=freeSpot(node.attrs),x=Math.max(0,Math.min(100-spot.w,Math.round((box.left-left)/room*100)));
        settle(editor,pos,{x,top:box.top,scale});
        editor.view.focus();
      }
      if(editor.isEditable){
        dom.addEventListener('pointerdown',startMove);
        dom.addEventListener('dragstart',event=>{if(placed(node.attrs.position))event.preventDefault();});
        // Text covers a picture behind it, so the editor passes on presses that miss the text (see `behind` below).
        dom.startMove=startMove;
      }
      return {dom,
        stopEvent:event=>Boolean(event.target.closest?.('.picture-handle'))||placed(node.attrs.position)&&(moving||event.type==='dragstart'),
        ignoreMutation:()=>true};
    }
    const dom=document.createElement('span');
    dom.className='library-picture-note';dom.contentEditable='false';
    const draw=()=>{
      const state=picture(src);
      dom.dataset.state=state||'outside';
      dom.replaceChildren();
      if(state==='copying'&&local(src)){const preview=document.createElement('img');preview.src=src;preview.alt='';dom.append(preview);}
      const note=document.createElement('span');
      note.textContent=notes[state]||'Picture from outside the Team Library. Use Insert photo or file to add it.';
      dom.append(note);
    };
    draw();changes.addEventListener(src,draw);
    return {dom,destroy:()=>changes.removeEventListener(src,draw)};
  }
});
// Reads the img tags written above. It never appears in a document itself.
const PictureTag=Node.create({
  name:'pictureTag',group:'',
  markdownTokenName:'pictureTag',
  parseMarkdown:token=>({type:'image',attrs:token.attrs}),
  markdownTokenizer:{
    name:'pictureTag',level:'block',start:src=>src.search(/^<img\s/m),
    tokenize(src){
      const match=/^<img\s([^<>]*?)\/?>[ \t]*(?:\n+|$)/.exec(src);
      if(!match)return;
      const given=Object.fromEntries([...match[1].matchAll(/([a-z-]+)="([^"]*)"/g)].map(([,name,value])=>[name,unquote(value)]));
      if(!given.src)return;
      const width=/^(\d+(?:\.\d+)?)%$/.exec(given.width||'');
      const position=positions.includes(given['data-position'])?given['data-position']:null;
      return {type:'pictureTag',raw:match[0],attrs:{src:given.src,alt:given.alt||null,width:width?share(+width[1]):null,position,
        x:placed(position)?across(+given['data-x']):null,y:placed(position)?offset(+given['data-y']):null}};
    }
  }
});
const pictureTypes=/^image\/(?:jpeg|png|webp|gif)$/;
// Pasted HTML can hold whole pictures as data URLs. Keep the document small with a short blob URL instead.
function shortenPictures(html){
  return html.replace(/(<img\b[^>]*?\bsrc=")(data:image\/[a-z+.-]+;base64,[^"]+)"/gi,(all,start,data)=>{
    try{
      const [head,body]=data.split(','),bytes=Uint8Array.from(atob(body),c=>c.charCodeAt(0));
      return start+URL.createObjectURL(new Blob([bytes],{type:head.slice(5,head.indexOf(';'))}))+'"';
    }catch{return all;}
  });
}
export const extensions=editable=>[StarterKit.configure({paragraph:false,heading:false,link:{openOnClick:!editable,autolink:false,protocols:['acs']}}),
  StyledParagraph,StyledHeading.configure({levels:[1,2,3]}),Aligned,Look,Tags,Scripts,Markdown,TableKit.configure({table:false}),PlainTable,privateImage,PictureTag,Pages,Find];
export function mount(element,text,editable,changed,active,{paged=false,moved,copy,page:setup}={}){
  let dirty=false,frame;
  const mine=new Set(),log=changeLog();
  element.innerHTML='<div class="paper"><div class="page-sheets" aria-hidden="true"></div><div></div></div>';
  const paper=element.firstElementChild;
  function toolbar(){
    if(!editable||frame)return;
    frame=requestAnimationFrame(()=>{
      frame=null;
      if(editor.isDestroyed)return;
      active(Object.fromEntries(Object.entries({bold:'bold',italic:'italic',underline:'underline',bullet:'bulletList',ordered:'orderedList',strike:'strike',superscript:'superscript',subscript:'subscript',quote:'blockquote',table:'table',link:'link'}).map(([cmd,name])=>[cmd,editor.isActive(name)])),{level:editor.isActive('heading')?editor.getAttributes('heading').level:0,
        ...editor.getAttributes('look'),align:side(),picture:chosen()?.attrs??null});
    });
  }
  const editor=new Editor({
    element:paper.lastElementChild,editable,content:text,contentType:'markdown',injectCSS:false,
    editorProps:{attributes:{'aria-label':'Document text',role:'textbox','aria-multiline':'true'},transformPastedHTML:html=>shortenPictures(cleanPaste(html)),
      transformPasted(slice,view){
        slice.content.descendants(node=>{if(node.type.name==='image'&&!libraryId(node.attrs.src)&&node.attrs.src)mine.add(node.attrs.src);});
        // On an empty line, the first pasted paragraph keeps its own alignment.
        return slice.openStart===1&&!view.state.selection.$from.parent.content.size&&slice.content.firstChild?.attrs.align?
          new Slice(slice.content,0,slice.content.childCount===1?0:slice.openEnd):slice;
      },
      // Alt and the arrow keys nudge a placed picture: 1% across, 8 pixels down.
      handleKeyDown(view,event){
        const node=chosen();
        if(!editable||!node||!placed(node.attrs.position)||!event.altKey||!/^Arrow/.test(event.key))return false;
        const spot=freeSpot(node.attrs),step={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-8],ArrowDown:[0,8]}[event.key];
        const {from}=selection(),tr=view.state.tr.setNodeMarkup(from,undefined,{...node.attrs,
          x:Math.max(0,Math.min(100-spot.w,spot.left+step[0])),y:offset(spot.y+step[1])});
        view.dispatch(tr.setSelection(NodeSelection.create(tr.doc,from)));
        return true;
      },
      handlePaste:(view,event)=>dropFiles(event.clipboardData,event.clipboardData?.getData('text/html')),
      handleDrop(view,event,slice,moved){
        if(moved)return false;
        const at=view.posAtCoords({left:event.clientX,top:event.clientY});
        return dropFiles(event.dataTransfer,'',at?.pos);
      }},
    extensions:extensions(editable),
    onUpdate(){dirty=true;changed();adopt();},onSelectionUpdate:toolbar,onCreate:toolbar,
    onTransaction({transaction,appendedTransactions=[]}){
      for(const tr of [transaction,...appendedTransactions])if(tr.docChanged)log.add((pos,assoc)=>tr.mapping.map(pos,assoc));
      toolbar();
    }
  });
  useParser(editor.markdown);
  // Text covers a picture behind it. A press that misses the words (an empty line, the end of a short line, the space
  // between paragraphs) picks the picture instead, and can drag it straight away.
  function onText(x,y){
    const caret=document.caretPositionFromPoint?.(x,y),range=caret?null:document.caretRangeFromPoint?.(x,y);
    const node=caret?caret.offsetNode:range?.startContainer,at=caret?caret.offset:range?.startOffset;
    if(node?.nodeType!==3)return false;
    const letter=document.createRange();
    for(const i of [at-1,at]){
      if(i<0||i>=node.length)continue;
      letter.setStart(node,i);letter.setEnd(node,i+1);
      for(const box of letter.getClientRects())if(x>=box.left-2&&x<=box.right+2&&y>=box.top&&y<=box.bottom)return true;
    }
    return false;
  }
  function behind(event){
    if(!editable||event.button||event.target.closest?.('.library-picture'))return;
    const dom=document.elementsFromPoint(event.clientX,event.clientY)
      .find(el=>el.matches('.library-picture[data-position=behind]')&&editor.view.dom.contains(el));
    if(!dom||onText(event.clientX,event.clientY))return;
    let at=null;
    editor.state.doc.descendants((node,pos)=>{
      if(at===null&&node.type.name==='image'&&editor.view.nodeDOM(pos)===dom)at=pos;
      return at===null;
    });
    if(at===null)return;
    event.preventDefault();event.stopPropagation();
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc,at)));
    editor.view.focus();
    dom.startMove?.(event);
  }
  editor.view.dom.addEventListener('pointerdown',behind,{capture:true});
  // A screenshot or a picture file. HTML with words in it is pasted as usual, and its pictures are copied afterwards.
  function dropFiles(data,html,pos){
    if(!editable||!copy)return false;
    const files=[...data?.files??[]].filter(file=>pictureTypes.test(file.type));
    if(!files.length||html&&new DOMParser().parseFromString(html,'text/html').body.textContent.trim())return false;
    const nodes=files.map(file=>{
      const src=URL.createObjectURL(file);mine.add(src);
      // Browsers call every screenshot "image".
      const alt=file.name.replace(/\.[^.]*$/,'');
      return editor.schema.nodes.image.create({src,alt:/^image$/i.test(alt)?'':alt});
    });
    const chain=editor.chain().focus();
    if(pos!=null)chain.insertContentAt(pos,nodes.map(node=>node.toJSON()));else chain.insertContent(nodes.map(node=>node.toJSON()));
    chain.run();
    return true;
  }
  function replace(){
    const {tr}=editor.state;
    editor.state.doc.descendants((node,pos)=>{
      if(node.type.name==='image'&&copied.has(node.attrs.src)){
        const {id,name}=copied.get(node.attrs.src);
        tr.setNodeMarkup(pos,null,{...node.attrs,src:'acs:'+id,alt:node.attrs.alt||name});
      }
    });
    if(tr.docChanged)editor.view.dispatch(tr.setMeta('addToHistory',false));
  }
  function adopt(){
    if(!editable||!copy||editor.isDestroyed)return;
    const waiting=new Set();
    editor.state.doc.descendants(node=>{
      const {src}=node.attrs??{};
      if(node.type.name==='image'&&mine.has(src)&&!picture(src))waiting.add(src);
      if(node.type.name==='image'&&copied.has(src))queueMicrotask(replace);
    });
    for(const src of waiting){
      setPicture(src,'copying');
      copy(src).then(file=>{
        copied.set(src,file);setPicture(src,'done');
        if(src.startsWith('blob:'))setTimeout(()=>URL.revokeObjectURL(src),60000);
        if(!editor.isDestroyed)replace();
      },()=>setPicture(src,'failed'));
    }
  }
  const selection=()=>editor.state.selection;
  // The selected picture, if it is one in the Library. Copies in progress and notes have no menu.
  const chosen=()=>{
    const current=selection();
    return current instanceof NodeSelection&&current.node.type.name==='image'&&libraryId(current.node.attrs.src)?current.node:null;
  };
  const side=()=>selection().$from.parent.attrs.align||'left';
  const pages=paginate(editor,paper,paper.firstElementChild,element,moved);
  pages.set(paged);pages.layout(setup);
  const textOf=node=>node.textContent.trim();
  // The first heading named Contents (or Notes) and the list right after it.
  function section(name,listType){
    let found=null;
    editor.state.doc.forEach((node,offset,index)=>{
      if(found||node.type.name!=='heading'||textOf(node)!==name)return;
      const next=editor.state.doc.maybeChild(index+1);
      found={heading:offset,list:next?.type.name===listType?{from:offset+node.nodeSize,to:offset+node.nodeSize+next.nodeSize,node:next}:null};
    });
    return found;
  }
  function point(pos){return editor.view.coordsAtPos(Math.max(1,Math.min(pos,editor.state.doc.content.size-1)));}
  return {
    destroy(){cancelAnimationFrame(frame);pages.destroy();editor.destroy();},
    paged:value=>pages.set(value),
    json:()=>editor.getJSON(),
    // Another tab's Markdown as editor JSON, for Word copies of every tab.
    parse:value=>editor.markdown.parse(value),
    flush(){if(!dirty)return;dirty=false;return editor.getMarkdown();},
    selection(){return {start:selection().from,end:selection().to,backward:selection().head<selection().anchor};},
    version:log.version,mark:log.mark,
    measure(peer){
      peer=log.follow(peer);
      const caret=point(peer.backward?peer.start:peer.end),boxes=[];
      if(peer.end>peer.start){
        const dom=p=>editor.view.domAtPos(Math.min(p,editor.state.doc.content.size));
        const a=dom(peer.start),b=dom(peer.end),range=document.createRange();
        range.setStart(a.node,a.offset);range.setEnd(b.node,b.offset);
        boxes.push(...range.getClientRects());
      }
      return {caret,boxes};
    },
    update(value){
      const {from,to,empty}=selection();
      const next=editor.schema.nodeFromJSON(editor.markdown.parse(value));
      const doc=editor.state.doc,at=doc.content.findDiffStart(next.content);
      if(at==null)return;
      const end=doc.content.findDiffEnd(next.content);
      const offset=Math.max(0,at-Math.min(end.a,end.b));
      const tr=editor.state.tr.replace(at,end.a+offset,next.slice(at,end.b+offset));
      // Text typed by someone else exactly at the cursor goes after it, as in the plain text editor.
      tr.setSelection(TextSelection.between(tr.doc.resolve(tr.mapping.map(from,empty?-1:1)),tr.doc.resolve(tr.mapping.map(to,-1))));
      editor.view.dispatch(tr.setMeta('addToHistory',false).setMeta('preventUpdate',true));dirty=false;
    },
    insert(token){editor.chain().focus().insertContent(token,{contentType:'markdown'}).run();},
    setPage(value){pages.layout(value);},
    // A list of the document's headings under a Contents heading, replaced in place when run again.
    contents(){
      const headings=[];
      editor.state.doc.forEach(node=>{if(node.type.name==='heading'&&textOf(node)&&textOf(node)!=='Contents')headings.push([node.attrs.level,textOf(node)]);});
      if(!headings.length)return false;
      const top=Math.min(...headings.map(([level])=>level));
      const markdown=headings.map(([level,title])=>'  '.repeat(Math.min(3,level-top))+'- '+title.replace(/([\\`*_[\]#<>])/g,'\\$1')).join('\n');
      const list=editor.markdown.parse(markdown).content?.[0];
      const existing=section('Contents','bulletList');
      if(existing?.list)editor.chain().focus().insertContentAt({from:existing.list.from,to:existing.list.to},list).run();
      else{
        // At the top of the document, after a title heading if it starts with one.
        const first=editor.state.doc.firstChild,at=first?.type.name==='heading'&&first.attrs.level===1?first.nodeSize:0;
        editor.chain().focus().insertContentAt(at,[{type:'heading',attrs:{level:2},content:[{type:'text',text:'Contents'}]},list]).run();
      }
      return true;
    },
    // A superscript number at the cursor, and the note itself in a numbered Notes list at the end.
    footnote(){
      const existing=section('Notes','orderedList'),number=(existing?.list?.node.childCount??0)+1;
      const at=selection().to;
      const chain=editor.chain().focus().insertContentAt(at,{type:'text',text:String(number),marks:[{type:'superscript'}]});
      const item={type:'listItem',content:[{type:'paragraph'}]};
      if(existing?.list)chain.insertContentAt(existing.list.to-1+String(number).length,item);
      else{
        // An empty last paragraph becomes the Notes heading rather than a gap before it.
        const last=editor.state.doc.lastChild,size=editor.state.doc.content.size+String(number).length;
        const empty=last?.type.name==='paragraph'&&!last.content.size;
        chain.insertContentAt(empty?{from:size-last.nodeSize,to:size}:size,[{type:'heading',attrs:{level:2},content:[{type:'text',text:'Notes'}]},{type:'orderedList',content:[item]}]);
      }
      chain.run();
      // Move to the new note so it can be typed at once.
      const end=section('Notes','orderedList')?.list;
      if(end)editor.chain().focus().setTextSelection(end.to-3).scrollIntoView().run();
      return number;
    },
    link(){return editor.getAttributes('link').href||'';},
    picture(attrs){
      const node=chosen();
      if(!node)return;
      const {from}=selection(),next={...node.attrs,...attrs};
      // Text cannot sit beside a picture as wide as the line.
      if(/^wrap/.test(next.position||'')&&(next.width==null||next.width>75))next.width=attrs.width??50;
      // Placement starts where the picture already was, and moving between free, in front and behind keeps the spot.
      if(placed(next.position)&&!placed(node.attrs.position)){
        next.width=freeWidth(next.width);
        next.x=across({center:(100-next.width)/2,right:100-next.width,'wrap-right':100-next.width}[node.attrs.position]??0);
        next.y=0;
      }
      if(placed(next.position)&&attrs.width!=null)next.x=Math.min(freeSpot(node.attrs).left,100-next.width);
      if(!placed(next.position)){next.x=null;next.y=null;}
      const tr=editor.state.tr.setNodeMarkup(from,undefined,next);
      editor.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc,from)));
      editor.view.focus();
    },
    removePicture(){if(chosen())editor.chain().focus().deleteSelection().run();},
    style(level){
      const chain=editor.chain().focus();
      (level?chain.setHeading({level}):chain.setParagraph()).run();
    },
    look(attrs){
      editor.commands.focus();
      // Change one property and keep the others, even when the selected text mixes several looks.
      const type=editor.schema.marks.look,{state}=editor,{tr}=state,{empty,ranges,$from}=state.selection;
      const merge=marks=>{
        const next={...type.isInSet(marks)?.attrs,...attrs};
        return Object.values(next).some(value=>value!=null)?type.create(next):null;
      };
      if(empty){
        const marks=state.storedMarks||$from.marks(),next=merge(marks),rest=type.removeFromSet(marks);
        tr.setStoredMarks(next?next.addToSet(rest):rest);
      }else for(const range of ranges)state.doc.nodesBetween(range.$from.pos,range.$to.pos,(node,pos)=>{
        if(!node.isText)return;
        const from=Math.max(pos,range.$from.pos),to=Math.min(pos+node.nodeSize,range.$to.pos),next=merge(node.marks);
        if(next)tr.addMark(from,to,next);else tr.removeMark(from,to,type);
      });
      editor.view.dispatch(tr);
    },
    clear(){
      const chain=editor.chain().focus();
      for(const name of ['bold','italic','underline','strike','superscript','subscript','code','look'])chain.unsetMark(name);
      chain.updateAttributes('paragraph',{align:null}).updateAttributes('heading',{align:null}).run();
    },
    align(value){
      const align=value==='left'?null:value;
      editor.chain().focus().updateAttributes('paragraph',{align}).updateAttributes('heading',{align}).run();
    },
    setLink(href){
      const chain=editor.chain().focus().extendMarkRange('link');
      if(!href)chain.unsetLink().run();
      else if(selection().empty&&!editor.isActive('link'))chain.insertContent({type:'text',text:href,marks:[{type:'link',attrs:{href}}]}).run();
      else chain.setLink({href}).run();
    },
    // Find and replace inside the open tab.
    get finder(){return this._finder??=finder(editor);},
    command(cmd){
      const actions={bold:['toggleBold'],italic:['toggleItalic'],underline:['toggleUnderline'],bullet:['toggleBulletList'],ordered:['toggleOrderedList'],quote:['toggleBlockquote'],strike:['toggleStrike'],superscript:['toggleSuperscript'],subscript:['toggleSubscript'],table:['insertTable',{rows:3,cols:3,withHeaderRow:true}],addRow:['addRowAfter'],addColumn:['addColumnAfter'],removeTable:['deleteTable'],undo:['undo'],redo:['redo']};
      if(!actions[cmd])return false;
      const [key,...args]=actions[cmd];editor.chain().focus()[key](...args).run();return true;
    }
  };
}
