"""Staff comment on a Library document, mention someone, suggest a change and accept it.
Optional arguments: an engine and a screenshot folder."""
import sqlite3,sys,tempfile,time
from pathlib import Path
engines=sys.argv[1:2] or ['chromium','webkit'];OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
src=(Path(__file__).parent/'browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect\ndef f(')[0]
argv,sys.argv=sys.argv,sys.argv[:1];exec(src);sys.argv=argv
from playwright.sync_api import expect
OUT=Path(argv[2]) if len(argv)>2 else OUT
SELECT='''word=>{const root=document.querySelector('dialog[open] [data-rich]');root.querySelector('.ProseMirror').focus();const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  for(let n=walker.nextNode();n;n=walker.nextNode()){const i=n.data.indexOf(word);if(i>=0){const r=document.createRange();r.setStart(n,i);r.setEnd(n,i+word.length);
  const s=getSelection();s.removeAllRanges();s.addRange(r);return true;}}return false;}'''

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
      grace,daniel=member(dbp,'Grace Kim'),member(dbp,'Daniel Reyes')
      with sqlite3.connect(dbp) as db:
        users=[db.execute('select user_id from profiles where name=?',(n,)).fetchone()[0] for n in('Grace Kim','Daniel Reyes')]
        ids=seed(db,users)
      doc=ids['Weekly coordination agenda']
      from playwright.sync_api import sync_playwright
      with sync_playwright() as pw:
        b=pw.__getattribute__(engine).launch()
        def page(w,token):
          c=b.new_context(viewport={'width':w,'height':850},service_workers='block')
          c.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
          c.add_cookies([{'name':'acs_account','value':token,'url':base}])
          g=c.new_page();g.on('pageerror',lambda e:errors.append(str(e)));return g
        def open_doc(g):
          g.goto(base+'/#team/coord/library/'+doc)
          ed=g.locator('dialog.native-editor[open]');expect(ed.locator('[data-rich] .ProseMirror')).to_contain_text('budget',timeout=20000)
          return ed
        for width in (1200,390):
          g=page(width,grace);ed=open_doc(g)
          word='retreat budget' if width==1200 else 'Meals'
          assert g.evaluate(SELECT,word)
          ed.get_by_role('button',name='Comments').click()
          panel=ed.get_by_role('complementary',name='Comments')
          expect(panel.locator('[data-quote]')).to_contain_text(word)
          box=panel.get_by_label('New comment');box.fill('@Dan');panel.get_by_role('option',name='Daniel Reyes').click()
          box.press_sequentially('can you check this?')
          panel.get_by_label('Suggest a replacement for the selected text').check()
          panel.get_by_label('Replace with').fill('trip budget' if width==1200 else 'Meals and snacks')
          panel.get_by_role('button',name='Comment',exact=True).click()
          expect(panel.get_by_role('status')).to_have_text('Suggestion added')
          thread=panel.locator('.comment-thread').first
          expect(thread.locator('.comment-mention')).to_have_text('@Daniel Reyes')
          expect(ed.locator('.studio-count')).to_have_text('1')
          assert g.evaluate('document.documentElement.scrollWidth<=innerWidth')
          g.screenshot(path=OUT/('comment-%d.png'%width))
          # Grace can resolve, but only someone who can edit accepts; she can, so Daniel does it to test the alert.
          title=sqlite3.connect(dbp).execute("select title from notification_inbox where user_id=? and title like '%mentioned you%'",(users[1],)).fetchall()
          assert len(title)==(1 if width==1200 else 2),title
          g.context.close()
          d=page(width,daniel);ed=open_doc(d)
          ed.get_by_role('button',name='Comments').click();panel=ed.get_by_role('complementary',name='Comments')
          thread=panel.locator('.comment-thread').first;expect(thread).to_contain_text('can you check this?')
          thread.get_by_role('button',name='Accept').click()
          expect(panel.get_by_role('status')).to_have_text('Suggestion accepted')
          expect(ed.locator('[data-rich] .ProseMirror')).to_contain_text('trip budget' if width==1200 else 'Meals and snacks')
          expect(ed.get_by_role('status').first).to_have_text('Saved',timeout=10000)
          expect(ed.locator('.studio-count')).to_be_hidden()
          panel.get_by_label('Resolved').check();expect(panel.locator('.comment-outcome').first).to_contain_text('Suggestion accepted by Daniel Reyes')
          d.screenshot(path=OUT/('accepted-%d.png'%width));d.context.close()
        text=sqlite3.connect(dbp).execute('select content from staff_library where id=?',(doc,)).fetchone()[0]
        assert 'trip budget' in text and 'Meals and snacks' in text,text
        assert sqlite3.connect(dbp).execute("select count(*) from notification_inbox where user_id=? and title like '%accepted your suggestion%'",(users[0],)).fetchone()[0]==2
    finally: p.terminate();p.wait(5)
for engine in engines:
    run(engine);assert not errors,errors;print(engine,'Library comments passed',flush=True)
