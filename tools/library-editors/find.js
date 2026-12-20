import {Extension} from '@tiptap/core';
import {Plugin,PluginKey,TextSelection} from '@tiptap/pm/state';
import {Decoration,DecorationSet} from '@tiptap/pm/view';

// Find and replace for documents: every match is highlighted, and the current one is selected and scrolled to.
const key=new PluginKey('libraryFind');
const fold=text=>text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
// Matches stay inside one paragraph, heading or cell. Each character of a text block maps to one document position,
// with a placeholder for pictures and other inline nodes, so a match's offset is its position.
export function findMatches(doc,query,exact=false){
  if(!query)return [];
  const needle=exact?query:fold(query),found=[];
  doc.descendants((node,pos)=>{
    if(!node.isTextblock)return true;
    let text='';
    node.forEach(child=>{text+=child.isText?child.text:'\ufffc'.repeat(child.nodeSize);});
    // Folding drops accents without changing lengths for the letters people type; skip folding where it would.
    const hay=exact?text:fold(text).length===text.length?fold(text):text.toLowerCase();
    for(let at=hay.indexOf(needle);at>=0&&found.length<5000;at=hay.indexOf(needle,at+Math.max(1,needle.length)))
      found.push({from:pos+1+at,to:pos+1+at+needle.length});
    return false;
  });
  return found;
}
const empty={query:'',exact:false,matches:[],index:-1};
export const Find=Extension.create({
  name:'libraryFind',
  addProseMirrorPlugins(){
    return [new Plugin({key,
      state:{
        init:()=>empty,
        apply(tr,value,old,state){
          const meta=tr.getMeta(key);
          if(meta)return meta;
          if(!value.query||!tr.docChanged)return value;
          const matches=findMatches(state.doc,value.query,value.exact);
          return {...value,matches,index:Math.min(value.index,matches.length-1)};
        }},
      props:{decorations(state){
        const {matches,index}=key.getState(state);
        if(!matches.length)return null;
        return DecorationSet.create(state.doc,matches.map((m,i)=>Decoration.inline(m.from,m.to,{class:i===index?'find-match find-current':'find-match'})));
      }}})];
  }
});
// The commands the find bar uses. Each returns {count,index} for its "3 of 12" label.
export function finder(editor){
  const state=()=>key.getState(editor.state)??empty;
  const report=()=>({count:state().matches.length,index:state().index});
  const go=index=>{
    const {matches}=state();
    if(!matches.length)return report();
    const at=(index+matches.length)%matches.length,match=matches[at];
    editor.view.dispatch(editor.state.tr.setMeta(key,{...state(),index:at}).setSelection(TextSelection.create(editor.state.doc,match.from,match.to)).scrollIntoView());
    return report();
  };
  return {
    find(query,{exact=false}={}){
      const matches=findMatches(editor.state.doc,query,exact),from=editor.state.selection.from;
      // Start at the first match at or after where the reader is.
      const start=Math.max(0,matches.findIndex(m=>m.from>=from));
      editor.view.dispatch(editor.state.tr.setMeta(key,{query,exact,matches,index:matches.length?start:-1}));
      return matches.length?go(start):report();
    },
    next:()=>go(state().index+1),
    previous:()=>go(state().index-1),
    replace(text){
      const {matches,index}=state();
      const match=matches[index];
      if(!match||!editor.isEditable)return report();
      editor.view.dispatch(editor.state.tr.insertText(text,match.from,match.to));
      return go(Math.min(index,state().matches.length-1));
    },
    replaceAll(text){
      const {matches}=state();
      if(!matches.length||!editor.isEditable)return {...report(),replaced:0};
      const tr=editor.state.tr;
      // From the end, so earlier positions stay where they were.
      for(const match of [...matches].reverse())tr.insertText(text,match.from,match.to);
      editor.view.dispatch(tr);
      return {...report(),replaced:matches.length};
    },
    clear(){editor.view.dispatch(editor.state.tr.setMeta(key,empty));}
  };
}
