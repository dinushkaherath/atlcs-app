"""Large photos and videos in a Google Drive import become Library links; other files are still copied.
Google's answers are stubbed in the browser, so no network is needed. Optional arguments: an engine and a screenshot folder."""
import json,sys,tempfile
from pathlib import Path
from urllib.parse import urlparse,parse_qs
engines=sys.argv[1:2] or ['chromium','webkit'];OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
src=(Path(__file__).parent/'browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect\ndef f(')[0]
argv,sys.argv=sys.argv,sys.argv[:1];exec(src);sys.argv=argv
from playwright.sync_api import expect
OUT=Path(argv[2]) if len(argv)>2 else OUT
FOLDER='https://drive.google.com/drive/folders/1AAAAAAAAAAAAAAAAAAAAA'
VIDEO='https://drive.google.com/file/d/1VVVVVVVVVVVVVVVVVVVVV/view'
PHOTO='https://drive.google.com/file/d/1PPPPPPPPPPPPPPPPPPPPP/view'
SMALL='https://drive.google.com/file/d/1SSSSSSSSSSSSSSSSSSSSS/view'
ALONE='https://drive.google.com/file/d/1LLLLLLLLLLLLLLLLLLLLL/view'
def google(route):
    q=parse_qs(urlparse(route.request.url).query);link=q['google'][0]
    if 'download' not in q:
        if link==FOLDER:return route.fulfill(json={'type':'folder','name':'Retreat media','link':FOLDER,'items':[
            {'name':'Worship night.mov','type':'file','link':VIDEO},{'name':'Group photo.HEIC','type':'file','link':PHOTO},{'name':'Schedule.txt','type':'file','link':SMALL}]})
        return route.fulfill(json={'type':'file','link':link})
    big={VIDEO:'Worship night.mov',PHOTO:'Group photo.HEIC',ALONE:'Baptisms 2026.mp4'}
    if link in big:return route.fulfill(headers={'x-google-link':'1','content-type':'application/json'},body=json.dumps({'link':link,'name':big[link],'size':900000000}))
    route.fulfill(headers={'x-file-name':'Schedule.txt','content-type':'application/octet-stream'},body=b'Friday 7 pm')
# The Worker copies files from Google itself; stub its answers too. Schedule.txt answers 413, so the browser downloads and uploads it.
def copy(route):
    body=route.request.post_data_json if route.request.method=='POST' and (route.request.post_data or '').startswith('{"google"') else None
    if not body:return route.continue_()
    big={VIDEO:'Worship night.mov',PHOTO:'Group photo.HEIC',ALONE:'Baptisms 2026.mp4'}
    if body['google'] in big:return route.fulfill(json={'google_link':{'link':body['google'],'name':big[body['google']],'size':900000000}})
    route.fulfill(status=413,json={'error':'Too large to copy in one piece.'})
def f(page,base,ids,out):
    for width in (1200,390):
        g=page(width,t=0 if width==1200 else 1);g.route('**/api/staff/library?google=*',google);g.route('**/api/staff/library',copy)
        g.goto(base+'/#team/coord/library/'+ids['Campus outreach']);row=lambda t:g.locator('.library-item').filter(has_text=t)
        status=g.locator('.library-main [role=status]').first
        def start(link):
            g.get_by_role('button',name='New',exact=True).click();g.get_by_role('menuitem',name='Import from Google Drive link').click()
            form=g.locator('dialog[open]');expect(form).to_contain_text('over 25 MB stay in Google Drive')
            form.get_by_label('Google Drive, Docs, Sheets or Slides link').fill(link);form.get_by_role('button',name='Continue',exact=True).click()
        if width==1200:
            start(ALONE);expect(status).to_contain_text('Imported 1 link.',timeout=30000)
            expect(status).to_contain_text('stay in Google Drive');expect(row('Baptisms 2026.mp4')).to_be_visible()
        start(FOLDER);choice=g.get_by_role('dialog',name='Import “Retreat media”');choice.get_by_role('button',name='Import',exact=True).click()
        # At 390 the folder is imported again, and what the first import made is skipped.
        expect(status).to_contain_text('Imported 1 file, 2 links and 1 folder.' if width==1200 else 'Imported 0 files. 3 files already here were skipped.',timeout=30000)
        g.screenshot(path=out/('google-media-%d.png'%width))
        row('Retreat media').first.get_by_role('link').click()
        for name in ('Worship night.mov','Group photo.HEIC','Schedule.txt'):expect(row(name).first).to_be_visible()
        items=g.evaluate("fetch('/api/staff/library').then(r=>r.json()).then(d=>d.items.filter(i=>!i.trashed_at).map(i=>[i.name,i.link]))")
        links={n:l for n,l in items}
        assert links['Worship night.mov']==VIDEO and links['Group photo.HEIC']==PHOTO and links['Schedule.txt'] is None,links
        if width==1200:assert links['Baptisms 2026.mp4']==ALONE
        assert g.evaluate('document.documentElement.scrollWidth<=innerWidth')
    assert not errors,errors
for engine in engines:
    main(f,engine);print(engine,'Library Google media links passed',flush=True)
