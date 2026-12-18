"""Freely placed pictures and printing from a clean tab in Team Library documents. Arguments: engine (chromium or webkit), screenshot folder."""
import io,re,sys,tempfile,zipfile
from pathlib import Path
from playwright.sync_api import expect
ROOT=Path(__file__).resolve().parents[1]
engine=sys.argv[1] if len(sys.argv)>1 else 'chromium'
OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
argv,sys.argv=sys.argv,['x',str(OUT)]
ns={'__file__':str(ROOT/'tools/browser-library-drive.py')};exec((ROOT/'tools/browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect\n')[0],ns)
sys.argv=argv
layout=(ROOT/'tools/browser-library-picture-layout.py').read_text()
exec('import base64,re,struct,zlib\nROOT=__import__("pathlib").Path(%r)\n'%str(ROOT)+layout.split('\ndef exercise')[0].split('sys.argv=argv\n',1)[1],ns)
png,RED,PASTE,PASTE_FILE,GEOMETRY,LONG,LAYOUT=(ns[k] for k in('png','RED','PASTE','PASTE_FILE','GEOMETRY','LONG','LAYOUT'))
SAVED="id=>fetch('/api/staff/library/'+id+'?edit=1').then(r=>r.json()).then(j=>(j.file?.content??j.content).text)"
# Records print() calls in every tab instead of opening the browser's print dialog.
NO_PRINT="window.__printed=0;Object.defineProperty(window,'print',{value:()=>window.__printed++,configurable:true})"

