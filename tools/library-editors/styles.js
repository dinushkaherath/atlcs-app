import {Extension,Mark,Node} from '@tiptap/core';
import {Paragraph} from '@tiptap/extension-paragraph';
import {Heading} from '@tiptap/extension-heading';

// Formatting Markdown lacks is written as ordinary inline HTML, so the file stays readable text.
export const fonts={'Arial':'Arial,Helvetica,sans-serif','Courier New':'"Courier New",ui-monospace,monospace','Georgia':'Georgia,serif',
  'Manrope':'Manrope,system-ui,sans-serif','Times New Roman':'"Times New Roman",Times,serif','Trebuchet MS':'"Trebuchet MS",sans-serif','Verdana':'Verdana,Geneva,sans-serif'};
const aliases={helvetica:'Arial',courier:'Courier New',times:'Times New Roman',trebuchet:'Trebuchet MS'};
function font(value){
  for(const part of (value||'').split(',')){
    const name=part.trim().replace(/^["']|["']$/g,'').toLowerCase();
    const known=Object.keys(fonts).find(each=>each.toLowerCase()===name)||aliases[name];
    if(known)return known;
  }
  return null;
}
function points(value){
  const match=/^\s*([\d.]+)(pt|px)\s*$/.exec(value||'');
  if(!match)return null;
  const size=Math.round(Number(match[1])*(match[2]==='px'?.75:1)*2)/2;
  return size>=6&&size<=96?size:null;
}
// Word writes plain color names. An unknown word leaves each starting color in place.
function named(value){
  const context=document.createElement('canvas').getContext('2d');
  return ['#000000','#ffffff'].map(start=>{context.fillStyle=start;context.fillStyle=value;return context.fillStyle;}).reduce((a,b)=>a===b?a:null);
}
function hex(value){
  if(/^[a-z]+$/i.test(value||''))value=named(value);
  const long=/^#([0-9a-f]{6})$/i.exec(value||''),short=/^#([0-9a-f]{3})$/i.exec(value||'');
  if(long)return '#'+long[1].toLowerCase();
  if(short)return '#'+[...short[1].toLowerCase()].map(digit=>digit+digit).join('');
  const rgb=/^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:\s*[,/]\s*([\d.]+)%?)?\s*\)$/.exec(value||'');
  if(!rgb||rgb[4]==='0')return null;
  return '#'+rgb.slice(1,4).map(n=>Math.min(255,Number(n)).toString(16).padStart(2,'0')).join('');
}
// Plain black on white is the default and should still follow the app's dark theme.
const ink=value=>{const color=hex(value);return color&&parseInt(color.slice(1,3),16)+parseInt(color.slice(3,5),16)+parseInt(color.slice(5),16)>120?color:null;};
const fill=value=>{const color=hex(value);return color==='#ffffff'?null:color;};
const properties={font:['font-family',font,value=>value],size:['font-size',points,value=>value+'pt'],color:['color',ink,value=>value],highlight:['background-color',fill,value=>value]};
function read(style){
  const given=Object.fromEntries(style.split(';').map(part=>{const at=part.indexOf(':');return [part.slice(0,at).trim().toLowerCase(),part.slice(at+1).trim()];}));
  const attrs={};
  // Google Docs and Word shrink superscript and subscript to a fixed size. Leave the size to the text around it.
  const raised=/^(?:super|sub)$/.test(given['vertical-align']||'');
  for(const [key,[name,parse]] of Object.entries(properties)){
    if(raised&&key==='size')continue;
    const value=parse(given[name]??(key==='highlight'?given.background:undefined));
    if(value!==null)attrs[key]=value;
  }
  return attrs;
}
const css=attrs=>Object.entries(properties).filter(([key])=>attrs?.[key]!=null).map(([key,[name,,print]])=>name+': '+print(attrs[key])).join('; ');

