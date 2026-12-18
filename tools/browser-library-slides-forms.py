"""A staff member adds a text box, a shape and speaker notes to a slide, then turns on response alerts and a responses
spreadsheet for a form. Optional arguments: an engine and a screenshot folder."""
import json,sqlite3,sys,tempfile,time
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
        ids=seed(db,[user,user])
      content=lambda name:json.loads(sqlite3.connect(dbp).execute("select content from staff_library where name=?",(name,)).fetchone()[0])
      def until(check,what):
          for _ in range(150):
              try:
                  if check():return
              except Exception: pass
              time.sleep(.1)
          raise AssertionError(what)
      from playwright.sync_api import sync_playwright
      with sync_playwright() as pw:
        b=pw.__getattribute__(engine).launch()
        c=b.new_context(viewport={'width':1200,'height':850},service_workers='block')
        c.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
        c.add_cookies([{'name':'acs_account','value':grace,'url':base}])
        g=c.new_page();g.on('pageerror',lambda e:errors.append(str(e)))
        # Slides: a free text box, an ellipse and speaker notes.
        g.goto(base+'/#team/coord/library/'+ids['New student welcome'])
        studio=g.locator('dialog[open]').last
        studio.get_by_role('button',name='Add text box').click()
        studio.locator('[data-box="0"] textarea').fill('Dinner after the meeting')
        studio.get_by_role('button',name='Add shape').click()
        studio.locator('[data-box="1"] select').select_option('ellipse')
        studio.get_by_label('Speaker notes').fill('Welcome everyone by name.')
        until(lambda:content('New student welcome')['slides'][0].get('notes')=='Welcome everyone by name.' and len(content('New student welcome')['slides'][0]['boxes'])==2,'slide saved')
        slide=content('New student welcome')['slides'][0]
        assert slide['boxes'][0]['text']=='Dinner after the meeting' and slide['boxes'][1]['shape']=='ellipse',slide
        expect(studio.locator('.slide-thumb i.round')).to_have_count(1)
        studio.locator('[data-stage] canvas').first.wait_for(timeout=10000)
        g.screenshot(path=OUT/'slide.png')
        studio.get_by_role('button',name='Present').first.click()
        expect(studio.locator('.slide-notes')).to_contain_text('Welcome everyone by name.')
        g.keyboard.press('Escape');time.sleep(.5)
        # Forms: alerts and a linked spreadsheet.
        g.goto(base+'/#team/coord/library');g.reload()
        g.goto(base+'/#team/coord/library/'+ids['Retreat interest form'])
        studio=g.locator('dialog[open]').last
        studio.get_by_role('button',name='Responses').click()
        studio.get_by_label('Notify me about each response').check()
        until(lambda:sqlite3.connect(dbp).execute('select notify from library_form_settings').fetchone()[0]==1,'alerts saved')
        studio.get_by_role('button',name='Collect responses in a spreadsheet').click()
        expect(studio.get_by_role('link',name='Open Retreat interest form (Responses)')).to_be_visible(timeout=10000)
        rows=content('Retreat interest form (Responses)')['rows']
        assert rows[0][:2]==['Submitted','Name'],rows[0]
        g.screenshot(path=OUT/'form.png')
        c.close()
    finally: p.terminate();p.wait(5)
for engine in engines:
    run(engine);assert not errors,errors;print(engine,'Library slides and forms passed',flush=True)
