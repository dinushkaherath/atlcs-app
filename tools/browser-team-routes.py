"""Team addresses use the names shown in the app, old #staff links still open, and a focused
Library file is outlined as a whole card.

Run against an isolated preview:
  ATLCS_TEST_URL=http://127.0.0.1:PORT ATLCS_PREVIEW_DB=... python3 tools/browser-team-routes.py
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
    result = api.post('/api/auth/register', data={'name': 'Team routes', 'email': email, 'password': 'TeamRoutes123!'})
    assert result.ok, result.text()
    with sqlite3.connect(DB) as db:
        user = db.execute('SELECT user_id FROM accounts WHERE email=?', (email,)).fetchone()[0]
        db.execute('INSERT INTO account_roles(user_id,role) VALUES(?,?)', (user, 'staff'))
        now = int(time.time() * 1000)
        folder = str(uuid4())
        db.execute('INSERT INTO staff_library(id,parent,name,kind,content,bytes,creator,created_at,modified_at,modified_by) VALUES(?,?,?,?,?,?,?,?,?,?)',
                   (folder, None, 'Useful Links ' + folder[:6], None, None, None, user, now, now, user))
    return api.storage_state(), folder


def opens(page, legacy, canonical, crumb):
    page.goto(ACS + '/' + legacy)
    expect(page).to_have_url(ACS + '/' + canonical)
    expect(page.locator('#breadcrumb')).to_have_text(crumb)


with sync_playwright() as p:
    for engine in ENGINES:
        state, folder = staff_account(p)
        browser = getattr(p, engine).launch()
        for width in (390, 1200):
            context = browser.new_context(storage_state=state, viewport={'width': width, 'height': 900},
                                          service_workers='block', reduced_motion='reduce')
            context.set_default_timeout(9000)
            context.add_init_script(INIT)
            page = context.new_page()
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            # Old #staff links still open, at the #team address shown in the app.
            opens(page, '#staff/today', '#team/today', 'Today')
            opens(page, '#staff/coor', '#team/coord', 'Coordination')
            opens(page, '#staff/calendar/team', '#team/sheet/submissions', 'Submissions')
            opens(page, '#staff/list', '#team/lists', 'Lists')
            opens(page, '#team/calendar', '#team/sheet', 'Timesheet')
            opens(page, '#staff/coor/library', '#team/coord/library', 'Team Library')
            # Team menu and Coord tabs link to the visible names.
            hrefs = page.locator('.staff-footer-links a').evaluate_all('links => links.map(a => a.getAttribute("href"))')
            assert hrefs == ['#team/today', '#team/lists', '#team/coord', '#team/sheet'], hrefs
            tabs = page.get_by_role('navigation', name='Coordination').get_by_role('link')
            expect(tabs).to_have_count(3)
            assert tabs.evaluate_all('links => links.map(a => a.getAttribute("href"))') == ['#team/coord', '#team/coord/calendar', '#team/coord/library']
            # Keyboard focus on a file's name outlines the whole card, including its details line.
            row = page.locator(f'.library-item[data-row="{folder}"]')
            expect(row).to_have_count(1)
            row.locator('input[type=checkbox]').focus()
            # Like Safari, WebKit only moves to links with Option+Tab.
            page.keyboard.press('Alt+Tab' if engine == 'webkit' else 'Tab')
            link = row.locator('.library-link')
            expect(link).to_be_focused()
            styles = row.evaluate("""li => {
              const link = li.querySelector('.library-link'), meta = li.querySelector('.library-meta');
              const box = li.getBoundingClientRect(), details = meta.getBoundingClientRect();
              return {row: getComputedStyle(li).outlineStyle, link: getComputedStyle(link).outlineStyle,
                contains: getComputedStyle(meta).display === 'none' || (details.top >= box.top && details.bottom <= box.bottom && details.left >= box.left && details.right <= box.right)};
            }""")
            assert styles == {'row': 'solid', 'link': 'none', 'contains': True}, styles
            assert not errors, errors
            context.close()
            print(engine, width, 'Team routes and Library card focus passed', flush=True)
        browser.close()
