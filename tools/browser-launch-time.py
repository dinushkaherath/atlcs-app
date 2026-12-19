"""Opening the app records its launch time (no page, browser or account), and Admin → App usage shows it.

  ATLCS_TEST_URL=http://127.0.0.1:PORT ATLCS_PREVIEW_DB=... python3 tools/browser-launch-time.py
"""
import os
import sqlite3
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

ACS = os.environ['ATLCS_TEST_URL'].rstrip('/')
DB = Path(os.environ['ATLCS_PREVIEW_DB']).resolve()
assert urlsplit(ACS).hostname in ('localhost', '127.0.0.1') and DB.is_file()
INIT = "localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1');localStorage.setItem('atlcs:admin-guide-seen','1');"

with sync_playwright() as p:
    api = p.request.new_context(base_url=ACS)
    email = uuid4().hex + '@example.test'
    assert api.post('/api/auth/register', data={'name': 'Launch time', 'email': email, 'password': 'LaunchTime123!'}).ok
    with sqlite3.connect(DB) as db:
        user = db.execute('SELECT user_id FROM accounts WHERE email=?', (email,)).fetchone()[0]
        db.execute('INSERT OR IGNORE INTO media_admins(user_id) VALUES(?)', (user,))
    state = api.storage_state()
    for engine in ('chromium', 'webkit'):
        with sqlite3.connect(DB) as db:
            before = db.execute('SELECT COUNT(*) FROM app_launches').fetchone()[0]
        browser = getattr(p, engine).launch()
        context = browser.new_context(storage_state=state, viewport={'width': 1200, 'height': 900}, service_workers='block')
        context.set_default_timeout(20000)
        context.add_init_script(INIT)
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(ACS + '/#home')
        expect(page.locator('#mobile-nav .nav-item').first).to_be_visible()
        rows = []
        for _ in range(40):
            with sqlite3.connect(DB) as db:
                rows = db.execute('SELECT kind,ms FROM app_launches ORDER BY rowid DESC LIMIT ?', (1,)).fetchall()
                count = db.execute('SELECT COUNT(*) FROM app_launches').fetchone()[0]
            if count > before:
                break
            page.wait_for_timeout(250)
        assert count == before + 1, (before, count)
        kind, ms = rows[0]
        assert kind == 'first' and 0 < ms < 60000, rows
        page.goto(ACS + '/#admin')
        page.get_by_role('button', name='App usage', exact=True).first.click()
        table = page.locator('details', has_text='Launch time')
        expect(table).to_be_visible()
        expect(table.get_by_role('row', name='Downloaded')).to_be_visible()
        assert not errors, errors
        print(engine, 'launch time passed', {'kind': kind, 'ms': ms})
        browser.close()
