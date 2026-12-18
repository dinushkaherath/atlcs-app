"""Check public pop-ups wait for setup and stay dismissed after reload."""
import os
from playwright.sync_api import sync_playwright, expect

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4189')
with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        browser = getattr(p, engine).launch()
        context = browser.new_context(viewport={'width': 390, 'height': 844}, service_workers='block')
        context.route('**/api/announcements?view=popups', lambda route: route.fulfill(json={
            'announcements': [{'id': 'popup-test', 'title': 'Important update',
                               'body': 'Please check [upcoming events](#events).', 'showPopup': 1}]
        }))
        page = context.new_page()
        page.goto(base+'/#home')
        setup = page.locator('#browser-setup')
        popup = page.get_by_role('dialog', name='Important update')
        expect(setup).to_be_visible()
        expect(popup).not_to_be_visible()
        setup.get_by_text("Don’t show me again").click()
        setup.get_by_role('button', name='Got it').click()
        expect(popup).to_be_visible(timeout=20000)
        expect(popup.get_by_role('link', name='upcoming events')).to_be_visible()
        popup.get_by_role('button', name='Dismiss').click()
        expect(popup).not_to_be_visible()
        page.reload()
        page.wait_for_timeout(2000)
        expect(popup).not_to_be_visible()
        browser.close()
        print(engine, 'announcement popup dismissal persists')
