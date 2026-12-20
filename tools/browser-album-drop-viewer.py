"""Shared albums: dropping and pasting files adds them, the grid sorts by date added or date taken,
and the viewer slides between items with the next one beside it and plays videos with its own controls.
Optional arguments: an engine (chromium or webkit) and a screenshot folder. Needs ffmpeg for the test video."""
import base64,os,re,socket,sqlite3,struct,subprocess,sys,tempfile,time,zlib
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright,expect
ROOT=Path(__file__).resolve().parents[1]
engines=sys.argv[1:2] or ['chromium','webkit']
OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
# WebKit reports a request cut off by a page change (the app's update check) as a page error; the app handles it.
ns={'__file__':__file__};exec((ROOT/'tools/browser-library-history.py').read_text().split('\ndef exercise')[0],ns);member=ns['member']

def png(w,h,color):
    raw=b''.join(b'\x00'+bytes(color)*w for _ in range(h))
    chunk=lambda t,d:struct.pack('>I',len(d))+t+d+struct.pack('>I',zlib.crc32(t+d)&0xffffffff)
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',w,h,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(raw))+chunk(b'IEND',b'')

def make_video(folder,engine):
    # Chromium builds for testing play WebM only; WebKit plays MP4.
    name='clip.webm' if engine=='chromium' else 'clip.mp4'
    codec=['-c:v','libvpx','-b:v','200k','-c:a','libopus'] if engine=='chromium' else ['-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart']
    path=Path(folder,name)
    subprocess.run(['ffmpeg','-loglevel','error','-y','-f','lavfi','-i','testsrc=size=320x240:rate=15','-f','lavfi','-i','sine=frequency=440','-t','4',*codec,str(path)],check=True)
    return name,path.read_bytes()

# Builds files in the page with set modified times (the date taken when a photo has no EXIF date) and drops them on the album.
DROP='''async({files,target})=>{
  const dt=new DataTransfer();
  for(const f of files){const bytes=Uint8Array.from(atob(f.data),c=>c.charCodeAt(0));dt.items.add(new File([bytes],f.name,{type:f.type,lastModified:f.modified}));}
  const at=document.querySelector(target)??document.body;
  at.dispatchEvent(new DragEvent('dragenter',{dataTransfer:dt,bubbles:true,cancelable:true,clientX:200,clientY:300}));
  at.dispatchEvent(new DragEvent('dragover',{dataTransfer:dt,bubbles:true,cancelable:true,clientX:200,clientY:300}));
  const shown=Boolean(document.querySelector('.album-drop'));
  const text=document.querySelector('.album-drop')?.textContent??'';
  const event=new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true,clientX:200,clientY:300});
  at.dispatchEvent(event);
  return {shown,text,prevented:event.defaultPrevented,left:Boolean(document.querySelector('.album-drop'))};
}'''
day=86400000
def stamp(year,month,d):return int(time.mktime((year,month,d,12,0,0,0,0,-1))*1000)

