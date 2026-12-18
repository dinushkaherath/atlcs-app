"""Offline browser acceptance using a public Songbase API response captured once."""
import os
import re
from pathlib import Path
from playwright.sync_api import sync_playwright

base=os.environ.get('ATLCS_TEST_URL','http://127.0.0.1:4178').rstrip('/')
snapshot=Path(os.environ['ATLCS_TEST_SONGBASE_SNAPSHOT'])
with sync_playwright() as p:
    browser=getattr(p,os.environ.get('ATLCS_BROWSER','chromium')).launch()
    context=browser.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True)
    # Avoid repeatedly downloading the complete upstream snapshot during the test.
    context.route('**/api/songbase-library**',lambda route:route.fulfill(path=snapshot,content_type='application/json'))
    page=context.new_page()
    page.set_default_timeout(15000)
    page.goto(base+'/#songs',wait_until='domcontentloaded')
    setup=page.get_by_role('dialog',name='Set up ACS on this device')
    setup.get_by_role('checkbox').check()
    setup.get_by_role('button',name='Got it').click()
    page.get_by_text(re.compile(r'^\d+ songs?$'),exact=True).wait_for()
    assert page.evaluate("navigator.serviceWorker.ready.then(()=>true)")
    page.reload(wait_until='domcontentloaded')
    assert page.evaluate('Boolean(navigator.serviceWorker.controller)')
    context.set_offline(True)
    page.goto(base+'/#songs',wait_until='domcontentloaded')
    for query in ('396','#396','Hymn 396','Hymnal 396','new heights'):
        page.locator('#song-search').fill(query)
        link=page.locator('a[href="#songs/493"]')
        link.wait_for()
        assert 'Hymn #396' in link.text_content()
    link.click()
    page.get_by_role('heading',name="I'm pressing on the upward way").wait_for()
    page.get_by_role('button', name='No chords. Show written chords').click()
    for _ in range(2):
        page.get_by_role('button', name='Transpose up one semitone').click()
    assert page.locator('.song-lyrics').inner_text().strip()
    page.evaluate('location.hash="bible"')
    page.get_by_role('button',name='Search Bible').click()
    page.get_by_label('Reference or words').fill('Rom 8:1–4')
    page.get_by_role('button',name='Search',exact=True).click()
    page.get_by_text('Romans 8',exact=True).first.wait_for()
    assert page.evaluate("""async () => {
      const files=await Promise.all(Array.from({length:66},(_,i)=>fetch('/assets/rcv/'+i+'.json')));
      return files.every(result=>result.ok);
    }""")
    context.set_offline(False)
    page.get_by_role('button',name='Search Bible').is_enabled()
    print('PASS cached app reload, 66 Bible books, offline reference search, English Hymnal and lyrics search, chords and transposition')
    browser.close()
