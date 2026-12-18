"""Picture size, position and text wrap in Team Library documents. Arguments: engine (chromium or webkit), screenshot folder."""
import base64,io,re,struct,sys,tempfile,zipfile,zlib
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
RED=base64.b64encode(png(400,300,(200,30,30))).decode()
PASTE="""(html)=>{const d=new DataTransfer();d.setData('text/html',html);d.setData('text/plain','x');
  document.querySelector('.tiptap').dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))}"""
PASTE_FILE="""(b64)=>{const bytes=Uint8Array.from(atob(b64),c=>c.charCodeAt(0)),d=new DataTransfer();
  d.items.add(new File([bytes],'Red square.png',{type:'image/png'}));
  document.querySelector('.tiptap').dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))}"""
# The picture's width as a share of the text column, and where it sits in it.
GEOMETRY="""e=>{const c=e.parentElement,s=getComputedStyle(c),r=c.getBoundingClientRect(),k=r.width/c.offsetWidth,
  left=r.left+parseFloat(s.paddingLeft)*k,right=r.right-parseFloat(s.paddingRight)*k,b=e.getBoundingClientRect();
  return {share:Math.round(b.width/(right-left)*100),left:Math.round(b.left-left),right:Math.round(right-b.right),float:getComputedStyle(e).float}}"""
LAYOUT=re.search(r'LAYOUT="""(.*?)"""',(ROOT/'tools/browser-library-formatting.py').read_text(),re.S).group(1).replace('\\\\','\\')
# Heading letters reach a pixel or two above their line box, which the formatting check's 94 px limit counts.
LAYOUT=LAYOUT.replace('a<94','a<90')
LONG=''.join('<p>'+f'Paragraph {i} runs beside the picture and keeps going for a while. '*5+'</p>' for i in range(24))