// The text up to the matching closing tag, skipping escapes, code and nested tags.
function inside(src,tag,open){
  const parts=new RegExp('\\\\[\\s\\S]|`+|<'+tag+'\\b[^>]*>|</'+tag+'>','g');
  parts.lastIndex=open.length;
  for(let depth=1,match;(match=parts.exec(src));){
    if(match[0][0]==='`'){
      const code=/^(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/.exec(src.slice(match.index));
      if(code)parts.lastIndex=match.index+code[0].length;
    }else if(match[0]==='</'+tag+'>'){
      if(!--depth)return src.slice(open.length,match.index);
    }else if(match[0][0]==='<')depth++;
  }
}
// Markdown cannot always say where formatting ends, as in "**Note:**text". These tags can.
const tags={bold:'strong',italic:'em',strike:'s',underline:'u'};
export const Tags=Extension.create({name:'tags',addExtensions:()=>['bold','italic','strike'].map(name=>Mark.create({
  name:name+'Tag',
  markdownTokenName:name+'Tag',
  parseMarkdown:(token,helpers)=>helpers.applyMark(name,helpers.parseInline(token.tokens||[])),
  markdownTokenizer:{
    name:name+'Tag',level:'inline',start:src=>src.indexOf('<'+tags[name]+'>'),
    tokenize(src,_tokens,lexer){
      const open='<'+tags[name]+'>',text=src.startsWith(open)?inside(src,tags[name],open):'';
      return text?{type:name+'Tag',raw:open+text+'</'+tags[name]+'>',text,tokens:lexer.inlineTokens(text)}:undefined;
    }
  }
}))});
// Markdown has no superscript or subscript, so they are always written as tags.
// Google Docs and Word paste them as spans with a vertical-align style.
const scripts={superscript:['sup','super','subscript','Mod-.'],subscript:['sub','sub','superscript','Mod-,']};
export const Scripts=Extension.create({name:'scripts',addExtensions:()=>Object.entries(scripts).map(([name,[tag,align,other,key]])=>Mark.create({
  // Below the look mark, so the tag sits inside any chosen size and shrinks relative to it.
  name,excludes:other,priority:40,
  parseHTML:()=>[{tag},{style:'vertical-align',getAttrs:value=>value===align?null:false}],
  renderHTML:()=>[tag,0],
  addCommands:()=>({['toggle'+name[0].toUpperCase()+name.slice(1)]:()=>({commands})=>commands.toggleMark(name)}),
  addKeyboardShortcuts(){return {[key]:()=>this.editor.commands.toggleMark(name)};},
  markdownTokenName:name,
  parseMarkdown:(token,helpers)=>helpers.applyMark(name,helpers.parseInline(token.tokens||[])),
  renderMarkdown:(node,helpers)=>'<'+tag+'>'+helpers.renderChildren(node)+'</'+tag+'>',
  markdownTokenizer:{
    name,level:'inline',start:src=>src.indexOf('<'+tag+'>'),
    tokenize(src,_tokens,lexer){
      const open='<'+tag+'>',text=src.startsWith(open)?inside(src,tag,open):'';
      return text?{type:name,raw:open+text+'</'+tag+'>',text,tokens:lexer.inlineTokens(text)}:undefined;
    }
  }
}))});
// What a reader sees: each character with its formatting. Formatting on a space does not count.
function seen(nodes=[]){
  return nodes.flatMap(node=>{
    if(node.type!=='text')return [node.type];
    const marks=(node.marks??[]).map(({type,attrs})=>type+(type==='link'?attrs.href:type==='look'?css(attrs):'')).sort().join();
    return [...node.text].map(letter=>/\s/.test(letter)?' ':letter+marks);
  }).join('\n').trim();
}
// A heading is one line, so a line break inside it is written as a tag.
const oneLine=text=>text.replace(/ {2,}\n/g,'<br>');
let parser;
const checked=new Map();
export const useParser=manager=>{parser=manager;};
// Write one block's text as Markdown. If that would read back differently, use tags for this block.
function inline(content=[],helpers){
  const text=helpers.renderChildren(content);
  if(!parser||!content.some(node=>node.marks?.length))return text;
  const key=JSON.stringify(content);
  if(checked.has(key))return checked.get(key);
  // As a heading, text that opens with a list marker is still only text.
  const wanted=seen(content),same=value=>seen(parser.parse('# '+oneLine(value)).content?.[0]?.content)===wanted;
  let result=text;
  if(!same(text)){
    const tagged=content.map(node=>{
      const marks=node.marks??[];
      if(node.type!=='text'||marks.some(mark=>mark.type==='code'))return helpers.renderChildren([node]);
      let out=helpers.renderChildren([{type:'text',text:node.text}]);
      const link=marks.find(mark=>mark.type==='link'),look=marks.find(mark=>mark.type==='look');
      if(look)out='<span style="'+css(look.attrs)+'">'+out+'</span>';
      for(const {type} of marks){
        const tag=tags[type]??scripts[type]?.[0];
        if(tag)out='<'+tag+'>'+out+'</'+tag+'>';
      }
      return link?helpers.renderChildren([{type:'text',text:'\ue000',marks:[link]}]).replace('\ue000',()=>out):out;
    }).join('');
    if(same(tagged))result=tagged;
  }
  if(checked.size>4000)checked.clear();
  checked.set(key,result);
  return result;
}

export const Look=Mark.create({
  name:'look',priority:50,
  addAttributes:()=>Object.fromEntries(Object.keys(properties).map(key=>[key,{default:null,rendered:false}])),
  parseHTML:()=>[{tag:'span[style],font,mark',consuming:false,getAttrs(el){
    const attrs=read(el.getAttribute('style')||'');
    if(el.tagName==='MARK'&&!attrs.highlight)attrs.highlight='#fff2a8';
    return Object.keys(attrs).length?attrs:false;
  }}],
  renderHTML({mark}){
    const {font:name,size,color,highlight}=mark.attrs,style=[];
    if(name)style.push('font-family:'+fonts[name]);
    if(size)style.push('font-size:'+size/12+'rem');
    // Keep chosen colors legible on a dark page.
    if(color)style.push('color:light-dark('+color+',color-mix(in oklab,'+color+',white 45%))');
    if(highlight)style.push('background-color:light-dark('+highlight+',color-mix(in oklab,'+highlight+',black 60%))');
    return ['span',{style:style.map(rule=>size?rule.replace(size/12+'rem','calc('+size+' * var(--point))'):rule).join(';'),'data-look':css(mark.attrs)},0];
  },
  markdownTokenName:'look',
  parseMarkdown:(token,helpers)=>helpers.applyMark('look',helpers.parseInline(token.tokens||[]),token.attrs),
  renderMarkdown:(node,helpers)=>{
    const style=css(node.attrs),text=helpers.renderChildren(node);
    return style?'<span style="'+style+'">'+text+'</span>':text;
  },
  markdownTokenizer:{
    name:'look',level:'inline',start:src=>src.indexOf('<span style="'),
    tokenize(src,_tokens,lexer){
      const open=/^<span style="([^"<>]*)">/.exec(src),attrs=open&&read(open[1]);
      if(!open||!Object.keys(attrs).length)return;
      const text=inside(src,'span',open[0]);
      return text?{type:'look',raw:open[0]+text+'</span>',text,attrs,tokens:lexer.inlineTokens(text)}:undefined;
    }
  }
});

