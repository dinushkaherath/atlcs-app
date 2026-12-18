"""Check arrows and hjkl across lists, grids, and the primary tabs."""
import os
from playwright.sync_api import expect, sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4178')
with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        browser = getattr(p, engine).launch()
        context = browser.new_context(viewport={'width': 1200, 'height': 900}, service_workers='block')
        context.add_init_script("localStorage.setItem('atlcs:guest:keyboard-shortcuts', 'true'); localStorage.setItem('atlcs:browser-setup-opt-out', '1')")
        context.route('**/api/songbase-library**', lambda r: r.fulfill(status=503))
        context.route('**/api/media', lambda r: r.fulfill(json={'items': [
            {'id': str(i), 'title': f'Recording {i}', 'collection': f'Series {i}',
             'created': 5-i, 'subtitle': '', 'art': '/assets/acs-icon.png'} for i in range(1, 5)
        ],'curatedCollections':[{'id':'featured','title':'Featured collection','description':'Collection fixture',
            'entries':[{'kind':'recording','value':'1'}],'sortMode':'manual'}]}))
        context.route('**/api/more-resources', lambda r: r.fulfill(json={'links': [
            {'title': 'Resource A', 'href': '#groups'},
            {'title': 'Resource B', 'href': 'https://example.org/'},
            {'title': 'Resource C', 'href': '#events'}
        ]}))
        page = context.new_page()
        page.goto(base + '/#home')
        page.locator('body[data-page=home]').wait_for()
        nav = page.get_by_role('navigation', name='Main navigation')
        for key, route in [('n', 'notifications'), ('i', 'messages'), ('p', 'profile'), ('m', 'more'), ('h', 'home')]:
            page.locator('#main').focus()
            page.keyboard.press('g')
            page.keyboard.press(key)
            expect(page).to_have_url(base + '/#' + route)
            expect(page.locator('#breadcrumb')).to_have_text(route.capitalize())
        for key, route in [('2', 'media'), ('3', 'bible'), ('4', 'songs'), ('5', 'more'), ('1', 'home')]:
            page.locator('#main').focus()
            page.keyboard.press(key)
            expect(page).to_have_url(base + '/#' + route)
            expect(nav.locator('[aria-current=page]')).to_have_attribute('aria-keyshortcuts', key)
        context.route('**/api/staff/me', lambda r: r.fulfill(json={'user': 'staff', 'categories': [], 'templates': []}))
        activity = {'status': 'planned', 'revision': 1}
        def mark_activity(route):
            activity.update(status=route.request.post_data_json['status'], revision=activity['revision'] + 1)
            route.fulfill(json=activity)
        context.route('**/api/staff/entries/visit/status', mark_activity)
        context.route('**/api/staff/today?*', lambda r: r.fulfill(json={
            'date': '2026-12-12', 'week': 1, 'entries': [{'id': 'visit', 'title': 'Visit',
                'start_minute': 240, 'end_minute': 1680, **activity, 'students': []}],
            'overdue': [], 'students': [], 'events': []
        }))
        page.evaluate("window.dispatchEvent(new CustomEvent('acs-staff-access', {detail: true}))")
        toggle = nav.locator('[data-tab=staff]')
        page.keyboard.press('6')
        expect(toggle).to_have_attribute('aria-expanded', 'true')
        appointment = page.get_by_role('button', name='Create appointment')
        for down in ['ArrowDown', 'j']:
            appointment.focus()
            page.keyboard.press(down)
            for key, value in [(None, 'done'), ('h', 'tardy'), ('h', 'absent'), ('l', 'tardy'), ('l', 'done')]:
                if key:
                    page.keyboard.press(key)
                status = page.locator('[data-act=today-status][data-value=' + value + ']')
                expect(status).to_be_focused()
                expect(status).to_have_attribute('aria-pressed', 'false')
        absent = page.locator('[data-act=today-status][data-value=absent]')
        absent.focus()
        page.keyboard.press('d')
        expect(page.locator('[data-act=today-status][data-value=done]')).to_have_attribute('aria-pressed', 'true')
        expect(absent).to_be_focused()
        resources = []
        def coordination(route):
            if route.request.method == 'POST':
                resources.append(dict(route.request.post_data_json, id='fixture-link'))
                route.fulfill(json=resources[-1], status=201)
            else:
                route.fulfill(json=resources)
        context.route('**/api/staff/coordination', coordination)
        context.route('**/api/staff/calendar/event-links', lambda r: r.fulfill(json=[]))
        context.route('**/api/events?*', lambda r: r.fulfill(json={'events': [], 'hasMore': False}))
        context.route('**/api/staff/students?*', lambda r: r.fulfill(json={'students': [], 'staff': [], 'options': [], 'years': []}))
        for key, section in [('3', 'list'), ('2', 'today'), ('4', 'coor'), ('5', 'calendar')]:
            page.keyboard.press(key)
            expect(page).to_have_url(base + '/#team/' + section)
            expect(nav.locator('[data-staff-page=' + section + ']')).to_have_attribute('aria-current', 'page')
            if section == 'list':
                expect(page.get_by_role('heading', name='Student directory')).to_be_visible()
                page.get_by_role('navigation', name='Lists').get_by_text('Events').click()
                expect(page.get_by_role('heading', name='Team events')).to_be_visible()
                expect(nav.locator('[data-staff-page=list]')).to_have_attribute('aria-current', 'page')
            if section == 'coor':
                # Coordination links now live in the Library.
                coord = page.get_by_role('navigation', name='Coordination')
                expect(coord.get_by_role('link', name='Library')).to_be_visible()
                expect(coord.get_by_role('link', name='Links')).to_have_count(0)
        page.keyboard.press('6')
        expect(toggle).to_have_attribute('aria-expanded', 'false')
        expect(page).to_have_url(base + '/#team/sheet')
        page.keyboard.press('6')
        expect(toggle).to_have_attribute('aria-expanded', 'true')
        page.keyboard.press('6')
        page.keyboard.press('2')
        expect(page).to_have_url(base + '/#media')
        for key, route in [('6', 'staff/today'), ('7', 'glimmers'), ('8', 'notifications'), ('9', 'messages'), ('0', 'profile')]:
            page.locator('#main').focus()
            page.keyboard.press(key)
            expect(page).to_have_url(base + '/#' + route)
        page.locator('#main').focus()
        page.keyboard.press('Meta+f')
        expect(page.locator('#search-dialog')).to_be_visible()
        page.keyboard.press('Escape')
        page.locator('#main').focus()
        page.keyboard.press('1')
        expect(page).to_have_url(base + '/#home')
        page.keyboard.press('?')
        expect(page.locator('#keyboard-help-dialog')).to_be_visible()
        expect(page.locator('#keyboard-help-dialog')).to_contain_text('Open Staff Today')
        expect(page.locator('#keyboard-help-dialog')).to_contain_text('Messages (inbox)')
        page.keyboard.press('Escape')
        page.locator('[data-home-playback] a.list-row').wait_for()
        page.locator('#main').focus()
        page.keyboard.press('j')
        assert page.evaluate("document.activeElement.matches('a.list-row')")
        page.keyboard.press('k')
        assert page.evaluate("document.activeElement.matches('a[href],button')")
        nav.get_by_role('link', name='Hear').click()
        cards = page.locator('.media-collection-card[href^="#series/"]')
        expect(cards).to_have_count(4)
        collection = page.locator('.media-collection-card[href="#collections/featured"]')
        recent = page.locator('[data-media-playback] section').filter(has=page.get_by_role('heading', name='Newly added', exact=True)).locator('a.list-row')
        expect(recent).to_have_count(4)
        expect(collection).to_be_visible()
        # j/k traverse all assets in reading order, even from the tab link.
        nav.get_by_role('link', name='Hear').focus()
        page.keyboard.press('k')
        expect(recent.nth(0)).to_be_focused()
        for index in range(1, 4):
            page.keyboard.press('j')
            expect(recent.nth(index)).to_be_focused()
        page.keyboard.press('j')
        expect(collection).to_be_focused()
        for index in range(4):
            page.keyboard.press('j')
            expect(cards.nth(index)).to_be_focused()
        for index in (2, 1, 0):
            page.keyboard.press('k')
            expect(cards.nth(index)).to_be_focused()
        page.keyboard.press('k')
        expect(collection).to_be_focused()
        page.keyboard.press('l')
        expect(cards.last).to_be_focused()
        page.keyboard.press('h')
        expect(recent.nth(0)).to_be_focused()
        cards.nth(0).focus()
        for key, index in [('ArrowRight', 1), ('ArrowDown', 3), ('ArrowLeft', 2), ('ArrowUp', 0), ('ArrowRight', 1),
                           ('ArrowLeft', 0)]:
            page.keyboard.press(key)
            expect(cards.nth(index)).to_be_focused()
        page.keyboard.press('Enter')
        expect(page).to_have_url(base + '/#series/Series%201')

        nav.get_by_role('link', name='Hear').click()
        media_search = page.locator('#media-search')
        media_search.fill('no-match-fixture-xyz')
        media_search.press('Enter')
        expect(page).to_have_url(base + '/#media')
        media_search.fill('Series 2')
        first = page.locator('[data-media-results] a.list-row').first
        expect(first).to_be_visible()
        href = first.get_attribute('href')
        media_search.press('Enter')
        expect(first).to_be_focused()
        expect(page).to_have_url(base + '/#media')
        page.keyboard.press('Enter')
        expect(page).to_have_url(base + '/' + href)

        nav.get_by_role('link', name='More').click()
        resources = page.locator('[data-more-links] a.list-row')
        expect(resources).to_have_count(3)
        page.locator('#main').focus()
        page.keyboard.press('j')
        expect(page.get_by_role('link', name='My Library', exact=False)).to_be_focused()
        page.keyboard.press('ArrowDown')
        expect(resources.nth(0)).to_be_focused()
        page.keyboard.press('ArrowDown')
        expect(resources.nth(1)).to_be_focused()
        page.keyboard.press('l')
        expect(resources.nth(2)).to_be_focused()
        page.keyboard.press('k')
        expect(resources.nth(1)).to_be_focused()

        nav.get_by_role('link', name='Sing').click()
        songs = page.locator('.song-row')
        songs.nth(2).wait_for()
        page.locator('#main').focus()
        page.keyboard.press('ArrowDown')
        expect(songs.nth(0)).to_be_focused()
        page.keyboard.press('j')
        expect(songs.nth(1)).to_be_focused()
        page.keyboard.press('ArrowUp')
        expect(songs.nth(0)).to_be_focused()
        # Every keyboard-selected song should fit between the fixed header and dock.
        for width, height in [(1200, 900), (390, 568)]:
            page.set_viewport_size({'width': width, 'height': height})
            page.keyboard.press('h')
            for index in range(min(songs.count(), 40)):
                if index:
                    page.keyboard.press('j')
                expect(songs.nth(index)).to_be_focused()
                page.wait_for_function("""() => {
                    const rect = document.activeElement.getBoundingClientRect();
                    return rect.top >= document.querySelector('.topbar').getBoundingClientRect().bottom - 1 &&
                        rect.bottom <= document.querySelector('.mobile-nav').getBoundingClientRect().top + 1;
                }""", timeout=2000)
            page.keyboard.press('l')
            expect(songs.last).to_be_focused()
            page.wait_for_function("""() => document.activeElement.getBoundingClientRect().bottom <=
                document.querySelector('.mobile-nav').getBoundingClientRect().top + 1""")
            page.keyboard.press('h')
        page.set_viewport_size({'width': 1200, 'height': 900})
        # Typing remains unaffected in a search field.
        search = page.locator('#song-search')
        search.fill('')
        search.press_sequentially('hjkl1234567890')
        expect(search).to_have_value('hjkl1234567890')
        expect(page).to_have_url(base + '/#songs')
        # Arrow keys still navigate focused tab links.
        search.fill('')
        nav.get_by_role('link', name='Sing').focus()
        page.keyboard.press('ArrowLeft')
        expect(nav.get_by_role('link', name='Read')).to_be_focused()
        page.keyboard.press('ArrowRight')
        expect(nav.get_by_role('link', name='Sing')).to_be_focused()
        # h/l jump to the first/last item in the active content.
        page.keyboard.press('l')
        expect(songs.last).to_be_focused()
        page.keyboard.press('h')
        expect(songs.first).to_be_focused()
        title = songs.first.locator('span').inner_text()
        search.fill(title)
        expect(songs.first).to_be_visible()
        href = songs.first.get_attribute('href')
        search.press('Enter')
        expect(songs.first).to_be_focused()
        page.keyboard.press('Enter')
        expect(page).to_have_url(base + '/' + href)
        browser.close()
        print(engine + ': directional navigation passed')
