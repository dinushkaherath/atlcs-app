"""Isolated series/collection autoplay and freely positioned miniature player."""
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
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('hub_fixture', ROOT / 'tools/browser-hub-improvements.py')
hub = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hub)


def exercise(browser, base, native, youtube):
    context = browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, service_workers='block')
    context.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
    context.add_init_script(hub.YT_STUB.replace('this.events = events;', 'this.events = events; window.fixtureYT = this;'))
    context.route('https://www.youtube.com/embed/**', lambda route: route.fulfill(body='<html></html>'))
    context.route('**/api/songbase-library**', lambda route: route.fulfill(status=503))
    page = context.new_page()
    page.goto(base+'/#series/ACS%20Media')
    page.locator('[data-series-sort]').select_option('title_asc')
    page.get_by_role('button', name='Autoplay all').click()
    expect(page).to_have_url(base+'/#play/'+native)
    expect(page.locator('[data-autoplay-status]')).to_contain_text('1 / 2')
    page.wait_for_function("()=>{const v=document.querySelector('#media-stage video');return !v.paused&&v.readyState>=2&&Number.isFinite(v.duration)&&v.currentTime>0}")
    page.locator('#media-stage video').evaluate("v=>v.currentTime=v.duration-0.1")
    expect(page).to_have_url(base+'/#play/'+youtube,timeout=15000)
    expect(page.locator('[data-autoplay-status]')).to_contain_text('2 / 2')
    expect(page.locator('#media-stage [data-player=toggle]')).to_have_attribute('aria-label','Pause')
    page.get_by_role('button',name='Minimize player',exact=True).click()
    stage = page.locator('#media-stage')
    expect(stage).to_have_class('player-stage youtube-mini')
    iframe = page.locator('.youtube-stage iframe')
    rect = iframe.bounding_box()
    page.mouse.move(rect['x']+100,rect['y']+100)
    page.mouse.down()
    page.mouse.move(145,330,steps=8)
    page.mouse.up()
    moved = iframe.bounding_box()
    assert abs(moved['x']-45)<3 and abs(moved['y']-230)<3,moved
    expect(stage.locator('[data-player=toggle]')).to_have_attribute('aria-label','Pause')
    page.evaluate('fixtureYT.events.onStateChange({data:0})')
    expect(stage.locator('[data-player=toggle]')).to_have_attribute('aria-label','Replay')
    page.evaluate("location.hash='collections/autoplay-fixture'")
    page.get_by_role('button',name='Autoplay all').click()
    expect(page).to_have_url(base+'/#play/'+youtube)
    expect(page.locator('[data-autoplay-status]')).to_contain_text('1 / 2')
    expect(stage.locator('[data-player=toggle]')).to_have_attribute('aria-label','Pause')
    page.get_by_role('button',name='Minimize player',exact=True).click()
    expect(stage).to_have_class('player-stage youtube-mini')
    page.evaluate('fixtureYT.events.onStateChange({data:0})')
    expect(page.locator('#mini .mini-open')).to_have_attribute('href','#play/'+native)
    expect(page.locator('body')).to_have_attribute('data-page','media')
    page.locator('#mini .mini-open').click()
    expect(page).to_have_url(base+'/#play/'+native)
    expect(page.locator('[data-autoplay-status]')).to_contain_text('2 / 2')
    page.get_by_role('button',name='Stop autoplay').click()
    expect(page.locator('[data-autoplay-status]')).to_be_hidden()
    context.close()


with tempfile.TemporaryDirectory(prefix='atlcs-autoplay-') as scratch:
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        port=str(sock.getsockname()[1])
    base='http://127.0.0.1:'+port
    db=Path(scratch,'hub.sqlite')
    with open(Path(scratch,'preview.log'),'w+') as log:
        process=subprocess.Popen(['node','scripts/preview.mjs'],cwd=ROOT,
            env={**os.environ,'ATLCS_PREVIEW_DB':str(db),'ATLCS_PORT':port},stdout=log,stderr=log)
        try:
            for _ in range(150):
                try:
                    with urlopen(base+'/version.json',timeout=1):break
                except OSError:time.sleep(.1)
            else:
                log.seek(0)
                raise RuntimeError(log.read())
            _,_,_,_,youtube,native,_,_=hub.fixture(db)
            with sqlite3.connect(db) as conn:
                entries=json.dumps([{'kind':'recording','value':youtube},{'kind':'series','value':'ACS Media'}])
                conn.execute("INSERT INTO curated_media_collections(id,title,description,entries,revision) VALUES(?,?,?,?,?)",
                             ('autoplay-fixture','Autoplay fixture','',entries,'fixture'))
            with sync_playwright() as p:
                for engine in ('chromium','webkit'):
                    browser=getattr(p,engine).launch()
                    exercise(browser,base,native,youtube)
                    browser.close()
                    print(engine,'autoplay and free drag passed',flush=True)
        finally:
            process.terminate()
            process.wait(timeout=5)
