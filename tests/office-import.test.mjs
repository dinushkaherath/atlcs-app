import assert from 'node:assert/strict';
import test from 'node:test';
import {zipSync} from '../public/vendor/fflate.js';
import {openZip} from '../public/unzip.js';
const strToU8=text=>new TextEncoder().encode(text);
import {readWord,readWorkbook,readPresentation,readCsv,blocksToMarkdown,blocksToHtml,fitRows,fitSlides,fitWorkbook,shiftFormula,officeKind,baseName} from '../public/office-import.js';

const zip=(files,level)=>zipSync(Object.fromEntries(Object.entries(files).map(([path,text])=>[path,typeof text==='string'?strToU8(text):text])),{level:level??6});
const w='xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const rels=items=>`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items}</Relationships>`;

test('Word paragraphs, headings, formatting, links, lists, tables and pictures', async()=>{
  const docx=zip({
    'word/document.xml':`<?xml version="1.0" encoding="UTF-8"?><w:document ${w}><w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Retreat &amp; plans</w:t></w:r></w:p>
      <w:p><w:r><w:t xml:space="preserve">Plain </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r><w:r><w:rPr><w:b w:val="0"/><w:i/></w:rPr><w:t xml:space="preserve"> italic </w:t></w:r>
        <w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>2</w:t></w:r><w:hyperlink r:id="rLink"><w:r><w:t>site</w:t></w:r></w:hyperlink><w:r><w:t>*not bold*</w:t></w:r></w:p>
      <w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>Centered</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Vans</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Two drivers</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>First step</w:t></w:r></w:p>
      <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Day</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Meal|time</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:p><w:r><w:t>Fri</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>6 PM</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
      <w:p><w:r><w:drawing><wp:docPr xmlns:wp="x" descr="Group photo"/><a:blip xmlns:a="y" r:embed="rPic"/></w:drawing></w:r></w:p>
      <w:p><w:r><w:t># not a heading</w:t></w:r></w:p>
    </w:body></w:document>`,
    'word/_rels/document.xml.rels':rels('<Relationship Id="rLink" TargetMode="External" Target="https://example.org/a b"/><Relationship Id="rPic" Target="media/image1.png"/>'),
    'word/styles.xml':`<w:styles ${w}><w:style w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>`,
    'word/numbering.xml':`<w:numbering ${w}><w:abstractNum w:abstractNumId="7"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
      <w:abstractNum w:abstractNumId="8"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="7"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="8"/></w:num></w:numbering>`,
    'word/media/image1.png':new Uint8Array([137,80,78,71])
  });
  const {blocks,pictures}=await readWord(docx);
  assert.equal(pictures.get('word/media/image1.png').type,'image/png');
  const markdown=blocksToMarkdown(blocks,new Map([['word/media/image1.png','11111111-1111-1111-1111-111111111111']]));
  assert.equal(markdown,`# Retreat & plans

Plain <strong>bold</strong> <em>italic</em> <sup>2</sup>[site](https://example.org/a%20b)\\*not bold\\*

<p style="text-align: center">Centered</p>

- Vans
  - Two drivers
1. First step

| Day | Meal\\|time |
| --- | --- |
| Fri | 6 PM |

![Group photo](acs:11111111-1111-1111-1111-111111111111)

\\# not a heading
`);
  const html=blocksToHtml(blocks,new Map([['word/media/image1.png','blob:x']]));
  assert.match(html,/<h1>Retreat &amp; plans<\/h1>/);
  assert.match(html,/<a href="https:\/\/example.org\/a b" target="_blank" rel="noopener noreferrer">site<\/a>/);
  assert.match(html,/<img alt="Group photo" src="blob:x">/);
  await assert.rejects(readWord(zip({'x.xml':'<a/>'})),/not a Word document/);
});

