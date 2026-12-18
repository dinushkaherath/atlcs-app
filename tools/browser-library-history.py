"""Two staff members edit, move, trash and restore each other's Library items."""
import base64
import hashlib
import os
from pathlib import Path
import re
import socket
import sqlite3
import subprocess
import tempfile
import time
from urllib.request import urlopen
from uuid import uuid4
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
LIBRARY = '/#team/coord/library'


def member(database, name):
    user, token = str(uuid4()), base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip('=')
    digest = base64.urlsafe_b64encode(hashlib.sha256(token.encode()).digest()).decode().rstrip('=')
    now = int(time.time() * 1000)
    with sqlite3.connect(database) as db:
        db.execute('INSERT INTO accounts VALUES (?,?,?,?)', (user, user + '@example.test', 'fixture', 'fixture'))
        db.execute('INSERT INTO profiles(user_id,name) VALUES (?,?)', (user, name))
        db.execute('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)', (user, now))
        db.execute("INSERT INTO account_roles VALUES (?,'staff')", (user,))
        db.execute('INSERT INTO account_sessions VALUES (?,?,?)', (digest, user, now + 3600000))
    return token


def exercise(browser, base, database, width, tokens):
    errors, pages = [], []
    for token in tokens:
        context = browser.new_context(viewport={'width': width, 'height': 800}, service_workers='block')
        context.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
        context.add_cookies([{'name': 'acs_account', 'value': token, 'url': base}])
        page = context.new_page()
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(base + LIBRARY)
        expect(page.get_by_role('heading', name='Team Library')).to_be_visible(timeout=20000)
        pages.append(page)
    owner, colleague = pages
    tag = f'{browser.browser_type.name} {width}'
    name, folder = 'Agenda ' + tag, 'Plans ' + tag

    def row(page, title): return page.locator('.library-item').filter(has_text=title)
    def more(page, title, action):
        row(page, title).get_by_role('button', name='Actions for ' + title, exact=True).click()
        page.get_by_role('menu').get_by_role('menuitem', name=action, exact=True).click()
    def new(page, label):
        page.get_by_role('button', name='New', exact=True).click()
        page.get_by_role('menu', name='Create new').get_by_role('menuitem', name=re.compile('^'+re.escape(label)+r'(\s|$)')).click()
    def editor(page): return page.locator('dialog.native-editor[open]')
    def write(page, text):
        area = editor(page).locator('[data-rich] [contenteditable=true]')
        expect(area).to_be_visible(timeout=20000)
        area.click()
        page.keyboard.press('ControlOrMeta+a')
        page.keyboard.type(text)
        expect(editor(page).get_by_role('status').first).to_have_text('Saved', timeout=10000)

    # The owner creates a folder, then a document that opens with its name selected.
    new(owner, 'Folder')
    owner.locator('dialog[open]').get_by_label('Name').fill(folder)
    owner.get_by_role('button', name='Create', exact=True).click()
    expect(row(owner, folder)).to_be_visible()
    new(owner, 'Document')
    expect(editor(owner).get_by_label('File name')).to_be_focused(timeout=20000)
    owner.keyboard.type(name)
    owner.keyboard.press('Enter')
    expect(editor(owner).get_by_role('status').first).to_have_text('Renamed')
    write(owner, 'Owner wrote this')

    # A colleague opens the same file, sees the text and edits it live.
    expect(row(colleague, name)).to_contain_text('Fixture is editing', timeout=10000)
    link = owner.url
    assert '/library/' in link and colleague.url != link
    row(colleague, name).get_by_role('link').first.click()
    expect(editor(colleague)).to_contain_text('Owner wrote this', timeout=20000)
    write(colleague, 'Colleague replaced it')
    expect(editor(owner)).to_contain_text('Colleague replaced it', timeout=15000)
    # Renaming from the title does not interrupt a colleague who is typing.
    colleague.keyboard.press('End')
    colleague.keyboard.type(' and kept', delay=30)
    owner.get_by_label('File name').fill(name + ' final')
    owner.keyboard.press('Enter')
    colleague.keyboard.type(' typing away', delay=30)
    expect(editor(colleague).get_by_label('File name')).to_have_value(name + ' final', timeout=10000)
    expect(editor(owner)).to_contain_text('Colleague replaced it and kept typing away', timeout=15000)
    expect(editor(colleague).get_by_role('status').first).to_have_text('Saved', timeout=10000)
    owner.get_by_label('File name').fill(name)
    owner.keyboard.press('Enter')
    expect(editor(colleague).get_by_label('File name')).to_have_value(name, timeout=10000)
    for page in pages:
        page.get_by_role('button', name='Close editor').click()
        expect(editor(page)).to_have_count(0)
        expect(page).not_to_have_url(link)
    expect(colleague.locator('.library-live', has_text='editing')).to_have_count(0, timeout=10000)

    # The colleague renames, moves, trashes and restores the owner's items.
    renamed = 'Minutes ' + tag
    more(colleague, name, 'Rename')
    colleague.locator('dialog[open]').get_by_label('Name').fill(renamed)
    colleague.get_by_role('button', name='Rename', exact=True).click()
    expect(row(colleague, renamed)).to_contain_text('by you')
    more(colleague, folder, 'Move to trash')
    colleague.locator('dialog[open]').get_by_role('button', name='Move to trash').click()
    expect(row(colleague, folder)).to_have_count(0)
    colleague.goto(base + LIBRARY + '/trash')
    expect(row(colleague, folder)).to_contain_text('by you')
    row(colleague, folder).get_by_role('button', name='Restore').click()
    expect(row(colleague, folder)).to_have_count(0)
    colleague.goto(base + LIBRARY)
    more(colleague, renamed, 'Move to…')
    colleague.locator('dialog[open]').get_by_role('button', name=folder, exact=True).click()
    colleague.get_by_role('button', name='Move here').click()
    expect(row(colleague, renamed)).to_have_count(0)
    row(colleague, folder).get_by_role('link').first.click()

    expect(colleague.get_by_role('navigation', name='Folder path')).to_contain_text('Team Library')
    expect(colleague.get_by_role('heading', name=folder)).to_be_visible()

    # A shared link opens the file over its folder. Search finds it from anywhere.
    colleague.goto(link)
    expect(editor(colleague)).to_contain_text('Colleague replaced it', timeout=20000)
    expect(editor(colleague).get_by_role('navigation', name='File location')).to_contain_text(folder)
    colleague.get_by_role('button', name='Close editor').click()
    expect(colleague.get_by_role('heading', name=folder)).to_be_visible()
    colleague.goto(base + LIBRARY)
    search = colleague.get_by_role('searchbox', name='Search all files and folders')
    search.fill(renamed)
    expect(row(colleague, renamed)).to_contain_text('In Team Library › ' + folder)
    more(colleague, renamed, 'Make a copy')
    expect(row(colleague, 'Copy of ' + renamed)).to_be_visible()
    more(colleague, 'Copy of ' + renamed, 'Move to trash')
    colleague.locator('dialog[open]').get_by_role('button', name='Move to trash').click()
    expect(row(colleague, 'Copy of ' + renamed)).to_have_count(0)
    search.fill('')
    assert colleague.evaluate('document.querySelector(".library").scrollWidth<=document.querySelector(".library").clientWidth')

    # The owner reviews who did what, views the old text and restores it.
    owner.goto(base + LIBRARY)
    row(owner, folder).get_by_role('link').first.click()
    # The remembered list may still show the trashed copy until the live check arrives.
    expect(row(owner, 'Copy of ' + renamed)).to_have_count(0, timeout=10000)
    expect(row(owner, renamed)).to_be_visible()
    more(owner, renamed, 'History')
    history = owner.get_by_role('dialog', name='History · ' + renamed)
    for text in ('Fixture Colleague moved this item', 'Library → ' + folder, 'Fixture Colleague renamed', 'From “' + name + '”',
                 'Fixture Colleague edited this item', 'Fixture Owner edited this item', 'Fixture Owner created this item'):
        expect(history).to_contain_text(text)
    if os.environ.get('SHOTS'):
        owner.screenshot(path=os.environ['SHOTS'] + f'/history-{browser.browser_type.name}-{width}.png')
    box = history.bounding_box()
    assert box['x'] >= 0 and box['x'] + box['width'] <= width and history.evaluate('e=>e.scrollWidth<=e.clientWidth'), box
    history.get_by_role('button', name='View').last.click()
    expect(editor(owner)).to_contain_text('View only', timeout=15000)
    expect(editor(owner).locator('[data-rich] [contenteditable=true]')).to_have_count(0)
    owner.get_by_role('button', name='Close editor').click()
    expect(editor(owner)).to_have_count(0)
    with sqlite3.connect(database) as db:
        kept = db.execute('SELECT v.id,v.content FROM library_versions v JOIN staff_library l ON l.id=v.file_id WHERE l.name=? ORDER BY v.id', (renamed,)).fetchall()
    print('  kept', kept, flush=True)
    history.get_by_role('button', name='Restore').last.click()
    owner.locator('dialog.action-dialog[open]').get_by_role('button', name='Restore').click()
    expect(history).to_contain_text('Version restored.')
    expect(history).to_contain_text('Fixture Owner restored an earlier version of this item')
    owner.keyboard.press('Escape')
    expect(history).to_have_count(0)

    # The whole Library has one activity list.
    colleague.get_by_role('button', name='Activity', exact=True).click()
    activity = colleague.get_by_role('dialog', name='Library activity')
    expect(activity).to_contain_text('Fixture Colleague moved to trash “' + folder + '”')
    expect(activity).to_contain_text('Fixture Owner restored an earlier version of “' + renamed + '”')
    assert not errors, errors
    for page in pages: page.context.close()


with tempfile.TemporaryDirectory(prefix='atlcs-library-history-') as scratch:
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = str(sock.getsockname()[1])
    base = 'http://127.0.0.1:' + port
    database = Path(scratch, 'hub.sqlite')
    with open(Path(scratch, 'preview.log'), 'w+') as log:
        process = subprocess.Popen(['node', 'scripts/preview.mjs'], cwd=ROOT,
            env={**os.environ, 'ATLCS_PREVIEW_DB': str(database), 'ATLCS_PORT': port}, stdout=log, stderr=log)
        try:
            for _ in range(150):
                try:
                    with urlopen(base + '/version.json', timeout=1): break
                except OSError: time.sleep(.1)
            else:
                log.seek(0)
                raise RuntimeError(log.read())
            tokens = [member(database, 'Fixture Owner'), member(database, 'Fixture Colleague')]
            with sync_playwright() as p:
                for engine in ('chromium', 'webkit'):
                    browser = getattr(p, engine).launch()
                    for width in (320, 390, 1200):
                        exercise(browser, base, database, width, tokens)
                        print(engine, width, 'Library history passed', flush=True)
                    browser.close()
        finally:
            process.terminate()
            process.wait(timeout=5)
