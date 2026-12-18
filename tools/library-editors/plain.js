import {EditorState,Compartment,Transaction} from '@codemirror/state';
import {EditorView,keymap,lineNumbers,drawSelection,highlightActiveLine,highlightActiveLineGutter,highlightSpecialChars} from '@codemirror/view';
import {defaultKeymap,history,historyKeymap,indentWithTab,undo,redo} from '@codemirror/commands';
import {HighlightStyle,StreamLanguage,bracketMatching,indentUnit,syntaxHighlighting} from '@codemirror/language';
import {openSearchPanel,search,searchKeymap} from '@codemirror/search';
import {tags as t} from '@lezer/highlight';
import {vim,Vim,getCM} from '@replit/codemirror-vim';
import {markdown} from '@codemirror/lang-markdown';
import {changeLog} from './follow.js';
import {shell} from '@codemirror/legacy-modes/mode/shell';
import {python} from '@codemirror/legacy-modes/mode/python';
import {javascript,json,typescript} from '@codemirror/legacy-modes/mode/javascript';
import {yaml} from '@codemirror/legacy-modes/mode/yaml';
import {toml} from '@codemirror/legacy-modes/mode/toml';
import {css} from '@codemirror/legacy-modes/mode/css';
import {html,xml} from '@codemirror/legacy-modes/mode/xml';
import {properties} from '@codemirror/legacy-modes/mode/properties';
import {standardSQL} from '@codemirror/legacy-modes/mode/sql';
const modes={sh:shell,bash:shell,zsh:shell,command:shell,env:shell,py:python,js:javascript,mjs:javascript,ts:typescript,json,yml:yaml,yaml,toml,css,html,htm:html,xml,ini:properties,conf:properties,cfg:properties,sql:standardSQL};
function language(name){
  const extension=name.split('.').pop().toLowerCase();
  if(/^(?:md|markdown)$/.test(extension))return markdown();
  return Object.hasOwn(modes,extension)?StreamLanguage.define(modes[extension]):[];
}
const pair=(light,dark)=>'light-dark('+light+','+dark+')';
const colors=HighlightStyle.define([
  {tag:t.heading,fontWeight:'700'},{tag:t.strong,fontWeight:'700'},{tag:t.emphasis,fontStyle:'italic'},{tag:t.strikethrough,textDecoration:'line-through'},
  {tag:[t.link,t.url],color:pair('#1d5fb4','#9fc6ff')},{tag:[t.comment,t.meta,t.processingInstruction],color:'var(--muted)'},
  {tag:[t.keyword,t.operatorKeyword,t.tagName],color:pair('#8b2fa8','#dda4f0')},{tag:[t.string,t.special(t.string)],color:pair('#1b6b3a','#93d6a8')},
  {tag:[t.number,t.bool,t.null,t.atom],color:pair('#a3460b','#f2b27c')},{tag:[t.propertyName,t.attributeName,t.definition(t.variableName),t.standard(t.variableName)],color:pair('#1b5f86','#8fd0ee')}
]);
const theme=EditorView.theme({
  '&':{height:'100%',backgroundColor:'var(--panel)',color:'var(--ink)',fontSize:'.95rem'},
  '&.cm-focused':{outline:'none'},
  '.cm-scroller':{fontFamily:'ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace',lineHeight:'1.55',fontVariantLigatures:'none'},
  '.cm-content':{caretColor:'var(--ink)',padding:'.6rem 0'},
  '.cm-cursor':{borderLeftColor:'var(--ink)',borderLeftWidth:'2px'},
  '.cm-gutters':{backgroundColor:'var(--panel)',color:'var(--muted)',borderRight:'1px solid var(--line)'},
  '.cm-activeLine,.cm-activeLineGutter':{backgroundColor:'color-mix(in srgb,var(--ink) 5%,transparent)'},
  '&.cm-focused>.cm-scroller>.cm-selectionLayer .cm-selectionBackground,.cm-selectionBackground':{backgroundColor:pair('#bcd6f7','#34507a')},
  '.cm-fat-cursor':{background:pair('#222222b3','#f2f2efb3')+' !important',color:'var(--panel) !important'},
  '&:not(.cm-focused) .cm-fat-cursor':{background:'none !important',outline:'1px solid var(--muted) !important',color:'inherit !important'},
  '.cm-panels':{backgroundColor:'var(--surface-muted)',color:'var(--ink)',borderColor:'var(--line)'},
  '.cm-vim-panel':{padding:'.35rem .7rem',fontFamily:'ui-monospace,Menlo,monospace',minHeight:'1.9rem'},
  '.cm-vim-panel input':{font:'inherit',color:'inherit',background:'transparent'},
  '.cm-search':{padding:'.5rem .7rem'},
  '.cm-textfield':{font:'inherit',backgroundColor:'var(--panel)',color:'var(--ink)',border:'1px solid var(--line)',borderRadius:'.4rem',padding:'.3rem .5rem'},
  '.cm-button':{font:'inherit',backgroundImage:'none',backgroundColor:'var(--panel)',color:'var(--ink)',border:'1px solid var(--line)',borderRadius:'.4rem'}
});

