"""An administrator connects Google Drive, then a large Library upload goes to Drive and opens from the Library.
Google is a local stand-in (tools/fake-google-drive.mjs). Optional arguments: an engine and a screenshot folder."""
import os,socket,subprocess,sys,tempfile,time
from pathlib import Path
engines=sys.argv[1:2] or ['chromium','webkit'];OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
src=(Path(__file__).parent/'browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect\ndef f(')[0]
argv,sys.argv=sys.argv,sys.argv[:1];exec(src);sys.argv=argv
from playwright.sync_api import expect
OUT=Path(argv[2]) if len(argv)>2 else OUT
k=socket.socket();k.bind(('127.0.0.1',0));GPORT=k.getsockname()[1];k.close()
google=subprocess.Popen(['node',str(ROOT/'tools/fake-google-drive.mjs'),str(GPORT)],stdout=subprocess.DEVNULL)
time.sleep(.6)
os.environ.update(ACS_DRIVE_TEST_GOOGLE='http://127.0.0.1:%d'%GPORT,ACS_DRIVE_CLIENT_ID='client',ACS_DRIVE_CLIENT_SECRET='secret')
library_seed=seed
REF='1YXZ2IEN5-2Ys7tfIXFQmckdEuI_yIAOm'
def seed(db,users):
    db.execute('INSERT INTO media_admins VALUES (?)',(users[0],))
    # A video imported from a Drive link before: it stays in the original Drive.
    db.execute("INSERT INTO staff_library(id,parent,name,bytes,creator,created_at,object_key) VALUES('2b8c4f1e-7a3d-4e5f-9a1b-3c4d5e6f7a8b',NULL,'IMG_6938.MOV',4096,?,1,?)",(users[1],'gdrive-ref:'+REF))
    return library_seed(db,users)
import urllib.request,json as _json
urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:%d/test/files'%GPORT,data=_json.dumps({'id':REF,'name':'IMG_6938.MOV','type':'video/quicktime','size':4096}).encode(),headers={'content-type':'application/json'},method='POST')).read()
BIG=30*1000*1000+123
def f(page,base,ids,out):
    big=Path(tempfile.mkdtemp())/'Retreat video.mp4'
    with open(big,'wb') as fh:fh.write(bytes(range(256))*(BIG//256)+bytes(BIG%256))
    for width in (1200,390):
        admin=page(width);admin.goto(base+'/#team/coord/library')
        meter=admin.locator('[data-storage]');meter.locator('summary').first.wait_for(timeout=20000)
        if width==1200:
            meter.locator('summary').first.click()
            expect(meter).to_contain_text('Connect Google Drive to keep files over')
            meter.get_by_role('link',name='Connect Google Drive').click()
            expect(admin.locator('.library-main [role=status]').first).to_contain_text('Google Drive is connected',timeout=20000)
            assert '?drive' not in admin.url,admin.url
            # Large files go to a folder in a shared drive.
            for folder in ({'id':'0AbcSharedDriveRoot1','name':'Drive','driveId':'0AbcSharedDriveRoot1','driveName':'ACS Staff'},
                           {'id':'1TeamLibraryLargeFiles','name':'Library large files','driveId':'0AbcSharedDriveRoot1','driveName':'ACS Staff'}):
                urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:%d/test/folders'%GPORT,data=_json.dumps(folder).encode(),headers={'content-type':'application/json'},method='POST')).read()
            meter=admin.locator('[data-storage]');meter.locator('summary').first.click()
            meter.get_by_role('button',name='Choose folder').click()
            admin.locator('dialog[open]').get_by_label('Google Drive folder or shared drive link').fill('https://drive.google.com/drive/folders/1TeamLibraryLargeFiles')
            admin.locator('dialog[open]').get_by_role('button',name='Use this folder').click()
            expect(admin.locator('.library-main [role=status]').first).to_contain_text('Large files now go to ACS Staff › Library large files',timeout=10000)
        else:
            admin.locator('summary').first.wait_for()
        # Another staff member, not an administrator, uploads a large file; it goes to Drive.
        staff=page(width,t=1);staff.goto(base+'/#team/coord/library')
        staff.locator('.library-item').filter(has_text='Campus outreach').first.wait_for(timeout=20000)
        staff.locator('[data-storage] summary >> nth=0').wait_for(timeout=20000)
        staff.get_by_role('button',name='New',exact=True).click()
        expect(staff.get_by_role('menuitem',name='Upload files')).to_contain_text('go to Google Drive')
        staff.keyboard.press('Escape')
        name='Retreat video.mp4' if width==1200 else 'Retreat video 390.mp4'
        if width==390:
            big2=big.with_name(name);big2.write_bytes(big.read_bytes());chosen=big2
        else:chosen=big
        staff.locator('.library input[type=file]:not([data-import]):not([data-folder-pick])').set_input_files(str(chosen))
        row=staff.locator('.library-item').filter(has_text=name)
        expect(row.first).to_be_visible(timeout=60000)
        item=staff.evaluate("n=>fetch('/api/staff/library').then(r=>r.json()).then(d=>d.items.find(i=>i.name===n))",name)
        assert item and item['bytes']==BIG,item
        size=staff.evaluate("id=>fetch('/api/staff/library/'+id).then(r=>r.arrayBuffer()).then(b=>b.byteLength)",item['id'])
        assert size==BIG,size
        head=staff.evaluate("id=>fetch('/api/staff/library/'+id,{headers:{Range:'bytes=256-511'}}).then(async r=>[r.status,[...new Uint8Array(await r.arrayBuffer())].slice(0,3)])",item['id'])
        assert head==[206,[0,1,2]],head
        # The imported video opens from the original Drive through the connected account.
        ref=staff.evaluate("()=>fetch('/api/staff/library/2b8c4f1e-7a3d-4e5f-9a1b-3c4d5e6f7a8b',{headers:{Range:'bytes=0-9'}}).then(async r=>[r.status,r.headers.get('content-type'),[...new Uint8Array(await r.arrayBuffer())]])")
        assert ref==[206,'video/quicktime',list(range(10))],ref
        # The player streams it from the Library address (the test bytes are not a real video, so it may then fail to play).
        with staff.expect_request(lambda r:'2b8c4f1e-7a3d-4e5f-9a1b-3c4d5e6f7a8b' in r.url,timeout=10000):
            staff.locator('.library-item').filter(has_text='IMG_6938.MOV').locator('.library-link').first.click()
        expect(staff.locator('dialog.library-viewer')).to_be_visible()
        staff.keyboard.press('Escape')
        admin.reload();meter=admin.locator('[data-storage]');meter.locator('summary').first.click()
        expect(meter).to_contain_text('go to Google Drive › ACS Staff › Library large files (acs@example.test)')
        expect(meter).to_contain_text('MB uploaded there so far')
        expect(meter.locator('progress[aria-label="Google Drive storage"]')).to_have_attribute('max','10000000000000')
        expect(meter.locator('[data-drive-meter] summary')).to_contain_text('of 10 TB used in Google Drive')
        meter.locator('[data-drive-meter] summary').click();expect(meter.locator('[data-drive-meter]')).to_contain_text('Imported from Google Drive links')
        admin.screenshot(path=out/('library-drive-%d.png'%width));staff.screenshot(path=out/('library-drive-upload-%d.png'%width))
    assert not errors,errors
try:
    for engine in engines:
        main(f,engine);print(engine,'Library Drive uploads passed',flush=True)
finally:google.terminate()
