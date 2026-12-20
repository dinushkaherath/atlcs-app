import re
"""Staff create a shared album, add people, and only those given upload access can add photos.
Optional arguments: an engine (chromium or webkit) and a screenshot folder."""
import os,re,socket,sqlite3,struct,subprocess,sys,tempfile,time,zlib
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright,expect
ROOT=Path(__file__).resolve().parents[1]
engines=sys.argv[1:2] or ['chromium','webkit']
OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
ns={'__file__':__file__};exec((ROOT/'tools/browser-library-history.py').read_text().split('\ndef exercise')[0],ns);member=ns['member']

def png(w,h,color):
    raw=b''.join(b'\x00'+bytes(color)*w for _ in range(h))
    chunk=lambda t,d:struct.pack('>I',len(d))+t+d+struct.pack('>I',zlib.crc32(t+d)&0xffffffff)
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',w,h,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(raw))+chunk(b'IEND',b'')

def with_exif(jpeg):
    # Little-endian TIFF: IFD0 with Make, Model and the Exif IFD pointer; Exif IFD with DateTimeOriginal.
    make,model,taken=b'Apple\0',b'iPhone 15\0',b'2026:10:03 09:15:00\0'
    ifd0=8;ifd0_size=2+3*12+4;exif=ifd0+ifd0_size;exif_size=2+12+4;data=exif+exif_size
    entry=lambda tag,kind,count,value:struct.pack('<HHII',tag,kind,count,value)
    tiff=b'II*\0'+struct.pack('<I',ifd0)
    tiff+=struct.pack('<H',3)+entry(0x010F,2,len(make),data)+entry(0x0110,2,len(model),data+len(make))+entry(0x8769,4,1,exif)+struct.pack('<I',0)
    tiff+=struct.pack('<H',1)+entry(0x9003,2,len(taken),data+len(make)+len(model))+struct.pack('<I',0)
    tiff+=make+model+taken
    segment=b'Exif\0\0'+tiff
    return jpeg[:2]+b'\xff\xe1'+struct.pack('>H',len(segment)+2)+segment+jpeg[2:]

