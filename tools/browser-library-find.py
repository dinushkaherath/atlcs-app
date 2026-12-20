"""Finding things in the Team Library: a document's own pictures are left out of the folder list but found by search,
Find and replace works inside documents and slides (spreadsheets use Univer's own Find), and an uploaded PDF's words are searchable.
Optional arguments: an engine and a screenshot folder."""
import json,sqlite3,sys,tempfile,time
from pathlib import Path
from uuid import uuid4
engines=sys.argv[1:2] or ['chromium','webkit'];OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
src=(Path(__file__).parent/'browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect\ndef f(')[0]
argv,sys.argv=sys.argv,sys.argv[:1];exec(src);sys.argv=argv
from playwright.sync_api import expect
OUT=Path(argv[2]) if len(argv)>2 else OUT
seeded=seed
def seed(db,users):
    ids=seeded(db,users);now=int(time.time()*1000)
    pic=str(uuid4());ids['picture']=pic
    db.execute('INSERT INTO staff_library(id,parent,name,bytes,creator,created_at,attached_to) VALUES(?,?,?,?,?,?,?)',(pic,None,'Weekly coordination agenda picture 1.png',4200,users[0],now,ids['Weekly coordination agenda']))
    return ids
def pdf(text):
    stream=('BT /F1 18 Tf 72 720 Td (%s) Tj ET'%text).encode()
    objs=[b'<</Type/Catalog/Pages 2 0 R>>',b'<</Type/Pages/Kids[3 0 R]/Count 1>>',
      b'<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 5 0 R>>>>/Contents 4 0 R>>',
      b'<</Length %d>>stream\n'%len(stream)+stream+b'\nendstream',b'<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>']
    out=b'%PDF-1.4\n';offsets=[]
    for i,o in enumerate(objs,1):offsets.append(len(out));out+=b'%d 0 obj\n'%i+o+b'\nendobj\n'
    x=len(out);out+=b'xref\n0 %d\n0000000000 65535 f \n'%(len(objs)+1)+b''.join(b'%010d 00000 n \n'%o for o in offsets)
    return out+b'trailer\n<</Size %d/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF\n'%(len(objs)+1,x)
def f(page,base,ids,out):
    for width in (1200,390):
        g=page(width);g.goto(base+'/#team/coord/library')
        row=lambda t:g.locator('.library-item').filter(has_text=t)
        ed=g.locator('dialog.native-editor[open]')
        row('Retreat budget').wait_for(timeout=20000)
        # The document's picture is not listed, but search finds it.
        expect(row('Weekly coordination agenda').first).to_be_visible()
        expect(row('agenda picture 1.png')).to_have_count(0)
        search=g.get_by_role('searchbox').first;search.fill('agenda picture')
        expect(row('agenda picture 1.png')).to_be_visible();search.fill('');expect(row('agenda picture 1.png')).to_have_count(0)
        # Find and replace in a document.
        g.get_by_role('link',name='Weekly coordination agenda',exact=True).click()
        doc=ed.locator('[contenteditable]').first;expect(doc).to_contain_text('budget',timeout=20000)
        ed.get_by_role('button',name='Find in file (⌘F)').click()
        query=ed.get_by_label('Find in this file');expect(query).to_be_focused()
        query.fill('BUDGET');expect(ed.locator('.studio-find-count')).to_have_text('1 of 1')
        expect(doc.locator('.find-current')).to_have_text('budget')
        g.screenshot(path=out/('find-document-%d.png'%width))
        if width==1200:
            query.fill('retreat');expect(ed.locator('.studio-find-count')).to_have_text('1 of 1')
            ed.get_by_label('Replace matches with').fill('camp');ed.get_by_role('button',name='Replace all').click()
            expect(ed.locator('.studio-find-count')).to_have_text('1 replaced');expect(doc).to_contain_text('camp budget')
            expect(ed.get_by_role('status').first).to_have_text('Saved',timeout=8000)
        query.press('Escape');expect(ed.locator('.studio-find')).to_be_hidden()
        expect(doc.locator('.find-match')).to_have_count(0)
        # Ctrl or Cmd+F opens it from the text too.
        doc.click();g.keyboard.press('ControlOrMeta+f');expect(query).to_be_focused();query.press('Escape')
        ed.get_by_role('button',name='Close editor').click();expect(ed).to_have_count(0)
        # Slides: matches across slides, with the slide named.
        g.get_by_role('link',name='New student welcome',exact=True).click()
        ed.get_by_role('button',name='Find in file (⌘F)').click()
        ed.get_by_label('Find in this file').fill('christian')
        expect(ed.locator('.studio-find-count')).to_have_text('1 of 1 · slide 1')
        g.screenshot(path=out/('find-slides-%d.png'%width))
        ed.get_by_role('button',name='Close editor').click();expect(ed).to_have_count(0)
        if width==1200:
            # Spreadsheets: matches across sheets, with the cell named; formulas are left alone.
            g.get_by_role('link',name='Retreat budget',exact=True).click()
            frame=g.frame_locator('dialog.native-editor[open] iframe[data-book]')
            frame.locator('canvas[data-u-comp=render-canvas]').first.wait_for(timeout=30000);g.wait_for_timeout(800)
            ed.get_by_role('button',name='Find in file (⌘F)').click()
            q=ed.get_by_label('Find in this file');q.fill('vans')
            expect(ed.locator('.studio-find-count')).to_have_text('1 of 1 · Sheet 1!A2')
            ed.get_by_label('Replace matches with').fill('Buses');ed.get_by_role('button',name='Replace all').click()
            expect(ed.locator('.studio-find-count')).to_have_text('1 replaced')
            q.fill('buses');expect(ed.locator('.studio-find-count')).to_have_text('1 of 1 · Sheet 1!A2')
            g.screenshot(path=out/'find-sheet.png')
            expect(ed.get_by_role('status').first).to_have_text('Saved',timeout=10000)
            g.keyboard.press('Escape');ed.get_by_role('button',name='Close editor').click()
            # An uploaded PDF's words are found by searching inside files.
            with g.expect_file_chooser() as fc:
                g.get_by_role('button',name='New',exact=True).click();g.get_by_role('menuitem',name='Upload files').click()
            fc.value.set_files([{'name':'Hike plan.pdf','mimeType':'application/pdf','buffer':pdf('Saturday hike at Stone Mountain')}])
            expect(row('Hike plan.pdf')).to_be_visible(timeout=20000)
            found=False
            for _ in range(30):
                r=g.evaluate("fetch('/api/staff/library?q=stone+mountain').then(r=>r.json())")
                if any(m['id'] for m in r.get('matches',[])):found=True;break
                g.wait_for_timeout(500)
            assert found,'PDF words were not indexed'
            search.fill('stone mountain');expect(row('Hike plan.pdf')).to_be_visible(timeout=8000)
            g.screenshot(path=out/'find-pdf.png');search.fill('')
        assert g.evaluate('document.documentElement.scrollWidth<=innerWidth')
    assert not errors,errors
for engine in engines:
    main(f,engine);print(engine,'Library find passed',flush=True)
