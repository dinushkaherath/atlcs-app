"""Exercise offline Bible and recordings using an isolated local preview."""
import os
import re
import socket
import sqlite3
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen
import wave

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
RECORDING_ID = 'e5000000-0000-4000-8000-000000000002'
MEDIA_OBJECT = 'e5000000-0000-4000-8000-000000000001.wav'


def test_browser(base, disconnect, reconnect):
    with sync_playwright() as p:
        for name in ['chromium','webkit']:
            browser=getattr(p,name).launch()
            env=browser.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True,color_scheme='dark')
            song_snapshot=os.environ.get('ATLCS_TEST_SONGBASE_SNAPSHOT')
            if song_snapshot:
                env.route('**/api/songbase-library**',lambda route:route.fulfill(path=song_snapshot,content_type='application/json'))
            else:
                env.route('**/api/songbase-library**',lambda route:route.fulfill(status=503,content_type='application/json',body='{"error":"Isolated browser test"}'))
            page=env.new_page()
            errors=[]
            page.on('pageerror',lambda error:errors.append(str(error)))
            page.goto(base+'/#bible',wait_until='domcontentloaded')
            setup=page.get_by_role('dialog',name='Set up ACS on this device')
            setup.get_by_role('checkbox').check()
            setup.get_by_role('button',name='Got it').click()
            page.get_by_role('button',name='Search Bible').click()
            page.get_by_role('searchbox',name='Reference or words').fill('1 Cor 13:4–7')
            page.get_by_role('dialog').get_by_role('button',name='Search',exact=True).click()
            expect(page.locator('[data-selection-reference]')).to_have_text('1 Corinthians 13:4–7')
            assert page.locator('#verses [aria-pressed=true]').count()==4
            page.locator('#verses > p').nth(4).click()
            expect(page.locator('[data-selection-reference]')).to_have_text('1 Corinthians 13:4, 6–7')
            page.get_by_role('button',name='Highlight',exact=True).click()
            assert page.locator('#verses > .verse-highlight').count()==3
            page.get_by_role('button',name='Note',exact=True).click()
            page.get_by_role('textbox',name='Note',exact=True).fill('Keep this private.')
            page.get_by_role('button',name='Save note',exact=True).click()
            page.get_by_role('button',name='Remove highlight',exact=True).click()
            assert page.locator('#verses > .verse-highlight').count()==0
            page.get_by_role('button',name='Clear',exact=True).click()
            expect(page.locator('[data-verse-actions]')).to_be_hidden()
            page.get_by_role('button',name='Marked verses',exact=True).click()
            page.get_by_role('button',name='1 Corinthians 13:4, 6–7 Keep this private.').click()
            expect(page.locator('[data-selection-reference]')).to_have_text('1 Corinthians 13:4, 6–7')
            expect(page.locator('[data-selection-reference]')).to_be_visible()
            selection = page.locator('#view > div:not([hidden]) [data-selection-reference]')

            def verse(number):
                return page.locator(f'#view > div:not([hidden]) #verses [data-verse-number="{number}"]')

            page.get_by_role('button', name='Clear', exact=True).click()
            verse(2).tap()
            verse(4).tap()
            page.get_by_role('button', name='Select range', exact=True).tap()
            expect(page.get_by_text('Choose the last verse.', exact=True)).to_be_visible()
            verse(7).tap()
            expect(selection).to_have_text('1 Corinthians 13:2, 4–7')
            page.get_by_role('button', name='Select range', exact=True).press('Enter')
            expect(page.get_by_role('button', name='Cancel range', exact=True)).to_be_visible()
            page.keyboard.press('Escape')
            expect(selection).to_have_text('1 Corinthians 13:2, 4–7')
            expect(page.get_by_role('button', name='Cancel range', exact=True)).to_have_count(0)
            page.get_by_role('button', name='Clear', exact=True).click()
            verse(4).click()
            verse(8).click(modifiers=['Shift'])
            expect(selection).to_have_text('1 Corinthians 13:4–8')
            verse(6).click(modifiers=['Shift'])
            expect(selection).to_have_text('1 Corinthians 13:4–6')
            verse(6).press('Shift+ArrowDown')
            expect(selection).to_have_text('1 Corinthians 13:4–7')
            verse(7).press('Shift+ArrowUp')
            expect(selection).to_have_text('1 Corinthians 13:4–6')
            page.get_by_role('button', name='Share', exact=True).click()
            share = page.get_by_role('dialog', name='Share link')
            expect(share.locator('input')).to_have_value(base + '/#bible/rcv/45/13/4,5,6')
            share.get_by_role('button', name='Close', exact=True).click()
            page.wait_for_function('() => navigator.serviceWorker.controller !== null')
            if song_snapshot:
                page.evaluate("location.hash='#songs'")
                expect(page.locator('[data-library-status]')).to_have_text(re.compile(r'^\d+ songs?$'),timeout=15000)
                env.unroute('**/api/songbase-library**')
                page.evaluate("location.hash='#bible'")
                expect(page.locator('#verses h2')).to_have_text('1 Corinthians 13')
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
            disconnect()
            assert page.evaluate("async()=> (await Promise.all(Array.from({length:66},(_,i)=>fetch('/assets/rcv/'+i+'.json')))).every(r=>r.ok)")
            page.get_by_role('button',name='Search Bible',exact=True).click()
            page.get_by_role('searchbox',name='Reference or words').fill('Jn 3:16')
            page.get_by_role('dialog').get_by_role('button',name='Search',exact=True).click()
            expect(page.locator('#verses h2')).to_have_text('John 3')
            expect(page.locator('#verses > p.bible-target > sup')).to_have_text('16')
            verse(16).tap()
            page.get_by_role('button', name='Pronunciation', exact=True).tap()
            pronunciations = page.get_by_role('dialog', name='Pronunciation')
            expect(pronunciations.locator('caption')).to_have_text('John 3:16')
            expect(pronunciations.get_by_role('row', name='God gahd', exact=True)).to_be_visible()
            expect(pronunciations.get_by_role('row', name='For No entry', exact=True)).to_be_visible()
            pronunciations.get_by_role('button', name='Close', exact=True).click()
            page.get_by_role('button', name='Clear', exact=True).click()
            page.locator('#verses > p').nth(23).evaluate("(el)=>el.scrollIntoView({block:'start'})")
            page.wait_for_function("()=>JSON.parse(localStorage['atlcs:guest:bible']).verse>=22")
            page.reload(wait_until='domcontentloaded')
            expect(page.locator('#verses h2')).to_have_text('John 3')
            page.wait_for_function('()=>document.getElementById("page-scroll").scrollTop > 400')
            reconnect()
            page.evaluate("()=>location.hash='#collection/Audit%20Series'")
            page.locator('.offline-download-options summary').click()
            page.get_by_role('button',name='Check size').click()
            expect(page.locator('.offline-download-options [role=status]')).to_have_text('1 recording · 1.3 MB')
            page.get_by_role('button',name='Start download').click()
            expect(page.locator('.offline-download-options [role=status]')).to_have_text('1 saved.',timeout=15000)
            page.get_by_role('button',name='Check size').click()
            expect(page.locator('.offline-download-options [role=status]')).to_have_text('All selected recordings are already downloaded.')
            page.evaluate("()=>location.hash='#downloads'")
            expect(page.get_by_role('heading',name='Audit Series')).to_be_visible()
            disconnect()
            page.reload(wait_until='domcontentloaded')
            expect(page.get_by_role('heading',name='Audit Series')).to_be_visible()
            page.locator('[data-listen]').first.click()
            page.wait_for_function("()=>document.querySelector('#media-stage audio').readyState>=1 && document.querySelector('#media-stage audio').currentSrc.startsWith('blob:')")
            page.get_by_role('button',name='Forward 10 seconds').click()
            page.wait_for_function("()=>document.querySelector('#media-stage audio').currentTime>=10")
            page.get_by_role('button',name='Remove all',exact=True).click()
            page.get_by_role('dialog').get_by_role('button',name='Remove all',exact=True).click()
            expect(page.get_by_text('No recordings downloaded yet.')).to_be_visible()
            if song_snapshot:
                page.evaluate("location.hash='#songs'")
                search=page.get_by_role('searchbox',name='Title, lyrics, or hymn number')
                for term in ('396','#396','Hymn 396','Hymnal 396','new heights'):
                    search.fill(term)
                    expect(page.locator('a[href="#songs/493"]')).to_contain_text('Hymn #396')
                page.locator('a[href="#songs/493"]').click()
                expect(page.get_by_role('heading',name="I'm pressing on the upward way")).to_be_visible()
                page.get_by_role('button', name='No chords. Show written chords').click()
                for _ in range(2):
                    page.get_by_role('button', name='Transpose up one semitone').click()
                assert page.locator('.song-lyrics').inner_text().strip()
                print(name,'offline Songbase printed number, lyric search and transposition')
            reconnect()
            page.goto(base + '/#bible/esv/39/12/46', wait_until='domcontentloaded')
            expect(selection).to_have_text('Matthew 12:46')
            expect(verse(47)).to_have_count(0)
            verse(46).press('Shift+ArrowDown')
            expect(selection).to_have_text('Matthew 12:46, 48')
            assert not errors,errors
            print(name, '390px dark mobile: multi-selection, notes, lookup, all 66 books and reading restoration offline, collection estimate and duplicate prevention, offline playback, seek and bulk removal')
            browser.close()


