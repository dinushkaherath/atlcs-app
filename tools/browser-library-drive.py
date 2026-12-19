"""One staff member browses, creates, moves and edits Library items. Optional argument: a screenshot folder."""
import json,os,socket,sqlite3,subprocess,sys,tempfile,time
from pathlib import Path
from urllib.request import urlopen
from uuid import uuid4
from playwright.sync_api import sync_playwright
errors=[]
ROOT=Path(__file__).resolve().parents[1]
OUT=Path(sys.argv[1] if len(sys.argv)>1 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
src=(ROOT/'tools/browser-library-history.py').read_text().split('\ndef exercise')[0]
ns={'__file__':__file__};exec(src,ns);member=ns['member']
def seed(db,users):
    now=int(time.time()*1000);ids={}
    def add(name,parent=None,kind=None,content=None,bytes=None,who=0,ago=0,trash=None):
        i=str(uuid4());ids[name]=i
        c=json.dumps(content) if content else None
        db.execute('INSERT INTO staff_library(id,parent,name,kind,content,bytes,creator,created_at,modified_at,modified_by,trashed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
          (i,ids.get(parent),name,kind,c,len(c) if c else bytes,users[who],now-ago*36e5-9e6,now-ago*36e5,users[who],trash))
    add('Spring Retreat 2027',ago=30);add('Campus outreach',who=1,ago=80);add('Logistics','Spring Retreat 2027',ago=3)
    add('Transportation and drivers','Logistics',who=1,ago=3)
    doc={'text':'# Planning meeting\n\nReview the retreat budget.\n\n- Vans\n- Meals\n'}
    add('Weekly coordination agenda',None,'document',doc,who=1,ago=1)
    add('Retreat budget',None,'spreadsheet',{'rows':[['Item','Cost'],['Vans','1200'],['Meals','2400']]+[['','']]*20},ago=5)
    add('Retreat interest form',None,'form',{'description':'Tell us','questions':[{'title':'Name','type':'text','options':'','required':True}]},ago=26)
    add('New student welcome',None,'presentation',{'slides':[{'title':'Welcome','body':'Atlanta Christian Students','theme':'blue'}]},who=1,ago=50)
    add('Retreat flyer.pdf',bytes=812000,ago=70);add('Group photo.jpg',bytes=2300000,who=1,ago=100)
    add('Driver list',"Transportation and drivers",'document',doc,ago=2)
    add('Van quotes',"Transportation and drivers",'spreadsheet',{'rows':[['Item','Cost'],['Vans','1200']]},who=1,ago=2)
    return ids
def main(fn,engine):
  with tempfile.TemporaryDirectory() as s:
    k=socket.socket();k.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);k.bind(('127.0.0.1',int(os.environ.get('ATLCS_FIXTURE_PORT',0))));port=str(k.getsockname()[1]);k.close()
    base='http://127.0.0.1:'+port;dbp=Path(s,'hub.sqlite');log=open(Path(s,'l'),'w+')
    p=subprocess.Popen(['node','scripts/preview.mjs'],cwd=ROOT,env={**os.environ,'ATLCS_PREVIEW_DB':str(dbp),'ATLCS_PORT':port},stdout=log,stderr=log)
    try:
      for _ in range(150):
        try: urlopen(base+'/version.json',timeout=1);break
        except OSError: time.sleep(.1)
      toks=[member(dbp,'Grace Kim'),member(dbp,'Daniel Reyes')]
      with sqlite3.connect(dbp) as db:
        users=[db.execute('select user_id from profiles where name=?',(n,)).fetchone()[0] for n in('Grace Kim','Daniel Reyes')]
        ids=seed(db,users)
      with sync_playwright() as pw:
        b=getattr(pw,engine).launch()
        def page(w,h=850,t=0,**k):
          c=b.new_context(viewport={'width':w,'height':h},service_workers='block',**k)
          c.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
          c.add_cookies([{'name':'acs_account','value':toks[t],'url':base}])
          g=c.new_page();g.on('pageerror',lambda e:errors.append(str(e)));return g
        fn(page,base,ids,OUT)
    finally: p.terminate();p.wait(5)

