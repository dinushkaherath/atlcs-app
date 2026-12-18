"""Pictures in front of and behind text in Team Library documents: the text lays out as if they were not there.
Arguments: engine (chromium or webkit), screenshot folder."""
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
RED,PASTE,PASTE_FILE,LONG,LAYOUT=(ns[k] for k in('RED','PASTE','PASTE_FILE','LONG','LAYOUT'))
SAVED="id=>fetch('/api/staff/library/'+id+'?edit=1').then(r=>r.json()).then(j=>(j.file?.content??j.content).text)"
# Where every line of text is. Overlapping pictures must leave this unchanged.
LINES="""()=>[...document.querySelectorAll('.tiptap p')].flatMap(p=>{const r=document.createRange();r.selectNodeContents(p);
  return [...r.getClientRects()].filter(b=>b.width).map(b=>[Math.round(b.left),Math.round(b.top+document.querySelector('.native-editor [data-body]').scrollTop),Math.round(b.width)])})"""
# What is on top at a point inside the picture that has text under it, and a point inside it with no text.
SPOTS="""f=>{const r=f.getBoundingClientRect(),text=[],blank=[];
  const on=(x,y)=>{const c=document.caretPositionFromPoint?.(x,y),g=c?null:document.caretRangeFromPoint(x,y),n=c?c.offsetNode:g?.startContainer,o=c?c.offset:g?.startOffset;
    if(n?.nodeType!==3)return false;const l=document.createRange();
    for(const i of [o-1,o]){if(i<0||i>=n.length)continue;l.setStart(n,i);l.setEnd(n,i+1);for(const b of l.getClientRects())if(x>=b.left-3&&x<=b.right+3&&y>=b.top-1&&y<=b.bottom+1)return true}return false};
  for(let y=Math.max(r.top,0)+6;y<Math.min(r.bottom,innerHeight)-6;y+=3)for(let x=r.left+6;x<r.right-6;x+=7){(on(x,y)?text:blank).push([x,y])}
  return {text:text[Math.floor(text.length/2)]||null,blank:blank[Math.floor(blank.length/2)]||null}}"""

