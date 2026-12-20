import {download} from './staff-ui.js';
import {esc} from '../ui.js';
import {calculate} from '../library-sheet.js';

const colors={paper:['FFFFFF','162238'],forest:['164737','FFFFFF'],blue:['153251','FFFFFF']};
const image=/^!\[([^\]]*)\]\(acs:([a-f0-9-]{36})\)$/;
async function picture(id){
  const response=await fetch('/api/staff/library/'+id,{cache:'no-store'});
  if(!response.ok)throw new Error('A linked image is unavailable.');
  const data=new Uint8Array(await response.arrayBuffer());
  const type=data[0]===137?'png':data[0]===255?'jpg':data[0]===71?'gif':null;
  if(!type)throw new Error('Office export needs JPEG, PNG or GIF images.');
  const blob=new Blob([data],{type:'image/'+(type==='jpg'?'jpeg':type)});
  const bitmap=await createImageBitmap(blob);
  const ratio=bitmap.width/bitmap.height;
  bitmap.close();
  const url=await new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result);
    reader.onerror=()=>reject(reader.error);
    reader.readAsDataURL(blob);
  });
  return {type,data,ratio,url};
}
// Build a Word file from the editor's own document, so it keeps every font, size, color and table.
// Finds the last "Notes" heading followed by a numbered list, removes both from the document
// and returns the notes by number. Superscript numbers elsewhere then point at them.
export function wordFootnotes(root){
  const text=node=>node.text??(node.content??[]).map(text).join(node.type==='paragraph'?' ':'');
  const nodes=root.content??[];
  for(let i=nodes.length-2;i>=0;i--){
    const heading=nodes[i],list=nodes[i+1];
    if(heading.type!=='heading'||text(heading).trim()!=='Notes'||list.type!=='orderedList')continue;
    const start=list.attrs?.start??1,notes=new Map(list.content.map((item,k)=>[start+k,text(item).trim()]));
    nodes.splice(i,2);
    return notes;
  }
  return new Map();
}
// `root` is the editor's document, or {tabs:[{title,root}]} for a document with tabs: each tab then starts
// on a new page under its name in the "ACS Tab" style, which Word import reads back as a tab.
export async function wordFile(root,setup={}){
  const {AlignmentType,BorderStyle,Document,ExternalHyperlink,Footer,FootnoteReferenceRun,Header,ImageRun,LevelFormat,Packer,PageNumber,Paragraph,ShadingType,Table,TableCell,TableRow,TextRun,WidthType}=await import('../vendor/office/doc.js');
  const inch=1440,lists=[],plain=value=>value?.slice(1);
  // The Notes list that Insert footnote writes becomes real Word footnotes, referenced by its superscript numbers.
  // Footnote numbers restart in each tab, so each tab's notes follow the ones before them.
  let notes=new Map(),offset=0;
  const allNotes=new Map();
  const address=href=>href.startsWith('acs:')?location.origin+href.slice(4):href;
  function runs(nodes=[],extra={}){
    return nodes.flatMap(node=>{
      if(node.type==='hardBreak')return [new TextRun({break:1})];
      if(node.type!=='text')return [];
      const marks=Object.fromEntries((node.marks??[]).map(mark=>[mark.type,mark.attrs??{}])),look=marks.look??{},{link}=marks;
      if(marks.superscript&&notes.has(Number(node.text)))return [new FootnoteReferenceRun(offset+Number(node.text))];
      const run=new TextRun({text:node.text,bold:Boolean(marks.bold)||undefined,italics:Boolean(marks.italic)||undefined,strike:Boolean(marks.strike)||undefined,superScript:Boolean(marks.superscript)||undefined,subScript:Boolean(marks.subscript)||undefined,
        underline:marks.underline||link?{}:undefined,font:marks.code?'Courier New':look.font??'Arial',size:look.size?look.size*2:undefined,
        color:plain(look.color)??(link?'1D5FB4':undefined),shading:look.highlight?{type:ShadingType.CLEAR,fill:plain(look.highlight)}:undefined,...extra});
      return link?[new ExternalHyperlink({link:address(link.href),children:[run]})]:[run];
    });
  }
  // `place` carries the list level or indent that the surrounding blocks set.
  // A wrapped picture floats in Word, anchored at the start of the paragraph that follows it.
  let floating=null;
  const textWidth=624,inchEmu=914400;
  async function blocks(nodes=[],place={},extra={}){
    const out=[];
    for(const [index,node] of nodes.entries()){
      const {attrs={},content}=node;
      if(node.type==='paragraph'||node.type==='heading'){
        const anchored=floating?[floating]:[];floating=null;
        out.push(new Paragraph({...place,children:[...anchored,...runs(content,extra)],spacing:{after:place.numbering?60:150},
          alignment:{center:AlignmentType.CENTER,right:AlignmentType.RIGHT,justify:AlignmentType.JUSTIFIED}[attrs.align],
          heading:node.type==='heading'?'Heading'+attrs.level:undefined}));
        // Only the first paragraph of a list item has a bullet or number.
        if(place.numbering)place={indent:{left:inch/2*(place.numbering.level+1)}};
      }else if(node.type==='bulletList'||node.type==='orderedList'){
        const level=Math.min(8,place.depth??0),reference='list-'+lists.length,ordered=node.type==='orderedList';
        lists.push({reference,levels:[{level,format:ordered?LevelFormat.DECIMAL:LevelFormat.BULLET,text:ordered?'%'+(level+1)+'.':'•',alignment:AlignmentType.START,start:attrs.start??1,
          style:{paragraph:{indent:{left:inch/2*(level+1),hanging:inch/4}}}}]});
        for(const item of content??[])out.push(...await blocks(item.content,{numbering:{reference,level},depth:level+1},extra));
      }else if(node.type==='blockquote')
        out.push(...await blocks(content,{indent:{left:inch/3},border:{left:{style:BorderStyle.SINGLE,size:18,space:10,color:'C4C4C0'}}},extra));
      else if(node.type==='codeBlock')
        for(const line of (content?.[0]?.text??'').split('\n'))out.push(new Paragraph({children:[new TextRun({text:line,font:'Courier New',size:20})]}));
      else if(node.type==='horizontalRule')
        out.push(new Paragraph({border:{bottom:{style:BorderStyle.SINGLE,size:6,space:1,color:'999999'}}}));
      else if(node.type==='image'){
        const id=/^acs:([a-f0-9-]{36})$/.exec(attrs.src);
        if(!id){out.push(new Paragraph({children:[new TextRun(attrs.alt||'External image')]}));continue;}
        const {data,type,ratio}=await picture(id[1]),position=attrs.position;
        // Pictures keep their share of the line. One without a size keeps the editor's natural-size limit.
        const placed=['free','front','behind'].includes(position);
        const width=attrs.width!=null?textWidth*attrs.width/100:placed?textWidth/2:Math.min(560,600*ratio);
        const altText=attrs.alt?{name:attrs.alt,description:attrs.alt,title:attrs.alt}:undefined;
        // Free placement: offset from the column's left and the anchor paragraph's top, with text on the wider side.
        // In front of and behind text use the same offsets with no wrapping, so the text ignores the picture.
        if(placed){
          const share=width/textWidth*100,left=Math.max(0,Math.min(100-share,attrs.x??0)),gap=inchEmu/5;
          const run=new ImageRun({type,data,altText,transformation:{width,height:width/ratio},floating:{
            horizontalPosition:{relative:'column',offset:Math.round(left/100*6.5*inchEmu)},verticalPosition:{relative:'paragraph',offset:Math.round((attrs.y??0)*9525)},
            ...position==='free'?{wrap:{type:1,side:'largest'},margins:{top:0,bottom:gap/2,left:gap,right:gap}}:
              {wrap:{type:0},allowOverlap:true,behindDocument:position==='behind'}}});
          if(['paragraph','heading'].includes(nodes[index+1]?.type)){floating=run;continue;}
          out.push(new Paragraph({...place,children:[run]}));continue;
        }
        if(/^wrap-/.test(position||'')){
          const side=position.slice(5),gap=inchEmu/5;
          const run=new ImageRun({type,data,altText,transformation:{width,height:width/ratio},floating:{
            horizontalPosition:{relative:'column',align:side},verticalPosition:{relative:'paragraph',offset:0},
            wrap:{type:1,side:side==='left'?'right':'left'},margins:{top:0,bottom:gap/2,left:side==='right'?gap:0,right:side==='left'?gap:0}}});
          if(['paragraph','heading'].includes(nodes[index+1]?.type)){floating=run;continue;}
          out.push(new Paragraph({...place,children:[run]}));continue;
        }
        out.push(new Paragraph({...place,alignment:{center:AlignmentType.CENTER,right:AlignmentType.RIGHT}[position]??AlignmentType.LEFT,
          children:[new ImageRun({type,data,altText,transformation:{width,height:width/ratio}})]}));
      }else if(node.type==='table'){
        const rows=[];
        for(const row of content){
          const cells=[];
          for(const cell of row.content){
            const header=cell.type==='tableHeader';
            cells.push(new TableCell({children:await blocks(cell.content,{},header?{bold:true}:{}),columnSpan:cell.attrs?.colspan,rowSpan:cell.attrs?.rowspan,
              margins:{top:60,bottom:60,left:100,right:100},shading:header?{type:ShadingType.CLEAR,fill:'EFEFEC'}:undefined}));
          }
          rows.push(new TableRow({children:cells}));
        }
        const columns=content[0].content.reduce((sum,cell)=>sum+(cell.attrs?.colspan??1),0);
        out.push(new Table({rows,width:{size:100,type:WidthType.PERCENTAGE},columnWidths:Array(columns).fill(Math.floor(6.5*inch/columns))}),new Paragraph({}));
      }else if(content)out.push(...await blocks(content,place,extra));
    }
    return out;
  }
  const children=[],heading=size=>({run:{size,bold:true,color:'222222'},paragraph:{spacing:{before:180,after:120}}});
  for(const [i,part] of (root.tabs??[{title:null,root}]).entries()){
    notes=wordFootnotes(part.root);
    for(const [n,text] of notes)allNotes.set(offset+n,text);
    if(part.title!=null)children.push(new Paragraph({style:'ACSTab',pageBreakBefore:i>0,children:[new TextRun(part.title)]}));
    children.push(...await blocks(part.root.content));
    offset=Math.max(offset,...allNotes.keys());
  }
  const footnotes=Object.fromEntries([...allNotes].map(([n,text])=>[n,{children:[new Paragraph({children:[new TextRun({text,size:20})]})]}]));
  return Packer.toBlob(new Document({numbering:{config:lists},footnotes,
    styles:{default:{document:{run:{font:'Arial',size:24}},heading1:heading(46),heading2:heading(34),heading3:heading(27)},
      paragraphStyles:[{id:'ACSTab',name:'ACS Tab',basedOn:'Normal',next:'Normal',quickFormat:true,run:{size:52,bold:true,color:'1D5FB4'},paragraph:{spacing:{after:240}}}]},
    sections:[{properties:{page:{size:{width:8.5*inch,height:11*inch},margin:{top:inch,right:inch,bottom:inch,left:inch}}},
      // The document's own header and footer, with page numbers unless turned off.
      headers:setup.header?{default:new Header({children:[new Paragraph({alignment:AlignmentType.CENTER,children:[new TextRun({text:setup.header,size:20,color:'555555'})]})]})}:undefined,
      footers:setup.footer||setup.numbers!==false?{default:new Footer({children:[new Paragraph({alignment:AlignmentType.CENTER,children:[
        ...(setup.footer?[new TextRun({text:setup.footer+(setup.numbers===false?'':'  ·  '),size:20,color:'555555'})]:[]),
        ...(setup.numbers===false?[]:[new TextRun({children:[PageNumber.CURRENT,' / ',PageNumber.TOTAL_PAGES],size:20,color:'555555'})])]})]})}:undefined,
      children}]}));
}
// Every sheet, with formulas kept as formulas so Excel recalculates them. `calculated` is
// the editor's values per sheet ([{name,values}]) or the first sheet's values.
export async function workbookFile(content,calculated){
  const {default:write}=await import('../vendor/office/book.js');
  // A schedule has no rows of its own: its calculated rows are the sheet.
  if(!content.rows)content={rows:calculated};
  const tabs=[{name:content.sheet||'Sheet 1',rows:content.rows},...(content.sheets??[]).map(tab=>({name:tab.name,rows:tab.rows}))];
  const values=Array.isArray(calculated)&&calculated[0]?.values?calculated.map(tab=>tab.values):[calculated??null];
  const used=new Set();
  const sheets=tabs.map((tab,i)=>{
    const shown=values[i]??calculate(tab.rows);
    // Excel sheet names: 31 characters, unique, without : \ / ? * [ ].
    let label=tab.name.replace(/[:\\/?*[\]]/g,' ').trim().slice(0,31)||'Sheet '+(i+1);
    while(used.has(label.toLowerCase()))label=label.slice(0,28)+' '+(i+1);
    used.add(label.toLowerCase());
    return {sheet:label,data:tab.rows.map((row,r)=>row.map((raw,c)=>{
      if(raw.startsWith('=')&&raw.length>1)return {type:'Formula',value:raw.slice(1)};
      const value=String(shown[r]?.[c]??raw);
      const numeric=/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)&&String(Number(value))===value;
      return {type:numeric?Number:String,value:numeric?Number(value):value};
    }))};
  });
  const blob=await write(sheets).toBlob();
  return content.charts?.length?withCharts(blob,content.charts,sheets.map(sheet=>sheet.sheet),tabs.map((tab,i)=>values[i]??calculate(tab.rows))):blob;
}
export async function officeCopy(kind,name,content,calculated){
  if(kind==='spreadsheet')return download(name+'.xlsx',await workbookFile(content,calculated),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  if(kind==='document'){
    return download(name+'.docx',await wordFile(calculated,content?.page??{}),'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  }
  download(name+'.pptx',await deckFile(content,name),'application/vnd.openxmlformats-officedocument.presentationml.presentation');
}
export async function deckFile(content,name){
  const {default:Presentation}=await import('../vendor/office/deck.js');
  const deck=new Presentation();
  deck.layout='LAYOUT_WIDE';
  deck.title=name;
  for(const item of content.slides){
    const slide=deck.addSlide(),[background,color]=colors[item.theme];
    slide.background={color:background};
    const position=(key,fallback)=>{
      const box=item.layout?.[key];
      return box?{x:box.x/72,y:box.y/72,w:box.w/72,h:box.h/72}:fallback;
    };
    if(item.layout?.shape)slide.addShape(deck.ShapeType.roundRect,{...position('shape'),fill:{color:(item.accent||'#4f8bca').slice(1)},line:{transparency:100}});
    // Named so a Library import reads them back as the title and text.
    slide.addText(item.title,{...position('title',{x:.65,y:.45,w:12,h:1.3}),objectName:'ACS title',bold:true,fontSize:36,color,fit:'shrink'});
    const lines=item.body.split('\n'),images=lines.map(line=>line.match(image)).filter(Boolean);
    slide.addText(lines.filter(line=>!image.test(line)).join('\n'),{...position('body',{x:.65,y:2,w:images.length?6:12,h:5}),objectName:'ACS body',color,fontSize:24,valign:'top',fit:'shrink'});
    for(const [i,match] of images.entries()){
      const {url,ratio}=await picture(match[2]),height=5/images.length,w=Math.min(5.6,height*ratio);
      slide.addImage({data:url,...position(i===0?'image':'image'+(i+1),{x:7,y:2+i*height,w,h:w/ratio})});
    }
    for(const box of item.boxes??[]){
      const at={x:box.x/72,y:box.y/72,w:box.w/72,h:box.h/72},fill=(box.color||'#4f8bca').slice(1);
      if(box.type==='shape')slide.addShape(box.shape==='ellipse'?deck.ShapeType.ellipse:deck.ShapeType.rect,{...at,fill:{color:fill},line:{transparency:100}});
      else slide.addText(box.text||'',{...at,color:box.color?box.color.slice(1):color,fontSize:box.size||28,valign:'top',fit:'shrink'});
    }
    if(item.notes)slide.addNotes(item.notes);
  }
  return deck.write({outputType:'blob',compression:true});
}

// ---------- Charts in Excel copies ----------
// write-excel-file cannot draw charts, so the saved charts are added to its package as DrawingML parts.
// Each series refers to the sheet's cells, and also carries the current values for apps that do not recalculate.
const xml=value=>String(value).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[c]);
const column=n=>(n>=26?String.fromCharCode(64+Math.floor(n/26)):'')+String.fromCharCode(65+n%26);
const ref=(sheet,c,r1,r2=r1)=>"'"+sheet.replace(/'/g,"''")+"'!$"+column(c)+'$'+(r1+1)+(r2===r1?'':':$'+column(c)+'$'+(r2+1));
const NS={c:'http://schemas.openxmlformats.org/drawingml/2006/chart',a:'http://schemas.openxmlformats.org/drawingml/2006/main',
  r:'http://schemas.openxmlformats.org/officeDocument/2006/relationships',xdr:'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing'};
const REL='http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
export function chartXml(chart,sheet,cells,plan){
  const rows=plan.rows,abs=r=>chart.r1+r,col=c=>chart.c1+c;
  // Consecutive rows use one range; gaps (blank rows) are listed one cell at a time.
  const range=c=>{
    const runs=[];
    for(const r of rows){const last=runs.at(-1);if(last&&last[1]===r-1)last[1]=r;else runs.push([r,r]);}
    const parts=runs.map(([a,b])=>ref(sheet,col(c),abs(a),abs(b)));
    return parts.length>1?'('+parts.join(',')+')':parts[0];
  };
  const cache=(values,numeric)=>(numeric?'<c:numCache><c:formatCode>General</c:formatCode>':'<c:strCache>')+'<c:ptCount val="'+values.length+'"/>'+
    values.map((v,i)=>'<c:pt idx="'+i+'"><c:v>'+xml(v)+'</c:v></c:pt>').join('')+(numeric?'</c:numCache>':'</c:strCache>');
  const number=v=>{const n=Number(String(v).replace(/[$,%\s]/g,''));return Number.isFinite(n)&&String(v).trim()!==''?n:0;};
  const headerRow=plan.header?cells.findIndex(row=>row.some(cell=>String(cell).trim())):-1;
  const series=plan.columns.map((c,i)=>{
    const name=headerRow>=0?'<c:tx><c:strRef><c:f>'+xml(ref(sheet,col(c),abs(headerRow)))+'</c:f>'+cache([cells[headerRow][c]??''],false)+'</c:strRef></c:tx>':'';
    const cat=plan.labels?'<c:cat><c:strRef><c:f>'+xml(range(0))+'</c:f>'+cache(rows.map(r=>cells[r][0]??''),false)+'</c:strRef></c:cat>':'';
    const val='<c:val><c:numRef><c:f>'+xml(range(c))+'</c:f>'+cache(rows.map(r=>number(cells[r][c])),true)+'</c:numRef></c:val>';
    return '<c:ser><c:idx val="'+i+'"/><c:order val="'+i+'"/>'+name+(chart.type==='line'?'<c:marker><c:symbol val="circle"/></c:marker>':'')+cat+val+
      (chart.type==='line'?'<c:smooth val="0"/>':'')+'</c:ser>';
  });
  const axes='<c:axId val="500"/><c:axId val="501"/>';
  const plot=chart.type==='pie'?'<c:pieChart><c:varyColors val="1"/>'+series[0]+'<c:firstSliceAng val="0"/></c:pieChart>':
    (chart.type==='line'?'<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>'+series.join('')+'<c:marker val="1"/>'+axes+'</c:lineChart>':
      '<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>'+series.join('')+'<c:gapWidth val="80"/>'+axes+'</c:barChart>')+
    (chart.type==='pie'?'':'<c:catAx><c:axId val="500"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:crossAx val="501"/></c:catAx>'+
    '<c:valAx><c:axId val="501"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines/><c:numFmt formatCode="General" sourceLinked="1"/><c:crossAx val="500"/></c:valAx>');
  const title=chart.title?'<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>'+xml(chart.title)+'</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/>':'<c:autoTitleDeleted val="1"/>';
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><c:chartSpace xmlns:c="'+NS.c+'" xmlns:a="'+NS.a+'" xmlns:r="'+NS.r+'"><c:chart>'+title+
    '<c:plotArea><c:layout/>'+plot+'</c:plotArea>'+(chart.type==='pie'||series.length>1?'<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>':'')+
    '<c:plotVisOnly val="1"/></c:chart></c:chartSpace>';
}
async function withCharts(blob,charts,names,values){
  const [{unzipAll},{zipSync},{chartPlan}]=await Promise.all([import('../unzip.js'),import('../vendor/fflate.js'),import('./library-chart.js')]);
  const files=await unzipAll(blob),text=path=>new TextDecoder().decode(files[path]),put=(path,value)=>{files[path]=new TextEncoder().encode(value);};
  const bySheet=new Map(),types=[];
  let n=0;
  for(const chart of charts){
    const sheetValues=values[chart.sheet];
    if(!sheetValues||!names[chart.sheet])continue;
    const cells=[];
    for(let r=chart.r1;r<=chart.r2;r++){const row=[];for(let c=chart.c1;c<=chart.c2;c++)row.push(sheetValues[r]?.[c]??'');cells.push(row);}
    const plan=chartPlan(cells);
    if(!plan)continue;
    n++;
    put('xl/charts/chart'+n+'.xml',chartXml(chart,names[chart.sheet],cells,plan));
    types.push('<Override PartName="/xl/charts/chart'+n+'.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>');
    if(!bySheet.has(chart.sheet))bySheet.set(chart.sheet,[]);
    bySheet.get(chart.sheet).push({n,chart});
  }
  let d=0;
  for(const [sheet,list] of bySheet){
    d++;
    // Charts sit to the right of their data, one under another.
    const anchors=list.map(({n,chart},k)=>{
      const col=chart.c2+2,row=chart.r1+k*20;
      return '<xdr:twoCellAnchor><xdr:from><xdr:col>'+col+'</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>'+row+'</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>'+
        '<xdr:to><xdr:col>'+(col+8)+'</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>'+(row+18)+'</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>'+
        '<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="'+(k+2)+'" name="Chart '+(k+1)+'"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>'+
        '<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="'+NS.c+'"><c:chart xmlns:c="'+NS.c+'" r:id="rIdChart'+n+'"/></a:graphicData></a:graphic>'+
        '</xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>';
    }).join('');
    put('xl/drawings/drawing'+d+'.xml','<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="'+NS.xdr+'" xmlns:a="'+NS.a+'" xmlns:r="'+NS.r+'">'+anchors+'</xdr:wsDr>');
    put('xl/drawings/_rels/drawing'+d+'.xml.rels','<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+
      list.map(({n})=>'<Relationship Id="rIdChart'+n+'" Type="'+REL+'chart" Target="../charts/chart'+n+'.xml"/>').join('')+'</Relationships>');
    types.push('<Override PartName="/xl/drawings/drawing'+d+'.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>');
    const sheetPath='xl/worksheets/sheet'+(sheet+1)+'.xml',relsPath='xl/worksheets/_rels/sheet'+(sheet+1)+'.xml.rels';
    let body=text(sheetPath);
    // <drawing> goes before the parts the schema lists after it.
    const after=body.search(/<(legacyDrawing|legacyDrawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b/);
    const at=after>=0?after:body.lastIndexOf('</worksheet>');
    put(sheetPath,body.slice(0,at)+'<drawing r:id="rIdDrawing1"/>'+body.slice(at));
    const rels=files[relsPath]?text(relsPath):'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
    put(relsPath,rels.replace('</Relationships>','<Relationship Id="rIdDrawing1" Type="'+REL+'drawing" Target="../drawings/drawing'+d+'.xml"/></Relationships>'));
  }
  if(!n)return blob;
  put('[Content_Types].xml',text('[Content_Types].xml').replace('</Types>',types.join('')+'</Types>'));
  return new Blob([zipSync(files)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
}

// A Library file on its own in a clean tab. Browsers print an open editor window unreliably,
// and Home Screen apps ignore print, so the tab also has its own Print button.
async function printTab(tab,name,inner,{landscape=false}={}){
  if(tab.closed)return;
  const sheets=[...document.querySelectorAll('link[rel=stylesheet]')].map(link=>'<link rel="stylesheet" href="'+esc(link.href)+'">').join('');
  const doc=tab.document;
  doc.open();
  doc.write('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+esc(name)+'</title>'+sheets+
    '<style>:root:root{color-scheme:light;--ink:#111;--panel:#fff;--bg:#fff;--line:#ddd;--muted:#555;background:#fff}'+
    'body{margin:0;min-height:100vh;background:#ececea;color:#111}@page{size:letter'+(landscape?' landscape;margin:.4in':';margin:1in')+'}'+
    '.library-print-bar{position:sticky;top:0;z-index:2;display:flex;flex-wrap:wrap;gap:.6rem;align-items:center;padding:.6rem 1rem;background:#fff;border-bottom:1px solid #ddd;font:15px system-ui,sans-serif}'+
    '.library-print-bar button{font:inherit;font-weight:600;padding:.45rem .9rem;border-radius:.5rem;border:1px solid #bbb;background:#fff;color:#111;cursor:pointer}'+
    '.library-print-bar button:first-of-type{background:#2563bb;border-color:#2563bb;color:#fff}.library-print-bar span{color:#555;font-size:13px}'+
    '.native-editor.library-print .rich-page.paged{margin:1.5rem auto;background:#fff;box-shadow:0 1px 6px #0002;width:min(816px,100%)}.library-print .paper{width:auto!important}'+
    '.library-print .paged .tiptap{min-height:0}@media(max-width:700px){.library-print .paged .tiptap{padding:24px}}'+
    '.library-print .schedule-print{display:block;box-sizing:border-box;margin:1.5rem auto;padding:'+(landscape?'.4in':'1in')+';width:min('+(landscape?'11in':'8.5in')+',100%);background:#fff;box-shadow:0 1px 6px #0002;color:#111;font-size:11pt}'+
    '@media print{body{background:#fff}.library-print-bar{display:none}.native-editor.library-print .rich-page.paged,.library-print .schedule-print{margin:0;padding:0;box-shadow:none;width:auto}}</style></head>'+
    '<body><div class="library-print-bar"><button type="button" data-print>Print or save PDF</button><button type="button" data-close>Close</button>'+
    '<span>To save a PDF, choose Save as PDF as the printer. On iPhone or iPad, use Share, then Print.</span></div>'+
    '<div class="native-editor library-print">'+inner+'</div></body></html>');
  doc.close();
  await new Promise(resolve=>{
    if(doc.readyState==='complete')resolve();else tab.addEventListener('load',resolve,{once:true});
    setTimeout(resolve,5000);
  });
  await Promise.race([doc.fonts?.ready,new Promise(resolve=>setTimeout(resolve,3000))]);
  if(tab.closed)return;
  doc.querySelector('[data-print]').addEventListener('click',()=>tab.print());
  doc.querySelector('[data-close]').addEventListener('click',()=>tab.close());
  tab.focus();
  tab.print();
}
// Library files are served as downloads, so the picture type comes from its first bytes.
async function pictureBlob(blob){
  if(/^image\//.test(blob.type))return blob;
  const b=new Uint8Array(await blob.slice(0,12).arrayBuffer()),text=String.fromCharCode(...b);
  const type=b[0]===0xff&&b[1]===0xd8?'image/jpeg':text.startsWith('\x89PNG')?'image/png':text.startsWith('GIF8')?'image/gif':
    text.startsWith('RIFF')&&text.slice(8)==='WEBP'?'image/webp':/<svg|<\?xml/.test(text)?'image/svg+xml':blob.type;
  return new Blob([blob],{type});
}
const inline=blob=>new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(blob);});
// Pictures are copied in, so the printed page needs no sign-in.
export async function printDocument(tab,name,page){
  const text=page?.querySelector('.tiptap');
  if(!text)throw new Error('Open the document before printing.');
  const copy=text.cloneNode(true);
  for(const node of copy.querySelectorAll('.page-gap,.picture-handle,.library-picture-note'))node.remove();
  for(const node of [copy,...copy.querySelectorAll('[contenteditable],[draggable]')]){node.removeAttribute('contenteditable');node.removeAttribute('draggable');}
  for(const node of copy.querySelectorAll('.ProseMirror-selectednode'))node.classList.remove('ProseMirror-selectednode');
  for(const name of ['role','aria-label','aria-multiline','tabindex','translate'])copy.removeAttribute(name);
  await Promise.all([...copy.querySelectorAll('img')].map(async img=>{
    try{
      const response=await fetch(img.src,{credentials:'same-origin'});
      if(response.ok)img.src=await inline(await pictureBlob(await response.blob()));
    }catch{/* Prints with the original address. */}
  }));
  await printTab(tab,name,'<div class="rich-page paged"><div class="paper"><div class="'+esc(copy.className)+'">'+copy.innerHTML+'</div></div></div>');
}
export async function printSchedule(tab,name,section){
  const calendar=section.dataset.print==='calendar';
  await printTab(tab,name,'<section class="schedule-print" data-print="'+(calendar?'calendar':'list')+'">'+section.innerHTML+'</section>',{landscape:calendar});
}
