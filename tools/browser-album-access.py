"""Requesting access to a shared album: someone opening a link they were not added to asks to be let in,
the owner sees the request on the album, lets one person in (whose page then opens the album) and declines another.
Optional arguments: an engine (chromium or webkit) and a screenshot folder."""
import os,socket,sqlite3,subprocess,sys,tempfile,time
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright,expect
ROOT=Path(__file__).resolve().parents[1]
engines=sys.argv[1:2] or ['chromium','webkit']
OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
ns={'__file__':__file__};exec((ROOT/'tools/browser-library-history.py').read_text().split('\ndef exercise')[0],ns);member=ns['member']

def png(w,h,color):
    import struct,zlib
    raw=b''.join(b'\x00'+bytes(color)*w for _ in range(h))
    chunk=lambda t,d:struct.pack('>I',len(d))+t+d+struct.pack('>I',zlib.crc32(t+d)&0xffffffff)
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',w,h,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(raw))+chunk(b'IEND',b'')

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
      tokens={name:member(dbp,name) for name in ('Grace Kim','Daniel Reyes','Ruth Ong')}
      with sqlite3.connect(dbp) as db:
        db.execute("DELETE FROM account_roles WHERE user_id IN (SELECT user_id FROM profiles WHERE name<>'Grace Kim')")
        daniel=db.execute("SELECT user_id FROM profiles WHERE name='Daniel Reyes'").fetchone()[0]
      with sync_playwright() as pw:
        browser=getattr(pw,engine).launch()
        def page(name,width):
          c=browser.new_context(viewport={'width':width,'height':850},service_workers='block')
          c.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
          c.add_cookies([{'name':'acs_account','value':tokens[name],'url':base}])
          g=c.new_page();g.on('pageerror',lambda e:(errors.append(str(e)),print('PAGEERROR',e,flush=True)));return g
        for width in (390,1200):
          grace=page('Grace Kim',width);grace.goto(base+'/#home')
          ids=grace.evaluate("""async bytes=>{
            const post=(path,body,headers={})=>fetch('/api/albums'+path,{method:'POST',body,headers}).then(r=>r.json());
            const {id}=await post('',JSON.stringify({title:'Lake retreat'}),{'content-type':'application/json'});
            const {item}=await post('/'+id+'/items?name=lake.png&type=image/png&width=1600&height=1000',new Blob([new Uint8Array(bytes)]),{'content-type':'image/png'});
            return {album:id,item:item.id};
          }""",list(png(1600,1000,(40,120,200))))
          link=base+'/#albums/'+ids['album']+'/'+ids['item']
          # Daniel opens the shared link: no title is shown, only the request form.
          dan=page('Daniel Reyes',width);dan.goto(link)
          card=dan.locator('.album-access-request')
          expect(card).to_contain_text('You need access to this album')
          expect(dan.locator('body')).not_to_contain_text('Lake retreat')
          card.get_by_label('Message (optional)').fill('I was at the lake too')
          dan.screenshot(path=str(OUT/f'{engine}-{width}-ask.png'))
          card.get_by_role('button',name='Request access').click()
          expect(card).to_contain_text('Request sent')
          dan.reload();expect(dan.locator('.album-access-request')).to_contain_text('Request sent')
          # Ruth asks too.
          ruth=page('Ruth Ong',width);ruth.goto(link)
          ruth.locator('.album-access-request').get_by_role('button',name='Request access').click()
          expect(ruth.locator('.album-access-request')).to_contain_text('Request sent')
          # Grace sees both requests on the album and a notification.
          grace.goto(base+'/#albums/'+ids['album'])
          requests=grace.locator('[data-requests]')
          expect(requests).to_contain_text('2 people asked to see this album')
          expect(requests).to_contain_text('I was at the lake too')
          grace.screenshot(path=str(OUT/f'{engine}-{width}-requests.png'))
          dan_row=requests.locator('li',has_text='Daniel Reyes')
          dan_row.get_by_label('Access for Daniel Reyes').select_option('contributor')
          dan_row.get_by_role('button',name='Let in').click()
          expect(requests).to_contain_text('1 person asked')
          requests.locator('li',has_text='Ruth Ong').get_by_role('button',name='Decline').click()
          grace.locator('dialog[open]').filter(has_text='Decline Ruth').get_by_role('button',name='Decline').click()
          expect(requests).to_be_hidden()
          # Daniel's waiting page opens the album on its next check, at the shared photo, and he can upload.
          dan.evaluate("()=>document.dispatchEvent(new Event('visibilitychange'))")
          expect(dan.locator('dialog.album-viewer[open]')).to_be_visible()
          dan.locator('dialog.album-viewer[open]').get_by_role('button',name='Close').click()
          expect(dan.locator('.page-heading h1, h1').first).to_have_text('Lake retreat')
          expect(dan.locator('.album-view-only')).to_have_count(0)
          # Ruth sees that the request was declined and cannot ask again yet.
          ruth.reload()
          expect(ruth.locator('.album-access-request')).to_contain_text('Your request was declined')
          expect(ruth.get_by_role('button',name='Request access')).to_have_count(0)
          # A deleted or unknown album is still just unavailable.
          ruth.goto(base+'/#albums/00000000-0000-4000-8000-000000000000')
          expect(ruth.locator('body')).to_contain_text('This album is unavailable')
          grace.context.close();dan.context.close();ruth.context.close()
        browser.close()
    finally:
      p.terminate();p.wait()
  # WebKit reports the version check that a reload cancels as an access control failure.
  errors=[e for e in errors if not ('version.json' in e and 'access control checks' in e)]
  assert not errors,errors
  print(engine,'ok',OUT)

for engine in engines: run(engine)
