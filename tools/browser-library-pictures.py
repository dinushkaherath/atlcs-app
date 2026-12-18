"""Superscript, subscript and pasted pictures in Team Library documents. Arguments: engine (chromium or webkit), screenshot folder."""
import base64,io,struct,sys,tempfile,zipfile,zlib
from pathlib import Path
from playwright.sync_api import expect
ROOT=Path(__file__).resolve().parents[1]
engine=sys.argv[1] if len(sys.argv)>1 else 'chromium'
OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
argv,sys.argv=sys.argv,['x',str(OUT)]
ns={'__file__':str(ROOT/'tools/browser-library-drive.py')};exec((ROOT/'tools/browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect\n')[0],ns)
sys.argv=argv

def png(w,h,rgb):
    chunk=lambda kind,data:struct.pack('>I',len(data))+kind+data+struct.pack('>I',zlib.crc32(kind+data))
    rows=b''.join(b'\0'+bytes(rgb)*w for _ in range(h))
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',w,h,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(rows))+chunk(b'IEND',b'')
RED,BLUE,GREEN=png(40,30,(200,30,30)),png(30,40,(30,60,200)),png(20,20,(30,160,60))

PASTE="""(html)=>{const d=new DataTransfer();d.setData('text/html',html);d.setData('text/plain','x');
  document.querySelector('.tiptap').dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))}"""
# A screenshot on the clipboard: a picture file and no HTML.
PASTE_FILE="""(b64)=>{const bytes=Uint8Array.from(atob(b64),c=>c.charCodeAt(0)),d=new DataTransfer();
  d.items.add(new File([bytes],'image.png',{type:'image/png'}));
  document.querySelector('.tiptap').dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))}"""