test('Excel shared strings, numbers, dates, booleans and formulas', async()=>{
  const xlsx=zip({
    'xl/workbook.xml':'<workbook xmlns:r="r"><sheets><sheet name="Budget" r:id="r1"/><sheet name="Notes" r:id="r2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':rels('<Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="/xl/worksheets/sheet2.xml"/>'),
    'xl/sharedStrings.xml':'<sst><si><t>Item</t></si><si><r><t>Co</t></r><r><t>st</t></r></si><si><t>Vans</t></si></sst>',
    'xl/styles.xml':'<styleSheet><numFmts><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="14"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml':`<worksheet><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="inlineStr"><is><t>Paid?</t></is></c></row>
      <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>120.5</v></c><c r="C2" s="1"><v>46023</v></c><c r="D2" t="b"><v>1</v></c></row>
      <row r="4"><c r="B4"><f>SUM(B2:B3)</f><v>120.5</v></c><c r="C4" s="2"><v>45658</v></c></row></sheetData></worksheet>`,
    'xl/worksheets/sheet2.xml':'<worksheet><sheetData><row r="1"><c r="A1" t="str"><v>hi</v></c></row></sheetData></worksheet>'
  });
  const {sheets}=await readWorkbook(xlsx);
  assert.deepEqual(sheets.map(s=>s.name),['Budget','Notes']);
  assert.deepEqual(sheets[0].rows,[
    ['Item','Cost','','Paid?'],
    ['Vans','120.5','2026-01-01','TRUE'],
    ['','','',''],
    ['','=SUM(B2:B3)','2025-01-01','']]);
  assert.deepEqual(sheets[1].rows,[['hi']]);
  const notes=[];
  const big=fitRows(Array.from({length:1200},()=>Array(60).fill('x'.repeat(5000))),notes);
  assert.equal(big.length,1000);assert.equal(big[0].length,52);assert.equal(big[0][0].length,4000);
  assert.equal(notes.length,3);
});

test('PowerPoint titles, bullets, pictures and speaker notes', async()=>{
  const p='xmlns:p="p" xmlns:a="a" xmlns:r="r"';
  const pptx=zip({
    'ppt/presentation.xml':`<p:presentation ${p}><p:sldIdLst><p:sldId r:id="s1"/><p:sldId r:id="s2"/></p:sldIdLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels':rels('<Relationship Id="s1" Target="slides/slide1.xml"/><Relationship Id="s2" Target="slides/slide2.xml"/>'),
    'ppt/slides/slide1.xml':`<p:sld ${p}><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Welcome</a:t></a:r></a:p></p:txBody></p:sp>
      <p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Arrive Friday</a:t></a:r></a:p><a:p><a:pPr lvl="1"/><a:r><a:t>By 6 PM</a:t></a:r></a:p></p:txBody></p:sp>
      <p:pic><p:blipFill><a:blip r:embed="img"/></p:blipFill></p:pic></p:spTree></p:cSld></p:sld>`,
    'ppt/slides/_rels/slide1.xml.rels':rels('<Relationship Id="img" Target="../media/image1.jpeg"/><Relationship Id="n" Type="http://x/notesSlide" Target="../notesSlides/notesSlide1.xml"/>'),
    'ppt/media/image1.jpeg':new Uint8Array([255,216]),
    'ppt/notesSlides/notesSlide1.xml':`<p:notes ${p}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Thank the hosts</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
    'ppt/slides/slide2.xml':`<p:sld ${p}><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Just text</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`
  });
  const {slides,pictures}=await readPresentation(pptx);
  assert.deepEqual(slides.map(s=>s.title),['Welcome','']);
  assert.equal(slides[0].body,'- Arrive Friday\n  - By 6 PM');
  assert.equal(slides[0].notes,'Thank the hosts');
  assert.equal(slides[1].body,'Just text');
  const ids=new Map([['ppt/media/image1.jpeg','22222222-2222-2222-2222-222222222222']]);
  assert.ok(pictures.has('ppt/media/image1.jpeg'));
  const fitted=fitSlides(slides,ids,[]);
  assert.equal(fitted[0].body,'- Arrive Friday\n  - By 6 PM\n\n![](acs:22222222-2222-2222-2222-222222222222)');
  assert.equal(fitted[0].theme,'paper');assert.equal(fitted[0].notes,'Thank the hosts');
});

test('CSV quoting, delimiters and names', ()=>{
  assert.deepEqual(readCsv('\ufeffName,Note\n"Kim, Grace","said ""hi""\nthen left"\r\nDan,\n'),[['Name','Note'],['Kim, Grace','said "hi"\nthen left'],['Dan','']]);
  assert.deepEqual(readCsv('a;b;c\n1;2;3'),[['a','b','c'],['1','2','3']]);
  assert.deepEqual(readCsv('a\tb\n1\t2','\t'),[['a','b'],['1','2']]);
  assert.equal(officeKind('Budget.XLSX'),'spreadsheet');
  assert.equal(officeKind('notes.pdf'),null);
  assert.equal(baseName('Plan.docx'),'Plan');
});

