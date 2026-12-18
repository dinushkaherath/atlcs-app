"""An administrator on staff stars, colors, labels and holds Library items, adds a shortcut, starts from a template,
deletes trash forever, sets Library rules and places files shared to ACS. Optional arguments: an engine and a screenshot folder."""
import sqlite3,sys,tempfile,time,re
from pathlib import Path
engines=sys.argv[1:2] or ['chromium','webkit'];OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
src=(Path(__file__).parent/'browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect\ndef f(')[0]
argv,sys.argv=sys.argv,sys.argv[:1];exec(src);sys.argv=argv
from playwright.sync_api import expect
OUT=Path(argv[2]) if len(argv)>2 else OUT

def run(engine):
  with tempfile.TemporaryDirectory() as s:
    import os,socket,subprocess
    from urllib.request import urlopen
    k=socket.socket();k.bind(('127.0.0.1',0));port=str(k.getsockname()[1]);k.close()
    base='http://127.0.0.1:'+port;dbp=Path(s,'hub.sqlite');log=open(Path(s,'l'),'w+')
    p=subprocess.Popen(['node','scripts/preview.mjs'],cwd=ROOT,env={**os.environ,'ATLCS_PREVIEW_DB':str(dbp),'ATLCS_PORT':port},stdout=log,stderr=log)
    try:
      for _ in range(150):
        try: urlopen(base+'/version.json',timeout=1);break
        except OSError: time.sleep(.1)
      grace=member(dbp,'Grace Kim')
      with sqlite3.connect(dbp) as db:
        user=db.execute('select user_id from profiles where name=?',('Grace Kim',)).fetchone()[0]
        db.execute('INSERT INTO media_admins VALUES (?)',(user,))
        ids=seed(db,[user,user])
      q=lambda sql,*a:sqlite3.connect(dbp).execute(sql,a).fetchone()
      from playwright.sync_api import sync_playwright
      with sync_playwright() as pw:
        b=pw.__getattribute__(engine).launch()
        c=b.new_context(viewport={'width':1200,'height':850},service_workers='block')
        c.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
        c.add_cookies([{'name':'acs_account','value':grace,'url':base}])
        g=c.new_page();g.on('pageerror',lambda e:errors.append(str(e)))
        row=lambda t:g.locator('.library-item').filter(has=g.locator('.library-link > span:not([class])',has_text=re.compile('^'+re.escape(t)+'$')))
        def menu(name,item):
            row(name).get_by_role('button',name='Actions').click()
            g.get_by_role('menuitem').filter(has_text=re.compile('^'+re.escape(item))).click()
        dialog=lambda:g.locator('dialog[open]').last
        g.goto(base+'/#team/coord/library');expect(row('Retreat budget')).to_be_visible(timeout=20000)
        # Stars are personal and have their own view.
        menu('Retreat budget','Star');expect(row('Retreat budget').locator('.library-starred')).to_be_visible(timeout=10000)
        g.get_by_role('link',name='Starred').click();expect(g.locator('.library-item')).to_have_count(1,timeout=10000)
        g.get_by_role('link',name='All files').click();expect(row('Spring Retreat 2027')).to_be_visible(timeout=10000)
        # Colors and labels.
        menu('Spring Retreat 2027','Color');dialog().locator('label').filter(has_text='Green').click();dialog().get_by_role('button',name='Apply').click()
        expect(row('Spring Retreat 2027')).to_have_attribute('data-color','green',timeout=10000)
        menu('Weekly coordination agenda','Labels');dialog().get_by_label('Labels').fill('Retreat, Budget');dialog().get_by_role('button',name='Save').click()
        expect(row('Weekly coordination agenda').locator('.library-label')).to_have_count(2,timeout=10000)
        g.get_by_placeholder('Search all files and folders').fill('budget')
        expect(row('Weekly coordination agenda')).to_be_visible();g.get_by_placeholder('Search all files and folders').fill('')
        # A shortcut in another folder opens what it points to.
        menu('Retreat budget','Add shortcut to');dialog().get_by_role('button',name='Campus outreach').click();dialog().get_by_role('button',name='Add shortcut here').click()
        expect(dialog()).to_have_count(0,timeout=10000)
        g.goto(base+'/#team/coord/library/'+ids['Campus outreach'])
        expect(row('Retreat budget').locator('.library-shortcut')).to_be_visible(timeout=20000)
        expect(row('Retreat budget').locator('a.library-link')).to_have_attribute('href','#team/coord/library/'+ids['Retreat budget'])
        # Holds keep a folder from going to trash.
        g.goto(base+'/#team/coord/library');expect(row('Campus outreach')).to_be_visible(timeout=20000)
        menu('Campus outreach','Place a hold');dialog().get_by_label('Reason (optional)').fill('Records review');dialog().get_by_role('button',name='Place hold').click()
        expect(row('Campus outreach').locator('.library-badge[title="On hold"]')).to_be_visible(timeout=10000)
        row('Campus outreach').get_by_role('button',name='Actions').click()
        expect(g.get_by_role('menuitem').filter(has_text='Move to trash')).to_have_count(0);g.keyboard.press('Escape')
        # A template becomes a new file.
        g.locator('[data-create]').click();g.get_by_role('menuitem').filter(has_text='From a template').click()
        dialog().get_by_role('button',name=re.compile('^Meeting agenda')).click()
        for _ in range(100):
            if q("select count(*) from staff_library where name='Meeting agenda' and kind='document'")[0]:break
            time.sleep(.1)
        assert q("select content->>'text' from staff_library where name='Meeting agenda'")[0].startswith('# Meeting agenda')
        expect(g.locator('dialog[open] .studio, dialog[open] [class*=studio]').first).to_be_visible(timeout=20000)
        g.goto(base+'/#team/coord/library');g.reload();expect(row('Meeting agenda')).to_be_visible(timeout=20000)
        # Offline copies are marked.
        menu('Weekly coordination agenda','Make available offline')
        expect(row('Weekly coordination agenda').locator('.library-badge[title="Available offline"]')).to_be_visible(timeout=10000)
        # Trash, then delete forever.
        menu('Group photo.jpg','Move to trash');dialog().get_by_role('button',name='Move to trash').click()
        # Trash shows it at once, without reloading, and Delete forever removes it at once.
        expect(row('Group photo.jpg')).to_have_count(0,timeout=1500)
        g.get_by_role('link',name='Trash').first.click();expect(row('Group photo.jpg')).to_be_visible(timeout=1500)
        row('Group photo.jpg').get_by_role('button',name=re.compile('forever')).click()
        dialog().get_by_role('button',name='Delete forever').click()
        expect(row('Group photo.jpg')).to_have_count(0,timeout=1500)
        expect(g.locator('#staff-library-status, [role=status]').filter(has_text='Refresh')).to_have_count(0)
        assert q("select count(*) from staff_library where name='Group photo.jpg'")[0]==0
        # Empty trash deletes everything there at once.
        g.goto(base+'/#team/coord/library');menu('Retreat flyer.pdf','Move to trash');dialog().get_by_role('button',name='Move to trash').click()
        expect(row('Retreat flyer.pdf')).to_have_count(0,timeout=10000)
        g.goto(base+'/#team/coord/library/trash');expect(row('Retreat flyer.pdf')).to_be_visible(timeout=20000)
        g.get_by_role('button',name='Empty trash').click()
        dialog().get_by_role('button',name='Empty trash').click()
        expect(g.locator('.library-empty')).to_contain_text('Trash is empty',timeout=10000)
        assert q("select count(*) from staff_library where trashed_at is not null")[0]==0
        # Library rules.
        g.get_by_role('button',name='Library rules').click()
        dialog().get_by_label('Delete trash after (days)').fill('30');dialog().get_by_label('Storage limit per person (GB)').fill('2')
        expect(dialog()).to_contain_text('Records review');g.screenshot(path=OUT/'rules.png')
        dialog().get_by_role('button',name='Save rules').click();expect(dialog()).to_have_count(0,timeout=10000)
        assert q('select trash_days,person_bytes from library_policy')==(30,2000000000)
        # Files shared to ACS wait to be placed.
        g.goto(base+'/#team/coord/library');expect(row('Retreat budget')).to_be_visible(timeout=20000)
        g.evaluate("""async()=>{const c=await caches.open('atlcs-library-inbox-v1');
          await c.put('/library-inbox/1',new Response('hello',{headers:{'Content-Type':'text/plain','X-File-Name':encodeURIComponent('Shared note.txt')}}));}""")
        g.goto(base+'/#library-inbox')
        banner=g.get_by_role('region',name='Files shared to ACS');expect(banner).to_contain_text('Shared note.txt',timeout=20000)
        g.screenshot(path=OUT/'inbox.png')
        banner.get_by_role('button',name='Upload to this folder').click()
        expect(row('Shared note.txt')).to_be_visible(timeout=20000);expect(banner).to_have_count(0)
        g.screenshot(path=OUT/'organize.png')
        c.close()
    finally: p.terminate();p.wait(5)
for engine in engines:
    run(engine);assert not errors,errors;print(engine,'Library organize passed',flush=True)