def exercise(page,base,ids,out):
    doc=ids['Weekly coordination agenda'];L=base+'/#team/coord/library/'+doc
    g=page(1200,900);g.goto(L)
    ed=g.locator('dialog.native-editor[open]');st=ed.get_by_role('status').first;saved=lambda:expect(st).to_have_text('Saved',timeout=9000)
    tool=lambda name:ed.get_by_role('button',name=name,exact=True)
    # Words cover a picture behind them, so a person picks it where there are none.
    def select():
        fig.evaluate("f=>f.scrollIntoView({block:'center'})");g.wait_for_timeout(150)
        if fig.get_attribute('data-position')=='behind' and 'ProseMirror-selectednode' not in fig.get_attribute('class'):g.mouse.click(*fig.evaluate(SPOTS)['blank'])
        else:fig.click()
    position=lambda name:(select(),tool('Picture position and text wrap').click(),g.get_by_role('menuitem',name=name).click(),saved())
    b=ed.locator('.tiptap');b.wait_for(timeout=20000)
    if tool('Show pages').get_attribute('aria-pressed')=='true':tool('Show pages').click()
    b.locator('li').last.click();g.keyboard.press('End');g.keyboard.press('Enter');g.keyboard.press('Enter');g.evaluate(PASTE,LONG)
    # The picture goes between Paragraph 1 and Paragraph 2
    b.locator('p',has_text='Paragraph 2 runs').first.click(position={'x':3,'y':8});g.keyboard.press('Home');g.keyboard.press('Enter');g.keyboard.press('ArrowUp')
    g.evaluate(PASTE_FILE,RED);fig=b.locator('.library-picture');expect(fig).to_have_count(1,timeout=9000);saved()
    top=lambda i:b.locator('p',has_text=f'Paragraph {i} runs').first.bounding_box()['y']

    # In front of text: anchored where it was, half the width, and covering the words instead of moving them
    position('In front of text (drag to move)')
    tag=re.search(r'<img src="acs:[0-9a-f-]{36}"[^>]*width="50%" data-position="front" data-x="(\d+)" data-y="(\d+)">',g.evaluate(SAVED,doc));assert tag,g.evaluate(SAVED,doc)
    assert fig.evaluate('f=>getComputedStyle(f).position')=='absolute'
    # It takes no room: the gap above Paragraph 2 is the ordinary gap between two paragraphs
    gaps=g.evaluate("""()=>{const p=[...document.querySelectorAll('.tiptap > p')],i=p.findIndex(e=>e.textContent.startsWith('Paragraph 2 '));
      const gap=(a,b)=>Math.round(b.getBoundingClientRect().top-a.getBoundingClientRect().bottom);return [gap(p[i-1],p[i]),gap(p[i],p[i+1])]}""")
    assert abs(gaps[0]-gaps[1])<=1,gaps
    before=g.evaluate(LINES)
    # Drag it down over Paragraph 3: no line of text moves, and the picture is what you see there
    target=b.locator('p',has_text='Paragraph 3 runs').first
    fig.evaluate("f=>f.scrollIntoView({block:'start'})");g.wait_for_timeout(200)
    fig.click();start=fig.bounding_box();goal=target.bounding_box()
    dx,dy=300,goal['y']+10-start['y']
    cx,cy=start['x']+start['width']/2,start['y']+start['height']/2
    g.mouse.move(cx,cy);g.mouse.down();g.mouse.move(cx+20,cy+20,steps=3);g.mouse.move(cx+dx,cy+dy,steps=8);g.mouse.up();saved();g.wait_for_timeout(300)
    end=fig.bounding_box();goal=target.bounding_box()
    assert abs(end['y']-goal['y']-10)<=12 and abs(end['x']-start['x']-dx)<=8,(start,end,goal)
    assert g.evaluate(LINES)==before,'text moved for a picture in front'
    hit=g.evaluate("([x,y])=>document.elementFromPoint(x,y)?.closest('.library-picture')!=null",[end['x']+end['width']/2,end['y']+end['height']/2]);assert hit
    tag=re.search(r'data-position="front" data-x="(\d+)" data-y="(\d+)"',g.evaluate(SAVED,doc));assert tag and int(tag.group(1))>=25,g.evaluate(SAVED,doc)[-300:]
    x,y=int(tag.group(1)),int(tag.group(2))
    # Alt and the arrow keys nudge it, and text still does not move
    fig.click();g.keyboard.press('Alt+ArrowLeft');g.keyboard.press('Alt+ArrowDown');saved()
    tag=re.search(r'data-position="front" data-x="(\d+)" data-y="(\d+)"',g.evaluate(SAVED,doc));assert (int(tag.group(1)),int(tag.group(2)))==(x-1,y+8),tag.group(0)
    assert g.evaluate(LINES)==before
    g.screenshot(path=out/f'{engine}-front.png')

    # Behind text: same spot, under the words
    position('Behind text (drag to move)')
    assert re.search(r'data-position="behind" data-x="%d" data-y="%d"'%(x-1,y+8),g.evaluate(SAVED,doc))
    target.click(position={'x':3,'y':8});g.wait_for_timeout(200)
    assert fig.evaluate('f=>getComputedStyle(f).zIndex')=='-1' and g.evaluate(LINES)==before
    spots=fig.evaluate(SPOTS);assert spots['text'] and spots['blank'],spots
    under=g.evaluate("([x,y])=>document.elementFromPoint(x,y)?.closest('.library-picture')==null",spots['text']);assert under,'text is not above the picture'
    g.screenshot(path=out/f'{engine}-behind.png')
    # Clicking a word inside it edits the text
    g.mouse.click(*spots['text']);g.wait_for_timeout(200)
    assert 'ProseMirror-selectednode' not in fig.get_attribute('class') and g.evaluate("()=>getSelection().anchorNode?.nodeType")==3
    # Clicking where there are no words picks the picture, and it can be dragged in the same press
    fig.evaluate("f=>f.scrollIntoView({block:'center'})");g.wait_for_timeout(200)
    spots=fig.evaluate(SPOTS);bx,by=spots['blank'];start=fig.bounding_box()
    g.mouse.move(bx,by);g.mouse.down();g.mouse.move(bx-20,by+10,steps=3);g.mouse.move(bx-60,by+40,steps=6);g.mouse.up();saved();g.wait_for_timeout(300)
    moved=fig.bounding_box();assert abs(moved['x']-start['x']+60)<=8 and abs(moved['y']-start['y']-40)<=12,(start,moved)
    assert 'ProseMirror-selectednode' in fig.get_attribute('class') and g.evaluate(LINES)==before
    # Selected, it comes forward so its corners can be used; a corner drag resizes it
    assert fig.evaluate('f=>getComputedStyle(f).zIndex')=='2'
    width=fig.bounding_box()['width'];box=fig.locator('.picture-handle[data-corner=se]').bounding_box()
    g.mouse.move(box['x']+7,box['y']+7);g.mouse.down();g.mouse.move(box['x']-60,box['y']+7,steps=5);g.mouse.up();saved()
    assert fig.bounding_box()['width']<width-40 and g.evaluate(LINES)==before
    tag=re.search(r'width="(\d+)%" data-position="behind" data-x="(\d+)" data-y="(\d+)"',g.evaluate(SAVED,doc));assert tag,g.evaluate(SAVED,doc)[-300:]
    target.click(position={'x':3,'y':8});g.wait_for_timeout(200);assert fig.evaluate('f=>getComputedStyle(f).zIndex')=='-1'
    style=fig.get_attribute('style')

    # A colleague sees it in the same place behind the text, and it survives a reload
    k=page(1200,900,1);k.goto(L);kf=k.locator('.tiptap .library-picture');kf.wait_for(timeout=20000);k.wait_for_timeout(500)
    assert kf.get_attribute('style')==style and kf.evaluate('f=>getComputedStyle(f).zIndex')=='-1';k.close()
    g.reload();b.wait_for(timeout=20000);fig=b.locator('.library-picture');fig.wait_for(timeout=9000);g.wait_for_timeout(500)
    assert fig.get_attribute('style')==style and g.evaluate(LINES)==before

    # Pages view: the text lays out exactly as without the picture
    tool('Show pages').click();g.wait_for_timeout(800);assert g.evaluate(LAYOUT)==[],g.evaluate(LAYOUT)
    g.screenshot(path=out/f'{engine}-behind-pages.png');tool('Show pages').click();g.wait_for_timeout(400)

    # Word: no wrapping, behind the text, at the same offsets
    ed.get_by_label('File menu').click()
    with g.expect_download() as d:tool('Word (.docx)').click()
    with zipfile.ZipFile(io.BytesIO(Path(d.value.path()).read_bytes())) as z:xml=z.read('word/document.xml').decode()
    anchor=re.findall(r'<wp:anchor.*?</wp:anchor>',xml,re.S);assert len(anchor)==1,len(anchor)
    assert 'behindDoc="1"' in anchor[0] and '<wp:wrapNone/>' in anchor[0],anchor[0][:600]
    assert '<wp:positionH relativeFrom="column">' in anchor[0] and '<wp:positionV relativeFrom="paragraph">' in anchor[0]
    position('In front of text (drag to move)')
    ed.get_by_label('File menu').click()
    with g.expect_download() as d:tool('Word (.docx)').click()
    with zipfile.ZipFile(io.BytesIO(Path(d.value.path()).read_bytes())) as z:xml=z.read('word/document.xml').decode()
    anchor=re.findall(r'<wp:anchor.*?</wp:anchor>',xml,re.S);assert 'behindDoc="0"' in anchor[0] and '<wp:wrapNone/>' in anchor[0]

    # Print / PDF keeps it in front of the text
    g.add_init_script("window.print=()=>{}")
    ed.get_by_label('File menu').click()
    with g.context.expect_page() as p:tool('Print or save PDF').click()
    t=p.value;t.wait_for_load_state();tf=t.locator('.library-print .library-picture');tf.wait_for(timeout=9000)
    assert tf.evaluate('f=>getComputedStyle(f).position')=='absolute' and tf.evaluate('f=>getComputedStyle(f).zIndex')=='2'
    t.screenshot(path=out/f'{engine}-front-print.png');t.close()

    # Back in line from the menu: the picture takes its room again
    position('In line, left');assert 'data-x' not in g.evaluate(SAVED,doc)
    assert fig.evaluate('f=>getComputedStyle(f).position')!='absolute'

    # Phones: it stays inside the column
    position('Behind text (drag to move)');tool('Close editor').click();expect(ed).to_have_count(0)
    for w in(320,390):
        h=page(w,760);h.goto(L);hf=h.locator('.tiptap .library-picture');hf.wait_for(timeout=20000);h.wait_for_timeout(400)
        if h.locator('[data-command=pages]').get_attribute('aria-pressed')=='true':h.locator('[data-command=pages]').click()
        geo=hf.evaluate(ns['GEOMETRY']);assert geo['left']>=0 and geo['right']>=-1,geo
        assert h.evaluate('()=>{const b=document.querySelector(".native-editor [data-body]");return b.scrollWidth<=b.clientWidth+1}')
        h.screenshot(path=out/f'{engine}-behind-{w}.png');h.close()
    assert not ns['errors'],ns['errors']

ns['main'](exercise,engine)
print(engine,'passed; screenshots in',OUT)
