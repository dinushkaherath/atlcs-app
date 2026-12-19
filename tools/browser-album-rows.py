"""Shared album rows: photos show whole, in rows of equal height that fill the width, with a Square tiles option.
Also checks the three sizes, arrow keys across uneven rows, and that opening a tile leaves the size alone.
Optional arguments: an engine (chromium or webkit) and a screenshot folder."""
import os,socket,sqlite3,struct,subprocess,sys,tempfile,time,zlib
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

# Landscape, portrait, square, panorama and tall shapes, in several colors.
SHAPES=[(1600,1000),(900,1350),(1000,1000),(3000,800),(800,2400),(1600,1200),(1200,1600),(1500,1000),(1000,1500),(2000,1000)]
COLORS=[(230,120,60),(60,130,220),(90,180,110),(200,80,160),(240,200,70)]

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
        for width in (390,1200):
          c=browser.new_context(viewport={'width':width,'height':900},service_workers='block')
          c.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
          c.add_cookies([{'name':'acs_account','value':token,'url':base}])
          g=c.new_page();g.on('pageerror',lambda e:(errors.append(str(e)),print('PAGEERROR',e,flush=True)))
          g.goto(base+'/#home')
          files=[[w,h,list(png(w//10,h//10,COLORS[i%len(COLORS)]))] for i,(w,h) in enumerate(SHAPES)]
          album=g.evaluate("""async files=>{
            const {id}=await fetch('/api/albums',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({title:'Shapes'})}).then(r=>r.json());
            for(const [w,h,bytes] of files)await fetch('/api/albums/'+id+'/items?name=p.png&type=image/png&width='+w+'&height='+h,{method:'POST',headers:{'content-type':'image/png'},body:new Blob([new Uint8Array(bytes)])});
            return id;}""",files)
          g.goto(base+'/#albums/'+album)
          grid=g.locator('[data-grid]')
          expect(grid).to_have_attribute('data-layout','rows')
          expect(g.locator('.album-tile')).to_have_count(len(SHAPES))
          expect(g.locator('.album-tile img').first).to_have_class('is-loaded')
          def rows():
            g.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
            boxes=g.evaluate("""()=>{const grid=document.querySelector('.album-day .gallery-grid').getBoundingClientRect();
              return {left:grid.left,right:grid.right,tiles:[...document.querySelectorAll('.album-tile')].map(t=>{const r=t.getBoundingClientRect();return [r.left,r.top,r.width,r.height];})};}""")
            lines={}
            for t in boxes['tiles']: lines.setdefault(round(t[1]),[]).append(t)
            return boxes,[lines[k] for k in sorted(lines)]
          def check_rows(label):
            boxes,lines=rows()
            assert len(lines)>=2,(label,lines)
            for i,line in enumerate(lines):
              heights=[t[3] for t in line]
              assert max(heights)-min(heights)<1.5,(label,'uneven heights',line)
              # Every row but the last reaches the right edge.
              if i<len(lines)-1: assert abs(max(t[0]+t[2] for t in line)-boxes['right'])<1.5,(label,'short row',line)
            # Each tile keeps its photo's shape, within the limits for very tall and wide ones.
            for (w,h),t in zip(reversed(SHAPES),boxes['tiles']):
              want=min(2.4,max(.56,w/h))
              if t[3]<1: continue
              assert abs(t[2]/t[3]-want)<.04,(label,w,h,t)
            return lines
          lines=check_rows('medium')
          g.screenshot(path=str(OUT/f'{engine}-{width}-rows.png'),full_page=True)
          # Larger and smaller sizes change the row height.
          medium=lines[0][0][3]
          g.get_by_role('button',name='Larger tiles').click();taller=check_rows('large')[0][0][3]
          g.get_by_role('button',name='Smaller tiles').click();g.get_by_role('button',name='Smaller tiles').click()
          shorter=check_rows('small')[0][0][3]
          assert taller>medium>shorter,(taller,medium,shorter)
          g.get_by_role('button',name='Larger tiles').click()
          # Down arrow goes to a tile in the next row.
          first=g.locator('.album-tile button').first;first.focus();g.keyboard.press('ArrowDown')
          top=g.evaluate("()=>document.activeElement.getBoundingClientRect().top");first_top=first.bounding_box()['y']
          assert top>first_top+10,(top,first_top)
          # Opening a photo and closing it leaves the tile size as it was.
          g.locator('.album-tile button').nth(2).click()
          expect(g.locator('dialog.album-viewer[open]')).to_be_visible()
          g.get_by_role('button',name='Close').click()
          expect(grid).to_have_attribute('data-density','1')
          # Square tiles, remembered after a reload.
          g.get_by_role('button',name='Square tiles').click()
          expect(grid).to_have_attribute('data-layout','square')
          g.reload();expect(g.locator('[data-grid]')).to_have_attribute('data-layout','square')
          expect(g.get_by_role('button',name='Square tiles')).to_have_attribute('aria-pressed','true')
          sizes=g.evaluate("()=>[...document.querySelectorAll('.album-tile')].map(t=>{const r=t.getBoundingClientRect();return Math.abs(r.width-r.height);})")
          assert max(sizes)<1.5,sizes
          g.screenshot(path=str(OUT/f'{engine}-{width}-square.png'),full_page=True)
          g.get_by_role('button',name='Square tiles').click()
          expect(g.locator('[data-grid]')).to_have_attribute('data-layout','rows')
          c.close()
        browser.close()
    finally:
      p.terminate();p.wait()
  # WebKit reports the version check that a reload cancels as an access control failure.
  errors=[e for e in errors if not ('version.json' in e and 'access control checks' in e)]
  assert not errors,errors
  print(engine,'ok',OUT)

for engine in engines: run(engine)
