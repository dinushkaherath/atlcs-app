// Serves a page whose /t.js writes random formatted documents to Markdown and reads them back.
// tools/browser-library-formatting.py opens it in Chromium and WebKit.
import {build} from 'esbuild';
import {createServer} from 'node:http';
import {spawnSync} from 'node:child_process';
const entry=`
import {Editor} from '@tiptap/core';
import {extensions} from './rich.js';
import {useParser} from './styles.js';
export function run(count){
  let seed=7;const random=n=>{seed=seed+0x6d2b79f5|0;let t=Math.imul(seed^seed>>>15,1|seed);t=t+Math.imul(t^t>>>7,61|t)^t;return ((t^t>>>14)>>>0)%n;},pick=list=>list[random(list.length)];
  const el=document.body.appendChild(document.createElement('div'));
  const editor=new Editor({element:el,extensions:extensions(true),content:''});
  useParser(editor.markdown);
  const words=['Plan','the retreat','Note:','(ask)','end.','5 < 6','a * b','snake_case','$20','[x]','R&D','café','“quote”','# no','1. one','- dash','+ plus','<span>','</span>','back\\\\slash','~~','tick \`s'];
  const looks=()=>{const a={font:null,size:null,color:null,highlight:null};
    if(random(2))a.font=pick(['Georgia','Times New Roman','Courier New']);if(random(2))a.size=pick([8,10.5,18,36]);
    if(random(2))a.color=pick(['#b3261e','#1d5fb4']);if(random(2))a.highlight=pick(['#fff2a8','#c9f0d2']);
    return Object.values(a).some(Boolean)?{type:'look',attrs:a}:null;};
  const inline=()=>Array.from({length:1+random(4)},()=>{
    const marks=[];
    if(!random(12))return {type:'text',text:pick(['x = 1','a|b','<b>']),marks:[{type:'code'}]};
    for(const type of ['bold','italic','underline','strike'])if(!random(4))marks.push({type});
    if(!random(6))marks.push({type:pick(['superscript','subscript'])});
    if(random(2)){const look=looks();if(look)marks.push(look);}
    if(!random(7))marks.push({type:'link',attrs:{href:'https://example.org/a'}});
    return {type:'text',text:pick(words),...(marks.length?{marks}:{})};
  }).flatMap((node,i)=>i&&random(2)?[{type:'text',text:' '},node]:[node]).flatMap((node,i,all)=>i&&!random(14)&&node.text!==' '&&all[i-1].text!==' '?[{type:'hardBreak'},node]:[node]);
  const align=()=>pick([null,null,'center','right','justify']);
  const paragraph=side=>({type:'paragraph',attrs:{align:side===undefined?align():side},content:inline()});
  const blocks=[()=>paragraph(),()=>paragraph(),()=>({type:'heading',attrs:{level:1+random(3),align:align()},content:inline()}),
    ()=>({type:pick(['bulletList','orderedList']),content:Array.from({length:1+random(3)},()=>({type:'listItem',content:[paragraph(),...(random(4)?[]:[{type:pick(['bulletList','orderedList']),content:[{type:'listItem',content:[paragraph()]},{type:'listItem',content:[paragraph()]}]}])]}))}),
    ()=>({type:'blockquote',content:[paragraph()]}),
    ()=>({type:'image',attrs:{src:'acs:0f8e5c1a-1b2c-4d3e-8f90-123456789abc',alt:pick([null,'Group photo','A "quoted" <b> & [x]']),
      width:pick([null,null,10,25,50,73,100]),position:pick([null,null,'center','right','wrap-left','wrap-right','free','front','behind']),x:null,y:null}}),
    ()=>({type:'table',content:[0,1].map(r=>({type:'tableRow',content:[0,1].map(()=>({type:r?'tableCell':'tableHeader',content:[paragraph(null)]}))}))})];
  // Compare what a reader sees: text with its formatting and each block with its alignment.
  const flat=doc=>{const out=[];doc.descendants(node=>{
    if(node.isText)for(const ch of node.text)out.push(/\\s/.test(ch)?' ':ch+'|'+node.marks.map(m=>m.type.name+JSON.stringify(m.type.name==='look'?m.attrs:'')).sort().join());
    else out.push(node.type.name+(node.attrs.align||'')+(node.attrs.level||'')+(node.type.name==='image'?JSON.stringify([node.attrs.src,node.attrs.alt||null,node.attrs.width,node.attrs.position,node.attrs.x,node.attrs.y]):''));});return out;};
  const failures=[];let chars=0,wrong=0;
  for(let i=0;i<count;i++){
    const fix=node=>{if(node.type==='image'&&['free','front','behind'].includes(node.attrs.position)){node.attrs.x=random(91);node.attrs.y=pick([0,8,37,400]);}(node.content||[]).forEach(fix);return node;};
    const json={type:'doc',content:Array.from({length:1+random(4)},()=>fix(pick(blocks)())).filter((node,n,all)=>!/List$/.test(node.type)||all[n-1]?.type!==node.type)};
    editor.commands.setContent(json);
    const before=flat(editor.state.doc),text=editor.getMarkdown();
    editor.commands.setContent(text,{contentType:'markdown'});
    const after=flat(editor.state.doc);
    if(JSON.stringify(before)!==JSON.stringify(after))failures.push({text,at:before.findIndex((v,n)=>v!==after[n]),before:before.filter((v,n)=>v!==after[n]).slice(0,3),after:after.filter((v,n)=>v!==before[n]).slice(0,3)});
    else if(editor.getMarkdown()!==text)failures.push({text,unstable:editor.getMarkdown()});
  }
  return {count,failed:failures.length,failures:failures.sort((a,b)=>a.text.length-b.text.length).slice(0,6)};
}`;
const {outputFiles}=await build({stdin:{contents:entry,resolveDir:import.meta.dirname},bundle:true,format:'esm',write:false,define:{global:'globalThis','process.env.NODE_ENV':'"production"'}});
const server=createServer((req,res)=>{const js=req.url==='/t.js';res.setHeader('content-type',js?'text/javascript':'text/html');res.end(js?outputFiles[0].text:'<!doctype html><body>');}).listen(0,'127.0.0.1',()=>{});
await new Promise(done=>server.once('listening',done));
process.stdout.write(String(server.address().port)+'\n');
process.on('SIGTERM',()=>process.exit(0));
