"""YouTube recordings with an uploaded video play from YouTube; a downloaded copy plays from the device instead.
The uploaded video is used only for downloads (it may be kept in Google Drive). Optional argument: an engine."""
import base64, hashlib, os, socket, sqlite3, subprocess, sys, tempfile, time
import importlib.util
from pathlib import Path
from urllib.request import urlopen
from uuid import uuid4
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('hub_fixture', ROOT / 'tools/browser-hub-improvements.py')
hub = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hub)
ITEM, OTHER, VIDEO, AUDIO = 'c1111111-1111-4111-8111-111111111111', 'c2222222-2222-4222-8222-222222222222', str(uuid4()) + '.mp4', str(uuid4()) + '.mp3'


def seed(database):
    now = int(time.time() * 1000)
    user, token = str(uuid4()), base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip('=')
    digest = base64.urlsafe_b64encode(hashlib.sha256(token.encode()).digest()).decode().rstrip('=')
    with sqlite3.connect(database) as db:
        db.execute('INSERT INTO accounts VALUES (?,?,?,?)', (user, user + '@example.test', 'fixture', 'fixture'))
        db.execute('INSERT INTO account_sessions VALUES (?,?,?)', (digest, user, now + 3600000))
        db.execute('''INSERT OR REPLACE INTO media_items(id,title,description,collection,video,audio,artwork,duration,reel,created,updated,companion_video)
            VALUES (?,?,'','','https://www.youtube.com/watch?v=M7lc1UVf-VE',?,'',120,0,?,?,?)''',
                   (ITEM, 'Message with uploaded video', '/api/media/content/' + AUDIO, now, now, '/api/media/content/' + VIDEO))
        db.execute('''INSERT OR REPLACE INTO media_items(id,title,description,collection,video,audio,artwork,duration,reel,created,updated)
            VALUES (?,?,'','','https://youtu.be/M7lc1UVf-VE','','',120,0,?,?)''', (OTHER, 'Another message', now, now))
    # A short real video, so the device copy can play.
    bucket = Path(str(database) + '.reels'); bucket.mkdir(exist_ok=True)
    subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10', '-t', '2', '-pix_fmt', 'yuv420p', '-y', str(bucket / VIDEO)], check=True)
    (bucket / AUDIO).write_bytes(b'\0' * 2048)
    return token


def exercise(browser, base, width, token):
    context = browser.new_context(viewport={'width': width, 'height': 800}, service_workers='block')
    context.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
    context.add_init_script(hub.YT_STUB)
    context.route('https://www.youtube.com/embed/**', lambda route: route.fulfill(body='<html></html>'))
    context.add_cookies([{'name': 'acs_account', 'value': token, 'url': base}])
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(base + '/version.json')
    page.goto(base + '/#play/' + ITEM)
    expect(page.get_by_role('heading', name='Message with uploaded video').first).to_be_visible(timeout=15000)
    stage = page.locator('#media-stage')
    # YouTube plays; there is no separate Uploaded source, only Video and Audio.
    expect(stage).to_have_attribute('data-youtube', 'true')
    expect(page.get_by_role('button', name='Uploaded')).to_have_count(0)
    expect(page.locator('.recording-tools [data-player=video]')).to_have_count(1)
    expect(page.locator('.recording-tools [data-player=audio]')).to_have_count(1)
    # Download the video for offline use; the recording then plays from the device.
    options = page.locator('.offline-download-options')
    options.locator('summary').click()
    options.locator('select').select_option('video')
    options.locator('[data-download-estimate]').click()
    options.locator('[data-download-start]').click()
    expect(options.get_by_role('status')).to_contain_text('1 saved', timeout=20000)
    # Play another recording, then come back: the player loads this one again and finds the device copy.
    page.goto(base + '/#play/' + OTHER)
    expect(page.get_by_role('heading', name='Another message').first).to_be_visible(timeout=15000)
    expect(stage).to_have_attribute('data-youtube', 'true')
    page.goto(base + '/#play/' + ITEM)
    expect(page.get_by_role('heading', name='Message with uploaded video').first).to_be_visible(timeout=15000)
    expect(stage).to_have_attribute('data-youtube', 'false', timeout=10000)
    page.wait_for_function("document.querySelector('#media-stage video')?.src.startsWith('blob:')", timeout=10000)
    assert not errors, errors
    context.close()


with tempfile.TemporaryDirectory(prefix='atlcs-media-companion-') as scratch:
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0)); port = str(sock.getsockname()[1])
    base, database = 'http://127.0.0.1:' + port, Path(scratch, 'hub.sqlite')
    with open(Path(scratch, 'preview.log'), 'w+') as log:
        process = subprocess.Popen(['node', 'scripts/preview.mjs'], cwd=ROOT, env={**os.environ, 'ATLCS_PREVIEW_DB': str(database), 'ATLCS_PORT': port}, stdout=log, stderr=log)
        try:
            for _ in range(150):
                try:
                    with urlopen(base + '/version.json', timeout=1): break
                except OSError: time.sleep(.1)
            else:
                log.seek(0); raise RuntimeError(log.read())
            token = seed(database)
            with sync_playwright() as p:
                for engine in sys.argv[1:2] or ('chromium', 'webkit'):
                    browser = getattr(p, engine).launch()
                    for width in (390, 1200):
                        exercise(browser, base, width, token)
                        print(engine, width, 'YouTube recording with uploaded video passed', flush=True)
                    browser.close()
        finally:
            process.terminate(); process.wait(timeout=5)
