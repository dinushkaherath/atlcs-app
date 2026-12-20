"""Editing a shared album item's details: the uploader changes the file name, date taken and camera,
the original details stay listed and can be restored, and viewers cannot edit.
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
      tokens={name:member(dbp,name) for name in ('Grace Kim','Daniel Reyes')}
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
          ids=grace.evaluate("""async ([daniel,bytes])=>{
            const post=(path,body,headers={})=>fetch('/api/albums'+path,{method:'POST',body,headers}).then(r=>r.json());
            const {id}=await post('',JSON.stringify({title:'Retreat'}),{'content-type':'application/json'});
            await fetch('/api/albums/'+id+'/people',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({people:[{userId:daniel,role:'viewer'}],notify:false})});
            const taken=Date.UTC(2026,9,3,13,15);
            const {item}=await post('/'+id+'/items?name=IMG_4021.png&type=image/png&width=1600&height=1000&camera=Apple%20iPhone%2015&taken='+taken,new Blob([new Uint8Array(bytes)]),{'content-type':'image/png'});
            return {album:id,item:item.id};
          }""",[daniel,list(png(1600,1000,(230,120,60)))])
          # A viewer sees the details but no Edit details button.
          dan=page('Daniel Reyes',width);dan.goto(base+'/#albums/'+ids['album']+'/'+ids['item'])
          dv=dan.locator('dialog.album-viewer[open]');expect(dv.locator('.album-viewer-details').first).to_contain_text('Apple iPhone 15')
          expect(dv.get_by_role('button',name='Edit details')).to_have_count(0)
          # The uploader edits the details.
          grace.goto(base+'/#albums/'+ids['album']+'/'+ids['item'])
          gv=grace.locator('dialog.album-viewer[open]')
          gv.get_by_role('button',name='Edit details').click()
          edit=grace.locator('dialog.album-details-dialog[open]')
          expect(edit.get_by_label('File name')).to_have_value('IMG_4021.png')
          expect(edit).to_contain_text('Original: Apple iPhone 15')
          edit.get_by_label('File name').fill('Sunrise on the lake.png')
          # Closing with unsaved changes asks first; keep editing.
          edit.get_by_role('button',name='Cancel').click()
          ask=grace.locator('dialog[open]').filter(has_text='Discard')
          expect(ask).to_be_visible();ask.get_by_role('button',name='Cancel').click()
          expect(edit.get_by_label('File name')).to_have_value('Sunrise on the lake.png')
          edit.get_by_label('Date taken').fill('2026-10-04T09:30')
          edit.get_by_label('Camera').fill('Canon EOS R6')
          edit.get_by_role('button',name='Save').click()
          expect(edit).to_have_count(0)
          expect(gv.locator('[data-title]')).to_have_text('Sunrise on the lake.png')
          facts=gv.locator('.album-viewer-facts > .album-viewer-details')
          expect(facts).to_contain_text('Canon EOS R6');expect(facts).to_contain_text('Sunrise on the lake.png')
          original=gv.locator('details.album-viewer-original')
          expect(original).to_be_visible()
          original.locator('summary').click()
          expect(original).to_contain_text('IMG_4021.png');expect(original).to_contain_text('Apple iPhone 15');expect(original).to_contain_text('Grace Kim')
          grace.screenshot(path=str(OUT/f'{engine}-{width}-edited.png'))
          # The viewer sees the edit after reopening.
          dan.reload();dv=dan.locator('dialog.album-viewer[open]')
          expect(dv.locator('[data-title]')).to_have_text('Sunrise on the lake.png')
          expect(dv.locator('details.album-viewer-original')).to_contain_text('IMG_4021.png')
          # Restore puts the originals back and the backup section goes away.
          gv.get_by_role('button',name='Edit details').click()
          edit=grace.locator('dialog.album-details-dialog[open]')
          edit.get_by_role('button',name='Restore original details').click()
          grace.locator('dialog[open]').filter(has_text='Put back').get_by_role('button',name='Restore').click()
          expect(edit).to_have_count(0)
          expect(gv.locator('[data-title]')).to_have_text('IMG_4021.png')
          expect(gv.locator('details.album-viewer-original')).to_have_count(0)
          expect(gv.locator('.album-viewer-facts > .album-viewer-details')).to_contain_text('Apple iPhone 15')
          # The tile shows the restored name.
          gv.get_by_role('button',name='Close').click()
          expect(grace.locator('.album-tile[data-item="%s"] button'%ids['item'])).to_have_attribute('title','IMG_4021.png')
          grace.context.close();dan.context.close()
        browser.close()
    finally:
      p.terminate();p.wait()
  # WebKit reports the version check that a reload cancels as an access control failure.
  errors=[e for e in errors if not ('version.json' in e and 'access control checks' in e)]
  assert not errors,errors
  print(engine,'ok',OUT)

for engine in engines: run(engine)
