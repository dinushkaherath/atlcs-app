"""Verify the sign-in push prompt against an isolated preview (Chromium and WebKit)."""
import os
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4178').rstrip('/')
assert base.startswith('http://127.0.0.1:'), 'Run against an isolated local preview.'
email = f'push-{uuid4().hex}@example.test'
password = f'Fixture-{uuid4().hex}'
endpoint = 'https://fcm.googleapis.com/fcm/send/' + uuid4().hex

with sync_playwright() as playwright:
    setup = playwright.request.new_context(base_url=base)
    assert setup.post('/api/auth/register', data={
        'email': email, 'password': password, 'name': 'Push fixture'
    }).status == 201
    setup.dispose()

    for engine in os.environ.get('ATLCS_STARTUP_BROWSERS', 'chromium,webkit').split(','):
        browser = getattr(playwright, engine).launch()
        context = browser.new_context(viewport={'width':375,'height':812})
        # Model browser push state without requesting permission or contacting an external provider.
        context.add_init_script(f"""
          Object.defineProperty(navigator, 'standalone', {{get: () => true}});
          const fixtureSubscription = {{endpoint: {endpoint!r}, toJSON: () => ({{}}), unsubscribe: async () => true}};
          Object.defineProperty(window, 'Notification', {{value: {{
            get permission() {{return sessionStorage.getItem('fixture-permission') || 'default';}},
            requestPermission: async () => {{sessionStorage.setItem('fixture-permission','granted'); return 'granted';}}
          }}}});
          Object.defineProperty(window, 'PushManager', {{value: function(){{}}}});
          Object.defineProperty(ServiceWorkerRegistration.prototype, 'pushManager', {{get: () => ({{
            getSubscription: async () => sessionStorage.getItem('fixture-subscription') ? fixtureSubscription : null,
            subscribe: async () => {{sessionStorage.setItem('fixture-subscription','1'); return fixtureSubscription;}}
          }})}});
        """)
        page = context.new_page()
        page.goto(base + '/#profile')
        page.wait_for_function("() => navigator.serviceWorker.controller?.state === 'activated'", timeout=30000)
        account = page.locator('[data-account]')
        prompt = page.get_by_role('dialog', name='Turn on notifications?')

        def sign_in():
            form = account.locator('form.account-form')
            form.get_by_label('Email address').fill(email)
            form.get_by_label('Password').fill(password)
            form.get_by_role('button', name='Sign in', exact=True).click()
            expect(account.get_by_role('button', name='Sign out', exact=True)).to_be_visible(timeout=15000)

        def sign_out():
            account.get_by_role('button', name='Sign out', exact=True).click()
            expect(account.locator('input[name="email"]')).to_be_visible(timeout=15000)

        sign_in()
        expect(prompt).to_be_visible()
        prompt.get_by_role('button', name='Not now').click()
        expect(prompt).to_be_hidden()
        page.reload()
        expect(account.get_by_role('button', name='Sign out', exact=True)).to_be_visible()
        expect(prompt).to_be_hidden()

        sign_out()
        sign_in()
        expect(prompt).to_be_visible()
        with page.expect_response(lambda r: r.url.endswith('/api/push/subscription') and r.request.method=='POST') as saved:
            prompt.get_by_role('button', name='Turn on notifications', exact=True).click()
        assert saved.value.ok
        expect(prompt).to_be_hidden()
        assert page.evaluate("sessionStorage.getItem('fixture-subscription')") == '1'

        sign_out()
        sign_in()
        expect(prompt).to_be_hidden()
        page.wait_for_timeout(500)
        expect(prompt).to_be_hidden()

        sign_out()
        page.evaluate("sessionStorage.setItem('fixture-permission','denied'); sessionStorage.removeItem('fixture-subscription')")
        sign_in()
        expect(prompt).to_be_visible()
        expect(prompt.get_by_text('Notifications are blocked on this device.', exact=False)).to_be_visible()
        prompt.get_by_role('button', name='Open notification settings').click()
        expect(page).to_have_url(base + '/#notifications/settings')
        expect(prompt).to_be_hidden()
        context.close()
        browser.close()
        print(f'PASS {engine}: sign-in prompt, dismissal, enable, already on, and blocked permission', flush=True)
