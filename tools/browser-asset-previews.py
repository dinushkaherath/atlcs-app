"""The Asset library grid shows 480 px previews: the first view shrinks the loaded original in the browser
and saves it, later views load only the preview, and the photo viewer still opens the original.

Run against an isolated preview:
  ATLCS_TEST_URL=http://127.0.0.1:PORT ATLCS_PREVIEW_DB=... python3 tools/browser-asset-previews.py
"""
import os
import sqlite3
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

ACS = os.environ['ATLCS_TEST_URL'].rstrip('/')
DB = Path(os.environ['ATLCS_PREVIEW_DB']).resolve()
assert urlsplit(ACS).hostname in ('localhost', '127.0.0.1')
assert DB.is_file()
ENGINES = [e for e in os.environ.get('ATLCS_ENGINES', 'chromium,webkit').split(',') if e]
INIT = """localStorage.setItem('atlcs:browser-setup-opt-out','1');
localStorage.setItem('atlcs:welcome-guide-seen','1');"""


def admin_account(playwright):
    api = playwright.request.new_context(base_url=ACS)
    email = uuid4().hex + '@example.test'
    result = api.post('/api/auth/register', data={'name': 'Asset previews', 'email': email, 'password': 'AssetPreviews123!'})
    assert result.ok, result.text()
    with sqlite3.connect(DB) as db:
        user = db.execute('SELECT user_id FROM accounts WHERE email=?', (email,)).fetchone()[0]
        db.execute('INSERT INTO media_admins(user_id) VALUES(?)', (user,))
    return api.storage_state()


with sync_playwright() as p:
    for engine in ENGINES:
        state = admin_account(p)
        browser = getattr(p, engine).launch()
        context = browser.new_context(storage_state=state, viewport={'width': 1200, 'height': 900},
                                      service_workers='block', reduced_motion='reduce')
        context.set_default_timeout(15000)
        context.add_init_script(INIT)
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        # A 1600 px photo stored the legacy way (bytes in D1), made by the browser itself.
        page.goto(ACS + '/#home')
        expect(page.locator('#mobile-nav .nav-item').first).to_be_visible()
        jpeg = page.evaluate("""() => { const c = document.createElement('canvas'); c.width = 1600; c.height = 1000;
          const g = c.getContext('2d'); g.fillStyle = '#3a7'; g.fillRect(0, 0, 1600, 1000); g.fillStyle = '#fff'; g.fillRect(200, 200, 600, 400);
          return c.toDataURL('image/jpeg', 0.9).split(',')[1]; }""")
        title = 'Preview photo ' + uuid4().hex[:8]
        with sqlite3.connect(DB) as db:
            db.execute("INSERT INTO asset_library(category,title,mime,image_base64) VALUES('home',?,'image/jpeg',?)", (title, jpeg))
            asset = db.execute('SELECT id FROM asset_library WHERE title=?', (title,)).fetchone()[0]
        saved = []
        page.on('request', lambda r: saved.append(r.url) if r.method == 'PUT' and 'thumb=1' in r.url else None)

        def grid_image():
            if page.url.endswith('#admin'):
                page.reload()
            else:
                page.goto(ACS + '/#admin')
            expect(page.locator('#mobile-nav .nav-item').first).to_be_visible()
            page.get_by_role('button', name='Asset library', exact=True).first.click()
            page.get_by_role('searchbox', name='Search assets').fill(title)
            image = page.locator('.asset-card').filter(has_text=title).locator('img')
            expect(image).to_have_count(1)
            image.scroll_into_view_if_needed()
            page.wait_for_function('i => i.complete && i.naturalWidth > 0', arg=image.element_handle())
            return image

        first = grid_image()
        assert first.evaluate('i => i.naturalWidth') == 1600
        page.wait_for_timeout(1500)
        assert any(asset in url for url in saved), 'the preview was not saved'
        again = grid_image()
        assert again.evaluate('i => i.naturalWidth') == 480, again.evaluate('i => i.naturalWidth')
        # The viewer still opens the full picture.
        original = page.request.get(ACS + '/api/admin/assets/' + asset)
        assert original.ok and len(original.body()) > 0 and original.headers['content-type'] == 'image/jpeg'
        assert not errors, errors
        print(engine, 'Asset library previews passed')
        browser.close()
