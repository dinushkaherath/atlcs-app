"""Archiving a shared album to Google Drive from Album settings: the owner sees that Drive must be connected first,
then archives the album (with confirmation), sees its progress and the Archived note, and can stop archiving.
Moving the files and opening them from Drive are covered by tests/album-drive.test.mjs.
Google is a local stand-in (tools/fake-google-drive.mjs). Optional arguments: an engine and a screenshot folder."""
import os,socket,sqlite3,subprocess,sys,tempfile,time
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright,expect
ROOT=Path(__file__).resolve().parents[1]
engines=sys.argv[1:2] or ['chromium','webkit']
OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
ns={'__file__':__file__};exec((ROOT/'tools/browser-library-history.py').read_text().split('\ndef exercise')[0],ns);member=ns['member']
JPEG=bytes([0xff,0xd8,0xff,0xe0,0,16])+bytes(4000)

def free_port():
  k=socket.socket();k.bind(('127.0.0.1',0));port=k.getsockname()[1];k.close();return port

def run(engine):
  errors=[]
  with tempfile.TemporaryDirectory() as s:
    gport=free_port();google=subprocess.Popen(['node',str(ROOT/'tools/fake-google-drive.mjs'),str(gport)],stdout=subprocess.DEVNULL)
    port=str(free_port());base='http://127.0.0.1:'+port;dbp=Path(s,'hub.sqlite');log=open(Path(s,'log'),'w+')
    p=subprocess.Popen(['node','scripts/preview.mjs'],cwd=ROOT,stdout=log,stderr=log,env={**os.environ,'ATLCS_PREVIEW_DB':str(dbp),'ATLCS_PORT':port,
      'ACS_DRIVE_TEST_GOOGLE':'http://127.0.0.1:%d'%gport,'ACS_DRIVE_CLIENT_ID':'client','ACS_DRIVE_CLIENT_SECRET':'secret'})
    try:
      for _ in range(150):
        try: urlopen(base+'/version.json',timeout=1);break
        except OSError: time.sleep(.1)
      tokens={name:member(dbp,name) for name in ('Grace Kim','Daniel Reyes')}
      with sqlite3.connect(dbp) as db:
        db.execute("DELETE FROM account_roles WHERE user_id IN (SELECT user_id FROM profiles WHERE name<>'Grace Kim')")
        grace=db.execute("SELECT user_id FROM profiles WHERE name='Grace Kim'").fetchone()[0]
        daniel=db.execute("SELECT user_id FROM profiles WHERE name='Daniel Reyes'").fetchone()[0]
        # Grace is an administrator too, so she can connect Google Drive.
        db.execute('INSERT OR IGNORE INTO media_admins VALUES (?)',(grace,))
      with sync_playwright() as pw:
        browser=getattr(pw,engine).launch()
        def page(name,width):
          c=browser.new_context(viewport={'width':width,'height':850},service_workers='block')
          c.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
          c.add_cookies([{'name':'acs_account','value':tokens[name],'url':base}])
          g=c.new_page();g.on('pageerror',lambda e:(errors.append(str(e)),print('PAGEERROR',e,flush=True)));return g
        connected=False
        for width in (390,1200):
          owner=page('Grace Kim',width);owner.goto(base+'/#home')
          album=owner.evaluate("""async ([daniel,bytes])=>{
            const {id}=await fetch('/api/albums',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({title:'Spring trip'})}).then(r=>r.json());
            await fetch('/api/albums/'+id+'/people',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({people:[{userId:daniel,role:'manager'}],notify:false})});
            await fetch('/api/albums/'+id+'/items?name=Beach.jpg&type=image/jpeg&width=40&height=30',{method:'POST',headers:{'content-type':'image/jpeg'},body:new Blob([new Uint8Array(bytes)])});
            return id;
          }""",[daniel,list(JPEG)])
          owner.goto(base+'/#albums/'+album)
          owner.get_by_role('button',name='Album settings').click()
          dialog=owner.locator('dialog[open]').filter(has_text='Album settings')
          section=dialog.locator('[data-archive-section]')
          if not connected:
            # Without Google Drive there is nothing to press, only what to do.
            expect(section).to_contain_text('connect Google Drive from the Team Library storage panel')
            expect(section.get_by_role('button',name='Archive to Google Drive')).to_have_count(0)
            dialog.get_by_role('button',name='Cancel').click()
            owner.goto(base+'/api/staff/library?drive=connect')
            owner.wait_for_url(lambda url:'drive=connected' in url,timeout=15000)
            connected=True
            # The app may reload itself after the redirect; continue in a fresh page.
            owner.context.close();owner=page('Grace Kim',width);owner.goto(base+'/#albums/'+album)
            dialog=owner.locator('dialog[open]').filter(has_text='Album settings');section=dialog.locator('[data-archive-section]')
            owner.get_by_role('button',name='Album settings').click()
          expect(section).to_contain_text('in a folder named after the album with an album.csv')
          section.get_by_role('button',name='Archive to Google Drive').click()
          ask=owner.locator('dialog[open]').filter(has_text='Move the original photos and videos')
          expect(ask).to_contain_text('“Spring trip”');ask.get_by_role('button',name='Archive').click()
          expect(section).to_contain_text('Moving 1 more photo or video to Google Drive.',timeout=10000)
          expect(section.get_by_role('button',name='Stop archiving')).to_be_visible()
          expect(owner.locator('[data-meta]')).to_contain_text('Archived in Google Drive')
          owner.screenshot(path=str(OUT/f'{engine}-{width}-archiving.png'))
          # A manager who is not the owner sees the progress but cannot stop it.
          dan=page('Daniel Reyes',width);dan.goto(base+'/#albums/'+album)
          dan.get_by_role('button',name='Album settings').click()
          ds=dan.locator('dialog[open] [data-archive-section]')
          expect(ds).to_contain_text('Moving 1 more photo or video')
          expect(ds.get_by_role('button',name='Stop archiving')).to_have_count(0)
          dan.context.close()
          section.get_by_role('button',name='Stop archiving').click()
          owner.locator('dialog[open]').filter(has_text='Stop archiving “Spring trip”').get_by_role('button',name='Stop archiving').click()
          expect(section.get_by_role('button',name='Archive to Google Drive')).to_be_visible(timeout=10000)
          expect(owner.locator('[data-meta]')).not_to_contain_text('Archived')
          owner.context.close()
        browser.close()
      # WebKit reports the app's version check as an access-control error when a page closes during it (known, also in browser-library-organize.py).
      errors=[e for e in errors if 'version.json due to access control checks' not in e]
      assert not errors,errors
      print(engine,'album archive passed; screenshots in',OUT)
    finally:
      p.terminate();google.terminate()

for engine in engines:run(engine)
