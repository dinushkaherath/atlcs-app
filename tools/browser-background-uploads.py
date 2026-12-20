"""Library uploads and shared glimmers keep going after leaving the Library: leaving asks to continue in the background or cancel, other
Library folders do not ask, and a tray shows progress elsewhere. Optional arguments: an engine and a screenshot folder."""
import struct,sys,tempfile,zlib
def png(w,h,color=(80,140,220)):
    raw=b''.join(b'\x00'+bytes(color)*w for _ in range(h))
    chunk=lambda t,d:struct.pack('>I',len(d))+t+d+struct.pack('>I',zlib.crc32(t+d)&0xffffffff)
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',w,h,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(raw))+chunk(b'IEND',b'')
from pathlib import Path
engines=sys.argv[1:2] or ['chromium','webkit'];OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
src=(Path(__file__).parent/'browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect\ndef f(')[0]
argv,sys.argv=sys.argv,sys.argv[:1];exec(src);sys.argv=argv
from playwright.sync_api import expect
OUT=Path(argv[2]) if len(argv)>2 else OUT
def f(page,base,ids,out):
    for width in (390,1200):
        g=page(width,t=0 if width==390 else 1);held=[]
        # Uploads wait here until the test lets them through, so they are still running when the page is left.
        def hold(route):
            if route.request.method=='POST' and 'multipart/form-data' in (route.request.headers.get('content-type') or ''):held.append(route)
            else:route.continue_()
        g.route('**/api/staff/library',hold);n=' %d'%width
        folder=base+'/#team/coord/library/'+ids['Campus outreach']
        g.goto(folder);row=lambda t:g.locator('.library-item').filter(has_text=t)
        status=g.locator('.library-main [role=status]').first;tray=g.locator('.upload-tray');leave=g.locator('dialog[data-upload-leave]')
        expect(g.locator('[data-storage]')).not_to_contain_text('Checking',timeout=20000)
        def send(name):
            with g.expect_file_chooser() as fc:
                g.get_by_role('button',name='New',exact=True).click();g.get_by_role('menuitem',name='Upload files').click()
            fc.value.set_files([{'name':name,'mimeType':'text/plain','buffer':b'hello '+name.encode()}])
            expect(status).to_contain_text('Uploading 1 of 1 · '+name)
            for _ in range(100):
                if held:break
                g.wait_for_timeout(50)
            assert held,'upload did not start'
        def release():
            while held:
                r=held.pop(0)
                try:r.continue_()
                except Exception:pass
        # Moving to another Library folder does not ask, and the upload keeps reporting there.
        send('Minutes'+n+'.txt')
        g.locator('.library-place nav a').first.click();expect(g.locator('.library-place')).not_to_contain_text('Campus outreach')
        expect(leave).to_have_count(0);expect(status).to_contain_text('Uploading 1 of 1 · Minutes'+n+'.txt');expect(tray).to_be_hidden()
        # Leaving asks. Closing the question stays in the Library.
        g.evaluate("location.hash='#home'");expect(leave).to_be_visible()
        expect(leave).to_contain_text('An upload is still running.');g.screenshot(path=out/('leave-%d.png'%width))
        g.keyboard.press('Escape');expect(leave).to_have_count(0);assert '#team/coord/library' in g.url,g.url
        # Continue in background: the tray follows the upload on Home until it finishes.
        g.evaluate("location.hash='#home'");leave.get_by_role('button',name='Continue in background').click()
        expect(g).to_have_url(base+'/#home');expect(tray).to_be_visible();expect(tray).to_contain_text('Uploading 1 of 1 · Minutes'+n+'.txt')
        g.screenshot(path=out/('tray-%d.png'%width))
        box=tray.bounding_box();assert box['x']>=0 and box['x']+box['width']<=width,box
        # Pressing the tray row goes back to the folder the upload started in, which shows it again.
        tray.locator('[data-open]').first.click();expect(g).to_have_url(folder);expect(tray).to_be_hidden()
        expect(status).to_contain_text('Uploading 1 of 1 · Minutes'+n+'.txt');expect(leave).to_have_count(0)
        release();expect(status).to_contain_text('Upload complete.',timeout=10000)
        expect(row('Minutes'+n+'.txt').first).to_be_visible(timeout=20000)
        # Cancel stops it: nothing is made.
        send('Cancel me'+n+'.txt')
        g.evaluate("location.hash='#home'");leave.get_by_role('button',name='Cancel upload').click()
        expect(g).to_have_url(base+'/#home');expect(tray).to_contain_text('cancelled');release()
        g.goto(folder);expect(row('Minutes'+n+'.txt').first).to_be_visible(timeout=20000);g.wait_for_timeout(500);expect(row('Cancel me'+n+'.txt')).to_have_count(0)
        # The tray's own Cancel button stops an upload too.
        send('Tray cancel'+n+'.txt');g.evaluate("location.hash='#home'");leave.get_by_role('button',name='Continue in background').click()
        tray.get_by_role('button',name='Cancel Uploading Tray cancel'+n+'.txt').click()
        # It asks first: closing the question keeps the upload going, and Cancel upload stops it.
        ask=g.locator('dialog[data-action-dialog]');ask.get_by_role('button',name='Cancel',exact=True).click();expect(ask).to_have_count(0);expect(tray).not_to_contain_text('Tray cancel'+n+'.txt cancelled')
        tray.get_by_role('button',name='Cancel Uploading Tray cancel'+n+'.txt').click();ask.get_by_role('button',name='Cancel upload').click();expect(tray).to_contain_text('Tray cancel'+n+'.txt cancelled');release()
        assert g.evaluate('document.documentElement.scrollWidth<=innerWidth')
        # A glimmer being shared keeps going after leaving the composer, and the tray says when it is shared.
        shares=[]
        g.route('**/api/glimmers',lambda route:shares.append(route) if route.request.method=='POST' else route.continue_())
        g.goto(base+'/#new-glimmer');g.locator('input[name=album]').set_input_files(files=[{'name':'sky.png','mimeType':'image/png','buffer':png(320,480)}])
        g.get_by_role('button',name='Share glimmer').click()
        for _ in range(100):
            if shares:break
            g.wait_for_timeout(50)
        assert shares,'glimmer upload did not start'
        expect(g.locator('[data-status]')).to_contain_text('Sharing glimmer')
        g.evaluate("location.hash='#home'");leave.get_by_role('button',name='Continue in background').click()
        expect(g).to_have_url(base+'/#home');expect(tray).to_contain_text('Sharing glimmer')
        shares.pop().continue_();expect(tray).to_contain_text('Glimmer shared.',timeout=15000)
    assert not errors,errors
for engine in engines:
    main(f,engine);print(engine,'background uploads passed',flush=True)