def run(engine):
  errors=[]
  with tempfile.TemporaryDirectory() as s:
    k=socket.socket();k.bind(('127.0.0.1',0));port=str(k.getsockname()[1]);k.close()
    base='http://127.0.0.1:'+port;dbp=Path(s,'hub.sqlite');log=open(Path(s,'log'),'w+')
    clip_name,clip=make_video(s,engine);clip_type='video/webm' if clip_name.endswith('webm') else 'video/mp4'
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
          g=c.new_page();g.on('pageerror',lambda e:None if 'access control checks' in str(e) else (errors.append(str(e)),print('PAGEERROR',e,flush=True)));return g
        for width in (390,1200):
          title='Spring trip %d'%width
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
          # Dropping files anywhere on the album shows where they go and adds them. Upload order differs from the dates taken.
          files=[{'name':'b-2024.png','type':'image/png','modified':stamp(2024,5,1),'data':base64.b64encode(png(640,480,(200,80,80))).decode()},
                 {'name':'a-2020.png','type':'image/png','modified':stamp(2020,5,1),'data':base64.b64encode(png(480,640,(80,200,80))).decode()},
                 {'name':clip_name,'type':'','modified':stamp(2023,5,1),'data':base64.b64encode(clip).decode()},
                 {'name':'c-2022.png','type':'image/png','modified':stamp(2022,5,1),'data':base64.b64encode(png(800,450,(80,80,200))).decode()}]
          g.evaluate('''()=>{const dt=new DataTransfer();dt.items.add(new File(['x'],'x.png',{type:'image/png'}));
            document.body.dispatchEvent(new DragEvent('dragenter',{dataTransfer:dt,bubbles:true,cancelable:true,clientX:200,clientY:300}));
            document.body.dispatchEvent(new DragEvent('dragover',{dataTransfer:dt,bubbles:true,cancelable:true,clientX:200,clientY:300}));}''')
          expect(g.locator('.album-drop')).to_contain_text('Drop to add to '+title)
          g.screenshot(path=OUT/('drop-%s-%d.png'%(engine,width)))
          g.evaluate("()=>{const dt=new DataTransfer();dt.items.add(new File(['x'],'x.png',{type:'image/png'}));document.body.dispatchEvent(new DragEvent('dragleave',{dataTransfer:dt,bubbles:true,clientX:0,clientY:0}))}")
          expect(g.locator('.album-drop')).to_have_count(0)
          result=g.evaluate(DROP,{'files':files,'target':'[data-grid]'})
          assert result['shown'] and result['prevented'] and not result['left'],result
          expect(g.locator('.album-tile')).to_have_count(4,timeout=30000)
          expect(g.locator('[data-queue]')).to_contain_text('Added 4 items')
          # A video without a type in the drop is recognised from its name.
          with sqlite3.connect(dbp) as db:
            assert db.execute('SELECT mime FROM shared_album_items WHERE name=?',(clip_name,)).fetchone()[0]==clip_type
          # Pasting a screenshot adds it with its own name.
          g.evaluate('''({data})=>{const dt=new DataTransfer();dt.items.add(new File([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],'image.png',{type:'image/png'}));
            document.body.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));}''',{'data':base64.b64encode(png(300,300,(220,220,40))).decode()})
          expect(g.locator('.album-tile')).to_have_count(5,timeout=20000)
          names=lambda:g.locator('.album-tile button').evaluate_all('b=>b.map(x=>x.title)')
          assert names()[0].startswith('Pasted '),names()
          # Sorting: by date taken, oldest first, and the choice is remembered.
          g.get_by_label('Sort by').select_option('taken-asc')
          expect(g.locator('.album-tile button').first).to_have_attribute('title','a-2020.png',timeout=15000)
          order=names();assert order[:4]==['a-2020.png','c-2022.png',clip_name,'b-2024.png'] and order[4].startswith('Pasted '),order
          expect(g.locator('.album-day h2').first).to_contain_text('2020')
          g.screenshot(path=OUT/('sort-taken-%s-%d.png'%(engine,width)))
          g.reload();expect(g.get_by_label('Sort by')).to_have_value('taken-asc',timeout=15000)
          expect(g.locator('.album-tile')).to_have_count(5,timeout=15000);assert names()==order,names()
          g.get_by_label('Sort by').select_option('taken')
          expect(g.locator('.album-tile button').first).to_have_attribute('title',re.compile('^Pasted '),timeout=15000)
          assert names()[1:]==['b-2024.png',clip_name,'c-2022.png','a-2020.png'],names()
          # A new upload goes where the chosen order puts it, not just at the top.
          g.evaluate(DROP,{'files':[{'name':'d-2021.png','type':'image/png','modified':stamp(2021,5,1),'data':base64.b64encode(png(320,240,(40,40,40))).decode()}],'target':'body'})
          expect(g.locator('.album-tile')).to_have_count(6,timeout=20000)
          assert names()[1:]==['b-2024.png',clip_name,'c-2022.png','d-2021.png','a-2020.png'],names()
          g.get_by_label('Sort by').select_option('taken-asc')
          expect(g.locator('.album-tile button').first).to_have_attribute('title','a-2020.png',timeout=15000)
          # Viewer: the arrow key slides to the next photo; a drag shows the next item beside the current one.
          g.locator('.album-tile button').first.click()
          viewer=g.locator('dialog.album-viewer[open]');expect(viewer.locator('[data-position]')).to_have_text('1 of 6')
          expect(viewer.locator('.album-viewer-full')).to_have_class(re.compile('is-ready'),timeout=15000)
          g.keyboard.press('ArrowRight');expect(viewer.locator('[data-position]')).to_have_text('2 of 6')
          expect(viewer.locator('[data-peek]')).to_be_hidden(timeout=3000)
          # Neighbouring photos were fetched ahead, so going back shows the original at once, with no preview.
          g.keyboard.press('ArrowLeft');expect(viewer.locator('[data-position]')).to_have_text('1 of 6')
          expect(viewer.locator('.album-viewer-full')).to_have_attribute('src',re.compile('^blob:'))
          expect(viewer.locator('.album-viewer-preview')).to_have_count(0)
          g.wait_for_timeout(400)
          box=viewer.locator('.album-zoom-frame').bounding_box();cx,cy=box['x']+box['width']/2,box['y']+box['height']/2
          g.mouse.move(cx+100,cy);g.mouse.down();g.mouse.move(cx,cy,steps=4);g.mouse.move(cx-60,cy,steps=3)
          peek=viewer.locator('[data-peek]');expect(peek).to_be_visible();expect(peek.locator('img')).to_have_count(1)
          shift=g.evaluate("()=>new DOMMatrix(getComputedStyle(document.querySelector('dialog.album-viewer [data-peek]')).transform).e")
          stage=viewer.locator('[data-stage]').bounding_box()['width']
          assert 0<shift<stage+16,(shift,stage)
          g.screenshot(path=OUT/('peek-%s-%d.png'%(engine,width)))
          # A short drag springs back to the same photo.
          g.mouse.move(cx+95,cy,steps=3);g.mouse.up();g.wait_for_timeout(400)
          expect(viewer.locator('[data-position]')).to_have_text('1 of 6');expect(peek).to_be_hidden()
          g.mouse.move(cx+120,cy);g.mouse.down();g.mouse.move(cx,cy,steps=4);g.mouse.move(cx-160,cy,steps=4);g.mouse.up()
          expect(viewer.locator('[data-position]')).to_have_text('2 of 6');expect(peek).to_be_hidden(timeout=3000)
          g.keyboard.press('ArrowRight');g.keyboard.press('ArrowRight')
          expect(viewer.locator('[data-position]')).to_have_text('4 of 6')
          # The video plays with the app's own controls.
          box_=viewer.locator('.album-video');expect(box_).to_be_visible(timeout=5000)
          video=viewer.locator('.album-video video')
          if g.evaluate("()=>document.querySelector('dialog.album-viewer video').paused"):viewer.get_by_role('button',name='Play',exact=True).click()
          g.wait_for_function("()=>{const v=document.querySelector('dialog.album-viewer video');return v&&!v.paused&&v.currentTime>0.3}",timeout=15000)
          expect(viewer.get_by_role('button',name='Pause (K)')).to_be_visible()
          expect(viewer.locator('[data-length]')).to_have_text(re.compile(r'0:0[34]'))
          g.screenshot(path=OUT/('video-%s-%d.png'%(engine,width)))
          g.keyboard.press('k');g.wait_for_function("()=>document.querySelector('dialog.album-viewer video').paused")
          expect(viewer.locator('.album-video')).to_have_class(re.compile('is-paused'))
          expect(viewer.locator('.album-video-big')).to_be_visible()
          viewer.get_by_role('button',name='Mute (M)').click();assert video.evaluate('v=>v.muted')
          expect(viewer.get_by_role('button',name='Unmute (M)')).to_be_visible()
          g.keyboard.press('m');assert not video.evaluate('v=>v.muted')
          viewer.locator('[data-seek]').evaluate("s=>{s.value='750';s.dispatchEvent(new Event('input',{bubbles:true}));s.dispatchEvent(new Event('change',{bubbles:true}))}")
          g.wait_for_function("()=>document.querySelector('dialog.album-viewer video').currentTime>2.5")
          # Swiping over the video moves on, like a photo.
          frame=viewer.locator('.album-video-frame').bounding_box();vx,vy=frame['x']+frame['width']/2,frame['y']+frame['height']/3
          g.mouse.move(vx+120,vy);g.mouse.down();g.mouse.move(vx,vy,steps=4);g.mouse.move(vx-160,vy,steps=4);g.mouse.up()
          expect(viewer.locator('[data-position]')).to_have_text('5 of 6');expect(viewer.locator('.album-video')).to_have_count(0)
          g.keyboard.press('Escape');expect(viewer).to_have_count(0)
          assert g.evaluate('document.documentElement.scrollWidth<=innerWidth')
          # Someone who can only view is told so when they drop files, and nothing is added.
          v=page('Sam Lee',width);v.goto(base+'/#albums/'+album)
          expect(v.locator('.album-tile')).to_have_count(6,timeout=15000)
          result=v.evaluate(DROP,{'files':files[:1],'target':'body'})
          assert result['shown'] and 'You can view this album' in result['text'] and result['prevented'],result
          v.wait_for_timeout(500);expect(v.locator('.album-tile')).to_have_count(6)
          for x in (g,v):x.context.close()
        browser.close()
    finally: p.terminate();p.wait(5)
  assert not errors,errors

for engine in engines:
  run(engine);print(engine,'album drop and viewer passed',flush=True)
print('Screenshots:',OUT)
