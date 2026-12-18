"""Check compact date/time and greeting placement on Home with carousel controls."""
import os
from datetime import datetime, timezone
from playwright.sync_api import sync_playwright, expect

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4178').rstrip('/')
with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        browser = getattr(p, engine).launch()
        context = browser.new_context(viewport={'width': 390, 'height': 844},
                                      locale='en-US', timezone_id='America/New_York',
                                      reduced_motion='reduce', service_workers='block')
        context.route('**/api/home-photos', lambda route: route.fulfill(json={
            'mode': 'carousel', 'photos': [
                {'id': 'original', 'src': '/assets/acs-intro.jpg'},
                {'id': 'second', 'src': '/assets/acs-intro.jpg?second=1'}
            ]
        }))
        page = context.new_page()
        page.clock.set_fixed_time(datetime(2026, 12, 9, 17, 58, tzinfo=timezone.utc))
        page.goto(base+'/#home')
        page.locator('#browser-setup').get_by_role('button', name='Got it').click()
        opener = page.locator('[data-photo-open]')
        expect(opener).to_be_enabled()
        greeting = page.locator('[data-daily-greeting]')
        clock = page.locator('[data-local-clock]')
        controls = page.locator('.home-photo-controls')
        expect(greeting).to_have_text('Good afternoon.')
        expect(clock).to_have_text('Wed, Dec 9 · 12:58 PM')
        expect(clock).to_have_attribute('datetime', '2026-12-09T17:58:00.000Z')
        for width in (320, 390, 700, 1200):
            page.set_viewport_size({'width': width, 'height': 844})
            for visible in (False, True):
                if visible:
                    opener.click()
                    expect(controls).to_be_visible()
                page.wait_for_function("""() => {
                    const [copy,g,c] = ['.home-welcome-copy','[data-daily-greeting]','[data-local-clock]'].map(
                        selector=>document.querySelector(selector).getBoundingClientRect());
                    return Math.abs(g.left-copy.left)<2 && Math.abs(c.right-copy.right)<2 &&
                        g.right<c.left && g.top<=c.top && c.top<g.bottom;
                }""")
                g, c = greeting.bounding_box(), clock.bounding_box()
                if visible:
                    b=controls.bounding_box()
                    assert b['y']+b['height']<=min(g['y'],c['y']), (engine,width,b,g,c)
                    page.locator('[data-daily-passages] blockquote').click()
                    expect(controls).not_to_be_visible()
        context.close()
        browser.close()
        print(engine, 'compact clock, greeting and carousel controls passed')
