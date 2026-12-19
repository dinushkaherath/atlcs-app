"""Verify reading plans stay available alongside the wide Bible reader.

Signed-out visitors only see the sign-in screen, so the app is opened with a
freshly registered preview account."""
import os
import uuid
from datetime import date
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

base = os.environ['ATLCS_TEST_URL'].rstrip('/')
assert urlsplit(base).hostname in {'127.0.0.1', 'localhost'}
today = date.today().isoformat()

def check_ebook_position(ebooks):
    expect(ebooks).to_be_in_viewport(ratio=0.99)
    assert ebooks.evaluate("""link => {
        const add = link.previousElementSibling;
        const button = add.getBoundingClientRect();
        const shortcut = link.getBoundingClientRect();
        return add.hasAttribute('data-new-reading-plan') &&
            button.right <= shortcut.left && Math.abs(button.top - shortcut.top) < 1;
    }""")

with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        browser = getattr(p, engine).launch()
        api = p.request.new_context(base_url=base)
        registered = api.post('/api/auth/register', data={
            'name': 'Reading Fixture', 'email': uuid.uuid4().hex + '@example.test', 'password': 'ReadingFixture123!'})
        assert registered.ok, registered.text()
        storage = api.get('/api/profile').json()['storageId']
        assert storage
        context = browser.new_context(viewport={'width': 1200, 'height': 800}, service_workers='block',
                                      storage_state=api.storage_state())
        api.dispose()
        # Device preferences are stored per signed-in account.
        context.add_init_script("""localStorage.setItem('atlcs:browser-setup-opt-out','1');
            localStorage.setItem('atlcs:account:%s:bible',JSON.stringify({book:42,chapter:3,verse:20}));""" % storage)
        context.route('**/api/songbase-library**', lambda r: r.fulfill(status=503))
        context.route('**/api/reading-schedule', lambda r: r.fulfill(json={'entries': [[today, 'John 3-4']]}))
        context.route('**/api/reading-plans', lambda r: r.fulfill(json={'plans': [
            {'id': 'fixture', 'name': 'A long fixture reading plan name', 'entries': [[today, 'John 5-6']]}
        ]}))
        page = context.new_page()
        page.goto(base + '/#more')
        more_title = page.get_by_role('heading', name='More', exact=True)
        expect(more_title).to_be_visible()
        title_size = more_title.evaluate('(e) => getComputedStyle(e).fontSize')
        expect(page.get_by_role('link', name='Free ebooks', exact=True)).to_be_visible()
        page.get_by_role('link', name='Free ebooks', exact=True).click()
        expect(page.get_by_role('heading', name='Free ebooks', exact=True)).to_be_visible()
        page.goto(base + '/#bible')
        heading = page.get_by_role('heading', name='Bible', exact=True)
        expect(heading).to_have_count(1)
        expect(heading).to_have_css('font-size', title_size)
        ebooks = page.get_by_role('link', name='Free ebooks', exact=True)
        expect(ebooks).to_be_visible()
        sidebar = page.locator('.ux-bible-controls')
        picker = page.locator('[data-reading-plan]')
        card = page.locator('.get-rooted-today')
        scrollport = page.locator('#page-scroll')
        expect(page.locator('#verses > h2')).to_have_text('John 3')
        assert scrollport.evaluate('e => e.scrollTop') == 0
        expect(card.locator('[data-plan-today-label]')).to_have_text('John 3-4')
        page.locator('[data-plan-today]').click()
        expect(page.locator('.bible-plan-chapter')).to_have_count(2)
        assert scrollport.evaluate('e => e.scrollTop') > 0
        page.locator('.nav-item[data-tab=more]').click()
        page.locator('.nav-item[data-tab=bible]').click()
        expect(page.locator('.bible-plan-chapter')).to_have_count(2)
        check_ebook_position(ebooks)
        assert scrollport.evaluate('e => e.scrollTop') == 0
        for width, height in ((1200, 800), (820, 800), (1024, 560)):
            page.set_viewport_size({'width': width, 'height': height})
            scrollport.evaluate('(e) => e.scrollTop = 0')
            expect(heading).to_be_in_viewport(ratio=1)
            check_ebook_position(ebooks)
            assert heading.evaluate("""e => {
                const title = e.getBoundingClientRect();
                const sidebar = document.querySelector('.ux-bible-controls').getBoundingClientRect();
                const reader = document.querySelector('.bible-reader').getBoundingClientRect();
                return title.bottom <= sidebar.top && title.bottom <= reader.top &&
                    Math.abs(title.left - sidebar.left) < 2;
            }""")
            scrollport.evaluate('(e) => e.scrollTop = 1200')
            expect(heading).not_to_be_in_viewport()
            expect(picker).to_be_in_viewport(ratio=1)
            expect(card.locator('[data-plan-today-title]')).to_be_in_viewport(ratio=1)
            expect(card.locator('[data-plan-today-label]')).to_be_in_viewport(ratio=1)
            expect(card.locator('[data-plan-today]')).to_be_in_viewport(ratio=1)
            assert sidebar.evaluate("""e => {
                const port = document.querySelector('#page-scroll').getBoundingClientRect();
                const bounds = e.getBoundingClientRect();
                return Math.abs(bounds.top - port.top - 8) < 2 &&
                    bounds.bottom <= port.bottom &&
                    e.scrollWidth <= e.clientWidth + 1;
            }""")
        # The real plan controls stay functional after reading has been scrolled.
        picker.select_option('preset:fixture')
        expect(card.locator('[data-plan-today-title]')).to_contain_text('A long fixture reading plan name')
        expect(card.locator('[data-plan-today-label]')).to_have_text('John 5-6')
        expect(page.locator('[data-reference]')).to_have_text('John 5-6')
        page.locator('[data-complete]').click()
        expect(card.locator('[data-plan-today-progress]')).to_have_text('✓ Complete')
        # The short side pane can itself scroll to chapter navigation.
        page.locator('#chapter').select_option('6')
        expect(page.locator('[data-reference]')).to_have_text('John 6')
        # Narrow layout returns the same plan controls to normal document flow.
        for width in (390, 320):
            page.set_viewport_size({'width': width, 'height': 844})
            scrollport.evaluate('(e) => e.scrollTop = 0')
            expect(heading).to_be_in_viewport(ratio=1)
            expect(picker).to_be_in_viewport(ratio=1)
            expect(card).to_be_in_viewport(ratio=1)
            check_ebook_position(ebooks)
            assert heading.evaluate("""(e, width) => {
                const title = e.getBoundingClientRect();
                const controls = document.querySelector('.reading-page-actions').getBoundingClientRect();
                return width <= 360 ? title.bottom <= controls.top : title.right <= controls.left;
            }""", width)
        expect(page.locator('.ux-bible-sidebar')).not_to_be_visible()
        scrollport.evaluate('(e) => e.scrollTop = 1200')
        expect(card).not_to_be_in_viewport()
        ebooks.click()
        expect(page.get_by_role('heading', name='Free ebooks', exact=True)).to_be_visible()
        page.get_by_role('link', name='Back to Bible', exact=True).click()
        expect(heading).to_be_visible()
        print('PASS', engine, 'standard scrolling title, sticky plan picker, daily reading and completion, scrollable chapter navigation, phone layout')
        context.close()
        browser.close()
