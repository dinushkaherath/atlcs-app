"""A Coordination project whose folder is a Team Library folder opens it in the app; other links still open a new tab.
Optional arguments: an engine and a screenshot folder."""
import json,sys,tempfile,time
from pathlib import Path
engines=sys.argv[1:2] or ['chromium','webkit'];OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
src=(Path(__file__).parent/'browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect\ndef f(')[0]
argv,sys.argv=sys.argv,sys.argv[:1];exec(src);sys.argv=argv
from playwright.sync_api import expect
OUT=Path(argv[2]) if len(argv)>2 else OUT
library_seed=seed
def seed(db,users):
    ids=library_seed(db,users);now=int(time.time()*1000)
    db.execute("INSERT INTO staff_coord_years(id,name,start_date,end_date,revision,created_at) VALUES('year','2026–2027','2026-08-01','2027-07-31',0,?)",(now,))
    db.execute("""INSERT INTO staff_coord_projects(id,year_id,title,stage,links_json,folder_url,created_at,updated_at)
      VALUES('7f3c2a10-1b2c-4d5e-8f90-123456789abc','year','Retreat','planning',?,?,?,?)""",(json.dumps([{'title':'Hospitality','url':'https://docs.google.com/spreadsheets/d/1Sf1eA_R25ZDMcMX86VSfSdDeVUnvVIXf6nd9tKdQunw/edit'}]),
      'ORIGIN/#team/coord/library/'+ids['Campus outreach'],now,now))
    return ids
def f(page,base,ids,out):
    for width in (1200,390):
        g=page(width);
        # The stored link names the production address; point it at this preview.
        g.route('**/api/staff/coord**',lambda route:route.fulfill(response=(r:=route.fetch()),body=r.text().replace('ORIGIN',base)))
        g.goto(base+'/#team/coord');item=g.locator('li').filter(has_text='Retreat').first
        folder=item.get_by_role('link',name='Folder')
        expect(folder).to_have_attribute('href','#team/coord/library/'+ids['Campus outreach']);assert folder.get_attribute('target') is None
        item.get_by_role('link',name='Retreat').click()
        library=g.get_by_role('link',name='Open in Library',exact=True)
        expect(library).to_have_attribute('href','#team/coord/library/'+ids['Campus outreach']);assert library.get_attribute('target') is None
        drive=g.get_by_role('link',name='Hospitality');expect(drive).to_have_attribute('target','_blank')
        g.screenshot(path=out/('coord-links-%d.png'%width))
        library.click();expect(g).to_have_url(base+'/#team/coord/library/'+ids['Campus outreach'])
        expect(g.locator('.library-title')).to_contain_text('Campus outreach',timeout=15000)
    assert not errors,errors
for engine in engines:
    main(f,engine);print(engine,'Coordination Library links passed',flush=True)
