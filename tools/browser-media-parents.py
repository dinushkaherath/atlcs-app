"""Verify the Hear Back to… menu for recordings and series with several parents."""
import base64
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import socket
import sqlite3
import subprocess
import tempfile
import time
from urllib.request import urlopen
from uuid import uuid4
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('hub_fixture', ROOT / 'tools/browser-hub-improvements.py')
hub = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hub)

# A known historical duplicate, which worker/media.js turns into an alternate replay.
DUPLICATE = '02f35079-78bf-403f-a016-2fd6afd8a558'
REPLAY = 'ae2ea055-38e5-4e7c-bd8d-6956b1868393'
PLAIN, LONE = 'a1111111-1111-4111-8111-111111111111', 'a2222222-2222-4222-8222-222222222222'
NONE = 'a3333333-3333-4333-8333-333333333333'
SERIES = 'Parent study & "prayer" <1>'
SERIES_ROUTE = '#series/Parent%20study%20%26%20%22prayer%22%20%3C1%3E'
COLLECTIONS = [('parents-featured', 'Featured & <b>more</b>'), ('parents-weekend', 'Weekend "recordings"')]
EXPECTED = [SERIES_ROUTE, '#collections/parents-featured', '#collections/parents-weekend']


def seed(database):
    now = int(time.time() * 1000)
    user, token = str(uuid4()), base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip('=')
    digest = base64.urlsafe_b64encode(hashlib.sha256(token.encode()).digest()).decode().rstrip('=')
    with sqlite3.connect(database) as db:
        db.execute('INSERT INTO accounts VALUES (?,?,?,?)', (user, user + '@example.test', 'fixture', 'fixture'))
        db.execute('INSERT INTO account_sessions VALUES (?,?,?)', (digest, user, now + 3600000))
        for key, title, series, video in (
                (REPLAY, 'Recording with replay', SERIES, 'https://www.youtube.com/watch?v=8X8vRLjUPf8'),
                (DUPLICATE, 'Older copy', SERIES, 'https://www.youtube.com/watch?v=Br18MPLG6JA'),
                (PLAIN, 'Recording without replay', SERIES, 'https://youtu.be/M7lc1UVf-VE'),
                (LONE, 'Collection only', '', 'https://youtu.be/M7lc1UVf-VE'),
                (NONE, 'No parents', '', 'https://youtu.be/M7lc1UVf-VE')):
            db.execute('''INSERT OR REPLACE INTO media_items
                (id,title,description,collection,video,audio,artwork,duration,reel,created,updated)
                VALUES (?,?,'',?,?,'','',120,0,?,?)''', (key, title, series, video, now, now))
        series = {'kind': 'series', 'value': SERIES}
        # The first collection holds the recordings directly and through their series.
        entries = [[{'kind': 'recording', 'value': key} for key in (REPLAY, PLAIN, LONE)] + [series], [series]]
        for (key, title), values in zip(COLLECTIONS, entries):
            db.execute("INSERT INTO curated_media_collections(id,title,description,entries,revision) VALUES(?,?,'',?,'fixture')",
                       (key, title, json.dumps(values)))
    return token


def menu(page, count):
    button = page.get_by_role('button', name='Back to…')
    dialog = page.get_by_role('dialog', name='Back to')
    expect(button).to_have_count(1)
    button.click()
    expect(dialog).to_be_visible()
    links = dialog.get_by_role('navigation').get_by_role('link')
    expect(links).to_have_count(count)
    box, size = dialog.bounding_box(), page.viewport_size
    assert box['x'] >= 0 and box['y'] >= 0 and box['x'] + box['width'] <= size['width'] and box['y'] + box['height'] <= size['height'], box
    return button, dialog, links


