import {newTabId,tabLine} from './document-tabs.js';
// Reads Word, Excel and PowerPoint files (Office Open XML) and CSV into Library files, and into previews.
// No dependencies, so the same code runs in the browser and in the tests.
import {unzipAll} from './unzip.js';

const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};
const decode=text=>text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,(all,name)=>{
  if(name[0]==='#'){
    const code=name[1].toLowerCase()==='x'?parseInt(name.slice(2),16):parseInt(name.slice(1),10);
    return Number.isFinite(code)&&code<=0x10ffff?String.fromCodePoint(code):all;
  }
  return entities[name.toLowerCase()]??all;
});
// A small parser for the well-formed XML inside Office files. Names keep their prefix, as in w:p.
export function parseXml(source){
  const root={name:'#root',attrs:{},children:[]},stack=[root];
  const tag=/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE[^>]*>|<(\/?)([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  for(const match of source.matchAll(tag)){
    const [all,cdata,closing,name,attributes,selfClosing,text]=match;
    const top=stack.at(-1);
    if(text!==undefined){if(text.trim()||top.keepSpace!==false)top.children.push(decode(text));continue;}
    if(cdata!==undefined){top.children.push(cdata);continue;}
    if(!name)continue;
    if(closing){if(stack.length>1&&top.name===name)stack.pop();continue;}
    const attrs={};
    for(const pair of (attributes||'').matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))attrs[pair[1]]=decode(pair[2]??pair[3]);
    const node={name,attrs,children:[]};
    top.children.push(node);
    if(!selfClosing&&!all.endsWith('/>'))stack.push(node);
  }
  return root;
}
const elements=node=>node?.children?.filter(child=>typeof child==='object')??[];
const child=(node,name)=>elements(node).find(each=>each.name===name);
const all=(node,name)=>elements(node).filter(each=>each.name===name);
function* walk(node){for(const each of elements(node)){yield each;yield* walk(each);}}
const textOf=node=>typeof node==='string'?node:(node?.children??[]).map(textOf).join('');
const local=name=>name.slice(name.indexOf(':')+1);
const on=node=>node&&!['0','false','off','none'].includes(node.attrs['w:val']??'true');

async function unzipOffice(bytes){
  let files;
  try{files=await unzipAll(bytes);}catch{throw new Error('This file is damaged or is not an Office file.');}
  const utf8=new TextDecoder();
  return {files,text:path=>files[path]?utf8.decode(files[path]):null,xml(path){const t=this.text(path);return t===null?null:parseXml(t);}};
}
// Relationship targets, resolved against the part that owns them.
function relations(zip,part){
  const dir=part.slice(0,part.lastIndexOf('/')+1),file=part.slice(dir.length);
  const xml=zip.xml(dir+'_rels/'+file+'.rels'),map=new Map();
  for(const rel of walk(xml))if(local(rel.name)==='Relationship'){
    const target=rel.attrs.Target??'';
    map.set(rel.attrs.Id,{external:rel.attrs.TargetMode==='External',target:rel.attrs.TargetMode==='External'?target:resolvePath(dir,target),type:rel.attrs.Type??''});
  }
  return map;
}
function resolvePath(dir,target){
  const parts=(target.startsWith('/')?target.slice(1):dir+target).split('/'),out=[];
  for(const part of parts){if(part==='..')out.pop();else if(part&&part!=='.')out.push(part);}
  return out.join('/');
}
const pictureType=path=>({png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp',bmp:'image/bmp'})[path.split('.').pop().toLowerCase()];

// ---------- Text runs and Markdown ----------
const escapeText=text=>text.replace(/([\\`*_[\]<>|~])/g,'\\$1');
const marks=[['b','strong'],['i','em'],['u','u'],['s','s'],['sup','sup'],['sub','sub']];
function inlineMarkdown(runs){
  const merged=[];
  for(const run of runs){
    if(!run.text)continue;
    const last=merged.at(-1);
    if(last&&last.href===run.href&&marks.every(([key])=>!last[key]===!run[key]))last.text+=run.text;
    else merged.push({...run});
  }
  return merged.map(run=>{
    // Spaces at the edge of formatting stay outside its tags.
    const [,lead,core,trail]=/^(\s*)([\s\S]*?)(\s*)$/.exec(run.text);
    let out=escapeText(core).replace(/\n/g,'<br>');
    if(core)for(const [key,tag] of marks)if(run[key])out='<'+tag+'>'+out+'</'+tag+'>';
    if(run.href&&core)out='['+out+']('+run.href.replace(/[()\s]/g,c=>encodeURIComponent(c))+')';
    return lead.replace(/\n/g,'<br>')+out+trail.replace(/\n/g,'<br>');
  }).join('');
}
const blockStart=text=>text.replace(/^(#{1,6}(?=\s)|[-+](?=\s)|\d+(?=[.)]\s))/,'\\$1');
const cellText=runs=>inlineMarkdown(runs).replace(/<br>/g,' <br> ').trim()||' ';
// Blocks: {type:'tab', title} · {type:'p'|'h', level, align, runs} · {type:'li', ordered, depth, runs} · {type:'table', rows:[[runs]]} · {type:'img', picture}
export function blocksToMarkdown(blocks,pictures=new Map()){
  const out=[];let list=false;
  for(const block of blocks){
    const inList=block.type==='li';
    if(out.length&&!(inList&&list))out.push('');
    list=inList;
    if(block.type==='tab')out.push(tabLine(newTabId(),block.title||'Tab'));
    else if(block.type==='img'){
      const id=pictures.get(block.picture);
      out.push(id?'!['+escapeText(block.alt||'')+'](acs:'+id+')':'*'+escapeText('[Picture not imported]')+'*');
    }else if(block.type==='table'){
      const width=Math.max(...block.rows.map(row=>row.length));
      const rows=block.rows.map(row=>Array.from({length:width},(_,i)=>cellText(row[i]??[])));
      out.push('| '+rows[0].join(' | ')+' |','|'+' --- |'.repeat(width),...rows.slice(1).map(row=>'| '+row.join(' | ')+' |'));
    }else{
      const text=inlineMarkdown(block.runs).trim();
      if(block.type==='h')out.push(block.align?'<h'+block.level+' style="text-align: '+block.align+'">'+text+'</h'+block.level+'>':'#'.repeat(block.level)+' '+text);
      else if(block.type==='li')out.push('  '.repeat(block.depth)+(block.ordered?'1. ':'- ')+(text||' '));
      else if(!text)out.pop();
      else out.push(block.align?'<p style="text-align: '+block.align+'">'+text+'</p>':blockStart(text));
    }
  }
  return out.join('\n').replace(/\n{3,}/g,'\n\n').trim()+'\n';
}
const escapeHtml=text=>String(text).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[c]);
function inlineHtml(runs){
  return runs.map(run=>{
    let out=escapeHtml(run.text).replace(/\n/g,'<br>');
    for(const [key,tag] of marks)if(run[key])out='<'+tag+'>'+out+'</'+tag+'>';
    if(run.href&&/^(https?:|mailto:)/i.test(run.href))out='<a href="'+escapeHtml(run.href)+'" target="_blank" rel="noopener noreferrer">'+out+'</a>';
    return out;
  }).join('');
}
// A preview never runs scripts or loads anything from elsewhere; pictures come from the file itself.
export function blocksToHtml(blocks,pictures=new Map()){
  let html='',list=null;
  const close=()=>{if(list){html+='</'+list+'>';list=null;}};
  for(const block of blocks){
    if(block.type==='li'){
      const tag=block.ordered?'ol':'ul';
      if(list!==tag){close();html+='<'+tag+'>';list=tag;}
      html+='<li style="margin-left:'+block.depth*1.5+'em">'+inlineHtml(block.runs)+'</li>';continue;
    }
    close();
    const align=block.align?' style="text-align:'+block.align+'"':'';
    if(block.type==='h')html+='<h'+block.level+align+'>'+inlineHtml(block.runs)+'</h'+block.level+'>';
    else if(block.type==='p')html+='<p'+align+'>'+(inlineHtml(block.runs)||'<br>')+'</p>';
    else if(block.type==='table')html+='<table>'+block.rows.map(row=>'<tr>'+row.map(cell=>'<td>'+inlineHtml(cell)+'</td>').join('')+'</tr>').join('')+'</table>';
    else if(block.type==='img'&&pictures.get(block.picture))html+='<img alt="'+escapeHtml(block.alt||'')+'" src="'+pictures.get(block.picture)+'">';
  }
  close();
  return html;
}

// ---------- Word ----------
export async function readWord(bytes){
  const zip=await unzipOffice(bytes);
  const main='word/document.xml',document=zip.xml(main);
  if(!document)throw new Error('This is not a Word document.');
  const rels=relations(zip,main);
  const styles=new Map();
  for(const style of walk(zip.xml('word/styles.xml'))){
    if(style.name!=='w:style')continue;
    const name=child(style,'w:name')?.attrs['w:val']??'',outline=child(child(style,'w:pPr'),'w:outlineLvl')?.attrs['w:val'];
    const heading=/^title$/i.test(name)?1:/^subtitle$/i.test(name)?2:/^heading\s*(\d)$/i.exec(name)?.[1]??(outline!=null&&Number(outline)<6?Number(outline)+1:null);
    // "ACS Tab" paragraphs start a document tab: the Library writes one before each tab's text in Word copies.
    styles.set(style.attrs['w:styleId'],{tab:/^acs tab$/i.test(name),heading:heading?Math.min(6,Number(heading)):null,list:/list (bullet|number)/i.exec(name)?.[1]?.toLowerCase()});
  }
  // Numbering decides whether a list is bulleted or numbered at each level.
  const abstract=new Map(),numbers=new Map();
  for(const node of walk(zip.xml('word/numbering.xml'))){
    if(node.name==='w:abstractNum')abstract.set(node.attrs['w:abstractNumId'],new Map(all(node,'w:lvl').map(level=>[level.attrs['w:ilvl'],child(level,'w:numFmt')?.attrs['w:val']])));
    if(node.name==='w:num')numbers.set(node.attrs['w:numId'],child(node,'w:abstractNumId')?.attrs['w:val']);
  }
  const pictures=new Map(),blocks=[],footnotes=[];
  // Footnote texts by id, read from word/footnotes.xml (ids 0 and -1 are separators).
  const footnoteText=new Map();
  for(const node of walk(zip.xml('word/footnotes.xml'))){
    if(node.name!=='w:footnote'||Number(node.attrs['w:id'])<1)continue;
    footnoteText.set(node.attrs['w:id'],all(node,'w:p').map(p=>[...walk(p)].filter(n=>n.name==='w:t').map(textOf).join('')).join(' ').trim());
  }
  function runsOf(paragraph,href){
    const runs=[];
    for(const node of elements(paragraph)){
      if(node.name==='w:hyperlink'){
        const rel=rels.get(node.attrs['r:id']);
        runs.push(...runsOf(node,rel?.external?rel.target:node.attrs['w:anchor']?undefined:href));
      }else if(['w:ins','w:smartTag','w:fldSimple','w:sdt','w:sdtContent','w:customXml'].includes(node.name))runs.push(...runsOf(node,href));
      else if(node.name==='w:r'){
        const props=child(node,'w:rPr'),align=child(props,'w:vertAlign')?.attrs['w:val'];
        const look={b:on(child(props,'w:b')),i:on(child(props,'w:i')),u:Boolean(child(props,'w:u'))&&child(props,'w:u').attrs['w:val']!=='none',
          s:on(child(props,'w:strike'))||on(child(props,'w:dstrike')),sup:align==='superscript',sub:align==='subscript',href};
        for(const part of elements(node)){
          if(part.name==='w:t')runs.push({...look,text:textOf(part)});
          else if(part.name==='w:tab')runs.push({...look,text:'\t'});
          else if(part.name==='w:br'||part.name==='w:cr')runs.push({...look,text:'\n'});
          else if(part.name==='w:noBreakHyphen')runs.push({...look,text:'-'});
          else if(part.name==='w:footnoteReference'&&footnoteText.has(part.attrs['w:id'])){
            footnotes.push(footnoteText.get(part.attrs['w:id']));
            runs.push({...look,sup:true,sub:false,text:String(footnotes.length)});
          }
          else if(part.name==='w:drawing'||part.name==='w:pict'){
            for(const blip of walk(part)){
              const id=blip.attrs['r:embed']??blip.attrs['r:id'];
              if((blip.name==='a:blip'||blip.name==='v:imagedata')&&rels.get(id)&&!rels.get(id).external){
                const path=rels.get(id).target;
                if(pictureType(path)&&zip.files[path])pictures.set(path,{bytes:zip.files[path],type:pictureType(path),name:path.split('/').pop()});
                const alt=[...walk(part)].find(n=>n.name==='wp:docPr')?.attrs.descr??'';
                runs.push({picture:path,alt});
              }
            }
          }
        }
      }
    }
    return runs;
  }
  function paragraph(node,into=blocks){
    const props=child(node,'w:pPr'),style=styles.get(child(props,'w:pStyle')?.attrs['w:val']);
    const jc=child(props,'w:jc')?.attrs['w:val'];
    const align={center:'center',right:'right',end:'right',both:'justify',distribute:'justify'}[jc];
    const runs=runsOf(node);
    const text=runs.filter(run=>!run.picture);
    const numbering=child(props,'w:numPr');
    if(style?.tab){into.push({type:'tab',title:text.map(run=>run.text).join('').trim()});return;}
    if(numbering||style?.list){
      const depth=Number(child(numbering,'w:ilvl')?.attrs['w:val']??0);
      const format=abstract.get(numbers.get(child(numbering,'w:numId')?.attrs['w:val']))?.get(String(depth));
      into.push({type:'li',ordered:format?format!=='bullet'&&format!=='none':style?.list==='number',depth:Math.min(depth,6),runs:text});
    }else if(style?.heading&&text.some(run=>run.text.trim()))into.push({type:'h',level:style.heading,align,runs:text});
    else into.push({type:'p',align,runs:text});
    for(const run of runs)if(run.picture)into.push({type:'img',picture:run.picture,alt:run.alt});
  }
  function body(node){
    for(const each of elements(node)){
      if(each.name==='w:p')paragraph(each);
      else if(each.name==='w:tbl'){
        const rows=all(each,'w:tr').map(row=>all(row,'w:tc').map(cell=>{
          const inner=[];
          for(const p of [...walk(cell)].filter(n=>n.name==='w:p'))paragraph(p,inner);
          return inner.filter(b=>b.runs).flatMap((b,i)=>i?[{text:'\n'},...b.runs]:b.runs);
        }));
        if(rows.length&&rows[0].length)blocks.push({type:'table',rows});
      }else if(['w:sdt','w:sdtContent','w:customXml'].includes(each.name))body(each);
    }
  }
  const root=child(child(document,'w:document'),'w:body');
  body(root);
  // Footnotes become a numbered Notes list at the end, as the Library writes them.
  if(footnotes.length){
    blocks.push({type:'h',level:2,runs:[{text:'Notes'}]});
    for(const note of footnotes)blocks.push({type:'li',ordered:true,depth:0,runs:[{text:note}]});
  }
  // The last section's default header and footer, as plain text, and whether the footer numbers pages.
  const section=[...elements(root)].reverse().find(n=>n.name==='w:sectPr')??child(root,'w:sectPr');
  const part=type=>{
    const ref=all(section,'w:'+type+'Reference').find(n=>(n.attrs['w:type']??'default')==='default');
    const path=ref&&rels.get(ref.attrs['r:id'])?.target,xml=path&&zip.xml(path);
    if(!xml)return {text:'',numbered:false};
    // Leave out what page number fields show, since the Library numbers pages itself.
    const lineOf=p=>{
      let instr='',showing=false,out='';
      const visit=node=>{
        for(const n of elements(node)){
          if(n.name==='w:fldSimple'&&/\b(PAGE|NUMPAGES|SECTIONPAGES)\b/.test(n.attrs['w:instr']??''))continue;
          if(n.name==='w:fldChar'){const t=n.attrs['w:fldCharType'];if(t==='begin')instr='';if(t==='separate')showing=true;if(t==='end'){showing=false;instr='';}}
          else if(n.name==='w:instrText')instr+=textOf(n);
          else if(n.name==='w:t'){if(!(showing&&/\b(PAGE|NUMPAGES|SECTIONPAGES)\b/.test(instr)))out+=textOf(n);}
          else visit(n);
        }
      };
      visit(p);return out;
    };
    let text=[...walk(xml)].filter(n=>n.name==='w:p').map(lineOf).filter(line=>line.trim()).join('  ').replace(/\s+/g,' ').trim();
    const numbered=[...walk(xml)].some(n=>n.name==='w:instrText'&&/\bPAGE\b/.test(textOf(n))||n.name==='w:fldSimple'&&/\bPAGE\b/.test(n.attrs['w:instr']??''));
    // "Page 1 of 3" leaves only its words behind.
    // so are separators such as "·" or "/" that sat beside the numbers.
    if(numbered)text=text.replace(/(?:\s*(?:\bpage\b|\bof\b|[·|\/–-]))+\s*$/i,'').replace(/^\s*(?:(?:\bpage\b|\bof\b|[·|\/–-])\s*)+/i,'').trim();
    return {text,numbered};
  };
  const head=part('header'),foot=part('footer');
  const page={...(head.text?{header:head.text.slice(0,200)}:{}),...(foot.text?{footer:foot.text.slice(0,200)}:{}),...(head.numbered||foot.numbered?{}:{numbers:false})};
  return {blocks,pictures,page:head.text||foot.text||head.numbered||foot.numbered?page:null};
}

// ---------- Excel ----------
const columnIndex=letters=>[...letters].reduce((sum,letter)=>sum*26+letter.charCodeAt(0)-64,0)-1;
const dateFormats=new Set([14,15,16,17,18,19,20,21,22,45,46,47]);
function excelDate(serial,time){
  const ms=Math.round((serial-25569)*86400000),date=new Date(ms);
  if(!Number.isFinite(ms))return String(serial);
  const day=date.toISOString().slice(0,10);
  return time?day+' '+date.toISOString().slice(11,16):day;
}
// Excel's legacy palette, for colors given by index. 64 and up mean the automatic color.
const palette=('000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF '.repeat(2)+'800000 008000 000080 808000 800080 008080 C0C0C0 808080 '+
  '9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF 000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF 00CCFF CCFFFF CCFFCC FFFF99 '+
  '99CCFF FF99CC CC99FF FFCC99 3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333').split(' ');
// Built-in number formats that have no code in the file. Dates are listed in dateFormats.
const builtinFormats={1:'0',2:'0.00',3:'#,##0',4:'#,##0.00',5:'"$"#,##0_);("$"#,##0)',6:'"$"#,##0_);[Red]("$"#,##0)',7:'"$"#,##0.00_);("$"#,##0.00)',
  8:'"$"#,##0.00_);[Red]("$"#,##0.00)',9:'0%',10:'0.00%',11:'0.00E+00',12:'# ?/?',13:'# ??/??',37:'#,##0 ;(#,##0)',38:'#,##0 ;[Red](#,##0)',
  39:'#,##0.00;(#,##0.00)',40:'#,##0.00;[Red](#,##0.00)',48:'##0.0E+0'};
const borderStyles={thin:1,hair:2,dotted:3,dashed:4,dashDot:5,dashDotDot:6,double:7,medium:8,mediumDashed:9,mediumDashDot:10,mediumDashDotDot:11,slantDashDot:12,thick:13};
const across={left:1,center:2,centerContinuous:2,right:3,justify:4,fill:1,distributed:6};
// Bottom is the default, so it is left out.
const down={top:1,center:2,justify:2,distributed:2};
const hex=n=>Math.round(Math.max(0,Math.min(255,n))).toString(16).padStart(2,'0');
// A theme color lightened or darkened by its tint, as Excel does it (in HSL).
function tinted(color,tint){
  if(!tint)return color;
  let [r,g,b]=[1,3,5].map(i=>parseInt(color.slice(i,i+2),16)/255);
  const max=Math.max(r,g,b),min=Math.min(r,g,b),d=max-min;
  let h=0,l=(max+min)/2,sat=d?d/(1-Math.abs(2*l-1)):0;
  if(d)h=max===r?((g-b)/d)%6:max===g?(b-r)/d+2:(r-g)/d+4;
  l=tint<0?l*(1+tint):l*(1-tint)+tint;
  const c=(1-Math.abs(2*l-1))*sat,x=c*(1-Math.abs((h%2+2)%2-1)),m=l-c/2;
  [r,g,b]=h<1?[c,x,0]:h<2?[x,c,0]:h<3?[0,c,x]:h<4?[0,x,c]:h<5?[x,0,c]:[c,0,x];
  return '#'+[r,g,b].map(v=>hex((v+m)*255)).join('');
}
// The workbook's cell styles (fonts, fills, borders, alignment and number formats) as Univer styles, by style index.
function workbookStyles(zip,book){
  const theme=[...relations(zip,book).values()].find(rel=>rel.type.endsWith('/theme'));
  const scheme=[...walk(theme&&zip.xml(theme.target))].find(n=>n.name==='a:clrScheme');
  const colors=elements(scheme).map(node=>{const c=elements(node)[0];return '#'+(c?.attrs.val&&/^[0-9a-f]{6}$/i.test(c.attrs.val)?c.attrs.val:c?.attrs.lastClr??'000000').toLowerCase();});
  // Theme indexes swap the first two pairs: 0 is the light background, 1 the dark text.
  const themeColors=colors.length>=4?[colors[1],colors[0],colors[3],colors[2],...colors.slice(4)]:[];
  const colorOf=node=>{
    if(!node||node.attrs.auto==='1')return undefined;
    let color;
    if(/^[0-9a-f]{6,8}$/i.test(node.attrs.rgb??''))color='#'+node.attrs.rgb.slice(-6).toLowerCase();
    else if(node.attrs.theme!==undefined)color=themeColors[Number(node.attrs.theme)];
    else if(node.attrs.indexed!==undefined)color=palette[Number(node.attrs.indexed)]&&'#'+palette[Number(node.attrs.indexed)].toLowerCase();
    return color&&tinted(color,Number(node.attrs.tint)||0);
  };
  const styles=zip.xml('xl/styles.xml'),find=name=>[...walk(styles)].find(n=>n.name===name);
  const custom=new Map();
  for(const node of walk(styles))if(node.name==='numFmt')custom.set(Number(node.attrs.numFmtId),node.attrs.formatCode??'');
  const flag=node=>Boolean(node)&&!['0','false'].includes(node.attrs.val??'1');
  const fonts=all(find('fonts'),'font').map(font=>({
    bold:flag(child(font,'b')),italic:flag(child(font,'i')),strike:flag(child(font,'strike')),
    underline:Boolean(child(font,'u'))&&(child(font,'u').attrs.val??'single')!=='none',
    size:Number(child(font,'sz')?.attrs.val)||undefined,name:child(font,'name')?.attrs.val,color:colorOf(child(font,'color'))}));
  const fills=all(find('fills'),'fill').map(fill=>{
    const pattern=child(fill,'patternFill');
    if(!pattern||['none','gray125'].includes(pattern.attrs.patternType??'none'))return undefined;
    return colorOf(child(pattern,'fgColor'))??colorOf(child(pattern,'bgColor'));
  });
  const borders=all(find('borders'),'border').map(border=>{
    const out={};
    for(const [side,key] of [['top','t'],['bottom','b'],['left','l'],['right','r'],['start','l'],['end','r']]){
      const edge=child(border,side),s=borderStyles[edge?.attrs.style];
      if(s&&!out[key])out[key]={s,cl:{rgb:colorOf(child(edge,'color'))??'#000000'}};
    }
    return Object.keys(out).length?out:undefined;
  });
  const base=fonts[0]??{};
  return all(find('cellXfs'),'xf').map((xf,i)=>{
    const id=Number(xf.attrs.numFmtId??0),code=custom.get(id)??builtinFormats[id]??'';
    const plain=code.replace(/"[^"]*"|\[[^\]]*\]|\\./g,'');
    const date=dateFormats.has(id)||/[dy]/i.test(plain)||/m{1,2}[/-]/i.test(plain);
    const time=[18,19,20,21,22,45,46,47].includes(id)||/h/i.test(plain);
    const style={},font=fonts[Number(xf.attrs.fontId??0)]??{},align=child(xf,'alignment')?.attrs??{};
    if(font.name&&font.name!==base.name)style.ff=font.name;
    if(font.size&&font.size!==base.size)style.fs=font.size;
    if(font.bold)style.bl=1;
    if(font.italic)style.it=1;
    if(font.underline)style.ul={s:1};
    if(font.strike)style.st={s:1};
    if(font.color&&font.color!=='#000000')style.cl={rgb:font.color};
    const fill=fills[Number(xf.attrs.fillId??0)];
    if(fill)style.bg={rgb:fill};
    const border=borders[Number(xf.attrs.borderId??0)];
    if(border)style.bd=border;
    if(across[align.horizontal])style.ht=across[align.horizontal];
    if(down[align.vertical])style.vt=down[align.vertical];
    if(['1','true'].includes(align.wrapText))style.tb=3;
    const turn=Number(align.textRotation);
    if(turn===255)style.tr={a:0,v:1};else if(turn>0&&turn<=180)style.tr={a:turn>90?90-turn:turn};
    // Dates arrive as text, but formulas that make dates show them with this pattern.
    if(date)style.n={pattern:custom.get(id)||(time?'yyyy-mm-dd hh:mm':'yyyy-mm-dd')};
    else if(code&&!/^(general|@)$/i.test(code))style.n={pattern:code};
    return {id:Object.keys(style).length?'x'+i:null,style,date,time,visible:Boolean(style.bg||style.bd)};
  });
}
const columnName=index=>{let name='';for(let n=index+1;n>0;n=Math.floor((n-1)/26))name=String.fromCharCode(65+(n-1)%26)+name;return name;};
// A shared formula as it reads in a cell `dr` rows and `dc` columns from the one that holds it.
// Absolute ($) parts and text in quotes stay as they are.
export function shiftFormula(formula,dr,dc){
  return formula.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'!|(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\w(!])/g,(match,fixedColumn,letters,fixedRow,digits,offset,whole)=>{
    if(letters===undefined||/[\w.$]/.test(whole[offset-1]??''))return match;
    const c=fixedColumn?columnIndex(letters):columnIndex(letters)+dc,r=fixedRow?Number(digits):Number(digits)+dr;
    return c<0||r<1?'#REF!':fixedColumn+columnName(c)+fixedRow+r;
  });
}
// Formulas Excel and Google write for newer functions carry prefixes the editor does not need.
// Google-only functions (QUERY, IMPORTRANGE and others) are exported wrapped in __xludf.DUMMYFUNCTION and keep their last value instead.
const cleanFormula=text=>/__xludf\.DUMMYFUNCTION/i.test(text)?null:text.replace(/_xlfn\.|_xlws\.|_xlpm\./g,'');
const rangeOf=ref=>{
  const match=/^\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/.exec(ref??'');
  if(!match)return null;
  const startColumn=columnIndex(match[1]),startRow=Number(match[2])-1;
  return {startRow,startColumn,endRow:match[4]?Number(match[4])-1:startRow,endColumn:match[3]?columnIndex(match[3]):startColumn};
};
export async function readWorkbook(bytes){
  const zip=await unzipOffice(bytes);
  const main='xl/workbook.xml',book=zip.xml(main);
  if(!book)throw new Error('This is not an Excel workbook.');
  const rels=relations(zip,main);
  const strings=all(child(zip.xml('xl/sharedStrings.xml'),'sst'),'si').map(si=>[...walk(si)].filter(n=>n.name==='t').map(textOf).join(''));
  const xfs=workbookStyles(zip,main),styles={};
  for(const xf of xfs)if(xf.id)styles[xf.id]=xf.style;
  const sheets=[];
  for(const sheet of all(child(child(book,'workbook'),'sheets'),'sheet')){
    const rel=rels.get(sheet.attrs['r:id']);
    const xml=rel&&zip.xml(rel.target);
    if(!xml)continue;
    const ws=child(xml,'worksheet'),rows=[],format={},heights={},columns={},shared=new Map();
    let width=0,height=0;
    const reach=(r,c)=>{width=Math.max(width,c+1);height=Math.max(height,r+1);};
    for(const row of all(child(ws,'sheetData'),'row')){
      const r=Number(row.attrs.r??rows.length+1)-1,cells=[];
      if(row.attrs.hidden==='1'||(row.attrs.ht&&row.attrs.customHeight==='1'))
        heights[r]={...(row.attrs.ht&&row.attrs.customHeight==='1'?{h:Math.round(Number(row.attrs.ht)*4/3)}:{}),...(row.attrs.hidden==='1'?{hd:1}:{})};
      let next=0;
      for(const cell of all(row,'c')){
        const ref=/^([A-Z]+)(\d+)$/.exec(cell.attrs.r??''),c=ref?columnIndex(ref[1]):next;
        next=c+1;
        const formula=child(cell,'f'),value=textOf(child(cell,'v')),type=cell.attrs.t,xf=xfs[Number(cell.attrs.s??0)];
        // A shared formula is written once; the other cells it covers name it by its index.
        let written=formula&&textOf(formula).trim();
        if(formula?.attrs.t==='shared'){
          const si=formula.attrs.si;
          if(written)shared.set(si,{text:written,r,c});
          else if(shared.has(si)){const first=shared.get(si);written=shiftFormula(first.text,r-first.r,c-first.c);}
        }
        const kept=written&&cleanFormula(written);
        let out;
        if(kept)out='='+kept;
        else if(type==='s')out=strings[Number(value)]??'';
        else if(type==='inlineStr')out=[...walk(child(cell,'is'))].filter(n=>n.name==='t').map(textOf).join('');
        else if(type==='b')out=value==='1'?'TRUE':'FALSE';
        else if(type==='str'||type==='e')out=value;
        else if(value!==''&&xf?.date)out=excelDate(Number(value),xf.time);
        // Numbers are written as Google writes them (1.0); keep them as the editor reads numbers (1).
        else out=value!==''&&Number.isFinite(Number(value))?String(Number(value)):value;
        if(out!==''){cells[c]=out;reach(r,c);}
        if(xf?.id){(format[r]??={})[c]=xf.id;if(xf.visible)reach(r,c);}
      }
      if(cells.length)rows[r]=cells;
    }
    // Widths are in characters. Excel shows about 7 pixels each; Google Sheets, whose files have no docProps/app.xml, about 7.92.
    const pixels=w=>Math.round(w*(zip.files['docProps/app.xml']?7:7.92));
    const base=Number(child(ws,'sheetFormatPr')?.attrs.defaultColWidth)||8.43;
    for(let c=0;c<limits.columns;c++)columns[c]={w:pixels(base)};
    for(const col of all(child(ws,'cols'),'col')){
      const w=Number(col.attrs.width),from=Number(col.attrs.min)-1,to=Math.min(Number(col.attrs.max)-1,limits.columns-1);
      for(let c=Math.max(0,from);c<=to;c++){
        if(w>0)columns[c].w=pixels(w);
        if(col.attrs.hidden==='1')columns[c].hd=1;
      }
    }
    const merges=all(child(ws,'mergeCells'),'mergeCell').map(node=>rangeOf(node.attrs.ref)).filter(Boolean);
    for(const m of merges)reach(m.endRow,m.endColumn);
    const pane=child(child(child(ws,'sheetViews'),'sheetView'),'pane');
    const xSplit=Number(pane?.attrs.xSplit)||0,ySplit=Number(pane?.attrs.ySplit)||0;
    const freeze=/^frozen/.test(pane?.attrs.state??'')&&(xSplit||ySplit)?{xSplit,ySplit,startRow:ySplit||-1,startColumn:xSplit||-1}:undefined;
    const grid={format,merges,columns,heights,...(freeze?{freeze}:{})};
    sheets.push({name:sheet.attrs.name??'Sheet'+(sheets.length+1),rows:Array.from({length:height},(_,i)=>Array.from({length:width},(_,j)=>rows[i]?.[j]??'')),
      grid,charts:sheetCharts(zip,rel.target)});
  }
  // A chart's references name sheets; keep only charts whose cells are all on the sheet that holds the chart.
  for(const each of sheets)each.charts=each.charts.filter(chart=>chart.sheet===each.name).map(({sheet,...chart})=>chart);
  return {sheets,styles};
}

// Charts drawn on a sheet: their type, title and the box around the cells they use.
function sheetCharts(zip,sheetPath){
  const out=[];
  const drawing=[...relations(zip,sheetPath).values()].find(rel=>rel.type.endsWith('/drawing'))?.target;
  if(!drawing||!zip.xml(drawing))return out;
  for(const rel of relations(zip,drawing).values()){
    if(!rel.type.endsWith('/chart'))continue;
    const xml=zip.xml(rel.target);
    if(!xml)continue;
    const nodes=[...walk(xml)];
    const kind=nodes.find(n=>/^c:(bar|bar3D|line|line3D|pie|pie3D|doughnut|area|scatter)Chart$/.test(n.name))?.name??'';
    const type=/pie|doughnut/.test(kind)?'pie':/line|area|scatter/.test(kind)?'line':'bar';
    const titleNode=nodes.find(n=>n.name==='c:title');
    const title=titleNode?[...walk(titleNode)].filter(n=>n.name==='a:t').map(textOf).join('').trim().slice(0,80):'';
    // Every cell reference in the chart's formulas, such as 'Sheet 1'!$B$2:$B$4.
    let sheet=null,box=null;
    for(const f of nodes.filter(n=>n.name==='c:f')){
      for(const match of textOf(f).matchAll(/(?:'((?:[^']|'')+)'|([^'!,()\s]+))!\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?/g)){
        const name=(match[1]?.replace(/''/g,"'")??match[2]);
        if(sheet===null)sheet=name;else if(sheet!==name){sheet=undefined;break;}
        const c1=columnIndex(match[3]),r1=Number(match[4])-1,c2=match[5]?columnIndex(match[5]):c1,r2=match[6]?Number(match[6])-1:r1;
        box=box?{r1:Math.min(box.r1,r1),c1:Math.min(box.c1,c1),r2:Math.max(box.r2,r2),c2:Math.max(box.c2,c2)}:{r1,c1,r2,c2};
      }
      if(sheet===undefined)break;
    }
    if(sheet&&box)out.push({type,title,sheet,...box});
  }
  return out;
}

// ---------- PowerPoint ----------
export async function readPresentation(bytes){
  const zip=await unzipOffice(bytes);
  const main='ppt/presentation.xml',deck=zip.xml(main);
  if(!deck)throw new Error('This is not a PowerPoint presentation.');
  const rels=relations(zip,main),slides=[],pictures=new Map();
  // Slide size in EMU (16:9 by default), for placing text boxes and shapes on the 960 × 540 canvas.
  const size=[...walk(deck)].find(n=>n.name==='p:sldSz'),cx=Number(size?.attrs.cx)||12192000,cy=Number(size?.attrs.cy)||6858000;
  const color=node=>{const value=[...walk(node)].find(n=>n.name==='a:srgbClr')?.attrs.val;return /^[0-9a-f]{6}$/i.test(value??'')?'#'+value.toLowerCase():undefined;};
  // A top-level shape that is not a placeholder: text becomes a text box, a plain rectangle or ellipse becomes a shape.
  const named=shape=>[...walk(shape)].find(n=>n.name==='p:cNvPr')?.attrs.name;
  function box(shape){
    if([...walk(shape)].some(n=>n.name==='p:ph')||/^ACS (title|body)$/.test(named(shape)??''))return null;
    const props=child(shape,'p:spPr'),xfrm=child(props,'a:xfrm'),off=child(xfrm,'a:off'),ext=child(xfrm,'a:ext');
    if(!off||!ext)return null;
    const place={x:Math.round(Number(off.attrs.x)/cx*960),y:Math.round(Number(off.attrs.y)/cy*540),w:Math.round(Number(ext.attrs.cx)/cx*960),h:Math.round(Number(ext.attrs.cy)/cy*540)};
    if(![place.x,place.y,place.w,place.h].every(Number.isFinite))return null;
    const text=[...walk(child(shape,'p:txBody'))].filter(n=>n.name==='a:p').map(p=>[...walk(p)].filter(n=>n.name==='a:t'||n.name==='a:br').map(n=>n.name==='a:br'?'\n':textOf(n)).join('')).join('\n').trim();
    if(text){
      const sz=Number([...walk(child(shape,'p:txBody'))].find(n=>n.name==='a:rPr'&&n.attrs.sz)?.attrs.sz);
      const run=[...walk(child(shape,'p:txBody'))].find(n=>n.name==='a:rPr');
      return {type:'text',...place,text,...(sz?{size:Math.round(sz/100*960/(cx/12700))}:{}),...(color(child(run,'a:solidFill'))?{color:color(child(run,'a:solidFill'))}:{})};
    }
    const geometry=child(props,'a:prstGeom')?.attrs.prst;
    if(!['rect','roundRect','ellipse'].includes(geometry))return null;
    const fill=color(child(props,'a:solidFill'));
    return fill?{type:'shape',shape:geometry==='ellipse'?'ellipse':'rect',...place,color:fill}:null;
  }
  for(const id of [...walk(deck)].filter(n=>n.name==='p:sldId')){
    const part=rels.get(id.attrs['r:id'])?.target,xml=part&&zip.xml(part);
    if(!xml)continue;
    const slideRels=relations(zip,part);
    let title='';const body=[],images=[],boxes=[];
    const tree=child(child(child(xml,'p:sld'),'p:cSld'),'p:spTree'),top=new Set(all(tree,'p:sp'));
    for(const shape of walk(xml)){
      if(shape.name==='p:sp'&&top.has(shape)&&boxes.length<20){
        const found=box(shape);
        if(found){boxes.push(found);continue;}
      }
      if(shape.name==='p:sp'){
        // Library copies name their title and text shapes instead of using placeholders.
        const placeholder=[...walk(shape)].find(n=>n.name==='p:ph')?.attrs.type??{'ACS title':'title','ACS body':'body'}[named(shape)];
        const paragraphs=[...walk(child(shape,'p:txBody'))].filter(n=>n.name==='a:p').map(p=>({
          level:Number(child(p,'a:pPr')?.attrs.lvl??0),
          bullet:Boolean([...walk(child(p,'a:pPr'))].find(n=>n.name==='a:buChar'||n.name==='a:buAutoNum')),
          text:[...walk(p)].filter(n=>n.name==='a:t'||n.name==='a:br').map(n=>n.name==='a:br'?'\n':textOf(n)).join('')}));
        const words=paragraphs.map(p=>p.text).join('\n').trim();
        if(!words)continue;
        if(!title&&(placeholder==='title'||placeholder==='ctrTitle'))title=words.replace(/\s*\n\s*/g,' ');
        else body.push(paragraphs.filter(p=>p.text.trim()).map(p=>(placeholder==='body'||p.bullet)&&paragraphs.length>1?'  '.repeat(p.level)+'- '+p.text:p.text).join('\n'));
      }else if(shape.name==='p:pic'){
        const blip=[...walk(shape)].find(n=>n.name==='a:blip'),rel=slideRels.get(blip?.attrs['r:embed']);
        if(rel&&!rel.external&&pictureType(rel.target)&&zip.files[rel.target]){
          pictures.set(rel.target,{bytes:zip.files[rel.target],type:pictureType(rel.target),name:rel.target.split('/').pop()});
          images.push(rel.target);
        }
      }
    }
    // Speaker notes, when there are some.
    const notesPart=[...slideRels.values()].find(rel=>rel.type.endsWith('/notesSlide'))?.target;
    const notes=notesPart?[...walk(zip.xml(notesPart))].filter(n=>n.name==='p:sp'&&[...walk(n)].find(m=>m.name==='p:ph')?.attrs.type==='body')
      .map(n=>[...walk(n)].filter(m=>m.name==='a:p').map(p=>[...walk(p)].filter(m=>m.name==='a:t').map(textOf).join('')).join('\n')).join('\n').trim():'';
    slides.push({title,body:body.join('\n\n'),images,notes,...(boxes.length?{boxes}:{})});
  }
  return {slides,pictures};
}

// ---------- CSV ----------
export function readCsv(text,delimiter){
  text=text.replace(/^\ufeff/,'');
  delimiter??=(()=>{
    const line=text.split(/\r?\n/,1)[0];
    return [',',';','\t'].map(d=>[d,line.split(d).length]).sort((a,b)=>b[1]-a[1])[0][0];
  })();
  const rows=[];let row=[],cell='',quoted=false;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(quoted){
      if(c==='"'&&text[i+1]==='"'){cell+='"';i++;}
      else if(c==='"')quoted=false;
      else cell+=c;
    }else if(c==='"'&&!cell)quoted=true;
    else if(c===delimiter){row.push(cell);cell='';}
    else if(c==='\n'||c==='\r'){
      if(c==='\r'&&text[i+1]==='\n')i++;
      row.push(cell);rows.push(row);row=[];cell='';
    }else cell+=c;
  }
  if(cell||row.length){row.push(cell);rows.push(row);}
  const width=Math.max(1,...rows.map(r=>r.length));
  return rows.map(r=>Array.from({length:width},(_,i)=>r[i]??''));
}

// ---------- Into Library files ----------
export const limits={rows:1000,columns:52,sheets:20,cell:4000,text:1000000,slides:100,title:200,body:5000};
export const officeKind=name=>({docx:'document',xlsx:'spreadsheet',xlsm:'spreadsheet',pptx:'presentation',csv:'spreadsheet',tsv:'spreadsheet'})[name.split('.').pop().toLowerCase()]??null;
export const baseName=name=>name.replace(/\.(docx|xlsx|xlsm|pptx|csv|tsv)$/i,'');
// A spreadsheet's rows, cut to what the Library holds. `notes` collects what was left out.
export function fitRows(rows,notes,label=''){
  const tall=rows.length>limits.rows,wide=rows.some(row=>row.length>limits.columns);
  let long=false;
  const fitted=(rows.length?rows:[['']]).slice(0,limits.rows).map(row=>{
    const cut=row.slice(0,limits.columns).map(cell=>{const value=String(cell);if(value.length>limits.cell){long=true;return value.slice(0,limits.cell);}return value;});
    while(cut.length<Math.min(limits.columns,Math.max(1,...rows.slice(0,limits.rows).map(r=>r.length))))cut.push('');
    return cut;
  });
  if(tall)notes.push(label+'only the first '+limits.rows+' rows were kept');
  if(wide)notes.push(label+'only columns A to AZ were kept');
  if(long)notes.push(label+'long cells were shortened');
  return fitted;
}
export function fitSlides(slides,pictures,notes){
  if(slides.length>limits.slides)notes.push('only the first '+limits.slides+' slides were kept');
  return (slides.length?slides:[{title:'',body:'',images:[]}]).slice(0,limits.slides).map(slide=>{
    // Up to eight pictures; the slide places the first beside the text and the rest in a row below.
    const photos=(slide.images??[]).filter(path=>pictures.get(path));
    if(photos.length>8)notes.push('slides keep up to eight pictures each');
    const kept=photos.slice(0,8);
    let body=slide.body.slice(0,limits.body-kept.length*60);
    if(kept.length)body=[body,...kept.map(path=>'![](acs:'+pictures.get(path)+')')].filter(Boolean).join('\n\n');
    // Text boxes and shapes, kept on the canvas and within the Library's limits.
    const boxes=(slide.boxes??[]).slice(0,20).map((each,k)=>{
      const w=Math.min(960,Math.max(16,each.w)),h=Math.min(540,Math.max(16,each.h));
      const place={id:'b'+(k+1),type:each.type,x:Math.min(960-w,Math.max(0,each.x)),y:Math.min(540-h,Math.max(0,each.y)),w,h,...(each.color?{color:each.color}:{})};
      return each.type==='text'?{...place,text:each.text.slice(0,1000),...(each.size?{size:Math.min(120,Math.max(10,each.size))}:{})}:{...place,shape:each.shape};
    });
    return {title:slide.title.slice(0,limits.title),body,theme:'paper',...(slide.notes?{notes:slide.notes.slice(0,5000)}:{}),...(boxes.length?{boxes}:{})};
  });
}

// A workbook becomes one spreadsheet: the first sheet in `rows`, others in `sheets`.
// A sheet's formatting, cut to the rows and columns that were kept.
function fitGrid(grid={},rows){
  const height=rows.length,width=rows[0]?.length??0,out={filters:[]};
  const format={};
  for(const [r,line] of Object.entries(grid.format??{}))if(r<height)
    for(const [c,id] of Object.entries(line))if(c<width)(format[r]??={})[c]=id;
  if(Object.keys(format).length)out.format=format;
  const merges=(grid.merges??[]).filter(m=>m.startRow<height&&m.startColumn<width)
    .map(m=>({...m,endRow:Math.min(m.endRow,height-1),endColumn:Math.min(m.endColumn,width-1)})).filter(m=>m.endRow>m.startRow||m.endColumn>m.startColumn);
  if(merges.length)out.merges=merges;
  const columns=Object.fromEntries(Object.entries(grid.columns??{}).filter(([c])=>c<limits.columns));
  if(Object.keys(columns).length)out.columns=columns;
  const heights=Object.fromEntries(Object.entries(grid.heights??{}).filter(([r])=>r<limits.rows));
  if(Object.keys(heights).length)out.heights=heights;
  if(grid.freeze)out.freeze=grid.freeze;
  return out;
}
export function fitWorkbook(sheets,notes,styles={}){
  const list=sheets.length?sheets:[{name:'Sheet 1',rows:[['']]}];
  if(list.length>limits.sheets)notes.push('only the first '+limits.sheets+' sheets were kept');
  const used=new Set(['main']);
  const tabs=list.slice(0,limits.sheets).map((sheet,i)=>{
    const name=(String(sheet.name||'Sheet '+(i+1)).trim()||'Sheet '+(i+1)).slice(0,60);
    let id='s'+(i+1);
    while(used.has(id))id+='x';
    used.add(id);
    const rows=fitRows(sheet.rows,notes,list.length>1?name+': ':'');
    return {id,name,rows,grid:fitGrid(sheet.grid,rows)};
  });
  const [first,...rest]=tabs;
  // Charts whose cells fit in what was kept, up to ten.
  const charts=list.slice(0,limits.sheets).flatMap((sheet,i)=>(sheet.charts??[]).map(chart=>({...chart,sheet:i})))
    .filter(chart=>chart.r2<limits.rows&&chart.c2<limits.columns);
  if(list.some(sheet=>sheet.charts?.length)&&charts.length<list.reduce((n,sheet)=>n+(sheet.charts?.length??0),0))notes.push('some charts used cells that were not kept');
  if(charts.length>10)notes.push('only the first 10 charts were kept');
  const kept=charts.slice(0,10).map((chart,k)=>({id:'c'+(k+1),...chart}));
  // The first sheet carries the styles every sheet uses, as the editor saves them.
  const styled=new Set(tabs.flatMap(tab=>Object.values(tab.grid.format??{}).flatMap(Object.values)));
  const shared=Object.fromEntries(Object.entries(styles).filter(([id])=>styled.has(id)));
  if(Object.keys(shared).length)first.grid.styles=shared;
  return {rows:first.rows,grid:first.grid,...(first.name!=='Sheet 1'?{sheet:first.name}:{}),...(rest.length?{sheets:rest}:{}),...(kept.length?{charts:kept}:{})};
}