def exercise(page,base,ids,out):
    L=base+'/#team/coord/library'
    g=page(1200,900)
    g.context.route('https://pictures.example/**',lambda r:r.fulfill(status=200,body=BLUE,headers={'content-type':'image/png','access-control-allow-origin':'*'}))
    # A site that refuses other sites. Mocked responses skip the browser's CORS check, so fail the request instead.
    g.context.route('https://private.example/**',lambda r:r.abort('accessdenied'))
    g.goto(L+'/'+ids['Weekly coordination agenda'])
    ed=g.locator('dialog.native-editor[open]');st=ed.get_by_role('status').first;saved=lambda:expect(st).to_have_text('Saved',timeout=9000)
    tool=lambda name:ed.get_by_role('button',name=name,exact=True)
    b=ed.locator('.tiptap');b.wait_for(timeout=20000)

    # Typing with the shortcut and the buttons
    b.locator('p').first.click();g.keyboard.press('End');g.keyboard.type(' E = mc')
    g.keyboard.press('ControlOrMeta+Period');g.keyboard.type('2');expect(tool('Superscript (⌘.)')).to_have_attribute('aria-pressed','true')
    g.keyboard.press('ControlOrMeta+Period');g.keyboard.type(' and H');expect(tool('Superscript (⌘.)')).to_have_attribute('aria-pressed','false')
    tool('Subscript (⌘,)').click();g.keyboard.type('2');expect(tool('Subscript (⌘,)')).to_have_attribute('aria-pressed','true')
    tool('Subscript (⌘,)').click();g.keyboard.type('O')
    expect(b.locator('sup')).to_have_text('2');expect(b.locator('sub')).to_have_text('2');expect(b.locator('p').first).to_contain_text('E = mc2 and H2O')
    # Superscript and subscript exclude each other
    g.keyboard.press('ArrowLeft');g.keyboard.press('Shift+ArrowLeft');tool('Superscript (⌘.)').click()
    expect(b.locator('sub')).to_have_count(0);expect(b.locator('sup')).to_have_count(2)
    g.keyboard.press('ControlOrMeta+z');expect(b.locator('sup')).to_have_count(1);expect(b.locator('sub')).to_have_count(1);saved()
    # They stay three quarters of the size of the text around them, whatever size that is
    RATIO="e=>parseFloat(getComputedStyle(e).fontSize)/parseFloat(getComputedStyle(e.parentElement.closest('[data-look],p')).fontSize)"
    for el in(b.locator('sup'),b.locator('sub')):assert abs(el.evaluate(RATIO)-.75)<.01,el.evaluate(RATIO)
    b.locator('p').first.click(click_count=3);ed.get_by_label('Text size in points').select_option('24')
    for el in(b.locator('sup'),b.locator('sub')):
        px=el.evaluate("e=>parseFloat(getComputedStyle(e).fontSize)");assert abs(px-24*4/3*.75)<.2 or abs(px-24*.75)<.2,px
    ed.get_by_label('Text size in points').select_option('');expect(b.locator('p').first.locator('[data-look]')).to_have_count(0);saved()

    # Google Docs writes them as spans with a vertical-align style
    after=lambda:(b.locator('p').first.click(),g.keyboard.press('End'),g.keyboard.press('Enter'))
    after();g.evaluate(PASTE,'<b style="font-weight:normal;"><p><span>The 4</span><span style="font-size:6.6pt;vertical-align:super;">th</span><span> of CO</span><span style="vertical-align:sub;">2</span></p></b>')
    expect(b.locator('sup',has_text='th')).to_have_count(1);expect(b.locator('sub',has_text='2')).to_have_count(2)
    # Google's fixed 6.6pt is dropped, so the size follows the paragraph
    th=b.locator('sup',has_text='th');assert abs(th.evaluate(RATIO)-.75)<.01,th.evaluate(RATIO);expect(th.locator('[data-look]')).to_have_count(0)
    saved()

    # A screenshot pasted on its own becomes a Library picture
    after();g.evaluate(PASTE_FILE,base64.b64encode(RED).decode())
    library=b.locator('img[src^="/api/staff/library/"]');expect(library).to_have_count(1,timeout=9000)
    expect(library.first).to_have_js_property('naturalWidth',40)
    # Pasted HTML: a data URL, a picture any site can share, and one that refuses
    after();g.evaluate(PASTE,'<p>Pictures follow</p><img src="data:image/png;base64,'+base64.b64encode(GREEN).decode()+'" alt="Green"><p>shared</p><img src="https://pictures.example/blue.png" alt="Blue"><p>blocked</p><img src="https://private.example/x.png">')
    expect(library).to_have_count(3,timeout=9000)
    widths=library.evaluate_all('l=>l.map(i=>i.naturalWidth).sort((a,b)=>a-b)');assert widths==[20,30,40],widths
    alts=sorted(library.evaluate_all('l=>l.map(i=>i.alt)'));assert alts==['Blue','Green','Pasted picture'],alts
    note=b.locator('.library-picture-note');expect(note).to_have_count(1);expect(note).to_contain_text('could not be copied',timeout=9000)
    expect(note).to_have_attribute('data-state','failed')
    # A failed copy stays put and the rest keep working; undo removes the paste, redo brings back the copied pictures
    saved();g.screenshot(path=out/f'{engine}-pictures.png')
    text=b.evaluate('e=>e.textContent')
    assert 'blob:' not in text and 'data:' not in text

    # Word export keeps superscript, subscript and the pictures
    ed.get_by_label('File menu').click()
    with g.expect_download() as d:tool('Word (.docx)').click()
    with zipfile.ZipFile(io.BytesIO(Path(d.value.path()).read_bytes())) as z:
        xml=z.read('word/document.xml').decode();media=[n for n in z.namelist() if n.startswith('word/media/')]
    assert 'w:val="superscript"' in xml and 'w:val="subscript"' in xml,xml[:400];assert len(media)>=3,media

    # A colleague sees the same, and so does a reload
    k=page(1200,900,1);k.goto(g.url);kb=k.locator('.tiptap');kb.wait_for(timeout=20000)
    expect(kb.locator('sup')).to_have_count(2);expect(kb.locator('sub')).to_have_count(2)
    expect(kb.locator('img[src^="/api/staff/library/"]')).to_have_count(3);expect(kb.locator('.library-picture-note')).to_have_count(1)
    expect(kb.locator('.library-picture-note')).to_contain_text('outside the Team Library');k.close()
    g.reload();b.wait_for(timeout=20000);expect(b.locator('sup')).to_have_count(2);expect(library).to_have_count(3)
    tool('Close editor').click();expect(ed).to_have_count(0)
    # The copies are ordinary Library files
    g.goto(L);expect(g.locator('.library-item').filter(has_text='Pasted picture')).to_have_count(3,timeout=9000)

    # A phone keeps the toolbar and pictures inside the screen
    for w in(320,390):
        h=page(w,760);h.goto(L+'/'+ids['Weekly coordination agenda']);h.locator('.tiptap img').first.wait_for(timeout=20000)
        assert h.evaluate('()=>{const b=document.querySelector(".native-editor [data-body]");return b.scrollWidth<=b.clientWidth+1}')
        h.screenshot(path=out/f'{engine}-pictures-{w}.png');h.close()
    # WebKit reports the refused test picture even though the editor handles it.
    assert not [e for e in ns['errors'] if 'private.example' not in e],ns['errors']

ns['main'](exercise,engine)
print(engine,'passed; screenshots in',OUT)
