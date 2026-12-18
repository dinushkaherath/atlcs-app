"""Verify the media analytics dashboard against an isolated SQLite preview."""
import base64
import hashlib
import os
import re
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

def exercise(browser, base, database, engine):
    user, token, recording = str(uuid4()), base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip('='), str(uuid4())
    digest = base64.urlsafe_b64encode(hashlib.sha256(token.encode()).digest()).decode().rstrip('=')
    now = int(time.time() * 1000)
    with sqlite3.connect(database) as db:
        db.execute('INSERT INTO accounts VALUES (?,?,?,?)', (user, user+'@example.test','fixture','fixture'))
        db.execute('INSERT INTO account_sessions VALUES (?,?,?)', (digest,user,now+3600000))
        db.execute('INSERT INTO media_admins VALUES (?)', (user,))
        db.execute('INSERT INTO account_email_verification(user_id,verified_at) VALUES (?,?)', (user,now))
        db.execute('INSERT INTO media_items(id,title,description,collection,video,audio,artwork,duration,reel,created,updated) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
                   (recording,'Analytics fixture '+recording,'','Fixture series','','https://example.test/recording.mp3','',90,0,now,now))
        db.executemany('INSERT INTO media_analytics VALUES (?,?,?,?,?,?,?,?,?)', [
            (str(uuid4()),recording,'browser1','audio',now,90,1,1,0),
            (str(uuid4()),recording,'browser2','youtube',now-3*86400000,12,1,0,0),
            (str(uuid4()),recording,'browser1','audio',now,0,0,0,1),
        ])
    context = browser.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True)
    context.add_cookies([{'name':'acs_account','value':token,'url':base}])
    context.add_init_script("""localStorage.setItem('atlcs:welcome-guide-seen','1');
        localStorage.setItem('atlcs:browser-setup-opt-out','1');""")
    page = context.new_page()
    page.goto(base+'/#admin',wait_until='domcontentloaded')
    page.get_by_role('navigation',name='Admin sections').get_by_role('button',name='Media analytics',exact=True).click()
    dashboard=page.locator('.analytics-dashboard')
    expect(dashboard.locator('.analytics-kpi').first).to_contain_text('Qualified plays')
    expect(dashboard.locator('.analytics-trend')).to_be_visible()
    assert dashboard.locator('.analytics-trend').bounding_box()['height'] > 100, 'trend graph must not inherit icon sizing'
    expect(dashboard.locator('.analytics-donut')).to_be_visible()
    expect(dashboard.locator('.analytics-format-bar')).to_be_visible()
    expect(dashboard.get_by_role('heading',name='Top recordings')).to_be_visible()
    expect(dashboard.get_by_role('heading',name='Daily activity (UTC)')).to_be_visible()
    assert dashboard.evaluate('(el)=>el.scrollWidth <= el.clientWidth+2'), 'dashboard overflow'
    metric=dashboard.get_by_label('Chart metric')
    metric.select_option('downloads')
    expect(dashboard.locator('.analytics-trend')).to_have_attribute('aria-label','Downloads by date in UTC; daily data table follows')
    expect(dashboard.locator('[data-rankings]')).to_contain_text('by downloads')
    page.locator('[data-media-analytics] select[name=range]').select_option('1')
    expect(dashboard.locator('.analytics-trend')).to_be_visible()
    expect(dashboard.locator('[data-metric]')).to_have_value('downloads')
    expect(page.locator('[data-media-analytics] [data-export]')).to_have_attribute('href',re.compile(r'format=csv'))
    page.locator('[data-media-analytics] select[name=range]').select_option('30')
    expect(dashboard.locator('.analytics-trend')).to_be_visible()
    page.screenshot(path='/tmp/atlcs-media-analytics-'+engine+'.png',full_page=True)
    context.close()

if __name__=='__main__':
    with tempfile.TemporaryDirectory() as scratch:
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0))
            port=str(sock.getsockname()[1])
        base='http://127.0.0.1:'+port
        database=Path(scratch,'hub.sqlite')
        with open(Path(scratch,'preview.log'),'w+') as log:
            process=subprocess.Popen(['node','scripts/preview.mjs'],cwd=ROOT,env={**os.environ,'ATLCS_PREVIEW_DB':str(database),'ATLCS_PORT':port},stdout=log,stderr=log)
            try:
                for _ in range(200):
                    try:
                        with urlopen(base+'/version.json',timeout=1):break
                    except OSError:time.sleep(.1)
                else:
                    log.seek(0)
                    raise RuntimeError(log.read())
                with sync_playwright() as p:
                    for engine in ['chromium','webkit']:
                        browser=getattr(p,engine).launch()
                        try:
                            exercise(browser,base,database,engine)
                            print(engine,'media analytics passed',flush=True)
                        finally:browser.close()
            finally:
                process.terminate()
                process.wait(timeout=5)
