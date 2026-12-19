"""Reactions and comments on shared album items: a viewer reacts and comments in the viewer,
the uploader sees the counts on the tile and the comment, and deletes it.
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
            const {item}=await post('/'+id+'/items?name=sunset.png&type=image/png&width=1600&height=1000',new Blob([new Uint8Array(bytes)]),{'content-type':'image/png'});
            return {album:id,item:item.id};
          }""",[daniel,list(png(1600,1000,(230,120,60)))])
          # Daniel opens the photo, reacts from the bar, changes the reaction in the panel, and comments.
          dan=page('Daniel Reyes',width);dan.goto(base+'/#albums/'+ids['album']+'/'+ids['item'])
          viewer=dan.locator('dialog.album-viewer[open]');expect(viewer).to_be_visible()
          expect(viewer.locator('.album-comments')).to_contain_text('No comments yet.')
          viewer.locator('[data-react]').click()
          expect(viewer.locator('[data-reaction=heart]')).to_have_attribute('aria-pressed','true')
          expect(viewer.locator('[data-reacted]')).to_have_text('You reacted')
          viewer.locator('[data-reaction=fire]').click()
          expect(viewer.locator('[data-reaction=fire]')).to_have_attribute('aria-pressed','true')
          expect(viewer.locator('[data-reaction=heart]')).to_have_attribute('aria-pressed','false')
          box=viewer.get_by_label('Add a comment')
          if width<900: viewer.locator('.album-comments-title').scroll_into_view_if_needed()
          send=viewer.get_by_role('button',name='Post comment')
          expect(send).to_be_disabled()
          box.fill('Beautiful sky!\nWish I was there.')
          # Leaving with an unsent comment asks first; Cancel keeps it.
          dan.keyboard.press('Escape')
          confirm=dan.locator('dialog[open]').filter(has_text='Discard your unsaved caption or comment?')
          expect(confirm).to_be_visible();confirm.get_by_role('button',name='Cancel').click()
          expect(box).to_have_value('Beautiful sky!\nWish I was there.')
          box.press('Control+Enter')
          expect(viewer.locator('.album-comment')).to_have_count(1)
          expect(viewer.locator('.album-comment-body')).to_have_text('Beautiful sky!\nWish I was there.')
          expect(box).to_have_value('')
          expect(viewer.locator('[data-comment-badge]')).to_have_text('1')
          dan.screenshot(path=str(OUT/f'{engine}-{width}-viewer.png'))
          # Closing shows the counts on the tile.
          viewer.get_by_role('button',name='Close').click()
          tile=dan.locator('.album-tile[data-item="%s"]'%ids['item'])
          expect(tile.locator('.album-social-badge')).to_contain_text('1')
          label=tile.locator('button').get_attribute('aria-label');assert '1 reaction' in label and '1 comment' in label,label
          # Grace, a manager, sees both and deletes the comment; Daniel cannot delete hers.
          grace.goto(base+'/#albums/'+ids['album']+'/'+ids['item'])
          gv=grace.locator('dialog.album-viewer[open]')
          expect(gv.locator('.album-comment-head strong')).to_have_text('Daniel Reyes')
          expect(gv.locator('[data-reaction=fire] [data-count]')).to_have_text('1')
          expect(gv.locator('[data-reacted]')).to_have_text('Daniel Reyes reacted')
          gv.get_by_role('button',name='Delete comment').click()
          grace.locator('dialog[open]').filter(has_text='Delete this comment?').get_by_role('button',name='Delete').click()
          expect(gv.locator('.album-comments')).to_contain_text('No comments yet.')
          grace.screenshot(path=str(OUT/f'{engine}-{width}-manager.png'))
          grace.context.close();dan.context.close()
        browser.close()
    finally:
      p.terminate();p.wait()
  assert not errors,errors
  print(engine,'ok',OUT)

for engine in engines: run(engine)
