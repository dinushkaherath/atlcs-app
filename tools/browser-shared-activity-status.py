"""Two staff members on one shared activity each mark their own status on Today.

Run against an isolated preview:
  ATLCS_PREVIEW_DB=... ATLCS_PORT=... npm run preview
  ATLCS_TEST_URL=http://localhost:PORT ATLCS_PREVIEW_DB=... python3 tools/browser-shared-activity-status.py
"""
import os
import sqlite3
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4
from zoneinfo import ZoneInfo

from playwright.sync_api import expect, sync_playwright

ACS = os.environ['ATLCS_TEST_URL'].rstrip('/')
DB = Path(os.environ['ATLCS_PREVIEW_DB']).resolve()
assert urlsplit(ACS).hostname in ('localhost', '127.0.0.1')
assert DB.is_file()
PASSWORD = 'StaffFixturePassword123!'
BROWSER = """localStorage.setItem('atlcs:browser-setup-opt-out','1');
localStorage.setItem('atlcs:welcome-guide-seen','1');"""


def register(playwright, name, role):
    api = playwright.request.new_context(base_url=ACS)
    email = uuid4().hex + '@example.test'
    result = api.post('/api/auth/register', data={'name': name, 'email': email, 'password': PASSWORD})
    assert result.ok, result.text()
    with sqlite3.connect(DB) as connection:
        user = connection.execute('SELECT user_id FROM accounts WHERE email=?', (email,)).fetchone()[0]
        if role == 'administrator':
            connection.execute('INSERT INTO media_admins(user_id) VALUES(?)', (user,))
        else:
            connection.execute('INSERT INTO account_roles(user_id,role) VALUES(?,?)', (user, role))
    return api, user


def staff_today():
    """The staff day starts at 4 AM Atlanta time."""
    return (datetime.now(ZoneInfo('America/New_York')) - timedelta(hours=4)).date()


def seed(playwright):
    admin, _ = register(playwright, 'Fixture administrator', 'administrator')
    organizer, _ = register(playwright, 'Fixture organizer', 'staff')
    participant, participant_id = register(playwright, 'Fixture participant', 'staff')
    today = staff_today()
    sunday = today - timedelta(days=(today.weekday() + 1) % 7)
    result = admin.post('/api/staff/setup', data={'name': 'Shared status term', 'start_date': sunday.isoformat(), 'weeks': 2})
    assert result.ok, result.text()
    me = organizer.get('/api/staff/me').json()
    term = me['term']['id']
    category = next(c for c in me['categories'] if not c.get('is_appointment') and c['group_name'] == 'serving')
    week = organizer.get(f'/api/staff/weeks/{term}/1').json()
    entry = dict(id=str(uuid4()), date=today.isoformat(), start_minute=1200, end_minute=1260,
                 category_id=category['id'], status='planned', title='Shared status visit', note='',
                 studentIds=[], staffIds=[participant_id], revision=0)
    result = organizer.post('/api/staff/entries/batch', data={'term_id': term, 'week': 1,
                                                               'revision': week['revision'], 'changes': [entry]})
    assert result.ok, result.text()
    return organizer, participant, entry['id']


def page_for(browser, api):
    context = browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True,
                                  storage_state=api.storage_state(), service_workers='block', reduced_motion='reduce')
    context.set_default_timeout(9000)
    context.add_init_script(BROWSER)
    page = context.new_page()
    page.goto(ACS + '/#team/today')
    return page


def status(page, value):
    page.reload()
    group = page.get_by_role('group', name='Activity status').filter(
        has=page.get_by_role('button', name=f'Mark Shared status visit {value}'))
    expect(group).to_have_count(1)
    return group.get_by_role('button', name=f'Mark Shared status visit {value}')


def stored(entry_id):
    with sqlite3.connect(DB) as connection:
        organizer = connection.execute('SELECT status FROM staff_entries WHERE id=?', (entry_id,)).fetchone()[0]
        participant = connection.execute('SELECT status FROM staff_entry_participants WHERE entry_id=?', (entry_id,)).fetchone()
    return organizer, participant and participant[0]


with sync_playwright() as p:
    for engine in (p.chromium, p.webkit):
        organizer_api, participant_api, entry_id = seed(p)
        browser = engine.launch()
        participant = page_for(browser, participant_api)
        organizer = page_for(browser, organizer_api)
        # The participant now has their own status buttons on the shared activity.
        status(participant, 'done').click()
        expect(status(participant, 'done')).to_have_attribute('aria-pressed', 'true')
        assert stored(entry_id) == ('planned', 'done'), stored(entry_id)
        # The organizer's status is separate and still Planned.
        for value in ('absent', 'tardy', 'done'):
            expect(status(organizer, value)).to_have_attribute('aria-pressed', 'false')
        status(organizer, 'absent').click()
        expect(status(organizer, 'absent')).to_have_attribute('aria-pressed', 'true')
        # Each keeps their own mark after the other changes theirs.
        expect(status(participant, 'done')).to_have_attribute('aria-pressed', 'true')
        expect(status(participant, 'absent')).to_have_attribute('aria-pressed', 'false')
        # Changing an existing mark asks first.
        status(participant, 'tardy').click()
        participant.get_by_role('dialog').get_by_role('button', name='Mark Tardy').click()
        expect(status(participant, 'tardy')).to_have_attribute('aria-pressed', 'true')
        expect(status(organizer, 'absent')).to_have_attribute('aria-pressed', 'true')
        assert stored(entry_id) == ('absent', 'tardy'), stored(entry_id)
        print(engine.name, 'shared activity status passed', flush=True)
        browser.close()
