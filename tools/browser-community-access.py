"""Verify direct community requests and shared pending state on mobile browsers."""
import os
from uuid import uuid4
from playwright.sync_api import expect, sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4189').rstrip('/')
assert base.startswith('http://127.0.0.1:'), 'Run against an isolated preview.'
with sync_playwright() as playwright:
    for engine in ('chromium', 'webkit'):
        browser = getattr(playwright, engine).launch()
        context = browser.new_context(viewport={'width': 390, 'height': 844})
        context.add_init_script("""localStorage.setItem('atlcs:welcome-guide-seen','1');
        localStorage.setItem('atlcs:browser-setup-opt-out','1');""")
        page = context.new_page()
        page.goto(base + '/#messages')
        expect(page.get_by_role('link', name='Open Profile')).to_be_visible()
        response = context.request.post(base + '/api/auth/register', data={
            'email': f'access-{uuid4().hex}@example.test',
            'password': f'Fixture-{uuid4().hex}', 'name': 'Access fixture'
        })
        assert response.status == 201
        page.reload()
        button = page.get_by_role('button', name='Request access', exact=True)
        expect(button).to_be_visible()
        with page.expect_response(lambda r: r.url.endswith('/api/community-request') and r.request.method == 'POST') as submitted:
            button.click()
        assert submitted.value.json()['status'] == 'pending'
        expect(page).to_have_url(base + '/#messages')
        for route in ('messages', 'glimmers', 'groups', 'profile', 'messages'):
            page.evaluate('(route) => location.hash = route', route)
            expect(page.get_by_text('Request submitted. An ACS administrator will review it.')).to_be_visible()
            expect(page.locator('[data-access-request]')).to_be_hidden()
            expect(page.get_by_role('button', name='Check status')).to_be_visible()
        page.reload()
        expect(page.get_by_text('Request submitted. An ACS administrator will review it.')).to_be_visible()
        context.close()
        browser.close()
        print(f'PASS {engine}: direct request, pending across community routes and Profile, reload', flush=True)
