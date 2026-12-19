"""Verify exact search phrase highlighting in Bible and Sing destinations.

Signed-out visitors only see the sign-in screen, so the app is opened with a
freshly registered preview account."""
import os
import re
import uuid
from playwright.sync_api import expect, sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4178')
intro = '\n\n'.join(f'{number}\nThis is an earlier stanza.\nThe matching phrase comes later.' for number in range(1, 35))
lyrics = '### Original\n1\nThis is the opening.\n\n### Alternate\n'+intro+'\n\n35\n[C]Amazing [G]grace,\nhow [C]sweet the sound.'
song = {'id': 123, 'title': 'A grace song', 'lang': 'english', 'lyrics': lyrics}
long_intro = '\n\n'.join(f'{number}\nThis earlier stanza fills the presentation.\nThe result appears near the end.' for number in range(1, 81))
second = {'id': 124, 'title': 'Another song', 'lang': 'english', 'lyrics': long_intro+'\n\n81\nJoy in the morning'}
def expect_fade(marks):
    expect(marks.first).to_have_class(re.compile('search-phrase-fading'))
    assert marks.first.evaluate("(mark) => parseFloat(getComputedStyle(mark).transitionDuration)") >= 1
    expect(marks).to_have_count(0)

with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        browser = getattr(p, engine).launch()
        api = p.request.new_context(base_url=base)
        registered = api.post('/api/auth/register', data={
            'name': 'Search Fixture', 'email': uuid.uuid4().hex + '@example.test', 'password': 'SearchFixture123!'})
        assert registered.ok, registered.text()
        profile = api.get('/api/profile').json()
        assert profile['storageId'] and not profile['keyboardPromptPending'], profile
        context = browser.new_context(service_workers='block', viewport={'width': 1200, 'height': 800},
                                      storage_state=api.storage_state())
        api.dispose()
        # Device preferences are stored per signed-in account.
        context.add_init_script("localStorage.setItem('atlcs:account:" + profile['storageId'] + ":keyboard-shortcuts', 'true'); localStorage.setItem('atlcs:browser-setup-opt-out', '1')")
        context.route('**/api/songbase-library**', lambda r: r.fulfill(status=503))
        context.route('**/assets/song-index.json', lambda r: r.fulfill(json=[song, second]))
        for item in (song, second):
            context.route('**/api/songs/'+str(item['id']), lambda r, request, item=item: r.fulfill(json={
                'title': item['title'], 'language': item['lang'], 'lyrics': item['lyrics']}))
        page = context.new_page()
        page.goto(base + '/#bible/rcv/42/3/1')
        verse = page.locator('#verses [data-verse-number="16"]')
        opening = page.locator('#verses [data-verse-number="1"]')
        expect(opening).to_be_visible()
        opening.focus()
        page.keyboard.press('/')
        search = page.get_by_role('dialog', name='Search Bible')
        field = search.get_by_role('searchbox')
        field.fill('John so loved the world')
        field.press('Enter')
        search.locator('.bible-result').filter(has_text='John 3:16').first.click()
        bible_marks = page.locator('#verses mark.search-phrase')
        expect(bible_marks).to_have_text('so loved the world')
        expect(bible_marks).to_be_in_viewport()
        assert bible_marks.evaluate("""mark => {
            const port = document.querySelector('#page-scroll').getBoundingClientRect();
            const bounds = mark.getBoundingClientRect();
            return Math.abs((bounds.top + bounds.bottom - port.top - port.bottom) / 2) < 80;
        }""")
        expect(verse).not_to_have_class(re.compile('verse-highlight|bible-target'))
        verse.focus()
        page.keyboard.press('Space')
        presentation = page.locator('.bible-fullscreen')
        expect(presentation).to_be_visible()
        expect_fade(bible_marks)
        page.keyboard.press('/')
        search.get_by_role('searchbox').fill('Jesus wept')
        search.get_by_role('searchbox').press('Enter')
        search.locator('.bible-result').filter(has_text='John 11:35').first.click()
        expect(presentation.locator('mark.search-phrase')).to_have_text('Jesus wept')
        expect(bible_marks).to_be_in_viewport()
        page.keyboard.press('PageDown')
        expect_fade(bible_marks)
        page.keyboard.press('Space')
        expect(page.locator('.bible-fullscreen')).to_have_count(0)
        # Reference-only lookup has no phrase to mark.
        page.keyboard.press('/')
        search.get_by_role('searchbox').fill('John 3:16')
        search.get_by_role('searchbox').press('Enter')
        search.locator('.bible-result').first.click()
        expect(verse).to_be_visible()
        expect(page.locator('#verses mark.search-phrase')).to_have_count(0)
        # App-wide Bible results carry the searched phrase too.
        page.get_by_role('button', name='Search the app').click()
        page.locator('#hub-search').fill('Jesus wept')
        page.locator('#hub-results a[href="#bible/rcv/42/11/35"]').click()
        expect(bible_marks).to_have_text('Jesus wept')
        expect(bible_marks).to_be_in_viewport()
        expect(page.locator('#verses .verse-selected')).to_have_count(0)
        page.emulate_media(reduced_motion='reduce')
        page.keyboard.press('Tab')
        expect(bible_marks).to_have_count(0)
        page.emulate_media(reduced_motion='no-preference')

        page.goto(base + '/#songs')
        field = page.locator('#song-search')
        field.fill('amazing grace how sweet')
        page.locator('#song-list .song-row[href="#songs/123"]').click()
        expect(page.locator('[data-song-version]')).to_have_value('1')
        lyrics_marks = page.locator('.song-lyrics mark.search-phrase')
        expect(lyrics_marks).to_have_count(2)
        expect(lyrics_marks).to_have_text(['Amazing grace,', 'how sweet'])
        expect(lyrics_marks.first).to_be_in_viewport()
        content_scroll = page.locator('#page-scroll')
        assert content_scroll.evaluate('(el) => el.scrollTop') > 100
        top_before = content_scroll.evaluate('(el) => el.scrollTop')
        lyrics_marks.first.click()
        expect_fade(lyrics_marks)
        assert abs(content_scroll.evaluate('(el) => el.scrollTop') - top_before) < 2
        page.locator('[data-song-chords]').click()
        page.locator('[data-transpose-up]').click()
        expect(lyrics_marks).to_have_count(0)
        # Exercise the narrow viewport while the presentation is open.
        page.evaluate("() => { Element.prototype.requestFullscreen=()=>Promise.reject(new Error('Viewport presentation fixture')); }")
        page.locator('[data-song-fullscreen]').click()
        dialog = page.locator('.song-fullscreen')
        expect(dialog).to_be_visible()
        dialog.locator('[data-song-mode]').click()
        expect(dialog.locator('.song-stanza:visible')).to_have_count(1)
        expect(dialog.locator('.song-stanza:visible .song-stanza-label')).to_have_text('1')
        page.keyboard.press('/')
        search = page.get_by_role('dialog', name='Search songs')
        search.get_by_role('searchbox').fill('amazing grace')
        search.locator('.song-row[href="#songs/123"]').click()
        page.wait_for_function("""() => {
            const shown = document.querySelectorAll('.song-fullscreen .song-stanza:not([hidden])');
            return shown.length === 1 && shown[0].querySelector('.song-stanza-label')?.textContent === '35';
        }""")
        expect(dialog.locator('mark.search-phrase').first).to_be_in_viewport()
        page.set_viewport_size({'width': 390, 'height': 800})
        page.keyboard.press('/')
        search.get_by_role('searchbox').fill('joy in the morning')
        search.locator('.song-row[href="#songs/124"]').click()
        full_marks = page.locator('.song-fullscreen .song-lyrics mark.search-phrase')
        expect(full_marks).to_have_text('Joy in the morning')
        expect(full_marks).to_be_in_viewport()
        assert page.locator('.song-fullscreen-stage').evaluate('(stage) => stage.scrollTop') > 100
        page.keyboard.press('Space')
        expect_fade(lyrics_marks)
        page.set_viewport_size({'width': 1200, 'height': 800})
        # Selecting another song through the sidebar highlights its title.
        page.locator('[data-side-song-search]').fill('grace song')
        page.locator('[data-side-song-list] .song-row[href="#songs/123"]').click()
        expect(page.locator('.song-heading mark.search-phrase')).to_have_text('grace song')
        page.locator('[data-side-song-search]').fill('amazing grace')
        page.locator('[data-side-song-list] .song-row[href="#songs/123"]').click()
        expect(page.locator('.song-heading mark.search-phrase')).to_have_count(0)
        expect(lyrics_marks.first).to_be_in_viewport()
        assert ''.join(lyrics_marks.all_text_contents()) == 'Amazing grace'
        page.mouse.move(500, 600)
        page.mouse.wheel(0, -100)
        expect_fade(lyrics_marks)
        # A new search can highlight a retained song from another tab.
        page.locator('#mobile-nav [data-tab="home"]').click()
        page.get_by_role('button', name='Search the app').click()
        page.locator('#hub-search').fill('amazing grace')
        page.locator('#hub-results a[href="#songs/123"][data-search-phrase="amazing grace"]').click()
        expect(lyrics_marks.first).to_be_in_viewport()
        assert ''.join(lyrics_marks.all_text_contents()) == 'Amazing grace'
        page.keyboard.press('Tab')
        expect_fade(lyrics_marks)
        page.get_by_role('button', name='Search the app').click()
        page.locator('#hub-search').fill('joy in the morning')
        page.locator('#hub-results a[href="#songs/124"][data-search-phrase="joy in the morning"]').click()
        expect(page.locator('.song-lyrics mark.search-phrase')).to_have_text('Joy in the morning')
        # Direct links never inherit an unrelated stored search.
        page.goto(base + '/#songs/123')
        expect(page.locator('.song-heading h1')).to_have_text('A grace song')
        expect(page.locator('.song-lyrics mark.search-phrase')).to_have_count(0)
        browser.close()
        print(engine + ': Bible and song search phrase highlights passed')
