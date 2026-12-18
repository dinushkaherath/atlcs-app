"""Staff upload a large file in parts through a failed part, then trash and restore a folder with things in it.
Optional arguments: an engine and a screenshot folder."""
import sqlite3,sys,tempfile,time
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
    big=Path(s,'Retreat video.mp4');big.write_bytes(os.urandom(40*1048576))
    p=subprocess.Popen(['node','scripts/preview.mjs'],cwd=ROOT,env={**os.environ,'ATLCS_PREVIEW_DB':str(dbp),'ATLCS_PORT':port},stdout=log,stderr=log)
    try:
      for _ in range(150):
        try: urlopen(base+'/version.json',timeout=1);break
        except OSError: time.sleep(.1)
      grace=member(dbp,'Grace Kim')
      with sqlite3.connect(dbp) as db:
        user=db.execute('select user_id from profiles where name=?',('Grace Kim',)).fetchone()[0]
        ids=seed(db,[user,user])
      from playwright.sync_api import sync_playwright
      with sync_playwright() as pw:
        b=pw.__getattribute__(engine).launch()
        c=b.new_context(viewport={'width':1200,'height':850},service_workers='block')
        c.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
        c.add_cookies([{'name':'acs_account','value':grace,'url':base}])
        g=c.new_page();g.on('pageerror',lambda e:errors.append(str(e)))
        row=lambda t:g.locator('.library-item').filter(has_text=t)
        failed={'n':0}
        def flaky(route):
            if failed['n']==0:failed['n']+=1;route.abort();return
            route.continue_()
        g.route('**/api/staff/library?upload=*&part=2',flaky)
        g.goto(base+'/#team/coord/library');expect(g.locator('[data-storage]')).not_to_contain_text('Checking',timeout=20000)
        g.locator('.library input[type=file]:not([data-import]):not([data-folder-pick])').set_input_files(str(big))
        status=g.locator('.library [role=status]').first
        expect(status).to_contain_text('%',timeout=20000)
        expect(status).to_contain_text('Upload complete',timeout=60000)
        assert failed['n']==1
        expect(row('Retreat video.mp4')).to_contain_text('41.9 MB')
        size=sqlite3.connect(dbp).execute("select bytes from staff_library where name='Retreat video.mp4'").fetchone()[0]
        assert size==40*1048576,size
        # A folder with things in it goes to trash and comes back with them.
        folder='Spring Retreat 2027'
        row(folder).get_by_role('button',name='Actions').click();g.get_by_role('menuitem',name='Move to trash').click()
        dialog=g.get_by_role('dialog');expect(dialog).to_contain_text('and everything in it');dialog.get_by_role('button',name='Move to trash').click()
        expect(row(folder)).to_have_count(0,timeout=10000)
        g.goto(base+'/#team/coord/library/trash');expect(row(folder)).to_be_visible(timeout=20000)
        expect(row('Logistics')).to_have_count(0);g.screenshot(path=OUT/'trash.png')
        row(folder).get_by_role('button',name='Restore').click();expect(row(folder)).to_have_count(0,timeout=10000)
        g.goto(base+'/#team/coord/library/'+ids[folder]);expect(row('Logistics')).to_be_visible(timeout=20000)
        c.close()
    finally: p.terminate();p.wait(5)
for engine in engines:
    run(engine);assert not errors,errors;print(engine,'Library uploads passed',flush=True)