test('ZIP archives are read entry by entry, stored or compressed', async()=>{
  for(const level of [0,9]){
    const {entries,read}=await openZip(new Blob([zip({'Drive/Plans/Budget.csv':'a,b\n1,2','Drive/Readme.txt':'x'.repeat(5000)},level)]));
    assert.deepEqual(entries.map(e=>e.name).sort(),['Drive/Plans/Budget.csv','Drive/Readme.txt']);
    const csv=entries.find(e=>e.name.endsWith('.csv'));
    assert.equal(new TextDecoder().decode(await read(csv)),'a,b\n1,2');
    assert.equal((await read(entries.find(e=>e.name.endsWith('.txt')))).length,5000);
  }
  await assert.rejects(openZip(new Blob(['not a zip'])),/not a ZIP archive/);
});

test('Word footnotes, headers and footers come across', async()=>{
  const docx=zip({
    'word/document.xml':`<w:document ${w}><w:body>
      <w:p><w:r><w:t>Budget approved</w:t></w:r><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="1"/></w:r></w:p>
      <w:sectPr><w:headerReference w:type="default" r:id="rH"/><w:footerReference w:type="default" r:id="rF"/></w:sectPr></w:body></w:document>`,
    'word/_rels/document.xml.rels':rels('<Relationship Id="rH" Target="header1.xml"/><Relationship Id="rF" Target="footer1.xml"/>'),
    'word/footnotes.xml':`<w:footnotes ${w}><w:footnote w:id="0"><w:p><w:r><w:t>sep</w:t></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p><w:r><w:t>Voted in May.</w:t></w:r></w:p></w:footnote></w:footnotes>`,
    'word/header1.xml':`<w:hdr ${w}><w:p><w:r><w:t>ACS Handbook</w:t></w:r></w:p></w:hdr>`,
    'word/footer1.xml':`<w:ftr ${w}><w:p><w:r><w:t xml:space="preserve">Draft </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>3</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`
  });
  const {blocks,page}=await readWord(docx);
  assert.equal(blocksToMarkdown(blocks),'Budget approved<sup>1</sup>\n\n## Notes\n\n1. Voted in May.\n');
  assert.deepEqual(page,{header:'ACS Handbook',footer:'Draft'});
  const plain=await readWord(zip({'word/document.xml':`<w:document ${w}><w:body><w:p><w:r><w:t>Hi</w:t></w:r></w:p></w:body></w:document>`}));
  assert.equal(plain.page,null);
});