def run(engine):
  errors=[]
  with tempfile.TemporaryDirectory() as s:
    k=socket.socket();k.bind(('127.0.0.1',0));port=str(k.getsockname()[1]);k.close()
    base='http://127.0.0.1:'+port;dbp=Path(s,'hub.sqlite');log=open(Path(s,'log'),'w+')
    p=subprocess.Popen(['node','scripts/preview.mjs'],cwd=ROOT,env={**os.environ,'ATLCS_PREVIEW_DB':str(dbp),'ATLCS_PORT':port},stdout=log,stderr=log)
    try:
      for _ in range(150):
        try: urlopen(base+'/version.json',timeout=1);break
        except OSError: time.sleep(.1)
      tokens={name:member(dbp,name) for name in ('Grace Kim','Daniel Reyes','Sam Lee','Outside Person')}
      with sqlite3.connect(dbp) as db:
        # Only Grace is on staff; the others are ordinary community members.
        db.execute("DELETE FROM account_roles WHERE user_id IN (SELECT user_id FROM profiles WHERE name<>'Grace Kim')")
      with sync_playwright() as pw:
        browser=getattr(pw,engine).launch()
        iphone='Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
        def page(name,width,phone=False):
          c=browser.new_context(viewport={'width':width,'height':850},service_workers='block',**({'user_agent':iphone,'has_touch':True} if phone else {}))
          if phone:
            # The share sheet is replaced with a recorder of the files it was given.
            c.add_init_script("window.shared=[];navigator.canShare=d=>Boolean(d&&d.files&&d.files.every(f=>f instanceof File));navigator.share=async d=>{window.shared.push(d.files.map(f=>({name:f.name,type:f.type,size:f.size})));}")
          c.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
          c.add_cookies([{'name':'acs_account','value':tokens[name],'url':base}])
          g=c.new_page();g.on('pageerror',lambda e:(errors.append(str(e)),print('PAGEERROR',e,flush=True)));return g
        for width in (390,1200):
          title='Fall retreat %d'%width
          g=page('Grace Kim',width);g.goto(base+'/#albums')
          g.get_by_role('button',name='New album').click()
          d=g.locator('dialog[open]');d.get_by_label('Album name').fill(title);d.get_by_label('Description (optional)').fill('Everyone’s photos from the weekend')
          d.get_by_role('button',name='Create album').click()
          # The new album opens with People and access, ready to add uploaders.
          people=g.locator('dialog[open]');expect(people).to_contain_text('Your album is ready',timeout=15000)
          for who,role in (('Daniel','contributor'),('Sam','viewer')):
            people.get_by_label('Name or email address').fill(who)
            people.locator('.library-share-results button').first.click()
            people.locator('.album-chosen select').select_option(role);people.get_by_role('button',name='Add',exact=True).click()
            expect(people.locator('[data-people]')).to_contain_text(who)
          g.screenshot(path=OUT/('people-%s-%d.png'%(engine,width)))
          people.get_by_role('button',name='Done').click()
          expect(g.get_by_role('heading',name=title)).to_be_visible()
          album=g.url.split('#albums/')[1]
          # The contributor uploads photos and sees them at once.
          # The "shared an album with you" notice opens the album.
          d2=page('Daniel Reyes',width);d2.goto(base+'/#notifications')
          d2.get_by_text('Grace Kim shared an album with you').first.click(timeout=15000)
          d2.wait_for_url('**/#albums/'+album,timeout=15000);expect(d2.get_by_role('heading',name=title)).to_be_visible(timeout=15000)
          # A real JPEG from the browser, with camera and date-taken EXIF data added.
          camera=with_exif(bytes(d2.evaluate('''async()=>{const c=document.createElement('canvas');c.width=1600;c.height=1200;const x=c.getContext('2d');
            const g=x.createLinearGradient(0,0,1600,1200);g.addColorStop(0,'#f6b26b');g.addColorStop(1,'#3d85c6');x.fillStyle=g;x.fillRect(0,0,1600,1200);
            const b=await new Promise(r=>c.toBlob(r,'image/jpeg',.9));return [...new Uint8Array(await b.arrayBuffer())];}''')))
          # Add photos and videos floats in the bottom-right corner, above the tabs.
          add=d2.get_by_role('button',name='Add photos and videos');expect(add).to_be_visible()
          box=add.bounding_box();nav=d2.locator('nav').last.bounding_box()
          assert abs(box['width']-box['height'])<2 and box['width']<70 and add.inner_text().strip()=='',box
          assert box['x']+box['width']>width-40 and box['y']+box['height']<=nav['y'] and box['y']>850-200,(box,nav)
          d2.screenshot(path=OUT/('add-button-%s-%d.png'%(engine,width)))
          with d2.expect_file_chooser() as chooser: add.click()
          chooser.value.set_files([{'name':'sunrise.png','mimeType':'image/png','buffer':png(640,480,(240,170,60))},
                                   {'name':'lake.png','mimeType':'image/png','buffer':png(480,640,(40,110,200))},
                                   {'name':'IMG_2041.jpg','mimeType':'image/jpeg','buffer':camera},
                                   {'name':'notes.txt','mimeType':'text/plain','buffer':b'hello'}])
          expect(d2.locator('.album-tile')).to_have_count(3,timeout=20000)
          expect(d2.locator('[data-queue]')).to_contain_text('Added 3 items')
          expect(d2.get_by_role('heading',name='Today')).to_be_visible()
          expect(d2.locator('[data-queue]')).to_contain_text('notes.txt')
          d2.screenshot(path=OUT/('contributor-%s-%d.png'%(engine,width)))
          # The device-made preview is stored with each upload.
          with sqlite3.connect(dbp) as db:
            assert db.execute('SELECT count(*) FROM shared_album_items WHERE album_id=? AND thumb_key IS NOT NULL',(album,)).fetchone()[0]==3
            exif_id,camera_name=db.execute("SELECT id,camera FROM shared_album_items WHERE name='IMG_2041.jpg' AND album_id=?",(album,)).fetchone()
            assert camera_name=='Apple iPhone 15',camera_name
          # The uploader opens their photo: details show the camera and date taken, and the caption saves.
          d2.locator('.album-tile[data-item="%s"] button'%exif_id).click()
          viewer=d2.locator('dialog.album-viewer[open]');expect(viewer).to_be_visible()
          expect(viewer.locator('.album-viewer-details')).to_contain_text('Apple iPhone 15')
          expect(viewer.locator('.album-viewer-details')).to_contain_text('2026')
          expect(viewer.locator('.album-viewer-details')).to_contain_text('1600 × 1200')
          expect(viewer.locator('.album-viewer-full')).to_be_visible(timeout=15000)
          viewer.get_by_label('Caption').fill('Sunrise at the lake');viewer.get_by_role('button',name='Save caption').click()
          expect(viewer.get_by_label('Caption')).to_have_value('Sunrise at the lake')
          expect(viewer.get_by_role('button',name='Save caption')).to_be_hidden()
          assert d2.url.endswith('/'+exif_id),d2.url
          d2.screenshot(path=OUT/('item-%s-%d.png'%(engine,width)))
          viewer.get_by_role('button',name='Close').click();expect(viewer).to_have_count(0)
          d2.wait_for_function('a=>location.hash==="#albums/"+a',arg=album,timeout=5000)
          # The viewer sees the photos but cannot upload, and can open the full photo.
          v=page('Sam Lee',width);v.goto(base+'/#albums')
          expect(v.locator('.album-card').filter(has_text=title)).to_contain_text('View only')
          v.locator('.album-card').filter(has_text=title).click()
          expect(v.locator('.album-tile')).to_have_count(3,timeout=15000)
          expect(v.get_by_role('button',name='Add photos and videos')).to_have_count(0)
          # Tiles fill the width in rows, the day heading counts them, and the tile size changes and is kept.
          expect(v.locator('.album-day-head')).to_contain_text('3 items')
          tile_width=v.locator('.album-tile').first.bounding_box()['width']
          assert tile_width>width/6,tile_width
          v.get_by_role('button',name='Larger tiles').click();expect(v.locator('[data-grid]')).to_have_attribute('data-density','0')
          v.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
          assert v.locator('.album-tile').first.bounding_box()['width']>tile_width*1.15
          v.screenshot(path=OUT/('grid-large-%s-%d.png'%(engine,width)))
          v.get_by_role('button',name='Smaller tiles').click();v.get_by_role('button',name='Smaller tiles').click()
          expect(v.locator('[data-grid]')).to_have_attribute('data-density','2');expect(v.get_by_role('button',name='Smaller tiles')).to_be_disabled()
          v.reload();expect(v.locator('[data-grid]')).to_have_attribute('data-density','2',timeout=15000)
          v.get_by_role('button',name='Larger tiles').click()
          expect(v.locator('.album-hero-cover img')).to_be_visible()
          v.screenshot(path=OUT/('grid-%s-%d.png'%(engine,width)))
          v.locator('.album-tile button').first.click();viewer=v.locator('dialog.album-viewer[open]')
          expect(viewer.locator('[data-position]')).to_have_text('1 of 3')
          expect(viewer.locator('.album-viewer-who')).to_contain_text('Daniel Reyes')
          expect(viewer.get_by_label('Caption')).to_have_count(0)
          expect(viewer.get_by_role('button',name='Remove from album')).to_have_count(0)
          v.keyboard.press('ArrowRight');expect(viewer.locator('[data-position]')).to_have_text('2 of 3')
          v.screenshot(path=OUT/('viewer-photo-%s-%d.png'%(engine,width)))
          # Zoom: the keyboard and a double click zoom in, Escape first returns to fit, then closes.
          layer=viewer.locator('[data-layer]')
          # The zoom shown: the layer's transform holds only part of it once the zoom rests (the rest is its laid-out size).
          scale=lambda:v.evaluate("()=>parseFloat(document.querySelector('dialog.album-viewer [data-zoom-reset]').textContent)/100")
          expect(viewer.locator('.album-viewer-full')).to_have_class(re.compile('is-ready'),timeout=15000)
          v.keyboard.press('+');v.wait_for_timeout(400);assert scale()>1.4,scale()
          expect(viewer.locator('.album-zoom-frame')).to_have_class(re.compile('is-zoomed'))
          v.screenshot(path=OUT/('viewer-zoom-%s-%d.png'%(engine,width)))
          v.keyboard.press('Escape');v.wait_for_timeout(400);assert abs(scale()-1)<.01,scale();expect(viewer).to_be_visible()
          box=viewer.locator('.album-zoom-frame').bounding_box();cx,cy=box['x']+box['width']/2,box['y']+box['height']/2
          v.mouse.dblclick(cx,cy);v.wait_for_timeout(400);assert scale()>1.9,scale()
          v.keyboard.press('0');v.wait_for_timeout(400);assert abs(scale()-1)<.01
          # Dragging sideways moves to the next item; the strip of thumbnails jumps to any item.
          v.wait_for_timeout(350)
          v.mouse.move(cx+120,cy);v.mouse.down();v.mouse.move(cx,cy,steps=4);v.mouse.move(cx-140,cy,steps=4);v.mouse.up()
          expect(viewer.locator('[data-position]')).to_have_text('3 of 3')
          viewer.locator('[data-strip] button').first.click();expect(viewer.locator('[data-position]')).to_have_text('1 of 3')
          expect(viewer.locator('[data-strip] button').first).to_have_attribute('aria-current','true')
          v.keyboard.press('Escape');expect(viewer).to_have_count(0)
          # A link to one item opens it directly, with the caption its uploader wrote.
          v.goto(base+'/#home');v.goto(base+'/#albums/'+album+'/'+exif_id)
          expect(v.locator('dialog.album-viewer[open] .album-viewer-caption-text')).to_have_text('Sunrise at the lake',timeout=15000)
          v.keyboard.press('Escape')
          assert v.evaluate('document.documentElement.scrollWidth<=innerWidth')
          if width==390:
            # On an iPhone, Save to Photos hands the original file to the share sheet (Save Image).
            ph=page('Sam Lee',width,phone=True);ph.goto(base+'/#albums/'+album+'/'+exif_id)
            pv=ph.locator('dialog.album-viewer[open]')
            expect(pv.locator('.album-viewer-full')).to_have_attribute('src',re.compile('^blob:'),timeout=15000)
            expect(pv.get_by_role('link',name='Save to Photos')).to_be_visible()
            pv.get_by_role('button',name='Save to Photos').click()
            ph.wait_for_function('window.shared.length===1')
            assert ph.evaluate('window.shared[0]')==[{'name':'IMG_2041.jpg','type':'image/jpeg','size':len(camera)}],ph.evaluate('window.shared')
            expect(pv.get_by_role('link',name='Download to Files')).to_be_visible()
            ph.screenshot(path=OUT/('save-photos-%s.png'%engine))
            ph.keyboard.press('Escape');expect(pv).to_have_count(0)
            # Several at once: the first tap fetches them, the second opens one share sheet.
            ph.get_by_role('button',name='Select').click()
            for button in ph.locator('.album-tile button').all()[:2]:button.click()
            bar=ph.locator('[data-selection]');bar.get_by_role('button',name='Save to Photos').click()
            expect(bar.get_by_role('button',name='Tap to save 2 to Photos')).to_be_visible(timeout=15000)
            ph.screenshot(path=OUT/('save-selected-%s.png'%engine))
            bar.get_by_role('button',name='Tap to save 2 to Photos').click()
            ph.wait_for_function('window.shared.length===2')
            assert len(ph.evaluate('window.shared[1]'))==2
            expect(bar.get_by_role('button',name='Save to Photos')).to_be_visible()
            ph.context.close()
          # Someone who was not added cannot open it, and is offered Request access instead (tools/browser-album-access.py).
          o=page('Outside Person',width);o.goto(base+'/#albums/'+album)
          expect(o.get_by_role('button',name='Request access')).to_be_visible(timeout=15000)
          expect(o.locator('.album-tile')).to_have_count(0)
          # The contributor removes one of their own photos with Select.
          d2.get_by_role('button',name='Select').click();d2.locator('.album-tile button').first.click()
          d2.get_by_role('button',name='Remove',exact=True).click();d2.locator('dialog[open]').last.get_by_role('button',name='Remove').click()
          expect(d2.locator('.album-tile')).to_have_count(2,timeout=15000)
          # The owner's list shows the album with its cover.
          expect(g.get_by_role('button',name='Add photos and videos')).to_be_visible()
          g.get_by_role('link',name='Back to Shared albums').click()
          expect(g.get_by_role('button',name='Add photos and videos')).to_have_count(0)
          g.goto(base+'/#albums');card=g.locator('.album-card').filter(has_text=title)
          expect(card).to_contain_text('2 items');expect(card.locator('img')).to_be_visible()
          g.screenshot(path=OUT/('list-%s-%d.png'%(engine,width)))
          # Leaving the album during an upload asks; it keeps going in the background, with progress in the tray,
          # and the album shows the same queue on return.
          held=[]
          def hold(route):
            if route.request.method=='POST' and route.request.url.split('?')[0].endswith('/items'):held.append(route)
            else:route.continue_()
          d2.route('**/api/albums/**',hold)
          with d2.expect_file_chooser() as chooser: d2.get_by_role('button',name='Add photos and videos').click()
          chooser.value.set_files([{'name':'trail.png','mimeType':'image/png','buffer':png(320,240,(90,160,90))}])
          for _ in range(100):
            if held:break
            d2.wait_for_timeout(50)
          assert held,'album upload did not start'
          d2.evaluate("location.hash='#albums'");leave=d2.locator('dialog[data-upload-leave]');expect(leave).to_be_visible()
          leave.get_by_role('button',name='Continue in background').click()
          tray=d2.locator('.upload-tray');expect(tray).to_contain_text('Adding 1 of 1 to '+title)
          d2.screenshot(path=OUT/('album-tray-%s-%d.png'%(engine,width)))
          d2.evaluate("location.hash='#albums/"+album+"'");expect(d2.locator('[data-queue]')).to_contain_text('Adding 1 of');expect(tray).to_be_hidden()
          for r in held:r.continue_()
          d2.unroute('**/api/albums/**')
          expect(d2.locator('.album-tile')).to_have_count(2,timeout=20000);expect(d2.locator('[data-queue]')).to_contain_text(re.compile(r'Added \d+ items'))
          for x in (g,d2,v,o):x.context.close()
        browser.close()
    finally: p.terminate();p.wait(5)
  # WebKit reports the version check that a reload cancels as an access control failure.
  errors=[e for e in errors if not ('version.json' in e and 'access control checks' in e)]
  assert not errors,errors

for engine in engines:
  run(engine);print(engine,'shared albums passed',flush=True)
print('Screenshots:',OUT)
