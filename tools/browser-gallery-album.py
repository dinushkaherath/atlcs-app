"""Verify the image-first Gallery (signed-in accounts) using an isolated preview database."""
import base64, os, sqlite3, subprocess
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4
from playwright.sync_api import sync_playwright, expect

base=os.environ.get('ATLCS_TEST_URL','http://127.0.0.1:4388').rstrip('/')
assert base.startswith('http://127.0.0.1:'),'Use a fresh isolated preview, not production.'
database=Path(os.environ['ATLCS_PREVIEW_DB']).resolve()
assert database.name!='hub.sqlite','Use an isolated fixture database.'
folder=Path(str(database)+'.reels');folder.mkdir(exist_ok=True)
photos=[Path('public/assets/'+name) for name in ('acs-intro-preview.jpg','campus.jpg','groups.jpg','bible.jpg','choosing.jpg','wiring.jpg')]
video_key='asset-'+str(uuid4());video_file=folder/video_key
subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=navy:s=320x180:d=1','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart','-f','mp4',str(video_file)],check=True)
video_id=uuid4().hex
# Dates in the middle of months avoid boundary ambiguity across local timezones.
dec=int(datetime(2026,12,15,12,tzinfo=timezone.utc).timestamp()*1000)
nov=int(datetime(2026,11,15,12,tzinfo=timezone.utc).timestamp()*1000)
with sqlite3.connect(database) as db:
    for index in range(34):
        filename=photos[index%len(photos)];encoded=base64.b64encode(filename.read_bytes()).decode();stamp=(dec if index<15 else nov)-index*1000
        db.execute("INSERT INTO asset_library(id,category,title,mime,image_base64,created,gallery) VALUES(?,?,?,?,?,?,1)",(uuid4().hex,'member',f'Album photo {index:02d}','image/jpeg',encoded,stamp))
    db.execute("INSERT INTO asset_library(id,category,title,mime,object_key,created,gallery) VALUES(?,?,?,?,?,?,1)",(video_id,'member','Album video fixture','video/mp4',video_key,dec+1000))
    db.execute("INSERT INTO asset_library(id,category,title,mime,image_base64,created,gallery) VALUES(?,?,?,?,?,?,0)",(uuid4().hex,'member','Private album fixture','image/jpeg',encoded,dec+10000))

with sync_playwright() as w:
    # Gallery needs sign-in (community approval is not required); a signed-out visitor sees no items.
    api=w.request.new_context(base_url=base)
    assert api.get('/api/gallery?q=&type=all&offset=0').status==401
    result=api.post('/api/auth/register',data={'name':'Gallery viewer','email':uuid4().hex+'@example.test','password':'GalleryViewer123!'})
    assert result.ok,result.text()
    state=api.storage_state()
    for engine in ('chromium','webkit'):
        browser=w.chromium.launch(channel='chrome',headless=True) if engine=='chromium' else w.webkit.launch()
        ctx=browser.new_context(viewport={'width':390,'height':844},storage_state=state);ctx.add_init_script("localStorage.setItem('atlcs:welcome-guide-seen','1');localStorage.setItem('atlcs:browser-setup-opt-out','1')")
        page=ctx.new_page();page.goto(base+'/#gallery',wait_until='domcontentloaded');expect(page.get_by_role('heading',name='Gallery',exact=True)).to_be_visible();expect(page.locator('.gallery-tile')).to_have_count(30);expect(page.locator('.gallery-count')).to_have_text('30+ items');expect(page.get_by_role('heading',name='December 2026')).to_be_visible();expect(page.get_by_role('heading',name='November 2026')).to_be_visible();assert page.locator('.gallery-tile').filter(has_text='Private album fixture').count()==0
        # Pagination appends within the existing month instead of repeating headings.
        page.get_by_role('button',name='Load more').click();expect(page.locator('.gallery-tile')).to_have_count(35);expect(page.locator('.gallery-count')).to_have_text('35 items');expect(page.get_by_role('heading',name='November 2026')).to_have_count(1)
        expect(page.locator('button[data-gallery-filter="all"]')).to_have_attribute('aria-pressed','true')
        first=page.get_by_role('button',name='View full-quality Album photo 00');first.click();viewer=page.locator('dialog.photo-viewer[open]');expect(viewer.locator('img')).to_be_visible();expect(viewer.locator('[data-photo-count]')).to_have_text('1 / 34');expect(viewer.locator('[data-photo-download]')).to_have_attribute('download','Album photo 00.jpg');viewer.get_by_role('button',name='Next photo').click();expect(viewer.locator('[data-photo-count]')).to_have_text('2 / 34');expect(viewer.locator('img')).to_have_attribute('alt','Album photo 01');viewer.get_by_role('button',name='Previous photo').click();expect(viewer.locator('[data-photo-count]')).to_have_text('1 / 34');viewer.get_by_role('button',name='Close photo').click();expect(first).to_be_focused()
        page.get_by_role('button',name='Videos',exact=True).click();expect(page.locator('.gallery-tile')).to_have_count(1);page.get_by_role('button',name='Play video Album video fixture').click();video=page.locator('dialog.gallery-video-viewer[open]');expect(video.locator('video')).to_be_visible();href=video.get_by_role('link',name='Download video').get_attribute('href');assert ctx.request.get(base+href).body()==video_file.read_bytes();video.get_by_role('button',name='Close video').click();expect(video).to_have_count(0)
        page.get_by_role('button',name='Photos',exact=True).click();expect(page.locator('.gallery-tile')).to_have_count(30);assert page.locator('.gallery-thumbnail video').count()==0
        page.get_by_role('button',name='Search gallery').click();search=page.get_by_role('searchbox',name='Search gallery');search.fill('Album photo 03');expect(page.locator('.gallery-tile')).to_have_count(1);expect(page.get_by_role('button',name='View full-quality Album photo 03')).to_be_visible();search.fill('nothing matches');expect(page.get_by_text('No matching photos or videos.')).to_be_visible();page.get_by_role('button',name='Clear gallery search').click();expect(page.locator('.gallery-tile')).to_have_count(30);page.get_by_role('button',name='Search gallery').click();expect(search).not_to_be_visible();page.get_by_role('button',name='All',exact=True).click();expect(page.locator('.gallery-tile')).to_have_count(30)
        for width,columns in ((320,2),(390,3),(768,4),(1200,5)):
            page.set_viewport_size({'width':width,'height':844});grid=page.locator('.gallery-grid').first;assert grid.evaluate("e=>getComputedStyle(e).gridTemplateColumns.split(' ').length")==columns;assert page.evaluate('document.documentElement.scrollWidth<=window.innerWidth'), width
            if width==390 and engine=='chromium':page.screenshot(path='/tmp/atlcs-gallery-mobile.png')
            if width==1200 and engine=='chromium':page.screenshot(path='/tmp/atlcs-gallery-desktop.png')
        ctx.close();browser.close();print(engine,'Gallery album groups, responsive grid, paging, search, filters, original photos/video and viewer navigation passed.')