test('slides keep up to eight pictures', ()=>{
  const pictures=new Map(Array.from({length:10},(_,i)=>['p'+i,String(i).repeat(8)+'-1111-1111-1111-111111111111']));
  const notes=[];
  const [slide]=fitSlides([{title:'T',body:'Hi',images:[...pictures.keys()]}],pictures,notes);
  assert.equal(slide.body.match(/!\[\]\(acs:/g).length,8);
  assert.deepEqual(notes,['slides keep up to eight pictures each']);
});

test('PowerPoint text boxes and shapes become slide boxes, and Library copies keep their title and text', async()=>{
  const p='xmlns:p="p" xmlns:a="a" xmlns:r="r"';
  const xfrm=(x,y,w,h)=>`<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>`;
  const pptx=zip({
    'ppt/presentation.xml':`<p:presentation ${p}><p:sldIdLst><p:sldId r:id="s1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
    'ppt/_rels/presentation.xml.rels':rels('<Relationship Id="s1" Target="slides/slide1.xml"/>'),
    'ppt/slides/slide1.xml':`<p:sld ${p}><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:cNvPr id="2" name="ACS title"/></p:nvSpPr>${xfrm(0,0,12192000,1000000)}</p:spPr><p:txBody><a:p><a:r><a:t>Welcome</a:t></a:r></a:p></p:txBody></p:sp>
      <p:sp><p:nvSpPr><p:cNvPr id="3" name="TextBox 2"/></p:nvSpPr>${xfrm(1270000,3429000,6096000,1143000)}</p:spPr>
        <p:txBody><a:p><a:r><a:rPr sz="2800"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:rPr><a:t>Dinner after</a:t></a:r></a:p></p:txBody></p:sp>
      <p:sp><p:nvSpPr><p:cNvPr id="4" name="Oval 3"/></p:nvSpPr>${xfrm(6096000,0,2540000,2540000)}<a:prstGeom prst="ellipse"/><a:solidFill><a:srgbClr val="4F8BCA"/></a:solidFill></p:spPr></p:sp>
      <p:sp><p:nvSpPr><p:cNvPr id="5" name="Arrow"/></p:nvSpPr>${xfrm(0,0,100000,100000)}<a:prstGeom prst="rightArrow"/></p:spPr></p:sp>
    </p:spTree></p:cSld></p:sld>`
  });
  const {slides}=await readPresentation(pptx);
  assert.equal(slides[0].title,'Welcome');
  const [slide]=fitSlides(slides,new Map(),[]);
  assert.deepEqual(slide.boxes,[
    {id:'b1',type:'text',x:100,y:270,w:480,h:90,color:'#ff0000',text:'Dinner after',size:28},
    {id:'b2',type:'shape',x:480,y:0,w:200,h:200,color:'#4f8bca',shape:'ellipse'}]);
});

test('a Library PowerPoint copy reads back with its title, text, boxes and notes', async()=>{
  const {deckFile}=await import('../public/features/library-export.js');
  const original={title:'Welcome',body:'Atlanta Christian Students',theme:'blue',notes:'Greet everyone',
    boxes:[{id:'t1',type:'text',x:72,y:360,w:432,h:72,text:'Dinner after',size:28,color:'#ffffff'},{id:'s1',type:'shape',shape:'ellipse',x:648,y:72,w:144,h:144,color:'#4f8bca'}]};
  const blob=await deckFile({slides:[original]},'Welcome');
  const {slides}=await readPresentation(new Uint8Array(await blob.arrayBuffer()));
  const [slide]=fitSlides(slides,new Map(),[]);
  assert.equal(slide.title,'Welcome');assert.equal(slide.body,'Atlanta Christian Students');assert.equal(slide.notes,'Greet everyone');
  assert.deepEqual(slide.boxes.map(({id,...box})=>box),original.boxes.map(({id,...box})=>box));
});

test('Excel and Google Sheets formatting, merges, sizes, frozen rows and formulas are kept', async()=>{
  const theme=`<a:theme xmlns:a="a"><a:themeElements><a:clrScheme name="x"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
    <a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2><a:accent1><a:srgbClr val="4472C4"/></a:accent1></a:clrScheme></a:themeElements></a:theme>`;
  const xlsx=zip({
    'xl/workbook.xml':'<workbook xmlns:r="r"><sheets><sheet name="Roster" r:id="r1"/><sheet name="Totals" r:id="r2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':rels('<Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="worksheets/sheet2.xml"/><Relationship Id="r3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>'),
    'xl/theme/theme1.xml':theme,
    'xl/sharedStrings.xml':'<sst><si><t>Retreat roster</t></si><si><t>Name</t></si><si><t>Fee</t></si><si><t>Grace</t></si></sst>',
    'xl/styles.xml':`<styleSheet><numFmts><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00"/></numFmts>
      <fonts><font><sz val="10.0"/><color rgb="FF000000"/><name val="Arial"/></font><font><b/><sz val="14.0"/><color rgb="FFFFFFFF"/><name val="Arial"/></font><font><i/><u/><color theme="4" tint="-0.25"/><name val="Georgia"/></font></fonts>
      <fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="lightGray"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1F4E79"/><bgColor rgb="FF1F4E79"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor indexed="43"/></patternFill></fill></fills>
      <borders><border/><border><left style="thin"><color rgb="FF999999"/></left><right style="thin"><color rgb="FF999999"/></right><top style="medium"/><bottom style="double"><color theme="4"/></bottom></border></borders>
      <cellXfs><xf numFmtId="0" fontId="0" fillId="0" borderId="0"><alignment vertical="bottom" wrapText="0"/></xf>
        <xf numFmtId="0" fontId="1" fillId="2" borderId="0"><alignment horizontal="center" vertical="center"/></xf>
        <xf numFmtId="164" fontId="0" fillId="0" borderId="1"/>
        <xf numFmtId="0" fontId="2" fillId="3" borderId="0"><alignment wrapText="1"/></xf>
        <xf numFmtId="10" fontId="0" fillId="0" borderId="0"/></cellXfs></styleSheet>`,
    'xl/worksheets/sheet1.xml':`<worksheet><sheetViews><sheetView workbookViewId="0"><pane ySplit="2.0" topLeftCell="A3" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
      <sheetFormatPr customHeight="1" defaultColWidth="12.63" defaultRowHeight="15.75"/><cols><col customWidth="1" min="1" max="1" width="25.13"/><col min="4" max="4" width="5" hidden="1"/></cols>
      <sheetData><row r="1" ht="30.0" customHeight="1"><c r="A1" s="1" t="s"><v>0</v></c><c r="B1" s="1"/><c r="C1" s="1"/></row>
      <row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" t="s"><v>2</v></c><c r="C2"><v>0.5</v></c></row>
      <row r="3"><c r="A3" s="3" t="s"><v>3</v></c><c r="B3" s="2"><v>125.0</v></c><c r="C3" s="4"><f>B3/250</f><v>0.5</v></c></row>
      <row r="4" hidden="1"><c r="B4" s="2"><f>SUM(B3:B3)</f><v>125.0</v></c><c r="C4"><f>IFERROR(__xludf.DUMMYFUNCTION("QUERY(A:B,""select A"")"),"Grace")</f><v>Grace</v></c><c r="D4"><f>_xlfn.XLOOKUP("Grace",A3:A3,B3:B3)</f><v>125</v></c></row>
      <row r="6"><c r="F6" s="2"/></row></sheetData>
      <mergeCells count="1"><mergeCell ref="A1:C1"/></mergeCells></worksheet>`,
    'xl/worksheets/sheet2.xml':`<worksheet><sheetData>
      <row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>2</v></c><c r="C1"><f t="shared" ref="C1:C3" si="0">A1+$B$1*B1</f><v>3</v></c></row>
      <row r="2"><c r="A2"><v>3</v></c><c r="B2"><v>4</v></c><c r="C2"><f t="shared" si="0"/><v>11</v></c></row>
      <row r="3"><c r="A3"><v>5</v></c><c r="B3"><v>6</v></c><c r="C3"><f t="shared" si="0"/><v>17</v></c></row></sheetData></worksheet>`
  });
  const {sheets,styles}=await readWorkbook(xlsx);
  const [roster,totals]=sheets;
  // Numbers lose Google's trailing .0; formulas stay formulas; Google-only functions keep their value; _xlfn. is dropped.
  assert.deepEqual(roster.rows.slice(0,4),[
    ['Retreat roster','','','','',''],['Name','Fee','0.5','','',''],['Grace','125','=B3/250','','',''],['','=SUM(B3:B3)','Grace','=XLOOKUP("Grace",A3:A3,B3:B3)','','']]);
  // The bordered empty cell at F6 is kept, so the sheet reaches it.
  assert.equal(roster.rows.length,6);assert.equal(roster.rows[0].length,6);
  assert.deepEqual(totals.rows.map(row=>row[2]),['=A1+$B$1*B1','=A2+$B$1*B2','=A3+$B$1*B3']);
  assert.deepEqual(roster.grid.merges,[{startRow:0,startColumn:0,endRow:0,endColumn:2}]);
  assert.deepEqual(roster.grid.freeze,{xSplit:0,ySplit:2,startRow:2,startColumn:-1});
  assert.deepEqual(roster.grid.heights,{0:{h:40},3:{hd:1}});
  // Google's widths: 12.63 (the default) is 100 pixels there.
  assert.deepEqual([roster.grid.columns[0],roster.grid.columns[1],roster.grid.columns[3]],[{w:199},{w:100},{w:40,hd:1}]);
  const at=(r,c)=>styles[roster.grid.format[r][c]];
  assert.deepEqual(at(0,0),{fs:14,bl:1,cl:{rgb:'#ffffff'},bg:{rgb:'#1f4e79'},ht:2,vt:2});
  assert.equal(roster.grid.format[0][1],roster.grid.format[0][0]);
  assert.deepEqual(at(2,1),{bd:{t:{s:8,cl:{rgb:'#000000'}},b:{s:7,cl:{rgb:'#4472c4'}},l:{s:1,cl:{rgb:'#999999'}},r:{s:1,cl:{rgb:'#999999'}}},n:{pattern:'"$"#,##0.00'}});
  // Theme accent 1 darkened by 25%, and legacy palette color 43.
  assert.deepEqual(at(2,0),{ff:'Georgia',it:1,ul:{s:1},cl:{rgb:'#2f5597'},bg:{rgb:'#ffff99'},tb:3});
  assert.deepEqual(at(2,2),{n:{pattern:'0.00%'}});
  assert.equal(roster.grid.format[1],undefined);
  const notes=[],content=fitWorkbook(sheets,notes,styles);
  assert.equal(content.sheet,'Roster');
  assert.deepEqual(content.grid.merges,roster.grid.merges);
  assert.deepEqual(Object.keys(content.grid.styles).sort(),[...new Set(Object.values(roster.grid.format).flatMap(Object.values))].sort());
  assert.deepEqual(content.grid.filters,[]);
  assert.deepEqual(content.sheets[0].grid.filters,[]);
  assert.deepEqual(notes,[]);
});

test('shared formulas move their relative references only', ()=>{
  assert.equal(shiftFormula('SUM(A1:B2)*$C$1+C$1+$D2',2,1),'SUM(B3:C4)*$C$1+D$1+$D4');
  assert.equal(shiftFormula('"A1"&A1&LOG10(A1)&\'Q1 sheet\'!A1',1,0),'"A1"&A2&LOG10(A2)&\'Q1 sheet\'!A2');
  assert.equal(shiftFormula('A1',-1,0),'#REF!');
});
