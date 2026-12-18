"""Verify role-aware Admin Panel tours against a fresh, isolated local preview."""
import os
from uuid import uuid4
from playwright.sync_api import expect, sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4199').rstrip('/')
assert base.startswith('http://127.0.0.1:'), 'Run against a fresh isolated local preview.'
key = os.environ['ATLCS_PREVIEW_ADMIN_KEY']
password = f'Fixture-{uuid4().hex}'
full = [
    'Welcome to the Admin Panel', 'Find admin tools', 'People', 'More resources', 'Events',
    'Announcements', 'Write announcement', 'App usage', 'Media analytics', 'Asset library', 'Media library', 'Collections',
    'Home photos', 'Scripture for today', 'Reading schedules', 'Add media', 'Bulk upload',
    'Import YouTube channel', 'Glimmer reports', 'Backups', 'Messages to admins', 'Feedback',
]
cases = {
    'admin': (full, 'Media library'),
    'events': ([full[0], full[1], 'Events', 'Asset library'], 'Events'),
    'combined': ([full[0], full[1], 'People', 'Scripture for today', 'Reading schedules', 'Glimmer reports'], 'People'),
}

with sync_playwright() as playwright:
    setup = playwright.request.new_context(base_url=base)

    def register(ctx, name):
        email = f'guide-{uuid4().hex}@example.test'
        response = ctx.post('/api/auth/register', data={'email': email, 'password': password, 'name': name})
        assert response.status == 201, response.text()
        return email

    register(setup, 'Guide administrator')
    response = setup.post('/api/admin/setup', data={'key': key})
    assert response.ok, response.text()
    assert setup.post('/api/payment-security/unlock',data={'password':password}).ok
    states = {'admin': setup.storage_state()}
    for name, roles in [('events', ['events_manager']), ('combined', ['community_manager', 'reading_manager']), ('regular', [])]:
        account = playwright.request.new_context(base_url=base)
        email = register(account, name)
        for role in roles:
            response = setup.put('/api/admin/roles', data={'email': email, 'role': role, 'assign': True})
            assert response.ok, response.text()
        states[name] = account.storage_state()
        account.dispose()
    setup.dispose()

    for engine in os.environ.get('ATLCS_ENGINES', 'chromium,webkit').split(','):
        browser = getattr(playwright, engine).launch()

        def open_admin(state, viewport=None):
            context = browser.new_context(storage_state=state, viewport=viewport or {'width': 390, 'height': 844})
            context.add_init_script("""localStorage.setItem('atlcs:welcome-guide-seen','1');
                localStorage.setItem('atlcs:browser-setup-opt-out','1');""")
            page = context.new_page()
            page.goto(base + '/#admin')
            return context, page

        def check_step(page, tour, title, index, total, desktop=False):
            expect(tour.get_by_role('heading', name=title, exact=True)).to_be_visible()
            expect(tour.locator('[data-tour-progress]')).to_have_text(f'Step {index+1} of {total}')
            expect(tour.locator('[data-tour-next]')).to_be_focused()
            target = page.locator('[data-tour-highlight]')
            expect(target).to_be_visible()
            expect(page.locator('body')).to_have_attribute('data-page', 'admin')
            if index != 1:
                expect(target).to_have_attribute('aria-current', 'true')
            bounds = target.bounding_box()
            header = page.locator('.topbar').bounding_box()
            dialog = tour.bounding_box()
            assert bounds['y'] >= header['y'] + header['height'] - 2, (title, bounds)
            if not desktop:
                assert bounds['y'] + bounds['height'] <= dialog['y'] + 2, (title, bounds, dialog)

        def complete(page, titles, desktop=False):
            tour = page.locator('#app-tour')
            for i, title in enumerate(titles):
                check_step(page, tour, title, i, len(titles), desktop)
                if i == 2:
                    tour.get_by_role('button', name='Back', exact=True).click()
                    check_step(page, tour, titles[i-1], i-1, len(titles), desktop)
                    tour.get_by_role('button', name='Next', exact=True).click()
                    check_step(page, tour, title, i, len(titles), desktop)
                page.keyboard.press('Enter')
            expect(tour).to_be_hidden()
            expect(page.locator('[data-tour-highlight]')).to_have_count(0)

        def go(page, key):
            page.keyboard.press('g')
            page.keyboard.press(key)

        def check_keyboard(page, full_admin):
            page.evaluate("async () => (await import('/ui.js')).put('keyboard-shortcuts', true)")
            nav = page.locator('#admin-navigation')
            buttons = nav.locator('.admin-nav-button')
            overview = nav.locator('[aria-controls=admin-section-overview]')
            tool_search = page.locator('.admin-command-palette input')
            current = page.locator('.admin-workspace-page:not([hidden])')

            page.locator('#main').focus()
            page.keyboard.press('1')
            expect(page).to_have_url(base + '/#home')
            go(page, 'a')
            expect(page).to_have_url(base + '/#admin')
            expect(overview).to_be_focused()
            expect(nav.locator('.admin-nav-button[tabindex="0"]')).to_have_count(1)
            page.keyboard.press('End')
            expect(buttons.last).to_be_focused()
            expect(overview).to_have_attribute('aria-current', 'true')
            page.keyboard.press('Home')
            expect(overview).to_be_focused()
            page.keyboard.press('j')
            expect(buttons.nth(1)).to_be_focused()
            page.keyboard.press('ArrowUp')
            expect(overview).to_be_focused()
            page.keyboard.press('ArrowRight')
            expect(buttons.nth(1)).to_be_focused()
            page.keyboard.press('Enter')
            expect(current).to_be_focused()
            expect(buttons.nth(1)).to_have_attribute('aria-current', 'true')
            go(page, 'a')
            expect(buttons.nth(1)).to_be_focused()
            if full_admin:
                page.keyboard.press('/')
                local_search = current.locator('input[type=search]')
                expect(local_search).to_be_focused()
                page.keyboard.type('ga')
                expect(local_search).to_have_value('ga')
                expect(page).to_have_url(base + '/#admin')
                page.keyboard.press('Tab')
                go(page, 'a')
                expect(buttons.nth(1)).to_be_focused()
            go(page, 't')
            expect(tool_search).to_be_focused()
            tool_search.fill('events')
            page.keyboard.press('Enter')
            card = page.locator('.admin-command-palette [data-command-results] button').first
            expect(card).to_be_focused()
            page.keyboard.press('Enter')
            expect(current).to_be_focused()
            events = nav.locator('[aria-controls=admin-section-events]')
            expect(events).to_have_attribute('aria-current', 'true')
            go(page, 'a')
            expect(events).to_be_focused()
            page.keyboard.press('Tab')
            page.locator('#main').focus()
            go(page,'a')
            expect(events).to_be_focused()
            go(page, 't')
            expect(tool_search).to_be_focused()
            page.keyboard.press('Escape')
            overview.click()
            page.locator('#main').focus()
            go(page, 'a')
            expect(overview).to_be_focused()
            page.keyboard.press('Enter')
            expect(current).to_be_focused()
            actions = current.locator('button:visible')
            page.keyboard.press('j')
            expect(actions.first).to_be_focused()
            page.keyboard.press('j')
            expect(actions.nth(min(1, actions.count() - 1))).to_be_focused()
            page.keyboard.press('l')
            expect(actions.last).to_be_focused()
            page.keyboard.press('h')
            expect(actions.first).to_be_focused()

        for name, (titles, section) in cases.items():
            context, page = open_admin(states[name])
            invitation = page.locator('[data-admin-guide-invitation]')
            expect(invitation).to_be_visible()
            invitation.get_by_role('button', name='Start tour').click()
            complete(page, titles)
            expect(invitation).to_be_hidden()
            expect(page.locator('.admin-nav-button[aria-current=true]')).to_have_text('Overview')
            if name in ('admin', 'events'):
                check_keyboard(page, name == 'admin')
            drawer=page.locator('[data-admin-open-nav]')
            if drawer.is_visible() and drawer.get_attribute('aria-expanded')=='false':drawer.click()
            page.get_by_role('navigation', name='Admin sections').get_by_role('button', name=section, exact=True).click()
            guide = page.get_by_role('button', name='Admin guide', exact=True)
            guide.click()
            tour = page.locator('#app-tour')
            expect(tour.get_by_role('heading', name=full[0])).to_be_visible()
            tour.get_by_role('button', name='Skip tour').click()
            expect(tour).to_be_hidden()
            expect(page.locator('.admin-nav-button[aria-current=true]')).to_have_text(section)
            expect(guide).to_be_focused()
            page.reload()
            expect(guide).to_be_visible()
            expect(invitation).to_be_hidden()
            context.close()

        # Desktop navigation and dismissal; an unsaved resource edit must survive a guide attempt.
        context, page = open_admin(states['admin'], {'width': 1280, 'height': 800})
        invitation = page.locator('[data-admin-guide-invitation]')
        invitation.get_by_role('button', name='Not now').click()
        expect(invitation).to_be_hidden()
        guide = page.get_by_role('button', name='Admin guide', exact=True)
        guide.click()
        complete(page, full, desktop=True)
        page.get_by_role('navigation', name='Admin sections').get_by_role('button', name='More resources', exact=True).click()
        title = page.locator('[data-resource-rows] input[name=title]').first
        expect(title).to_be_enabled()
        title.fill('Unsaved fixture title')
        guide.click()
        expect(page.locator('#app-tour')).to_be_hidden()
        expect(page.get_by_text('Finish or cancel your current edits before starting the Admin guide.')).to_be_visible()
        expect(title).to_have_value('Unsaved fixture title')
        context.close()
        context, page = open_admin(states['regular'])
        expect(page.get_by_text('This profile does not have management access.')).to_be_visible()
        expect(page.locator('[data-open-admin-guide]')).to_be_hidden()
        context.close()
        browser.close()
        print(f'PASS {engine}: full and delegated tours, mobile/desktop highlights, replay, restoration, dismissal and unsaved edits', flush=True)
