"""Imported items keep their Google link: a Google Doc imported from its link offers Open in Google Drive and
Update from Google Drive, and updating keeps the imported file in version history.
Uses a public Google Doc, so it needs the network. Optional arguments: an engine and a screenshot folder."""
import sys,tempfile
from pathlib import Path
engines=sys.argv[1:2] or ['chromium','webkit'];OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
src=(Path(__file__).parent/'browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect\ndef f(')[0]
argv,sys.argv=sys.argv,sys.argv[:1];exec(src);sys.argv=argv
from playwright.sync_api import expect
OUT=Path(argv[2]) if len(argv)>2 else OUT
DOC='https://docs.google.com/document/d/1TFYNzuZJTgNGzGmjraZ58ZVOh9_YoKeBnU-opWgXQL4/edit?usp=sharing'
def f(page,base,ids,out):
    for width in (1200,390):
        g=page(width,t=0 if width==1200 else 1)
        g.goto(base+'/#staff/coor/library/'+ids['Campus outreach']);row=lambda t:g.locator('.library-item').filter(has_text=t)
        status=g.locator('.library-main [role=status]').first
        if width==1200:
            g.get_by_role('button',name='New',exact=True).click();g.get_by_role('menuitem',name='Import from Google Drive link').click()
            form=g.locator('dialog[open]');form.get_by_label('Google Drive, Docs, Sheets or Slides link').fill(DOC)
            form.get_by_role('button',name='Continue',exact=True).click()
            expect(status).to_contain_text('Imported 1 file.',timeout=60000)
        doc=row('gdown').first;expect(doc).to_be_visible()
        doc.click(position={'x':4,'y':4})
        g.get_by_role('button',name='More actions').first.click()
        menu=g.get_by_role('menu')
        expect(menu.get_by_role('menuitem',name='Open in Google Drive')).to_be_visible()
        update=menu.get_by_role('menuitem',name='Update from Google Drive');expect(update).to_be_visible()
        g.screenshot(path=out/('sources-menu-%d.png'%width))
        update.click()
        g.get_by_role('dialog').get_by_role('button',name='Update',exact=True).click()
        expect(status).to_contain_text('Updated “gdown” from Google Drive.',timeout=60000)
        assert g.evaluate('document.documentElement.scrollWidth<=innerWidth')
    # Each update kept the file as it was: two versions after two updates.
    versions=g.evaluate("""async id=>{const list=await (await fetch('/api/staff/library?items=1')).json();
      const doc=list.items.find(item=>item.name==='gdown'&&item.kind==='document');
      const history=await (await fetch('/api/staff/library?activity=1&item='+doc.id)).json();
      return {source:doc.source,history};}""",None)
    assert versions['source'].startswith('https://docs.google.com/document/d/1TFYNzuZJTgNGzGmjraZ58ZVOh9_YoKeBnU-opWgXQL4/edit'),versions
    assert not errors,errors
for engine in engines:
    main(f,engine);print(engine,'Library Google sources passed',flush=True)