def exercise(page,base,ids,out):
    doc=ids['Weekly coordination agenda'];L=base+'/#team/coord/library/'+doc
    g=page(1200,900);g.context.add_init_script(NO_PRINT);g.goto(L)
    ed=g.locator('dialog.native-editor[open]');st=ed.get_by_role('status').first;saved=lambda:expect(st).to_have_text('Saved',timeout=9000)
    tool=lambda name:ed.get_by_role('button',name=name,exact=True)
    b=ed.locator('.tiptap');b.wait_for(timeout=20000)
    if tool('Show pages').get_attribute('aria-pressed')=='true':tool('Show pages').click()
    b.locator('li').last.click();g.keyboard.press('End');g.keyboard.press('Enter');g.keyboard.press('Enter');g.evaluate(PASTE,LONG)
    b.locator('p',has_text='Paragraph 2 runs').first.click(position={'x':3,'y':8});g.keyboard.press('Home');g.keyboard.press('Enter');g.keyboard.press('ArrowUp')
    g.evaluate(PASTE_FILE,RED);fig=b.locator('.library-picture');expect(fig).to_have_count(1,timeout=9000)
    expect(fig.locator('img')).to_have_js_property('naturalWidth',400);saved()

    # Free placement starts at the left edge, half the width, with text beside it
    fig.click();tool('Picture position and text wrap').click();g.get_by_role('menuitem',name='Free placement (drag to move)').click();saved()
    geo=fig.evaluate(GEOMETRY);assert geo['float']=='left' and geo['left']==0 and geo['share']==50,geo
    text=b.locator('p',has_text='Paragraph 2 runs').first;assert text.evaluate("p=>p.getClientRects().length")>0

    # Drag it across and down: it stays where it was dropped and text runs on the wider side
    start=fig.bounding_box();cx,cy=start['x']+start['width']/2,start['y']+start['height']/2
    g.mouse.move(cx,cy);g.mouse.down();g.mouse.move(cx+40,cy+30,steps=4);g.mouse.move(cx+280,cy+260,steps=8);g.mouse.up();saved()
    end=fig.bounding_box();geo=fig.evaluate(GEOMETRY)
    assert abs(end['x']-start['x']-280)<=8 and abs(end['y']-start['y']-260)<=10,(start,end)
    assert geo['float']=='right',geo
    tag=re.search(r'<img src="acs:[0-9a-f-]{36}"[^>]*width="50%" data-position="free" data-x="(\d+)" data-y="(\d+)">',g.evaluate(SAVED,doc));assert tag,g.evaluate(SAVED,doc)
    x,y=int(tag.group(1)),int(tag.group(2));assert 40<=x<=50,x
    # Moving it into another paragraph keeps the text in order
    assert [p.split(' runs')[0] for p in b.locator('p',has_text='runs beside').all_inner_texts()][:5]==[f'Paragraph {i}' for i in range(5)]

    # Alt and the arrow keys nudge it
    fig.click();g.keyboard.press('Alt+ArrowLeft');g.keyboard.press('Alt+ArrowLeft');g.keyboard.press('Alt+ArrowDown');saved()
    tag=re.search(r'data-x="(\d+)" data-y="(\d+)"',g.evaluate(SAVED,doc));assert int(tag.group(1))==x-2,tag.group(0)
    x,y=int(tag.group(1)),int(tag.group(2))
    # A left corner drag keeps the right edge where it is
    fig.evaluate("f=>f.scrollIntoView({block:'center'})");g.wait_for_timeout(200)
    right=fig.bounding_box()['x']+fig.bounding_box()['width']
    box=fig.locator('.picture-handle[data-corner=sw]').bounding_box()
    g.mouse.move(box['x']+7,box['y']+7);g.mouse.down();g.mouse.move(box['x']+80,box['y']+7,steps=5);g.mouse.up();saved()
    after=fig.bounding_box();assert abs(after['x']+after['width']-right)<=3 and fig.evaluate(GEOMETRY)['share']<50,(right,after)
    shown=fig.bounding_box();column=fig.evaluate(GEOMETRY)
    x=int(re.search(r'data-x="(\d+)"',g.evaluate(SAVED,doc)).group(1))
    g.screenshot(path=out/f'{engine}-free.png')

    # A colleague sees it in the same place, and it survives a reload
    k=page(1200,900,1);k.goto(L);kf=k.locator('.tiptap .library-picture');kf.wait_for(timeout=20000);k.wait_for_timeout(500)
    kg=kf.evaluate(GEOMETRY);assert kf.get_attribute('style')==fig.get_attribute('style') and kg['share']==column['share'] and kg['float']=='right',(kg,column)
    fig.click();g.keyboard.press('Alt+ArrowRight')
    expect(kf).to_have_attribute('style',re.compile(r'--x: '+str(x+1)+'%'),timeout=9000);k.close()
    g.reload();b.wait_for(timeout=20000);fig=b.locator('.library-picture');fig.wait_for(timeout=9000);g.wait_for_timeout(500)
    again=fig.evaluate(GEOMETRY);assert re.search(r'--x: '+str(x+1)+'%',fig.get_attribute('style')) and again['float']=='right',(again,fig.get_attribute('style'))

    # Pages view lays out with the picture inside one page
    tool('Show pages').click();g.wait_for_timeout(800);assert g.evaluate(LAYOUT)==[],g.evaluate(LAYOUT)
    edge=g.evaluate("""()=>{const top=document.querySelector('.paper').getBoundingClientRect(),k=top.width/816,r=document.querySelector('.library-picture').getBoundingClientRect();
      const a=(r.top-top.top)/k%1080,z=(r.bottom-top.top)/k%1080;return [a,z]}""");assert 90<=edge[0]<edge[1]<=966,edge
    g.screenshot(path=out/f'{engine}-free-pages.png');tool('Show pages').click()

    # Print / PDF opens the document by itself in a new tab and starts printing
    ed.get_by_label('File menu').click()
    with g.context.expect_page() as p:tool('Print or save PDF').click()
    t=p.value;t.wait_for_load_state();tf=t.locator('.library-print .library-picture');tf.wait_for(timeout=9000)
    expect(t.locator('.library-print img')).to_have_js_property('complete',True);t.wait_for_function('window.__printed===1',timeout=12000)
    src=t.locator('.library-print img').get_attribute('src');assert src.startswith('data:image/'),src[:120]
    assert t.locator('.picture-handle,[contenteditable]').count()==0 and t.title()=='Weekly coordination agenda'
    assert tf.evaluate(GEOMETRY)['float']=='right'
    t.get_by_role('button',name='Print or save PDF').click();assert t.evaluate('window.__printed')==2
    t.screenshot(path=out/f'{engine}-print-tab.png')
    if engine=='chromium':
        pdf=t.pdf(prefer_css_page_size=True);(out/'free-print.pdf').write_bytes(pdf)
        assert len(re.findall(rb'/Type\s*/Page\b',pdf))>=2 and pdf.count(b'/Subtype /Image')+pdf.count(b'/Subtype/Image')>=1
    t.get_by_role('button',name='Close').click();g.wait_for_timeout(300)
    # A blocked pop-up says what to do
    g.evaluate("window.open=()=>null");ed.get_by_label('File menu').click();tool('Print or save PDF').click()
    expect(st).to_contain_text('Allow pop-ups')

    # Word places it at the same spot
    ed.get_by_label('File menu').click()
    with g.expect_download() as d:tool('Word (.docx)').click()
    with zipfile.ZipFile(io.BytesIO(Path(d.value.path()).read_bytes())) as z:xml=z.read('word/document.xml').decode()
    anchor=re.findall(r'<wp:anchor.*?</wp:anchor>',xml,re.S);assert len(anchor)==1,len(anchor)
    off=re.search(r'<wp:positionH relativeFrom="column"><wp:posOffset>(\d+)</wp:posOffset>',anchor[0]);assert off,anchor[0][:700]
    assert abs(int(off.group(1))-round((x+1)/100*6.5*914400))<=2,off.group(1)
    assert 'wrapText="largest"' in anchor[0] and '<wp:positionV relativeFrom="paragraph"><wp:posOffset>' in anchor[0]

    # Back in line from the menu
    fig.click();tool('Picture position and text wrap').click();g.get_by_role('menuitem',name='Wrap text, picture on the left').click();saved()
    assert 'data-x' not in g.evaluate(SAVED,doc)
    fig.click();tool('Picture position and text wrap').click();g.get_by_role('menuitem',name='Free placement (drag to move)').click();saved()
    tool('Close editor').click();expect(ed).to_have_count(0)

    # Phones: a free picture fits the screen and can be dragged by touch-sized pointers
    for w in(320,390):
        h=page(w,760);h.goto(L);hf=h.locator('.tiptap .library-picture');hf.wait_for(timeout=20000);h.wait_for_timeout(400)
        if h.locator('[data-command=pages]').get_attribute('aria-pressed')=='true':h.locator('[data-command=pages]').click()
        geo=hf.evaluate(GEOMETRY);assert geo['left']>=0 and geo['right']>=0,geo
        assert h.evaluate('()=>{const b=document.querySelector(".native-editor [data-body]");return b.scrollWidth<=b.clientWidth+1}')
        hf.click();hf.evaluate("f=>f.scrollIntoView({block:'center'})");h.wait_for_timeout(300);r=hf.bounding_box();assert r['y']>0 and r['y']+r['height']<760,r
        h.mouse.move(r['x']+r['width']/2,r['y']+10);h.mouse.down();h.mouse.move(r['x']+r['width']/2+60,r['y']+30,steps=6);h.mouse.up()
        h.wait_for_timeout(500);assert hf.evaluate(GEOMETRY)['left']>geo['left']+30,(hf.evaluate(GEOMETRY),geo)
        h.locator('[data-command=pages]').click();h.wait_for_timeout(600);assert h.evaluate(LAYOUT)==[],h.evaluate(LAYOUT)
        h.screenshot(path=out/f'{engine}-free-{w}.png');h.locator('[data-command=pages]').click();h.close()
    assert not ns['errors'],ns['errors']

ns['main'](exercise,engine)
print(engine,'passed; screenshots in',OUT)
