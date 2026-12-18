"""Staff import Word, Excel, PowerPoint and a Drive-style ZIP, upload a folder, preview an Office upload and convert it.
Optional arguments: an engine and a screenshot folder."""
import io,sqlite3,sys,tempfile,time,zipfile
from pathlib import Path
engines=sys.argv[1:2] or ['chromium','webkit'];OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
src=(Path(__file__).parent/'browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect\ndef f(')[0]
argv,sys.argv=sys.argv,sys.argv[:1];exec(src);sys.argv=argv
from playwright.sync_api import expect
OUT=Path(argv[2]) if len(argv)>2 else OUT
W='xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
REL='<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">%s</Relationships>'
PNG=bytes.fromhex('89504e470d0a1a0a0000000d4948445200000001000000010806000000'+'1f15c4890000000d49444154789c6360f8cfc0f01f0005ff02fe a3f5d3c90000000049454e44ae426082'.replace(' ',''))
def pack(files):
    data=io.BytesIO()
    with zipfile.ZipFile(data,'w',zipfile.ZIP_DEFLATED) as z:
        for name,body in files.items():z.writestr(name,body)
    return data.getvalue()
def word(title):
    return pack({'word/document.xml':f'<w:document {W}><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>{title}</w:t></w:r></w:p>'
        '<w:p><w:r><w:t xml:space="preserve">Bring a </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>sleeping bag</w:t></w:r></w:p>'
        '<w:p><w:r><w:drawing><a:blip xmlns:a="a" r:embed="p"/></w:drawing></w:r></w:p></w:body></w:document>',
      'word/_rels/document.xml.rels':REL%'<Relationship Id="p" Target="media/image1.png"/>','word/media/image1.png':PNG,
      'word/styles.xml':f'<w:styles {W}><w:style w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>'})
BOOK=pack({'xl/workbook.xml':'<workbook xmlns:r="r"><sheets><sheet name="Costs" r:id="a"/><sheet name="Notes" r:id="b"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels':REL%'<Relationship Id="a" Target="worksheets/sheet1.xml"/><Relationship Id="b" Target="worksheets/sheet2.xml"/>',
  'xl/worksheets/sheet1.xml':'<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Vans</t></is></c><c r="B1"><v>120</v></c></row><row r="2"><c r="B2"><f>B1*2</f><v>240</v></c></row></sheetData></worksheet>',
  'xl/worksheets/sheet2.xml':'<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Book early</t></is></c></row></sheetData></worksheet>'})
P='xmlns:p="p" xmlns:a="a" xmlns:r="r"'
DECK=pack({'ppt/presentation.xml':f'<p:presentation {P}><p:sldIdLst><p:sldId r:id="s"/></p:sldIdLst></p:presentation>',
  'ppt/_rels/presentation.xml.rels':REL%'<Relationship Id="s" Target="slides/slide1.xml"/>',
  'ppt/slides/slide1.xml':f'<p:sld {P}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Welcome to the retreat</a:t></a:r></a:p></p:txBody></p:sp>'
    '<p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Friday 6 PM</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'})
DRIVE=pack({'Takeout/Drive/Retreat 2027/Packing list.docx':word('Packing list'),'Takeout/Drive/Retreat 2027/Rides/Drivers.csv':'Driver,Seats\nGrace,4\n',
  'Takeout/Drive/Retreat 2027/map.png':PNG,'Takeout/Drive/__MACOSX/._map.png':'x'})

