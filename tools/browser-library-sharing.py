"""Staff share Library items with a member outside staff, by link with a signed-out visitor, and restrict a folder.
Optional arguments: an engine and a screenshot folder."""
import json,sqlite3,sys,tempfile,time
from pathlib import Path
from uuid import uuid4
engines=sys.argv[1:2] or ['chromium','webkit'];OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
src=(Path(__file__).parent/'browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect\ndef f(')[0]
argv,sys.argv=sys.argv,sys.argv[:1];exec(src);sys.argv=argv
from playwright.sync_api import expect
OUT=Path(argv[2]) if len(argv)>2 else OUT

def outsider(database,name):
    token=member(database,name)
    with sqlite3.connect(database) as db:
        user=db.execute('select user_id from profiles where name=?',(name,)).fetchone()[0]
        db.execute('delete from account_roles where user_id=?',(user,))
    return token,user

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
      sam,sam_id=outsider(dbp,'Sam Visitor')
      pat,_=outsider(dbp,'Pat Newcomer')
      with sqlite3.connect(dbp) as db:
        users=[db.execute('select user_id from profiles where name=?',(n,)).fetchone()[0] for n in('Grace Kim','Daniel Reyes')]
        ids=seed(db,users)
      from playwright.sync_api import sync_playwright
      with sync_playwright() as pw:
        b=pw.__getattribute__(engine).launch()
        def page(w,token=None):
          c=b.new_context(viewport={'width':w,'height':850},service_workers='block')
          c.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
          if token:c.add_cookies([{'name':'acs_account','value':token,'url':base}])
          g=c.new_page();g.on('pageerror',lambda e:errors.append(str(e)));return g
        for width in (1200,390):
          folder=ids['Spring Retreat 2027'] if width==1200 else ids['Campus outreach']
          name='Spring Retreat 2027' if width==1200 else 'Campus outreach'
          g=page(width,grace);g.goto(base+'/#team/coord/library');row=lambda pg,t:pg.locator('.library-item').filter(has_text=t)
          row(g,name).wait_for(timeout=20000)
          row(g,name).get_by_role('button',name='Actions').click();g.get_by_role('menuitem',name='Share…').click()
          d=g.get_by_role('dialog',name='Share “'+name+'”');expect(d.get_by_role('heading',name='General access')).to_be_visible()
          d.get_by_label('Name or email address').fill('Sam');d.get_by_role('option',name='Sam Visitor').click()
          d.locator('.library-share-chosen select').select_option('commenter');d.get_by_role('button',name='Share',exact=True).click()
          expect(d.locator('[data-people]')).to_contain_text('Sam Visitor');expect(d.get_by_role('status')).to_contain_text('Shared with Sam Visitor')
          d.locator('[data-link-access]').select_option('public');expect(d.get_by_role('button',name='Copy link')).to_be_visible()
          token=g.evaluate('id=>fetch("/api/staff/library/"+id+"?sharing=1").then(r=>r.json()).then(r=>r.link.token)',folder)
          g.screenshot(path=OUT/('share-dialog-%d.png'%width))
          if width==1200:
            # Grace created the retreat folder, so she can restrict it from other staff.
            d.locator('[data-staff-access]').select_option('none');expect(d.get_by_role('status')).to_contain_text('Staff access changed')
          g.keyboard.press('Escape');expect(row(g,name).locator('.library-badge')).to_be_visible()
          assert g.evaluate('document.documentElement.scrollWidth<=innerWidth')
          # The member is notified and sees the folder under Shared files.
          m=page(width,sam);m.goto(base+'/#files');expect(row(m,name)).to_be_visible(timeout=20000)
          expect(m.get_by_role('button',name='New',exact=True)).to_be_hidden()
          assert sqlite3.connect(dbp).execute('select count(*) from notification_inbox where user_id=? and path=?',(sam_id,'#files/'+folder)).fetchone()[0]==1
          row(m,name).get_by_role('link').click();m.screenshot(path=OUT/('member-folder-%d.png'%width))
          if width==1200:
            row(m,'Logistics').get_by_role('link').click();expect(row(m,'Transportation and drivers')).to_be_visible()
            expect(m.locator('.library-place nav')).to_contain_text('Shared with me')
          m.context.close()
          # A visitor who is not signed in opens the public link read only.
          v=page(width);v.goto(base+'/#files/s/'+token);expect(row(v,'Logistics') if width==1200 else v.get_by_text('This folder is empty')).to_be_visible(timeout=20000)
          expect(v.get_by_role('button',name='New',exact=True)).to_be_hidden();assert v.url.endswith('#files/'+folder),v.url
          v.screenshot(path=OUT/('visitor-%d.png'%width));v.context.close()
          if width==1200:
            # Other staff no longer see the restricted folder.
            o=page(width,daniel);o.goto(base+'/#team/coord/library');row(o,'Campus outreach').wait_for(timeout=20000)
            expect(row(o,name)).to_have_count(0);o.context.close()
          g.context.close()
        # A shared document opens view only for a member with view access.
        g=page(1200,grace);g.goto(base+'/#team/coord/library');row(g,'Weekly coordination agenda').wait_for(timeout=20000)
        g.evaluate('''([id,user])=>fetch("/api/staff/library/"+id,{method:"PUT",headers:{"content-type":"application/json"},
          body:JSON.stringify({action:"share",people:[{user_id:user,role:"viewer"}]})}).then(r=>{if(!r.ok)throw new Error(r.status)})''',[ids['Weekly coordination agenda'],sam_id])
        g.context.close()
        m=page(390,sam);m.goto(base+'/#files');row(m,'Weekly coordination agenda').get_by_role('link').click()
        ed=m.locator('dialog.native-editor[open]');expect(ed.get_by_role('status').first).to_have_text('View only',timeout=20000)
        expect(ed.get_by_label('File name')).to_have_count(0);m.screenshot(path=OUT/'member-view-only.png');m.context.close()
        # A public link to a file at the top of the Library opens it for a signed-out visitor, over the shared list, not the sign-in screen.
        g=page(390,grace);g.goto(base+'/#team/coord/library');row(g,'Weekly coordination agenda').wait_for(timeout=20000)
        token=g.evaluate('''id=>fetch("/api/staff/library/"+id,{method:"PUT",headers:{"content-type":"application/json"},
          body:JSON.stringify({action:"share",link:{access:"public",role:"viewer"}})}).then(()=>fetch("/api/staff/library/"+id+"?sharing=1")).then(r=>r.json()).then(r=>r.link.token)''',ids['Weekly coordination agenda'])
        g.context.close()
        v=page(390);v.goto(base+'/#files/s/'+token)
        ed=v.locator('dialog.native-editor[open]');expect(ed.get_by_role('status').first).to_have_text('View only',timeout=20000)
        expect(v.get_by_role('button',name='Sign up')).to_have_count(0);v.screenshot(path=OUT/'visitor-file.png')
        v.keyboard.press('Escape');expect(row(v,'Weekly coordination agenda')).to_be_visible();v.context.close()
        # A public link that lets people edit: visitors who are not signed in view and are asked to sign in; signed-in accounts edit,
        # in folders and files below the shared folder too.
        g=page(1200,grace);g.goto(base+'/#team/coord/library');row(g,'Campus outreach').wait_for(timeout=20000)
        row(g,'Campus outreach').get_by_role('button',name='Actions').click();g.get_by_role('menuitem',name='Share…').click()
        d=g.get_by_role('dialog',name='Share “Campus outreach”');d.locator('[data-link-access]').select_option('public')
        expect(d.get_by_role('status')).to_contain_text('Link turned on');d.locator('[data-link-role]').select_option('editor');expect(d).to_contain_text('they sign in to edit')
        g.wait_for_timeout(500);token=g.evaluate('id=>fetch("/api/staff/library/"+id+"?sharing=1").then(r=>r.json()).then(r=>r.link)',ids['Campus outreach'])
        assert token['role']=='editor',token;token=token['token']
        g.evaluate('''([doc,folder])=>fetch("/api/staff/library",{method:"PUT",headers:{"content-type":"application/json"},
          body:JSON.stringify({action:"move",ids:[doc],parent:folder})}).then(r=>{if(!r.ok)throw new Error(r.status)})''',[ids['Van quotes'],ids['Campus outreach']])
        g.context.close()
        v=page(390);v.goto(base+'/#files/s/'+token);expect(v.get_by_role('link',name='Sign in to edit')).to_be_visible(timeout=20000)
        expect(row(v,'Van quotes')).to_be_visible();v.screenshot(path=OUT/'visitor-sign-in-to-edit.png');v.context.close()
        # Pat has nothing shared yet, so More has no Shared files; after opening the link, it does, and Pat can edit inside the folder.
        m=page(390,pat);m.goto(base+'/#more');m.get_by_role('heading',name='More').wait_for(timeout=20000);m.wait_for_timeout(1500)
        expect(m.get_by_role('link',name='Shared files')).to_have_count(0)
        m.goto(base+'/#files/s/'+token);row(m,'Van quotes').get_by_role('link').click()
        ed=m.locator('dialog.native-editor[open]');ed.wait_for(timeout=20000);m.wait_for_timeout(1500)
        expect(ed.get_by_text('View only')).to_have_count(0);expect(ed.get_by_label('File name')).to_be_visible()
        m.screenshot(path=OUT/'member-link-edit.png');m.keyboard.press('Escape')
        m.goto(base+'/#more');link=m.locator('a[href="#files"]').filter(has_text='Shared files');expect(link).to_be_visible(timeout=20000)
        m.screenshot(path=OUT/'more-shared-files.png');link.click();expect(row(m,'Campus outreach')).to_be_visible(timeout=20000);m.context.close()
    finally: p.terminate();p.wait(5)
for engine in engines:
    run(engine);assert not errors,errors;print(engine,'Library sharing passed',flush=True)
