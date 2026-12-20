"""Shared albums: large photos get a display copy on upload; the viewer shows it first, zooming in past its detail
loads the original, and once a zoom rests the picture is laid out at its zoomed size so it is drawn sharp.
A photo uploaded before display copies existed gets one when its uploader opens it.
Optional arguments: an engine (chromium or webkit) and a screenshot folder."""
import os,re,socket,sqlite3,subprocess,sys,tempfile,time
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright,expect
ROOT=Path(__file__).resolve().parents[1]
engines=sys.argv[1:2] or ['chromium','webkit']
OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
# WebKit reports a request cut off by a page change (the app's update check) as a page error; the app handles it.
ns={'__file__':__file__};exec((ROOT/'tools/browser-library-history.py').read_text().split('\ndef exercise')[0],ns);member=ns['member']

# A 4000 × 3000 JPEG with fine detail, made in the page, dropped on the album.
DROP='''async({name,hue})=>{
  const c=document.createElement('canvas');c.width=4000;c.height=3000;const x=c.getContext('2d');
  x.fillStyle='hsl('+hue+',60%,50%)';x.fillRect(0,0,4000,3000);x.fillStyle='#fff';
  for(let i=0;i<4000;i+=8)x.fillRect(i,0,2,3000);
  const blob=await new Promise(r=>c.toBlob(r,'image/jpeg',.9));
  const dt=new DataTransfer();dt.items.add(new File([blob],name,{type:'image/jpeg',lastModified:Date.now()}));
  const at=document.body;
  for(const type of ['dragenter','dragover','drop'])at.dispatchEvent(new DragEvent(type,{dataTransfer:dt,bubbles:true,cancelable:true,clientX:200,clientY:300}));
}'''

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
      token=member(dbp,'Grace Kim')
      with sync_playwright() as pw:
        browser=getattr(pw,engine).launch()
        c=browser.new_context(viewport={'width':1200,'height':850},service_workers='block')
        c.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
        c.add_cookies([{'name':'acs_account','value':token,'url':base}])
        g=c.new_page();g.on('pageerror',lambda e:None if 'access control checks' in str(e) else (errors.append(str(e)),print('PAGEERROR',e,flush=True)))
        g.goto(base+'/#albums')
        g.get_by_role('button',name='New album').click()
        d=g.locator('dialog[open]');d.get_by_label('Album name').fill('Beach');d.get_by_role('button',name='Create album').click()
        expect(g.locator('dialog[open]')).to_contain_text('Your album is ready',timeout=15000)
        g.locator('dialog[open]').get_by_role('button',name='Done').click()
        expect(g.get_by_role('heading',name='Beach')).to_be_visible()
        g.evaluate(DROP,{'name':'one.jpg','hue':20})
        expect(g.locator('.album-tile')).to_have_count(1,timeout=30000)
        g.evaluate(DROP,{'name':'two.jpg','hue':200})
        expect(g.locator('.album-tile')).to_have_count(2,timeout=30000)
        expect(g.locator('[data-queue]')).to_contain_text('Added',timeout=15000)
        g.wait_for_timeout(1500)
        with sqlite3.connect(dbp) as db:
          rows=db.execute('SELECT name,display_key FROM shared_album_items ORDER BY name').fetchall()
          assert all(key for _,key in rows),rows
          # Pretend two.jpg was uploaded before display copies existed.
          db.execute("UPDATE shared_album_items SET display_key=NULL WHERE name='two.jpg'")
        g.reload();expect(g.locator('.album-tile')).to_have_count(2,timeout=15000)
        g.locator('.album-tile button[title="one.jpg"]').click()
        viewer=g.locator('dialog.album-viewer[open]');full=viewer.locator('.album-viewer-full')
        expect(full).to_have_class(re.compile('is-ready'),timeout=15000)
        expect(full).to_have_attribute('src',re.compile('size=display'))
        assert g.evaluate("()=>document.querySelector('.album-viewer-full').naturalWidth")==2560
        layer=lambda:g.evaluate("()=>{const l=document.querySelector('.album-zoom-layer');return {w:l.offsetWidth,t:l.style.transform}}")
        fit=layer()['w']
        # Zooming in past the copy's detail loads the original; at rest the layer is laid out larger, not just scaled.
        for _ in range(4):viewer.get_by_role('button',name='Zoom in').click();g.wait_for_timeout(120)
        expect(full).to_have_attribute('src',re.compile('^blob:'),timeout=15000)
        g.wait_for_timeout(700)
        rest=layer();assert rest['w']>fit*1.5,(fit,rest)
        assert g.evaluate("()=>document.querySelector('.album-viewer-full').naturalWidth")==4000
        box=viewer.locator('.album-zoom-frame').bounding_box()
        g.screenshot(path=str(OUT/(engine+'-zoomed.png')))
        # The picture stays where it was: its visual width is fit × zoom.
        scale=float(viewer.locator('[data-zoom-reset]').inner_text().rstrip('%'))/100
        drawn=g.evaluate("()=>document.querySelector('.album-zoom-layer').getBoundingClientRect().width")
        assert abs(drawn-fit*scale)<3,(drawn,fit,scale)
        viewer.locator('[data-zoom-reset]').click();g.wait_for_timeout(700)
        assert abs(layer()['w']-fit)<2,layer()
        # The older photo shows its original, and its uploader's device makes the missing display copy.
        g.keyboard.press('ArrowRight' if g.locator('.album-tile button').first.get_attribute('title')=='one.jpg' else 'ArrowLeft')
        expect(viewer.locator('[data-title]')).to_have_text('two.jpg')
        expect(full).to_have_class(re.compile('is-ready'),timeout=15000)
        expect(full).not_to_have_attribute('src',re.compile('size=display'))
        for _ in range(50):
          with sqlite3.connect(dbp) as db:
            if db.execute("SELECT display_key FROM shared_album_items WHERE name='two.jpg'").fetchone()[0]:break
          time.sleep(.2)
        else: raise AssertionError('no display copy was made for the older photo')
        browser.close()
    finally:
      p.terminate();p.wait()
  assert not errors,errors
  print(engine,'ok',OUT)

for engine in engines:run(engine)