def exercise(page,base,ids,out):
    L=base+'/#team/coord/library/'+ids['Weekly coordination agenda']
    g=page(1200,900);g.goto(L)
    ed=g.locator('dialog.native-editor[open]');st=ed.get_by_role('status').first;saved=lambda:expect(st).to_have_text('Saved',timeout=9000)
    tool=lambda name:ed.get_by_role('button',name=name,exact=True)
    b=ed.locator('.tiptap');b.wait_for(timeout=20000)
    if tool('Show pages').get_attribute('aria-pressed')=='true':tool('Show pages').click()
    b.locator('p').first.click();g.keyboard.press('End');g.keyboard.press('Enter')
    g.evaluate(PASTE_FILE,RED);fig=b.locator('.library-picture');expect(fig).to_have_count(1,timeout=9000)
    expect(fig.locator('img')).to_have_js_property('naturalWidth',400)
    b.locator('li').first.click();expect(tool('Picture size')).to_be_hidden()

    # Clicking selects the picture and shows its menu and handles
    fig.click();expect(tool('Picture size')).to_be_visible();expect(fig.locator('.picture-handle').first).to_be_visible()
    tool('Picture size').click();g.get_by_role('menuitem',name='Medium').click();saved()
    geo=fig.evaluate(GEOMETRY);assert geo['share']==50 and geo['left']==0,geo

    # Dragging a corner keeps the aspect ratio
    handle=fig.locator('.picture-handle[data-corner=se]');box=handle.bounding_box();start=fig.bounding_box()
    g.mouse.move(box['x']+7,box['y']+7);g.mouse.down();g.mouse.move(box['x']+60,box['y']+40,steps=6);g.mouse.move(box['x']+97,box['y']+60,steps=4);g.mouse.up()
    saved();after=fig.bounding_box();geo=fig.evaluate(GEOMETRY)
    assert 61<=geo['share']<=67,geo;assert abs(after['width']/after['height']-4/3)<.02,(after,start)
    # The left handle grows it toward the left edge again
    box=fig.locator('.picture-handle[data-corner=nw]').bounding_box()
    g.mouse.move(box['x']+7,box['y']+7);g.mouse.down();g.mouse.move(box['x']+40,box['y']+7,steps=5);g.mouse.up();saved()
    assert fig.evaluate(GEOMETRY)['share']<geo['share']

    # Positions
    fig.click();tool('Picture position and text wrap').click();g.get_by_role('menuitem',name='In line, centered').click();saved()
    geo=fig.evaluate(GEOMETRY);assert abs(geo['left']-geo['right'])<=2 and geo['left']>40,geo
    tool('Picture position and text wrap').click();g.get_by_role('menuitem',name='In line, right').click()
    geo=fig.evaluate(GEOMETRY);assert geo['right']==0 and geo['left']>40,geo
    tool('Picture position and text wrap').click();g.get_by_role('menuitem',name='Wrap text, picture on the left').click();saved()
    geo=fig.evaluate(GEOMETRY);assert geo['float']=='left' and geo['left']==0,geo
    beside=b.locator('p',has_text='Vans').evaluate("p=>p.getBoundingClientRect().top")
    # The words and the bullet both sit beside the picture
    right=fig.bounding_box()['x']+fig.bounding_box()['width']
    for item in(b.locator('li').first,b.locator('ul').first):
        left=item.evaluate("e=>e.getBoundingClientRect().left");assert left>=right,(left,right)
    tool('Picture position and text wrap').click();g.get_by_role('menuitem',name='Wrap text, picture on the right').click();saved()
    geo=fig.evaluate(GEOMETRY);assert geo['float']=='right' and geo['right']==0,geo

    # Alt text
    tool('Alt text').click();g.get_by_label('Describe the picture').fill('Red square');g.get_by_role('button',name='Save',exact=True).click()
    expect(fig.locator('img')).to_have_attribute('alt','Red square');saved()
    doc=g.evaluate("id=>fetch('/api/staff/library/'+id+'?edit=1').then(r=>r.json()).then(j=>(j.file?.content??j.content).text)",ids['Weekly coordination agenda'])
    tag=re.search(r'<img src="acs:[0-9a-f-]{36}" alt="Red square" width="(\d+)%" data-position="wrap-right">',doc);assert tag,doc;share=int(tag.group(1))

    # A colleague sees each change as it happens
    k=page(1200,900,1);k.goto(L);kf=k.locator('.tiptap .library-picture');kf.wait_for(timeout=20000)
    assert kf.evaluate(GEOMETRY)['float']=='right' and abs(kf.evaluate(GEOMETRY)['share']-share)<=1
    fig.click();tool('Picture position and text wrap').click();g.get_by_role('menuitem',name='In line, centered').click()
    expect(kf).to_have_attribute('data-position','center',timeout=9000)
    tool('Picture size').click();g.get_by_role('menuitem',name='Large').click()
    expect(kf).to_have_attribute('style',re.compile(r'width: 75%'),timeout=9000)
    expect(k.locator('[data-picture-tool]').first).to_be_hidden();k.close()
    g.reload();b.wait_for(timeout=20000);fig=b.locator('.library-picture');fig.wait_for(timeout=9000)
    assert fig.evaluate(GEOMETRY)['share']==75 and fig.get_attribute('data-position')=='center'

    # Wrapped beside long text on pages, then printing
    fig.click();tool('Picture size').click();g.get_by_role('menuitem',name='Small').click()
    tool('Picture position and text wrap').click();g.get_by_role('menuitem',name='Wrap text, picture on the left').click()
    b.locator('li').last.click();g.keyboard.press('End');g.keyboard.press('Enter');g.keyboard.press('Enter');g.evaluate(PASTE,LONG)
    # A new empty line before paragraph 12. End would only reach the end of a wrapped line.
    b.locator('p',has_text='Paragraph 12 ').click(position={'x':3,'y':8});g.keyboard.press('Home');g.keyboard.press('Enter');g.keyboard.press('ArrowUp')
    g.evaluate(PASTE_FILE,RED);expect(b.locator('.library-picture')).to_have_count(2,timeout=9000)
    second=b.locator('.library-picture').nth(1);second.click()
    tool('Picture position and text wrap').click();g.get_by_role('menuitem',name='Wrap text, picture on the right').click();saved()
    expect(b.locator('.library-picture')).to_have_count(2)
    tool('Show pages').click();sheets=ed.locator('.page-sheets div');expect(sheets.nth(3)).to_be_attached();g.wait_for_timeout(800)
    assert g.evaluate(LAYOUT)==[],g.evaluate(LAYOUT)
    # No picture crosses a page edge
    edges=g.evaluate("""()=>{const top=document.querySelector('.paper').getBoundingClientRect(),k=top.width/816;
      return [...document.querySelectorAll('.library-picture')].map(f=>{const r=f.getBoundingClientRect(),a=(r.top-top.top)/k%1080,z=(r.bottom-top.top)/k%1080;return a>=90&&z<=966&&z>a})}""")
    assert all(edges),edges;g.screenshot(path=out/f'{engine}-picture-pages.png',full_page=False)
    if engine=='chromium':
        shown=sheets.count();g.emulate_media(media='print');pdf=g.pdf(prefer_css_page_size=True);g.emulate_media(media='screen')
        (out/'pictures.pdf').write_bytes(pdf);printed=len(re.findall(rb'/Type\s*/Page\b',pdf));assert printed==shown,(printed,shown)
        assert pdf.count(b'/Subtype /Image')+pdf.count(b'/Subtype/Image')>=1
    tool('Show pages').click()

    # Word keeps the size, the position, the wrap and the alt text
    ed.get_by_label('File menu').click()
    with g.expect_download() as d:tool('Word (.docx)').click()
    with zipfile.ZipFile(io.BytesIO(Path(d.value.path()).read_bytes())) as z:xml=z.read('word/document.xml').decode()
    anchors=re.findall(r'<wp:anchor.*?</wp:anchor>',xml,re.S);assert len(anchors)==2,len(anchors)
    assert 'wrapText="right"' in anchors[0] and '<wp:align>left</wp:align>' in anchors[0],anchors[0][:600]
    assert 'wrapText="left"' in anchors[1] and '<wp:align>right</wp:align>' in anchors[1]
    assert 'cx="'+str(round(624*.25*9525))+'"' in anchors[0],re.findall(r'cx="\d+"',anchors[0])
    assert 'descr="Red square"' in anchors[0]

    # Delete
    b.locator('.library-picture').nth(1).click();tool('Delete picture').click();expect(b.locator('.library-picture')).to_have_count(1);saved()

    # Copies that failed keep their note, with no handles or menu
    g.context.route('https://private.example/**',lambda r:r.abort('accessdenied'))
    b.locator('p').first.click();g.keyboard.press('End');g.keyboard.press('Enter')
    g.evaluate(PASTE,'<p>blocked</p><img src="https://private.example/x.png">')
    note=b.locator('.library-picture-note');expect(note).to_contain_text('could not be copied',timeout=9000)
    note.click();expect(tool('Picture size')).to_be_hidden();expect(note.locator('.picture-handle')).to_have_count(0)
    g.keyboard.press('Backspace');saved()
    tool('Close editor').click();expect(ed).to_have_count(0)

    # Phones: the menu sets the size, and the toolbar shows it without scrolling
    for w in(320,390):
        h=page(w,760);h.goto(L);hf=h.locator('.tiptap .library-picture');hf.wait_for(timeout=20000)
        if h.locator('[data-command=pages]').get_attribute('aria-pressed')=='true':h.locator('[data-command=pages]').click()
        hf.click();size=h.get_by_role('button',name='Picture size',exact=True);expect(size).to_be_visible()
        for name in('Picture size','Picture position and text wrap','Alt text','Delete picture'):
            r=h.get_by_role('button',name=name,exact=True).bounding_box();assert r and r['x']>=0 and r['x']+r['width']<=w,(name,r)
        size.click();h.get_by_role('menuitem',name='Full width').click();expect(h.locator('[data-picture-tool]').first).to_be_visible()
        h.wait_for_timeout(300);geo=hf.evaluate(GEOMETRY);assert geo['share']==100 and geo['left']==0 and geo['right']==0,geo
        assert h.evaluate('()=>{const b=document.querySelector(".native-editor [data-body]");return b.scrollWidth<=b.clientWidth+1}')
        h.screenshot(path=out/f'{engine}-picture-{w}.png')
        h.get_by_role('button',name='Picture size',exact=True).click();h.get_by_role('menuitem',name='Small').click();h.wait_for_timeout(300)
        h.locator('[data-command=pages]').click();h.wait_for_timeout(600);assert h.evaluate(LAYOUT)==[],h.evaluate(LAYOUT)
        assert h.evaluate('()=>{const b=document.querySelector(".native-editor [data-body]");return b.scrollWidth<=b.clientWidth+1}')
        h.locator('[data-command=pages]').click();h.close()
    assert not [e for e in ns['errors'] if 'private.example' not in e],ns['errors']

ns['main'](exercise,engine)
print(engine,'passed; screenshots in',OUT)
