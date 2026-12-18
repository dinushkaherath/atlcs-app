"""Verify media PDF management and reader in an isolated preview."""
import base64
import hashlib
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

def exercise(browser, base, database):
    user, token, recording = str(uuid4()), base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip('='), str(uuid4())
    digest = base64.urlsafe_b64encode(hashlib.sha256(token.encode()).digest()).decode().rstrip('=')
    now = int(time.time() * 1000)
    with sqlite3.connect(database) as db:
        db.execute('INSERT INTO accounts VALUES (?,?,?,?)', (user, user+'@example.test','fixture','fixture'))
        db.execute('INSERT INTO account_sessions VALUES (?,?,?)', (digest,user,now+3600000))
        db.execute('INSERT INTO media_admins VALUES (?)', (user,))
        db.execute('INSERT INTO media_items(id,title,description,collection,video,audio,artwork,duration,reel,created,updated) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
                   (recording,'Outline fixture '+recording,'','Fixture','','https://example.test/recording.mp3','',90,0,now,now))
    context = browser.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True)
    context.add_cookies([{'name':'acs_account','value':token,'url':base}])
    page = context.new_page()
    page.goto(base+'/#admin/media',wait_until='domcontentloaded')
    setup = page.get_by_role('dialog',name='Set up ACS on this device')
    expect(setup).to_be_visible()
    setup.get_by_role('checkbox').check()
    setup.get_by_role('button',name='Got it').click()
    page.get_by_role('navigation',name='Admin sections').get_by_role('button',name='Media library').click()
    row = page.locator('article').filter(has_text='Outline fixture '+recording)
    expect(row).to_be_visible(timeout=15000)
    row.get_by_role('button',name='Manage documents').click()
    dialog = page.get_by_role('dialog',name='Recording documents')
    dialog.locator('input[type=file]').set_input_files(str(ROOT/'public/assets/ebooks/himself.pdf'))
    dialog.get_by_role('button',name='Upload PDF').click()
    expect(dialog.get_by_role('link',name='himself.pdf')).to_be_visible(timeout=20000)
    dialog.get_by_role('button',name='Done').click()
    page.goto(base+'/#play/'+recording)
    link = page.get_by_role('link',name='himself.pdf')
    expect(link).to_be_visible(timeout=15000)
    link.click()
    reader=page.get_by_role('dialog',name='himself.pdf')
    expect(reader).to_be_visible()
    expect(reader.locator('.pdf-paper')).to_be_visible(timeout=20000)
    reader.get_by_role('button',name='Back to recording').click()
    expect(reader).to_have_count(0)
    expect(page.get_by_role('link',name='Download PDF')).to_be_visible()
    page.goto(base+'/#admin/media')
    page.get_by_role('navigation',name='Admin sections').get_by_role('button',name='Media library').click()
    row.get_by_role('button',name='Manage documents').click()
    dialog.get_by_role('button',name='Remove himself.pdf').click()
    page.get_by_role('button',name='Remove document',exact=True).click()
    expect(dialog.get_by_text('No documents attached.')).to_be_visible()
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
                            exercise(browser,base,database)
                            print(engine,'media documents passed',flush=True)
                        finally:browser.close()
            finally:
                process.terminate()
                process.wait(timeout=5)
