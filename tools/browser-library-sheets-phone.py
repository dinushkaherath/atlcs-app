"""On a phone a spreadsheet opens in Univer's mobile workbench: a finger drag scrolls instead of selecting, a double tap edits
a cell, and the tools drawer inserts rows. A touch tablet keeps the desktop workbench.
Optional arguments: an engine and a screenshot folder. WebKit cannot send touch drags, so only Chromium checks scrolling and double taps."""
import json,sqlite3,sys,tempfile,time
from pathlib import Path
engines=sys.argv[1:2] or ['chromium','webkit']
src=(Path(__file__).parent/'browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect\ndef f(')[0]
src=src.replace("dbp=Path(s,'hub.sqlite');","dbp=Path(s,'hub.sqlite');globals()['DB']=dbp;")
argv,sys.argv=sys.argv,sys.argv[:1];exec(src);sys.argv=argv
from playwright.sync_api import expect
OUT=Path(argv[2]) if len(argv)>2 else Path(tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)

def rows():return json.loads(sqlite3.connect(DB).execute("select content from staff_library where name='Retreat budget'").fetchone()[0])['rows']
def wait(test,what):
    for _ in range(100):
        value=rows()
        if test(value):return value
        time.sleep(.1)
    raise AssertionError(what+': '+json.dumps(value[:5]))

def check(engine):
    def f(page,base,ids,out):
        url=base+'/#team/coord/library/'+ids['Retreat budget']
        g=page(390,844,has_touch=True,is_mobile=True)
        g.goto(url)
        book=g.frame_locator('iframe[data-book]')
        tools=book.get_by_role('button',name='Open sheet tools')
        expect(tools).to_be_visible(timeout=30000);time.sleep(1.5)
        # Comments is an icon on a phone, so the whole file name fits.
        expect(g.get_by_role('button',name='Comments')).to_be_visible()
        assert g.evaluate("()=>{const h=document.querySelector('dialog[open] [data-title]');return h.scrollWidth<=h.clientWidth}"),'file name is cut off'
        g.screenshot(path=out/(engine+'-phone.png'))
        # Insert a row above A1 from the drawer: the data moves down one row.
        tools.tap();book.get_by_text('Row above',exact=True).tap()
        wait(lambda r:r[1][:2]==['Item','Cost'] and r[2][:2]==['Vans','1200'],'row not inserted')
        g.screenshot(path=out/(engine+'-inserted.png'))
        if engine=='chromium':
            box=g.locator('iframe[data-book]').bounding_box()
            cdp=g.context.new_cdp_session(g)
            def touch(kind,x=0,y=0):cdp.send('Input.dispatchTouchEvent',{'type':kind,'touchPoints':[] if kind=='touchEnd' else [{'x':x,'y':y}]})
            def tap(x,y):touch('touchStart',x,y);touch('touchEnd')
            # A drag scrolls: the first visible row is no longer row 1.
            x,y=box['x']+200,box['y']+450
            touch('touchStart',x,y)
            for i in range(1,13):touch('touchMove',x,y-25*i);time.sleep(.016)
            touch('touchEnd');time.sleep(1.2)
            g.screenshot(path=out/(engine+'-scrolled.png'))
            # Double tap the first visible cell in column A and type into it.
            cell=(box['x']+95,box['y']+125)
            tap(*cell);time.sleep(.08);tap(*cell);time.sleep(.8)
            expect(book.get_by_role('button',name='OK')).to_be_visible()
            g.keyboard.type('Phone edit');book.get_by_role('button',name='OK').tap()
            found=wait(lambda r:any(line and line[0]=='Phone edit' for line in r),'edit not saved')
            where=next(i for i,line in enumerate(found) if line and line[0]=='Phone edit')
            assert where>=8,'the grid did not scroll before the edit (row %d)'%(where+1)
            g.screenshot(path=out/(engine+'-edited.png'))
        g.context.close()
        # A touch tablet keeps the desktop workbench and its ribbon.
        t=page(820,1180,has_touch=True,is_mobile=engine=='chromium')
        t.goto(url);tb=t.frame_locator('iframe[data-book]')
        expect(tb.get_by_text('Formulas',exact=True)).to_be_visible(timeout=30000)
        expect(tb.get_by_role('button',name='Open sheet tools')).to_have_count(0)
        t.context.close()
    main(f,engine)

for engine in engines:
    check(engine);assert not errors,errors;print(engine,'Library sheets on a phone passed',flush=True)
