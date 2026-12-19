"""Verify the selected source-image line stays centered during Home resizing.

Needs ATLCS_TEST_URL (a running preview); signs in a freshly registered preview account.
"""
import os
from uuid import uuid4

from playwright.sync_api import sync_playwright, expect

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4178').rstrip('/')
INIT = "localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1');"
# Whether the photo's object-position puts source line 35% at the centre of the frame (the page's
# security policy blocks string wait_for_function, so this is evaluated from Python).
CENTERED = """() => {
    const im = [...document.querySelectorAll('.home-welcome-photo')].at(-1);
    if (!im?.naturalWidth) return false;
    const h = im.naturalHeight * Math.max(im.clientWidth/im.naturalWidth,im.clientHeight/im.naturalHeight);
    const overflow = h - im.clientHeight;
    const expected = overflow > 0 ? Math.max(0,Math.min(1,(h*.35-im.clientHeight/2)/overflow)) : .5;
    return Math.abs(parseFloat(getComputedStyle(im).objectPosition.split(' ')[1])/100-expected)<.001;
}"""

with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        api = p.request.new_context(base_url=base)
        registered = api.post('/api/auth/register', data={'name': 'Photo alignment', 'email': uuid4().hex + '@example.test',
                                                          'password': 'PhotoAlignment123!'})
        assert registered.ok, registered.text()
        browser = getattr(p, engine).launch()
        context = browser.new_context(viewport={'width': 390, 'height': 844}, service_workers='block',
                                      storage_state=api.storage_state())
        context.add_init_script(INIT)
        context.route('**/api/home-photos', lambda route: route.fulfill(json={
            'mode': 'single', 'photos': [{'id': 'original', 'src': '/assets/acs-intro.jpg', 'centerLine': 35}]
        }))
        page = context.new_page()
        page.goto(base + '/#home')
        expect(page.locator('[data-photo-open]')).to_be_enabled()
        for width in (320, 390, 700, 1200):
            page.set_viewport_size({'width': width, 'height': 844})
            for _ in range(60):
                if page.evaluate(CENTERED):
                    break
                page.wait_for_timeout(100)
            assert page.evaluate(CENTERED), f'{engine} {width}px: line 35% is not centred'
        context.close()
        browser.close()
        print(engine, 'responsive photo alignment passed')
