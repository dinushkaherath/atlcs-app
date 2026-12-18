"""Verify the selected source-image line stays centered during Home resizing."""
import os
from playwright.sync_api import sync_playwright, expect

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4178')
with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        browser = getattr(p, engine).launch()
        context = browser.new_context(viewport={'width': 390, 'height': 844}, service_workers='block')
        context.route('**/api/home-photos', lambda route: route.fulfill(json={
            'mode': 'single', 'photos': [{'id': 'original', 'src': '/assets/acs-intro.jpg', 'centerLine': 35}]
        }))
        page = context.new_page()
        page.goto(base + '/#home')
        page.locator('#browser-setup').get_by_role('button', name='Got it').click()
        expect(page.locator('[data-photo-open]')).to_be_enabled()
        for width in (320, 390, 700, 1200):
            page.set_viewport_size({'width': width, 'height': 844})
            page.wait_for_function("""() => {
                const im = document.querySelector('.home-welcome-photo');
                const h = im.naturalHeight * Math.max(im.clientWidth/im.naturalWidth,im.clientHeight/im.naturalHeight);
                const overflow = h - im.clientHeight;
                const expected = overflow > 0 ? Math.max(0,Math.min(1,(h*.35-im.clientHeight/2)/overflow)) : .5;
                return Math.abs(parseFloat(getComputedStyle(im).objectPosition.split(' ')[1])/100-expected)<.001;
            }""")
        context.close()
        browser.close()
        print(engine, 'responsive photo alignment passed')