def exercise(browser, base, width, token):
    context = browser.new_context(viewport={'width': width, 'height': 800}, service_workers='block')
    context.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
    context.add_init_script(hub.YT_STUB)
    context.route('https://www.youtube.com/embed/**', lambda route: route.fulfill(body='<html></html>'))
    context.add_cookies([{'name': 'acs_account', 'value': token, 'url': base}])
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))

    def visit(route, title):
        page.goto(base + '/version.json')
        page.goto(base + '/' + route)
        expect(page.get_by_role('heading', name=title).first).to_be_visible(timeout=15000)

    for key, title, replay in ((PLAIN, 'Recording without replay', 0), (REPLAY, 'Recording with replay', 1)):
        visit('#play/' + key, title)
        alternate = page.locator('.recording-heading').get_by_role('link', name='Alternate YouTube replay')
        expect(alternate).to_have_count(replay)
        if replay:
            link, stage = alternate.bounding_box(), page.locator('#media-stage').bounding_box()
            assert link['y'] + link['height'] <= stage['y'] and link['x'] >= stage['x'], (link, stage)
        button, dialog, links = menu(page, 3)
        assert [link.get_attribute('href') for link in links.all()] == EXPECTED
        assert dialog.get_by_role('heading', level=3).all_text_contents() == [SERIES] + [title for _, title in COLLECTIONS]
        page.keyboard.press('Escape')
        expect(dialog).to_be_hidden()
        # WebKit does not focus a clicked button, so check focus return from the keyboard.
        button.focus()
        page.keyboard.press('Enter')
        expect(dialog).to_be_visible()
        page.keyboard.press('Escape')
        expect(dialog).to_be_hidden()
        expect(button).to_be_focused()
        expect(page).to_have_url(base + '/#play/' + key)
        page.keyboard.press('Enter')
        expect(dialog).to_be_visible()
        dialog.get_by_role('button', name='Close').click()
        expect(dialog).to_be_hidden()
        expect(button).to_be_focused()
        for index, route in enumerate(EXPECTED):
            button.click()
            links.nth(index).click()
            expect(page).to_have_url(base + '/' + route)
            expect(page.locator('dialog[open]')).to_have_count(0)
            expect(page.get_by_role('heading', name=([SERIES] + [t for _, t in COLLECTIONS])[index], exact=True).first).to_be_visible()
            page.go_back()
            expect(page).to_have_url(base + '/#play/' + key)
            expect(button).to_be_visible()

    # Opening the menu and leaving through it keeps the recording playing.
    toggle = page.locator('#media-stage [data-player=toggle]').first
    page.evaluate('document.activeElement?.blur()')
    if toggle.get_attribute('aria-label') != 'Pause':
        toggle.click()
    expect(toggle).to_have_attribute('aria-label', 'Pause')
    page.get_by_role('button', name='Back to…').click()
    expect(toggle).to_have_attribute('aria-label', 'Pause')
    page.get_by_role('dialog', name='Back to').get_by_role('link').first.click()
    expect(page).to_have_url(base + '/' + SERIES_ROUTE)
    expect(page.locator('#media-stage')).to_have_class('player-stage youtube-mini')
    expect(toggle).to_have_attribute('aria-label', 'Pause')

    visit(SERIES_ROUTE, SERIES)
    _, _, links = menu(page, 2)
    links.nth(1).click()
    expect(page).to_have_url(base + '/#collections/parents-weekend')

    visit('#play/' + LONE, 'Collection only')
    expect(page.get_by_role('link', name='Back to collection')).to_have_attribute('href', '#collections/parents-featured')
    expect(page.get_by_role('button', name='Back to…')).to_have_count(0)
    visit('#play/' + NONE, 'No parents')
    expect(page.get_by_role('link', name='Back to media')).to_have_attribute('href', '#media')
    assert not errors, errors
    if os.environ.get('SHOTS'):
        visit('#play/' + REPLAY, 'Recording with replay')
        page.screenshot(path=os.environ['SHOTS'] + f'/{browser.browser_type.name}-{width}-page.png')
        menu(page, 3)
        page.screenshot(path=os.environ['SHOTS'] + f'/{browser.browser_type.name}-{width}-menu.png')
    context.close()


with tempfile.TemporaryDirectory(prefix='atlcs-media-parents-') as scratch:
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
            token = seed(database)
            with sync_playwright() as p:
                for engine in ('chromium', 'webkit'):
                    browser = getattr(p, engine).launch()
                    for width in (320, 390, 1200):
                        exercise(browser, base, width, token)
                        print(engine, width, 'Back to menu passed', flush=True)
                    browser.close()
        finally:
            process.terminate()
            process.wait(timeout=5)