from playwright.sync_api import expect
def f(page,base,ids,out):
    L=base+'/#team/coord/library';g=page(1200);g.goto(L)
    row=lambda t:g.locator('.library-item').filter(has_text=t)
    ed=g.locator('dialog.native-editor[open]');st=ed.get_by_role('status').first
    row('Retreat budget').wait_for(timeout=20000)
    # drag file to folder, then out through the path
    row('Retreat budget').drag_to(row('Campus outreach'));expect(row('Retreat budget')).to_have_count(0)
    row('Campus outreach').get_by_role('link').click();expect(row('Retreat budget')).to_be_visible()
    row('Retreat budget').drag_to(g.locator('.library-place nav a').first);expect(row('Retreat budget')).to_have_count(0)
    expect(g.get_by_text('This folder is empty')).to_be_visible();g.screenshot(path=out/'empty.png')
    # upload
    with g.expect_file_chooser() as fc:
        g.get_by_role('button',name='New',exact=True).click();g.get_by_role('menuitem',name='Upload files').click()
    fc.value.set_files([{'name':'Notes.txt','mimeType':'text/plain','buffer':b'hello'}]);expect(row('Notes.txt')).to_be_visible()
    row('Notes.txt').click(button='right');g.get_by_role('menuitem',name='Share…').click();g.get_by_role('button',name='Send in a chat').click()
    v=g.locator('[data-link-dialog] input').input_value();g.keyboard.press('Escape');g.keyboard.press('Escape')
    row('Notes.txt').click(button='right');g.get_by_role('menuitem',name='Rename').click();g.keyboard.type('Minutes');g.keyboard.press('Enter');expect(row('Minutes.txt')).to_be_visible()
    g.goto(v);g.wait_for_timeout(1500);expect(ed.locator('.cm-content')).to_contain_text('hello');g.get_by_role('button',name='Close editor').click();expect(ed).to_have_count(0)
    # folder menu rename of current folder
    g.get_by_role('button',name='Folder actions').click();g.get_by_role('menuitem',name='Rename').click();g.keyboard.type('Outreach');g.keyboard.press('Enter')
    expect(g.get_by_role('heading',name='Outreach')).to_be_visible()
    # document: style + link
    g.get_by_role('button',name='New',exact=True).click();g.get_by_role('menuitem',name='Document').click()
    expect(ed.get_by_label('File name')).to_be_focused(timeout=20000);g.keyboard.type('Guide');g.keyboard.press('Enter');expect(st).to_have_text('Renamed')
    b=ed.locator('[contenteditable=true]');b.click();g.keyboard.type('Big title');ed.get_by_label('Paragraph style').select_option('1');expect(b.locator('h1')).to_have_text('Big title')
    b.press('End');g.keyboard.press('Enter');expect(ed.get_by_label('Paragraph style')).to_have_value('0');ed.get_by_role('button',name='Add or edit link').click()
    g.get_by_label('Web address').fill('https://atlcs.app');g.get_by_role('button',name='Add link',exact=True).click();expect(b.locator('a')).to_have_attribute('href','https://atlcs.app');expect(st).to_have_text('Saved',timeout=8000)
    # rename, move and history from within the file
    ed.get_by_label('File menu').click();g.wait_for_timeout(150);g.screenshot(path=out/'filemenu.png')
    ed.get_by_role('button',name='Move to').click();g.locator('.library-path button').first.click();g.locator('.library-folders button',has_text='Spring').click();g.screenshot(path=out/'move2.png');g.get_by_role('button',name='Move here').click()
    expect(ed.locator('.studio-path')).to_contain_text('Spring Retreat 2027')
    b.click();g.keyboard.type(' after move');expect(st).to_have_text('Saved',timeout=8000)
    ed.get_by_label('File menu').click();ed.get_by_role('button',name='Version history').click();g.wait_for_timeout(800);expect(g.get_by_role('dialog',name='History · Guide')).to_contain_text('moved');g.keyboard.press('Escape')
    u=g.url;g.reload();expect(ed).to_contain_text('after move',timeout=20000);assert g.url==u
    g.get_by_role('button',name='Close editor').click();expect(ed).to_have_count(0)
    expect(g.get_by_role('heading',name='Spring Retreat 2027')).to_be_visible()
    # slides
    g.goto(L+'/'+ids['New student welcome']);ed.locator('[data-slide]').wait_for(timeout=20000);g.wait_for_timeout(500)
    ed.get_by_role('button',name='Add slide').click();ed.get_by_label('Title',exact=True).fill('Schedule');ed.get_by_label('Text',exact=True).fill('Friday\nSaturday');ed.get_by_label('Theme').select_option('forest');g.wait_for_timeout(300)
    expect(ed.locator('.slide-thumb').nth(1)).to_contain_text('Schedule')
    ed.get_by_role('button',name='Duplicate slide').click();expect(ed.locator('[data-slide]')).to_have_count(3)
    ed.locator('[data-slide="2"]').drag_to(ed.locator('[data-slide="0"]'));expect(ed.locator('[data-slide="0"]')).to_have_attribute('aria-current','true');expect(ed.locator('.slide-thumb').first).to_contain_text('Schedule')
    ed.locator('[data-slide="1"]').click();expect(ed.get_by_label('Title',exact=True)).to_have_value('Welcome');expect(st).to_have_text('Saved',timeout=8000);g.wait_for_timeout(400);g.screenshot(path=out/'slides.png')
    ed.locator('[data-stage]').dblclick(position={'x':60,'y':60});assert g.evaluate('document.activeElement.dataset.field')=='title'
    ed.get_by_role('button',name='Present',exact=True).click();g.wait_for_timeout(500);g.screenshot(path=out/'present.png');g.keyboard.press('ArrowRight');expect(ed.locator('.slide-counter')).to_have_text('3 / 3')
    ed.get_by_role('button',name='Edit slides').click();g.get_by_role('button',name='Close editor').click()
    # form
    g.goto(L+'/'+ids['Retreat interest form']);ed.locator('[data-command=add-question]').click(timeout=20000);expect(ed.get_by_label('Question 2',exact=True)).to_be_focused();g.keyboard.type('Campus');expect(st).to_have_text('Saved',timeout=8000)
    g.get_by_role('button',name='Close editor').click()
    for v in('recent','trash','hear'):
        g.goto(L+'/'+v);g.wait_for_timeout(900);g.screenshot(path=out/(v+'.png'))
    # A folder with files goes to trash with its contents.
    g.goto(L);row('Outreach').get_by_role('button',name='Actions').click();g.get_by_role('menuitem',name='Move to trash').click();g.locator('dialog[open]').get_by_role('button',name='Move to trash').click();expect(g.locator('.library-main [role=status]')).to_contain_text('Moved to trash');expect(row('Outreach')).to_have_count(0)
    # keyboard
    g.keyboard.press('/');g.keyboard.type('guide')
    # Search redraws once typing pauses (120 ms), so wait for the match before moving into the list.
    expect(g.locator('.library-list > .library-item')).to_have_count(1);expect(row('Guide')).to_be_visible();g.keyboard.press('ArrowDown');g.keyboard.press('Enter');expect(ed).to_contain_text('after move',timeout=20000)
    assert not errors,errors
for engine in ('chromium','webkit'):
    main(f,engine)
    print(engine,'Library workflows passed',flush=True)