// The system may expand shortcuts, curl quotes, join dashes or end sentences while typing.
// Keep exactly the keys that were pressed. The attributes stop most of it, and this stops the rest.
const touch=/iPad|iPhone/.test(navigator.userAgent)||navigator.maxTouchPoints>1&&/Mac/.test(navigator.userAgent);
const literal={'“':'"','”':'"','‘':"'",'’':"'",'—':'-','–':'-','…':'.','. ':' '};
function exactTyping(){
  let key='',at=0;
  return EditorView.domEventHandlers({
    keydown(event){key=event.key;at=event.timeStamp;return false;},
    beforeinput(event,view){
      if(event.inputType==='insertReplacementText'){event.preventDefault();return true;}
      if(event.inputType!=='insertText'||view.composing||event.timeStamp-at>400)return false;
      if(!Object.hasOwn(literal,event.data))return false;
      const typed=literal[event.data];
      // iPhone reports the curled quote as the key itself.
      if(typed!==key&&!(touch&&key===event.data&&/["']/.test(typed)))return false;
      event.preventDefault();
      view.dispatch(view.state.replaceSelection(typed),{userEvent:'input.type',scrollIntoView:true});
      return true;
    }
  });
}
const attributes=EditorView.contentAttributes.of({'aria-label':'File text',spellcheck:'false',autocorrect:'off',autocapitalize:'off',autocomplete:'off',writingsuggestions:'false',translate:'no','data-gramm':'false'});

const open=new WeakMap();
for(const [name,short,run] of [['write','w',each=>each.save()],['quit','q',each=>each.close()],['wq','wq',each=>each.close()],['xit','x',each=>each.close()]])
  Vim.defineEx(name,short,cm=>{const each=open.get(cm.cm6);if(each)run(each);});

export function mount(element,text,name,editable,changed,options,actions){
  // Keep Windows line endings when the whole file uses them.
  const windows=/\r\n/.test(text)&&!/(?:^|[^\r])\n|\r(?!\n)/.test(text);
  const keys=new Compartment(),wrapping=new Compartment(),syntax=new Compartment();
  const print=state=>windows?state.doc.toString().replace(/\n/g,'\r\n'):state.doc.toString();
  let dirty=false,remote=false;
  const log=changeLog();
  const modal=on=>on?vim({status:true}):[];
  const view=new EditorView({parent:element,state:EditorState.create({doc:text,extensions:[
    keys.of(modal(options.vim)),attributes,exactTyping(),lineNumbers(),highlightSpecialChars(),history(),drawSelection(),
    highlightActiveLine(),highlightActiveLineGutter(),bracketMatching(),indentUnit.of('  '),search({top:true}),
    keymap.of([...defaultKeymap,...historyKeymap,...searchKeymap,indentWithTab]),
    wrapping.of(options.wrap?EditorView.lineWrapping:[]),syntax.of(language(name)),syntaxHighlighting(colors),theme,
    EditorState.readOnly.of(!editable),EditorView.editable.of(true),
    EditorView.updateListener.of(update=>{
      if(!update.docChanged)return;
      log.add((pos,assoc)=>update.changes.mapPos(pos,assoc));
      if(!remote){dirty=true;changed();}
    })
  ]})});
  open.set(view,actions);
  const limit=pos=>Math.max(0,Math.min(pos,view.state.doc.length));
  return {
    plain:true,
    destroy(){view.destroy();},
    focus(){view.focus();},
    flush(){if(!dirty)return;dirty=false;return print(view.state);},
    selection(){const {from,to,head,anchor}=view.state.selection.main;return {start:from,end:to,backward:head<anchor};},
    version:log.version,mark:log.mark,
    measure(peer){
      peer=log.follow(peer);
      const at=view.coordsAtPos(limit(peer.backward?peer.start:peer.end)),caret=at?{left:at.left,right:at.left,top:at.top,bottom:at.bottom,height:at.bottom-at.top}:{left:-9,right:-9,top:-99,bottom:-90,height:9};
      const boxes=[],start=limit(peer.start),end=limit(peer.end);
      if(start<end){
        const range=document.createRange(),a=view.domAtPos(start),b=view.domAtPos(end);
        range.setStart(a.node,a.offset);range.setEnd(b.node,b.offset);boxes.push(...range.getClientRects());
      }
      return {caret,boxes};
    },
    update(value){
      const next=windows?value.replace(/\r\n/g,'\n'):value.replace(/\r\n?/g,'\n'),now=view.state.doc.toString();
      if(next===now)return;
      let from=0,tail=0;
      while(from<now.length&&now[from]===next[from])from++;
      while(tail<Math.min(now.length,next.length)-from&&now.at(-1-tail)===next.at(-1-tail))tail++;
      remote=true;
      try{view.dispatch({changes:{from,to:now.length-tail,insert:next.slice(from,next.length-tail)},annotations:Transaction.addToHistory.of(false)});}
      finally{remote=false;}
      dirty=false;
    },
    // Follow another person's position inside this editor's own scroller.
    reveal(peer){peer=log.follow(peer);view.dispatch({effects:EditorView.scrollIntoView(limit(peer.backward?peer.start:peer.end),{y:'nearest',yMargin:40})});},
    vim(on){view.dispatch({effects:keys.reconfigure(modal(on))});view.focus();},
    mode:()=>{const state=getCM(view)?.state.vim;return state?state.insertMode?'insert':state.visualMode?'visual':'normal':null;},
    wrap(on){view.dispatch({effects:wrapping.reconfigure(on?EditorView.lineWrapping:[])});view.focus();},
    rename(next){view.dispatch({effects:syntax.reconfigure(language(next))});},
    command(cmd){
      if(cmd==='undo')undo(view);else if(cmd==='redo')redo(view);else if(cmd==='find')openSearchPanel(view);else return false;
      if(cmd!=='find')view.focus();
      return true;
    }
  };
}
