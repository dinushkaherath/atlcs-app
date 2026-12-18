"""Verify sign-in and account reload in a home-screen window against an isolated local preview."""
import os
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4178').rstrip('/')
assert base.startswith('http://127.0.0.1:'), 'Run against an isolated local preview.'
email = f'launch-{uuid4().hex}@example.test'
password = f'Fixture-{uuid4().hex}'

with sync_playwright() as playwright:
    setup = playwright.request.new_context(base_url=base)
    assert setup.post('/api/auth/register', data={
        'email': email, 'password': password, 'name': 'Launch fixture'
    }).status == 201
    setup.dispose()

    for engine in os.environ.get('ATLCS_STARTUP_BROWSERS', 'chromium,webkit').split(','):
        browser = getattr(playwright, engine).launch()
        context = browser.new_context(**playwright.devices['iPhone 13'])
        context.add_init_script("Object.defineProperty(navigator, 'standalone', {get: () => true});")
        page = context.new_page()
        blocked = []
        page.on('dialog', lambda dialog: (blocked.append(dialog.type), dialog.dismiss()))
        page.goto(base + '/#profile', wait_until='domcontentloaded')
        page.wait_for_function("() => navigator.serviceWorker.controller?.state === 'activated'", timeout=30000)

        account = page.locator('[data-account]')
        form = account.locator('form')
        display_name = page.locator('.profile-form').get_by_label('Display name')
        display_name.fill('Unsaved profile edit')
        form.get_by_label('Email address').fill(email)
        form.get_by_label('Password').fill(password)
        submit = form.get_by_role('button', name='Sign in', exact=True)
        discard = page.get_by_role('dialog', name='Continue and discard unsaved profile changes?')
        submit.click()
        discard.get_by_role('button', name='Cancel').click()
        expect(display_name).to_have_value('Unsaved profile edit')
        expect(form.get_by_label('Password')).to_have_value(password)
        assert not context.request.get(base + '/api/profile').json()['email']

        submit.click()
        discard.get_by_role('button', name='Discard and sign in').click()
        sign_out = account.get_by_role('button', name='Sign out', exact=True)
        expect(sign_out).to_be_visible(timeout=15000)
        expect(account.get_by_text(email, exact=True)).to_be_visible()
        expect(display_name).to_have_value('Launch fixture')
        assert page.url == base + '/#profile'
        page.close()
        page = context.new_page()
        page.goto(base + '/#profile', wait_until='domcontentloaded')
        expect(page.locator('[data-account]').get_by_role('button', name='Sign out', exact=True)).to_be_visible()
        assert not blocked

        # Retry from a guest page after a session cookie has already been committed.
        context.close()
        context = browser.new_context(**playwright.devices['iPhone 13'])
        context.add_init_script("Object.defineProperty(navigator, 'standalone', {get: () => true});")
        page = context.new_page()
        page.goto(base + '/#profile', wait_until='domcontentloaded')
        account = page.locator('[data-account]')
        form = account.locator('form')
        form.get_by_label('Email address').fill(email)
        form.get_by_label('Password').fill(password)
        assert context.request.post(base + '/api/auth/sign-in', data={'email': email, 'password': password}).status == 200
        with page.expect_response(lambda response: response.url.endswith('/api/auth/sign-in')) as retried:
            form.get_by_role('button', name='Sign in', exact=True).click()
        assert retried.value.status == 409
        expect(account.get_by_role('button', name='Sign out', exact=True)).to_be_visible()
        expect(account.get_by_text(email, exact=True)).to_be_visible()
        print(f'PASS {engine}: sign-in confirmation, account launch and reopen, recovery after an interrupted reload', flush=True)
        # A quick sign-in can finish before the offline worker takes control.
        context.close()
        context = browser.new_context(**playwright.devices['iPhone 13'], service_workers='block')
        context.add_init_script("Object.defineProperty(navigator, 'standalone', {get: () => true});")
        page = context.new_page()
        page.goto(base + '/#profile')
        form = page.locator('[data-account] form')
        form.get_by_label('Email address').fill(email)
        form.get_by_label('Password').fill(password)
        page.route('**/app.js?acs-recovered=*', lambda route: route.abort(), times=1)
        form.get_by_role('button', name='Sign in', exact=True).click()
        expect(page.locator('[data-account]').get_by_text(email, exact=True)).to_be_visible(timeout=10000)
        expect(page).to_have_url(base + '/#profile')
        print(f'PASS {engine}: resumed signed-in profile after interrupted app download', flush=True)
        browser.close()