def run():
    with tempfile.TemporaryDirectory(prefix='acs-study-browser-') as temporary:
        database=Path(temporary)/'study.sqlite'
        bucket=Path(str(database)+'.reels')
        bucket.mkdir()
        with wave.open(str(bucket/MEDIA_OBJECT),'wb') as audio:
            audio.setparams((1,2,44100,0,'NONE','not compressed'))
            audio.writeframes(b'\x00\x00'*(44100*15))
        with socket.socket() as listener:
            listener.bind(('127.0.0.1',0))
            port=listener.getsockname()[1]
        base=f'http://127.0.0.1:{port}'
        environment={**os.environ,'ATLCS_PREVIEW_DB':str(database),'ATLCS_PORT':str(port),'ATLCS_HOST':'127.0.0.1'}
        process=None

        def reconnect():
            nonlocal process
            if process and process.poll() is None:
                return
            process=subprocess.Popen(['node','scripts/preview.mjs'],cwd=ROOT,env=environment)
            deadline=time.monotonic()+15
            while time.monotonic()<deadline and process.poll() is None:
                try:
                    with urlopen(base+'/api/media',timeout=1):
                        return
                except URLError:
                    time.sleep(.1)
            raise RuntimeError('The isolated ACS preview did not start.')

        def disconnect():
            if process and process.poll() is None:
                process.kill()
                process.wait(timeout=5)

        try:
            reconnect()
            with sqlite3.connect(database) as connection:
                connection.execute(
                    'INSERT INTO media_items (id,title,description,collection,video,audio,artwork,duration,reel,created,updated) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
                    (RECORDING_ID,'Browser fixture','Local test only','Audit Series','','/api/media/content/'+MEDIA_OBJECT,'',15,0,1000,1000)
                )
            test_browser(base, disconnect, reconnect)
        finally:
            disconnect()


if __name__=='__main__':
    run()
