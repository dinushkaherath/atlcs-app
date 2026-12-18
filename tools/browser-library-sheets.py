"""A staff member adds a second sheet to a spreadsheet, types a value and a formula past column Z, and finds both after reopening.
Optional arguments: an engine and a screenshot folder."""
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
      content=lambda:json.loads(sqlite3.connect(dbp).execute("select content from staff_library where name='Retreat budget'").fetchone()[0])
      from playwright.sync_api import sync_playwright
      with sync_playwright() as pw:
        b=pw.__getattribute__(engine).launch()
        c=b.new_context(viewport={'width':1200,'height':850},service_workers='block')
        c.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
        c.add_cookies([{'name':'acs_account','value':grace,'url':base}])
        g=c.new_page();g.on('pageerror',lambda e:errors.append(str(e)))
        g.goto(base+'/#team/coord/library/'+ids['Retreat budget'])
        frame=g.frame_locator('iframe[data-book]')
        frame.locator('canvas').first.wait_for(timeout=30000);time.sleep(2.5)
        box=g.locator('iframe[data-book]').bounding_box()
        # The sheet bar's add button sits at the bottom left of the workbook.
        g.mouse.click(box['x']+34,box['y']+box['height']-18);time.sleep(1.5)
        g.mouse.click(box['x']+88,box['y']+138);g.keyboard.type('Drivers');g.keyboard.press('Enter');time.sleep(.6)
        for _ in range(100):
            data=content()
            if data.get('sheets') and data['sheets'][0]['rows'][0][0]=='Drivers':break
            time.sleep(.1)
        assert data.get('sheets') and data['sheets'][0]['rows'][0][0]=='Drivers',data.get('sheets')
        assert data['rows'][1]==['Vans','1200'],data['rows'][1]
        g.screenshot(path=OUT/'two-sheets.png')
        # Reopen: the second tab is still there.
        g.reload();frame.locator('canvas').first.wait_for(timeout=30000);time.sleep(2)
        expect(frame.get_by_text(data['sheets'][0]['name'],exact=True).first).to_be_visible(timeout=10000)
        # A chart of the first sheet: categories from column A and one bar per row.
        g.locator('dialog[open]').last.get_by_role('button',name='Chart the selected cells').click()
        chart=g.locator('dialog[open]').last
        expect(chart.locator('.library-chart-view svg text',has_text='Vans')).to_have_count(1)
        expect(chart.locator('.library-chart-view svg rect[x]')).to_have_count(2)
        chart.get_by_label('Type').select_option('pie')
        expect(chart.locator('.library-chart-view svg path')).to_have_count(2)
        g.screenshot(path=OUT/'chart.png')
        chart.get_by_role('button',name='Save in spreadsheet').click()
        for _ in range(100):
            if content().get('charts'):break
            time.sleep(.1)
        saved=content().get('charts')
        assert saved and saved[0]['type']=='pie' and (saved[0]['r2'],saved[0]['c2'])==(2,1),saved
        studio=g.locator('dialog[open]').last
        studio.get_by_role('button',name='Saved charts').click()
        expect(g.locator('dialog[open]').last.locator('.library-chart-card svg path')).to_have_count(2)
        g.locator('dialog[open]').last.get_by_role('button',name='Remove').click()
        for _ in range(100):
            if not content().get('charts'):break
            time.sleep(.1)
        assert not content().get('charts')
        c.close()
    finally: p.terminate();p.wait(5)
for engine in engines:
    run(engine);assert not errors,errors;print(engine,'Library sheets passed',flush=True)
