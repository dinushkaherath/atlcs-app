"""Shared albums: tagging people in a photo, by drawing a box around a face (or tapping one) or for the whole photo.
The tagged person is told, face boxes show on request (T) and while hovering a name, the album's People filter shows
only their photos, and a tag can be removed. Optional arguments: an engine (chromium or webkit) and a screenshot folder."""
import os,re,socket,sqlite3,subprocess,sys,tempfile,time
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright,expect
ROOT=Path(__file__).resolve().parents[1]
engines=sys.argv[1:2] or ['chromium','webkit']
OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
ns={'__file__':__file__};exec((ROOT/'tools/browser-library-history.py').read_text().split('\ndef exercise')[0],ns);member=ns['member']
# Two photos made in the page and dropped on the album.
DROP='''async()=>{const dt=new DataTransfer();
  for(const [i,hue] of [[0,30],[1,200]]){const c=document.createElement('canvas');c.width=1600;c.height=1200;const x=c.getContext('2d');
    x.fillStyle=`hsl(${hue},60%,55%)`;x.fillRect(0,0,1600,1200);x.fillStyle='#fde3c8';x.beginPath();x.arc(500,400,140,0,7);x.fill();
    const b=await new Promise(r=>c.toBlob(r,'image/jpeg',.9));dt.items.add(new File([b],'group-'+i+'.jpg',{type:'image/jpeg'}));}
  const at=document.querySelector('[data-grid]')??document.body;
  for(const t of ['dragenter','dragover','drop'])at.dispatchEvent(new DragEvent(t,{dataTransfer:dt,bubbles:true,cancelable:true,clientX:200,clientY:300}));}'''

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
      tokens={name:member(dbp,name) for name in ('Grace Kim','Sam Lee')}
      with sqlite3.connect(dbp) as db:
        db.execute("DELETE FROM account_roles WHERE user_id IN (SELECT user_id FROM profiles WHERE name<>'Grace Kim')")
      with sync_playwright() as pw:
        browser=getattr(pw,engine).launch()
        def page(name,width):
          c=browser.new_context(viewport={'width':width,'height':850},service_workers='block')
          c.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
          c.add_cookies([{'name':'acs_account','value':tokens[name],'url':base}])
          g=c.new_page()
          # WebKit reports a request cut off by a page change as a page error; the app handles it.
          g.on('pageerror',lambda e:None if 'access control checks' in str(e) else (errors.append(str(e)),print('PAGEERROR',e,flush=True)))
          return g
        for width in (1200,390):
          title='Tag test %d'%width
          g=page('Grace Kim',width);g.goto(base+'/#albums')
          g.get_by_role('button',name='New album').click()
          d=g.locator('dialog[open]');d.get_by_label('Album name').fill(title);d.get_by_role('button',name='Create album').click()
          people=g.locator('dialog[open]');expect(people).to_contain_text('Your album is ready',timeout=15000)
          people.get_by_label('Name or email address').fill('Sam')
          people.locator('.library-share-results button').first.click()
          people.locator('.album-chosen select').select_option('viewer');people.get_by_role('button',name='Add',exact=True).click()
          expect(people.locator('[data-people]')).to_contain_text('Sam')
          people.get_by_role('button',name='Done').click()
          expect(g.get_by_role('heading',name=title)).to_be_visible();album=g.url.split('#albums/')[1]
          g.evaluate(DROP);expect(g.locator('.album-tile')).to_have_count(2,timeout=30000)
          # No one is tagged yet, so there is no People filter.
          expect(g.locator('[data-person]')).to_have_count(0)
          g.locator('.album-tile button').first.click()
          viewer=g.locator('dialog.album-viewer[open]')
          expect(viewer.locator('.album-viewer-full')).to_have_class(re.compile('is-ready'),timeout=15000)
          expect(viewer.locator('[data-tag-list]')).to_contain_text('No one tagged yet')
          start=viewer.locator('[data-tag-start]')
          start.scroll_into_view_if_needed();start.click()
          expect(viewer.locator('[data-tag-bar]')).to_be_visible()
          # On phones the photo scrolls back into view to draw on it.
          for _ in range(30):
            if viewer.locator('.album-viewer-body').evaluate('b=>b.scrollTop')==0:break
            g.wait_for_timeout(50)
          # Drag a box around the face (the circle at 500,400 of 1600×1200).
          faces=viewer.locator('[data-faces]');box=faces.bounding_box()
          fx,fy=lambda f:box['x']+box['width']*f,lambda f:box['y']+box['height']*f
          g.mouse.move(fx(.22),fy(.2));g.mouse.down();g.mouse.move(fx(.3),fy(.3),steps=4);g.mouse.move(fx(.4),fy(.45),steps=4)
          expect(viewer.locator('.album-face.is-pending')).to_have_count(1)
          g.mouse.up()
          pick=viewer.locator('[data-tag-picker]');expect(pick).to_be_visible();expect(pick).to_contain_text('Who is this?')
          pick.locator('input').fill('Sa')
          expect(pick.locator('[data-pick]')).to_contain_text('Sam Lee',timeout=5000)
          g.screenshot(path=OUT/('picker-%s-%d.png'%(engine,width)))
          pick.locator('[data-pick]').first.click()
          expect(pick).to_be_hidden()
          expect(viewer.locator('[data-tag-list]')).to_contain_text('Sam Lee')
          # In tagging mode every face box shows with its name.
          face=viewer.locator('.album-face:not(.is-pending)');expect(face).to_have_count(1);expect(face).to_contain_text('Sam Lee')
          left=float(face.evaluate('f=>parseFloat(f.style.left)'));top=float(face.evaluate('f=>parseFloat(f.style.top)'))
          assert 20<left<24 and 18<top<22,(left,top)
          # A tap places a box; Escape closes the picker without tagging, then leaves tagging mode.
          g.mouse.click(fx(.7),fy(.6))
          expect(pick).to_be_visible();g.keyboard.press('Escape');expect(pick).to_be_hidden()
          expect(viewer.locator('.album-face.is-pending')).to_have_count(0)
          # Tag yourself without a face box.
          viewer.locator('[data-tag-whole]').click()
          pick.locator('input').fill('Grace');expect(pick.locator('[data-pick]')).to_contain_text('(you)',timeout=5000)
          pick.locator('input').press('Enter')
          expect(viewer.locator('[data-tag-list]')).to_contain_text('You')
          g.screenshot(path=OUT/('tagging-%s-%d.png'%(engine,width)))
          viewer.locator('[data-tag-done]').click()
          expect(viewer.locator('[data-tag-bar]')).to_be_hidden()
          # Out of tagging mode the boxes are hidden; T shows them, T again hides them.
          expect(viewer.locator('.album-face')).to_have_count(0)
          g.keyboard.press('t');expect(viewer.locator('.album-face')).to_have_count(1)
          g.keyboard.press('t');expect(viewer.locator('.album-face')).to_have_count(0)
          if width>=900:
            # Hovering a name shows that person's box.
            viewer.locator('[data-tag-user] [data-highlight]').filter(has_text='Sam Lee').hover()
            expect(viewer.locator('.album-face.is-highlighted')).to_have_count(1)
          g.screenshot(path=OUT/('viewer-%s-%d.png'%(engine,width)))
          # Sam is told, and the notice opens the photo.
          with sqlite3.connect(dbp) as db:
            row=db.execute("SELECT title,path FROM notification_inbox WHERE title LIKE '%tagged you%' AND path LIKE ?",('#albums/'+album+'/%',)).fetchone()
            assert row and row[0]=='Grace Kim tagged you in a photo',row
            selfnotes=db.execute("SELECT count(*) FROM notification_inbox i JOIN profiles p ON p.user_id=i.user_id WHERE p.name='Grace Kim' AND i.title LIKE '%tagged you%'").fetchone()[0]
            assert selfnotes==0,selfnotes
          g.keyboard.press('Escape');expect(viewer).to_have_count(0)
          # The People filter lists who is tagged and shows only their photos.
          g.reload();expect(g.locator('.album-tile')).to_have_count(2,timeout=15000)
          filt=g.locator('[data-person]');expect(filt).to_be_visible()
          assert filt.locator('option').all_inner_texts()==['Everyone','You (1)','Sam Lee (1)'],filt.locator('option').all_inner_texts()
          filt.select_option(label='Sam Lee (1)');expect(g.locator('.album-tile')).to_have_count(1,timeout=15000)
          filt.select_option(label='Everyone');expect(g.locator('.album-tile')).to_have_count(2,timeout=15000)
          # Sam sees the tag and removes it.
          s2=page('Sam Lee',width);s2.goto(base+'/#albums/'+album)
          expect(s2.locator('.album-tile')).to_have_count(2,timeout=15000)
          s2.goto(base+'/#albums/'+album+'/'+row[1].split('/')[-1])
          v2=s2.locator('dialog.album-viewer[open]');expect(v2.locator('[data-tag-list]')).to_contain_text('You',timeout=15000)
          mine=v2.locator('[data-tag-user]').filter(has_text='You').locator('[data-untag]')
          mine.scroll_into_view_if_needed();mine.click()
          expect(v2.locator('[data-tag-list]')).not_to_contain_text('Sam Lee');expect(v2.locator('[data-tag-user]')).to_have_count(1)
          # Sam cannot remove Grace's own tag of herself.
          expect(v2.locator('[data-tag-user]').locator('[data-untag]')).to_have_count(0)
          s2.context.close();g.context.close()
        browser.close()
    finally:
      p.terminate()
  assert not errors,errors

for engine in engines:
  run(engine);print(engine,'album tags passed',flush=True)
