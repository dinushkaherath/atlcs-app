"""Launches draw from the saved profile without waiting for /api/profile, a change in access reopens
the app, signing out never shows the previous account, and the Team and Glimmer stylesheets switch on.

Run against an isolated preview:
  ATLCS_TEST_URL=http://127.0.0.1:PORT ATLCS_PREVIEW_DB=... python3 tools/browser-saved-profile.py
"""
import os
import re
import sqlite3
import time
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

ACS = os.environ['ATLCS_TEST_URL'].rstrip('/')
DB = Path(os.environ['ATLCS_PREVIEW_DB']).resolve()
assert urlsplit(ACS).hostname in ('localhost', '127.0.0.1')
assert DB.is_file()
ENGINES = [e for e in os.environ.get('ATLCS_ENGINES', 'chromium,webkit').split(',') if e]
INIT = """localStorage.setItem('atlcs:browser-setup-opt-out','1');
localStorage.setItem('atlcs:welcome-guide-seen','1');"""


def staff_account(playwright):
    api = playwright.request.new_context(base_url=ACS)
    email = uuid4().hex + '@example.test'
    result = api.post('/api/auth/register', data={'name': 'Saved profile', 'email': email, 'password': 'SavedProfile123!'})
    assert result.ok, result.text()
    with sqlite3.connect(DB) as db:
        user = db.execute('SELECT user_id FROM accounts WHERE email=?', (email,)).fetchone()[0]
        db.execute('INSERT INTO account_roles(user_id,role) VALUES(?,?)', (user, 'staff'))
    return api.storage_state(), user


with sync_playwright() as p:
    for engine in ENGINES:
        state, user = staff_account(p)
        browser = getattr(p, engine).launch()
        context = browser.new_context(storage_state=state, viewport={'width': 390, 'height': 844},
                                      service_workers='block', reduced_motion='reduce')
        context.set_default_timeout(9000)
        context.add_init_script(INIT)
        page = context.new_page()
        errors = []
        step = ['start']
        page.on('pageerror', lambda error: errors.append(step[0] + ': ' + str(error)))
        team_tab = page.locator('#mobile-nav [data-tab=staff]')

        # First launch waits for the profile and saves it.
        page.goto(ACS + '/#home')
        expect(team_tab).to_be_visible()
        # Glimmer styles switch on once loaded, even on Home.
        expect(page.locator('link[data-later=glimmer]')).to_have_attribute('media', 'all')

        step[0] = 'slow'
        # A slow profile no longer holds up the next launch.
        profile_done = []
        def slow_profile(route):
            time.sleep(2.5)
            route.continue_()
            profile_done.append(time.time())
        page.route('**/api/profile', slow_profile)
        page.goto(ACS + '/#team/today')
        expect(team_tab).to_be_visible(timeout=2000)
        expect(page.locator('#breadcrumb')).to_have_text('Today', timeout=2000)
        assert not profile_done, 'the app waited for /api/profile'
        # Team styles apply at once on a Team route.
        assert page.locator('link[data-later=staff]').get_attribute('media') == 'all'
        page.wait_for_timeout(2800)
        page.unroute('**/api/profile')
        expect(team_tab).to_be_visible()

        step[0] = 'access'
        # Losing staff access reopens the app without the Team tab.
        with sqlite3.connect(DB) as db:
            db.execute('DELETE FROM account_roles WHERE user_id=? AND role=?', (user, 'staff'))
        page.goto(ACS + '/#home')
        page.reload()
        # The app reopens itself once it sees the change; let that finish before reloading again.
        expect(page).to_have_url(re.compile(r'acs-recovered=account|#home'))
        expect(team_tab).to_have_count(0)
        page.wait_for_timeout(1500)
        page.wait_for_load_state('load')
        page.goto(ACS + '/#home')
        expect(team_tab).to_have_count(0)

        step[0] = 'signout'
        # Signing out elsewhere: the next launch shows a guest, not the saved account.
        context.clear_cookies()
        try:
            page.goto(ACS + '/?signed-out#home')
        except Exception as error:  # the app reopening itself as a guest interrupts this load
            assert 'interrupted' in str(error), error
        # The app may reopen itself as a guest; either way the saved account is forgotten.
        for _ in range(40):
            page.wait_for_timeout(250)
            try:
                if page.evaluate("() => localStorage.getItem('atlcs:offline-profile')") is None:
                    break
            except Exception:
                pass  # the app is reopening
        else:
            raise AssertionError('the saved account was kept after signing out')
        page.wait_for_timeout(1500)
        expect(team_tab).to_have_count(0)
        # Reopening the app on purpose cuts off Home's requests, which WebKit reports this way.
        errors = [e for e in errors if not (e.split(':')[0] in ('access', 'signout') and ('due to access control checks' in e or 'Context is stopped' in e))]
        assert not errors, errors
        print(engine, 'saved profile launch, access change, sign-out and later styles passed')
        browser.close()
