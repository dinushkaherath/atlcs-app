"""A long Library view draws 300 rows at a time, search redraws after typing pauses, and a list reload
the client already holds comes back as "unchanged" without its items.

Run against an isolated preview:
  ATLCS_TEST_URL=http://127.0.0.1:PORT ATLCS_PREVIEW_DB=... python3 tools/browser-library-paging.py
"""
import json
import os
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
    result = api.post('/api/auth/register', data={'name': 'Library paging', 'email': email, 'password': 'LibraryPaging123!'})
    assert result.ok, result.text()
    with sqlite3.connect(DB) as db:
        user = db.execute('SELECT user_id FROM accounts WHERE email=?', (email,)).fetchone()[0]
        db.execute('INSERT INTO account_roles(user_id,role) VALUES(?,?)', (user, 'staff'))
        now = int(time.time() * 1000)
        root = str(uuid4())
        tag = root[:6]
        db.execute('INSERT INTO staff_library(id,parent,name,kind,content,bytes,creator,created_at,modified_at,modified_by) VALUES(?,?,?,?,?,?,?,?,?,?)',
                   (root, None, 'Paging ' + tag, None, None, None, user, now, now, user))
        db.executemany('INSERT INTO staff_library(id,parent,name,kind,content,bytes,creator,created_at,modified_at,modified_by) VALUES(?,?,?,?,?,?,?,?,?,?)',
                       [(str(uuid4()), root, 'Item %s %03d' % (tag, n), None, None, None, user, now, now, user) for n in range(650)])
    return api.storage_state(), root


with sync_playwright() as p:
    for engine in ENGINES:
        state, root = staff_account(p)
        browser = getattr(p, engine).launch()
        context = browser.new_context(storage_state=state, viewport={'width': 1200, 'height': 900},
                                      service_workers='block', reduced_motion='reduce')
        context.set_default_timeout(15000)
        context.add_init_script(INIT)
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        answers = []
        page.on('response', lambda r: answers.append(r) if '/api/staff/library?' in r.url and 'known=' in r.url else None)

        page.goto(ACS + '/#team/coord/library/' + root)
        items = page.locator('.library-list > .library-item')
        more = page.locator('[data-show-more]')
        expect(items).to_have_count(300)
        expect(more).to_have_text('Show 300 more of 350')
        more.click()
        expect(items).to_have_count(600)
        expect(more).to_have_text('Show 50 more of 50')
        more.click()
        expect(items).to_have_count(650)
        expect(more).to_be_hidden()

        # Search narrows once typing pauses; a new search starts again at 300.
        search = page.locator('.library-list').locator('xpath=ancestor::*[.//input[@type="search"]][1]').locator('input[type=search]').first
        search.press_sequentially(root[:6] + ' 64', delay=20)
        expect(items).to_have_count(10)  # 640–649
        search.fill('')
        expect(items).to_have_count(300)

        # A reload of a list the page already holds is answered without its items.
        page.evaluate("() => window.dispatchEvent(new Event('acs-library-uploaded'))")
        page.wait_for_timeout(1500)
        assert answers, 'no list reload with a known tag'
        body = json.loads(answers[-1].text())
        assert body.get('unchanged') is True and 'items' not in body, body.keys()
        expect(items).to_have_count(300)
        assert not errors, errors
        print(engine, 'Library paging, search pause and unchanged list passed')
        browser.close()
