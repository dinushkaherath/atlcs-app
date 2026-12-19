"""Home shows screen-sized copies of uploaded photos: opening Admin → Home photos makes the missing
1280 and 2560 px copies in the manager's browser, Home then asks for ?w= and receives a copy, and the
full-screen viewer opens the original.

  ATLCS_TEST_URL=http://127.0.0.1:PORT ATLCS_PREVIEW_DB=... python3 tools/browser-home-display.py
"""
import json
import os
import sqlite3
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

ACS = os.environ['ATLCS_TEST_URL'].rstrip('/')
DB = Path(os.environ['ATLCS_PREVIEW_DB']).resolve()
assert urlsplit(ACS).hostname in ('localhost', '127.0.0.1') and DB.is_file()
INIT = "localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1');localStorage.setItem('atlcs:admin-guide-seen','1');"


WATCH_FADE = """addEventListener('DOMContentLoaded', () => new MutationObserver(changes => {
  for (const change of changes) for (const node of change.addedNodes)
    if (node.classList?.contains('is-entering')) window.__entering = true;
}).observe(document.body, {childList: true, subtree: true}));"""


def wait_for(page, check, tries=60):
    for _ in range(tries):
        if check():
            return True
        page.wait_for_timeout(250)
    return False


with sync_playwright() as p:
    api = p.request.new_context(base_url=ACS)
    email = uuid4().hex + '@example.test'
    assert api.post('/api/auth/register', data={'name': 'Home photos', 'email': email, 'password': 'HomeDisplay123!'}).ok
    with sqlite3.connect(DB) as db:
        user = db.execute('SELECT user_id FROM accounts WHERE email=?', (email,)).fetchone()[0]
        db.execute('INSERT OR IGNORE INTO media_admins(user_id) VALUES(?)', (user,))
    state = api.storage_state()
    for engine in ('chromium', 'webkit'):
        browser = getattr(p, engine).launch()
        context = browser.new_context(storage_state=state, viewport={'width': 390, 'height': 844}, device_scale_factor=3,
                                      service_workers='block', reduced_motion='reduce')
        context.set_default_timeout(20000)
        context.add_init_script(INIT)
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(ACS + '/#more')
        page.wait_for_timeout(1500)
        # A 3000 × 2000 original, uploaded the way Admin does.
        result = page.evaluate("""async () => {
          const c = document.createElement('canvas'); c.width = 3000; c.height = 2000;
          const g = c.getContext('2d');
          for (let i = 0; i < 400; i++) { g.fillStyle = `hsl(${i * 37 % 360} 60% 50%)`; g.fillRect((i * 97) % 3000, (i * 53) % 2000, 300, 200); }
          const file = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.95));
          const small = document.createElement('canvas'); small.width = 128; small.height = 85;
          small.getContext('2d').drawImage(c, 0, 0, 128, 85);
          const preview = small.toDataURL('image/jpeg', 0.6);
          const current = await (await fetch('/api/admin/home-photos')).json();
          const body = new FormData();
          body.append('photo-0', new File([file], 'big.jpg', {type: 'image/jpeg'}));
          body.append('settings', JSON.stringify({mode: 'single', revision: current.revision, photos: [{file: 'photo-0', preview}]}));
          const saved = await fetch('/api/admin/home-photos', {method: 'PUT', body});
          return {status: saved.status, body: await saved.json(), size: file.size};
        }""")
        assert result['status'] == 200, result
        photo = result['body']['photos'][0]['id']
        copies = []
        page.on('request', lambda r: copies.append(parse_qs(urlsplit(r.url).query).get('width', [''])[0])
                if r.method == 'PUT' and '/api/admin/home-photos/' in r.url else None)
        page.set_viewport_size({'width': 1200, 'height': 900})
        page.goto(ACS + '/#admin')
        page.get_by_role('button', name='Home photos', exact=True).first.click()
        assert wait_for(page, lambda: sorted(copies) == ['1280', '2560']), copies
        missing = page.evaluate("id => fetch('/api/admin/home-photos/' + id).then(r => r.json())", photo)
        assert wait_for(page, lambda: page.evaluate("id => fetch('/api/admin/home-photos/' + id).then(r => r.json())", photo)['missing'] == []), missing
        # A 390 px, 3x phone needs 1170 px: the 1280 copy.
        sizes = {}
        def seen(response):
            if '/api/home-photos/' + photo in response.url:
                sizes[response.url.split('/api/home-photos/')[1]] = len(response.body())
        page.on('response', seen)
        page.set_viewport_size({'width': 390, 'height': 844})
        page.goto(ACS + '/#home')
        image = page.locator('img.home-welcome-photo').first
        expect(image).to_be_visible()
        assert wait_for(page, lambda: any(k.startswith(photo + '?w=') for k in sizes)), sizes
        shown = [k for k in sizes if k.startswith(photo + '?w=')][0]
        assert shown.endswith('w=1280'), shown
        assert sizes[shown] < result['size'], (sizes, result['size'])
        natural = page.evaluate("() => [...document.images].filter(i => i.dataset.photo).map(i => i.naturalWidth)")
        assert natural and natural[0] == 1280, natural
        page.locator('[data-photo-open]').click()
        viewer = page.get_by_role('dialog').locator('img').first
        expect(viewer).to_be_visible()
        assert wait_for(page, lambda: viewer.evaluate('i => i.complete && i.naturalWidth') == 3000), viewer.evaluate('i => [i.src, i.naturalWidth]')
        # With motion on and a slow photo: the soft preview shows first, the photo fades in over it,
        # and afterwards only the photo remains. The viewer opens at once with the copy on screen.
        held = []
        slow = browser.new_context(storage_state=state, viewport={'width': 390, 'height': 844}, device_scale_factor=3,
                                   service_workers='block')
        slow.add_init_script(INIT)
        slow.add_init_script(WATCH_FADE)
        released = []
        slow.route('**/api/home-photos/' + photo + '?w=*', lambda route: route.continue_() if released else held.append(route))
        sp = slow.new_page()
        sp.on('pageerror', lambda e: errors.append(str(e)))
        sp.goto(ACS + '/#home')
        soft = sp.locator('img.home-welcome-photo.is-preview')
        expect(soft).to_have_count(1)
        assert 'blur' in soft.evaluate('i => getComputedStyle(i).filter'), soft.evaluate('i => getComputedStyle(i).filter')
        assert wait_for(sp, lambda: len(held) > 0)
        released.append(True)
        for route in held:
            route.continue_()
        photos = sp.locator('img.home-welcome-photo')
        settled = "i => !i.classList.contains('is-preview') && !i.classList.contains('is-entering')"
        assert wait_for(sp, lambda: photos.count() == 1 and photos.first.evaluate(settled)), photos.count()
        assert sp.evaluate('() => window.__entering === true'), 'the photo did not fade in'
        assert photos.first.evaluate('i => i.naturalWidth') == 1280
        sp.locator('[data-photo-open]').click()
        opened = sp.get_by_role('dialog').locator('img').first
        assert wait_for(sp, lambda: opened.evaluate('i => !i.hidden && i.naturalWidth > 0')), 'viewer stayed empty'
        assert wait_for(sp, lambda: opened.evaluate('i => i.naturalWidth') == 3000)
        slow.close()
        assert not errors, errors
        print(engine, 'Home display copies passed', {'original': result['size'], 'shown': sizes[shown]})
        browser.close()