def run(engine):
  with tempfile.TemporaryDirectory() as s:
    import os,socket,subprocess
    from urllib.request import urlopen
    k=socket.socket();k.bind(('127.0.0.1',0));port=str(k.getsockname()[1]);k.close()
    base='http://127.0.0.1:'+port;dbp=Path(s,'hub.sqlite');log=open(Path(s,'l'),'w+')
    files=Path(s,'files');files.mkdir()
    (files/'Plan.docx').write_bytes(word('Retreat plan'));(files/'Budget.xlsx').write_bytes(BOOK);(files/'Welcome.pptx').write_bytes(DECK);(files/'Drive export.zip').write_bytes(DRIVE)
    (files/'Upload.docx').write_bytes(word('Uploaded agenda'))
    folder=Path(s,'Photos');(folder/'Day 1').mkdir(parents=True);(folder/'Day 1'/'arrival.png').write_bytes(PNG);(folder/'cover.png').write_bytes(PNG)
    p=subprocess.Popen(['node','scripts/preview.mjs'],cwd=ROOT,env={**os.environ,'ATLCS_PREVIEW_DB':str(dbp),'ATLCS_PORT':port},stdout=log,stderr=log)
    try:
      for _ in range(150):
        try: urlopen(base+'/version.json',timeout=1);break
        except OSError: time.sleep(.1)
      grace=member(dbp,'Grace Kim')
      from playwright.sync_api import sync_playwright
      with sync_playwright() as pw:
        b=pw.__getattribute__(engine).launch()
        c=b.new_context(viewport={'width':1200,'height':850},service_workers='block')
        c.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
        c.add_cookies([{'name':'acs_account','value':grace,'url':base}])
        g=c.new_page();g.on('pageerror',lambda e:errors.append(str(e)))
        row=lambda t:g.locator('.library-item').filter(has_text=t)
        g.goto(base+'/#team/coord/library');expect(g.locator('[data-create]')).to_be_enabled(timeout=20000)
        expect(g.locator('[data-storage]')).not_to_contain_text('Checking',timeout=20000)
        g.locator('[data-create]').click();expect(g.get_by_role('menuitem',name='Import and convert')).to_be_visible();g.keyboard.press('Escape')
        g.locator('[data-import]').set_input_files([str(files/n) for n in ('Plan.docx','Budget.xlsx','Welcome.pptx','Drive export.zip')])
        status=g.locator('.library [role=status]').first
        expect(status).to_contain_text('Imported',timeout=30000)
        text=status.inner_text();assert 'Not imported' not in text,text
        for name in ('Plan','Budget','Welcome','Retreat 2027','Plan picture 1.png'):expect(row(name).first).to_be_visible()
        expect(row('Takeout')).to_have_count(0)
        g.screenshot(path=OUT/'imported.png')
        # Words inside imported files are found by searching, with the text around them.
        g.get_by_label('Search all files and folders').fill('sleeping bag')
        hit=row('Plan').filter(has=g.locator('.library-snippet')).first;expect(hit).to_be_visible(timeout=10000)
        expect(hit.locator('.library-snippet mark').first).to_have_text('sleeping')
        expect(row('Packing list').filter(has=g.locator('.library-snippet'))).to_have_count(1)
        g.screenshot(path=OUT/'content-search.png');g.get_by_label('Search all files and folders').fill('')
        # The Drive folders arrive below Takeout/Drive, with Office and CSV files converted.
        row('Retreat 2027').get_by_role('link').click();expect(row('Packing list').first).to_be_visible();expect(row('Packing list picture 1.png')).to_be_visible();expect(row('Rides')).to_be_visible()
        expect(row('map.png')).to_be_visible();expect(row('._map')).to_have_count(0)
        row('Rides').get_by_role('link').click();expect(row('Drivers')).to_be_visible()
        g.goto(base+'/#team/coord/library');row('Plan').first.wait_for()
        row('Plan').first.get_by_role('link').click()
        ed=g.locator('dialog.native-editor[open]');expect(ed.locator('[data-rich] h1')).to_have_text('Retreat plan',timeout=20000)
        expect(ed.locator('[data-rich] strong')).to_have_text('sleeping bag');expect(ed.locator('[data-rich] img')).to_have_count(1)
        g.screenshot(path=OUT/'imported-doc.png');ed.locator('[data-close]').click();expect(ed).to_have_count(0)
        # A workbook imports as one spreadsheet that keeps each sheet.
        row('Budget').first.get_by_role('link').click()
        sheet=g.locator('dialog.native-editor[open]');expect(sheet.get_by_role('status').first).to_contain_text('Saved',timeout=20000)
        book=g.evaluate('id=>fetch("/api/staff/library/"+id+"?edit=1").then(r=>r.json()).then(r=>r.content)',row('Budget').first.get_attribute('data-row'))
        content=book['rows']
        assert content[0][:2]==['Vans','120'] and content[1][1]=='=B1*2',content
        assert book.get('sheet')=='Costs' and [tab['name'] for tab in book.get('sheets',[])]==['Notes'],book
        sheet.locator('[data-close]').click()
        # A plain upload previews in place and converts on request.
        g.locator('.library input[type=file]:not([data-import]):not([data-folder-pick])').set_input_files(str(files/'Upload.docx'))
        expect(status).to_contain_text('Upload complete',timeout=20000)
        row('Upload.docx').get_by_role('link').click()
        expect(g.locator('.office-preview h1')).to_have_text('Uploaded agenda',timeout=20000);g.screenshot(path=OUT/'preview.png');g.keyboard.press('Escape')
        row('Upload.docx').get_by_role('button',name='Actions').click();g.get_by_role('menuitem',name='Convert to Library file').click()
        expect(status).to_contain_text('The original stays as it was',timeout=20000);assert g.evaluate('()=>fetch("/api/staff/library?items=1").then(r=>r.json()).then(d=>d.items.filter(i=>i.name==="Upload"&&i.kind==="document").length)')==1
        # A whole folder keeps its folders.
        g.locator('[data-folder-pick]').set_input_files(str(folder))
        expect(status).to_contain_text('Uploaded 2 files and 2 folders',timeout=20000)
        row('Photos').get_by_role('link').click();expect(row('Day 1')).to_be_visible();expect(row('cover.png')).to_be_visible()
        assert g.evaluate('document.documentElement.scrollWidth<=innerWidth')
        c.close()
    finally: p.terminate();p.wait(5)
for engine in engines:
    run(engine);assert not errors,errors;print(engine,'Library import passed',flush=True)
