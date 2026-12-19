"""Access-checked avatars stay no-store on the network but are kept in page memory: redrawing the same
avatar does not download it again, avatars off screen wait until scrolled near, and a failed photo falls
back to initials.

  ATLCS_TEST_URL=http://127.0.0.1:PORT python3 tools/browser-avatar-memory.py
"""
import base64
import os
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ACS = os.environ['ATLCS_TEST_URL'].rstrip('/')
assert urlsplit(ACS).hostname in ('localhost', '127.0.0.1')
PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')
INIT = "localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1');"

with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        browser = getattr(p, engine).launch()
        context = browser.new_context(service_workers='block', viewport={'width': 390, 'height': 800})
        context.add_init_script(INIT)
        hits = {}

        def photo(route):
            path = urlsplit(route.request.url).path
            hits[path] = hits.get(path, 0) + 1
            if path.endswith('/missing'):
                route.fulfill(status=404, body='')
            else:
                route.fulfill(status=200, body=PNG, headers={'Content-Type': 'image/png', 'Cache-Control': 'private, no-store'})
        context.route('**/api/fixture-avatar/**', photo)
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(ACS + '/#home')
        page.wait_for_load_state('load'); page.wait_for_timeout(1500)
        result = page.evaluate("""async () => {
          const {showAvatar, showChatAvatar} = await import('/ui.js');
          const wait = ms => new Promise(r => setTimeout(r, ms));
          const box = document.createElement('div'); box.style.cssText = 'position:fixed;inset:0;overflow:auto;z-index:99999;background:#fff'; document.body.append(box);
          const loaded = async el => { for (let i = 0; i < 50; i++) { const img = el.querySelector('img'); if (img?.complete && img.naturalWidth) return img.src; await wait(50); } return null; };
          for (let i = 0; i < 5; i++) { const a = document.createElement('span'); box.replaceChildren(a); showAvatar(a, {name: 'Ann Lee', photo: '/api/fixture-avatar/one'}); await loaded(a); }
          const redraw = await loaded(box.firstChild);
          // Far below the screen: not fetched until scrolled near.
          const spacer = document.createElement('div'); spacer.style.height = '4000px';
          const far = document.createElement('span'); far.style.display = 'inline-block'; far.style.width = '40px'; far.style.height = '40px';
          box.append(spacer, far);
          showChatAvatar(far, {name: 'Far Away', photo: '/api/fixture-avatar/far'});
          await wait(500);
          const before = !!far.querySelector('img')?.src;
          far.scrollIntoView(); await loaded(far);
          const missing = document.createElement('span'); box.append(missing);
          showAvatar(missing, {name: 'No Photo', photo: '/api/fixture-avatar/missing'});
          await wait(800);
          return {redraw: redraw?.startsWith('blob:'), farBefore: before, farAfter: far.querySelector('img')?.src?.startsWith('blob:'), fallback: missing.textContent};
        }""")
        assert result['redraw'], result
        assert hits.get('/api/fixture-avatar/one') == 1, hits
        assert not result['farBefore'] and result['farAfter'] and hits.get('/api/fixture-avatar/far') == 1, (result, hits)
        assert result['fallback'] == 'NP' and hits.get('/api/fixture-avatar/missing') == 1, (result, hits)
        assert not errors, errors
        print(engine, 'avatar memory passed', hits)
        browser.close()