const sides=['center','right','justify'];
const align={addAttributes(){
  return {...this.parent?.(),align:{default:null,parseHTML:el=>sides.includes(el.style.textAlign)?el.style.textAlign:null,
    renderHTML:attrs=>attrs.align?{style:'text-align:'+attrs.align}:{}}};
}};
const aligned=(base,tag)=>(node,helpers,context)=>{
  const name=tag(node);
  if(node.attrs?.align&&node.content?.length&&!/^table/.test(context?.parentType||''))
    return '<'+name+' style="text-align: '+node.attrs.align+'">'+oneLine(inline(node.content,helpers))+'</'+name+'>';
  return base(node,{...helpers,renderChildren:content=>content===node.content?inline(content,helpers):helpers.renderChildren(content)},context);
};
const plainParagraph=aligned(Paragraph.config.renderMarkdown,()=>'p');
export const StyledParagraph=Paragraph.extend({...align,
  // Text that opens with "1." or "#" must not return as a list or heading.
  renderMarkdown:(...args)=>(args[2]?.parentType==='listItem'?oneLine:text=>text)(plainParagraph(...args)).replace(/^(\d+|[a-zA-Z]+)([.)])(?=\s)/gm,(all,marker,dot)=>/^(?:\d+|[a-z]|[ivxlcdm]+)$/i.test(marker)?marker+'\\'+dot:all)
    .replace(/^(?=#{1,6}(?:\s|$)|[-+](?:\s|$)|-{3,}\s*$|={3,}\s*$)/gm,'\\'),
  // Numbered lists hand over their text already split, with the alignment tag as its first and last part.
  parseMarkdown(token,helpers){
    const parts=token.tokens||[],open=/^<p style="text-align: (center|right|justify)">$/.exec(parts[0]?.raw?.trim()||'');
    if(open&&parts.at(-1).raw?.trim()==='</p>')
      return {type:'paragraph',attrs:{align:open[1]},content:helpers.parseInline(parts.slice(1,-1))};
    return Paragraph.config.parseMarkdown(token,helpers);
  }
});
const plainHeading=aligned(Heading.config.renderMarkdown,node=>'h'+node.attrs.level);
export const StyledHeading=Heading.extend({...align,renderMarkdown:(...args)=>oneLine(plainHeading(...args))});
// Reads the aligned blocks written above. It never appears in a document itself.
export const Aligned=Node.create({
  name:'aligned',group:'',content:'inline*',
  markdownTokenName:'aligned',
  parseMarkdown:(token,helpers)=>({type:token.tag==='p'?'paragraph':'heading',attrs:{align:token.align,...(token.tag==='p'?{}:{level:Number(token.tag[1])})},
    content:helpers.parseInline(token.tokens||[])}),
  markdownTokenizer:{
    name:'aligned',level:'block',start:src=>src.search(/^<(?:p|h[1-3]) style="text-align: /m),
    tokenize(src,_tokens,lexer){
      const match=/^<(p|h[1-3]) style="text-align: (center|right|justify)">((?:(?!\n\n)[\s\S])*?)<\/\1>(?:\n+|$)/.exec(src);
      return match?{type:'aligned',raw:match[0],tag:match[1],align:match[2],text:match[3],tokens:lexer.inlineTokens(match[3])}:undefined;
    }
  }
});
// Google Docs wraps everything it copies in a bold tag that is not bold.
export const cleanPaste=html=>html.replace(/<b\b([^>]*font-weight:\s*normal[^>]*)>([\s\S]*)<\/b>/i,'<div$1>$2</div>');
