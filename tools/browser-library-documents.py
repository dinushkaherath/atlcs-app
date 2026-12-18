"""A staff member adds a footnote, a table of contents and a header and footer to a document. Optional arguments: an engine and a
screenshot folder."""
import json,sqlite3,sys,tempfile,time,os,socket,subprocess
from pathlib import Path
src=(Path(__file__).parent/'browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect\ndef f(')[0]
argv,sys.argv=sys.argv,sys.argv[:1];exec(src);sys.argv=argv
from playwright.sync_api import expect,sync_playwright
from urllib.request import urlopen
engines=argv[1:2] or ['chromium','webkit'];OUT=Path(argv[2] if len(argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
def run(engine):
 with tempfile.TemporaryDirectory() as s:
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
       ids=seed(db,[user,user])
     content=lambda:json.loads(sqlite3.connect(dbp).execute("select content from staff_library where name='Weekly coordination agenda'").fetchone()[0])
     def until(check,what):
       for _ in range(150):
         try:
           if check():return
         except Exception: pass
         time.sleep(.1)
       raise AssertionError(what+' '+json.dumps(content()))
     with sync_playwright() as pw:
       b=getattr(pw,engine).launch()
       c=b.new_context(viewport={'width':1200,'height':850},service_workers='block')
       c.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
       c.add_cookies([{'name':'acs_account','value':grace,'url':base}])
       g=c.new_page();g.on('pageerror',lambda e:errors.append(str(e)))
       g.goto(base+'/#team/coord/library/'+ids['Weekly coordination agenda'])
       studio=g.locator('dialog[open]').last
       text=studio.locator('[data-rich] .ProseMirror, .ProseMirror').first
       text.wait_for()
       text.click();g.keyboard.press('ControlOrMeta+End')
       g.keyboard.press('Enter');g.keyboard.type('See the welcome plan')
       studio.get_by_role('button',name='Insert footnote (listed under Notes at the end)').click()
       g.keyboard.type('Approved in May.')
       until(lambda:'Approved in May.' in content()['text'],'footnote')
       studio.get_by_role('button',name='Insert or update table of contents').click()
       until(lambda:'## Contents' in content()['text'],'contents')
       text_now=content()['text']
       assert text_now.index('## Contents')<text_now.index('Review the retreat'),text_now
       assert '<sup>1</sup>' in text_now and '## Notes\n\n1. Approved in May.' in text_now,text_now
       studio.locator('summary[aria-label="File menu"]').click()
       studio.get_by_role('button',name='Header, footer and page numbers').click()
       d=g.locator('dialog[open]').last
       d.get_by_label('Header').fill('ACS Coordination');d.get_by_label('Footer').fill('Draft')
       d.get_by_role('button',name='Apply').click()
       until(lambda:content().get('page')=={'header':'ACS Coordination','footer':'Draft'},'page')
       pages=studio.get_by_role('button',name='Show pages')
       if pages.get_attribute('aria-pressed')!='true':pages.click()
       expect(studio.locator('.page-sheets .page-head').first).to_have_text('ACS Coordination')
       expect(studio.locator('.page-sheets .page-foot').first).to_contain_text('Draft  ·  1 / ')
       g.screenshot(path=OUT/'doc.png')
   finally: p.terminate();p.wait(5)
for engine in engines:
    run(engine);assert not errors,errors;print(engine,'Library document tools passed',flush=True)
