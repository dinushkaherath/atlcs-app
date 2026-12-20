"""Verify the song language menu opens the same song in another language.

Needs `npm run preview` (ATLCS_TEST_URL, default http://127.0.0.1:4189). The
Songbase library is blocked, so names come from the bundled song index.
"""
import os
import uuid
from playwright.sync_api import sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4189')
songs = {
    '1306': {'title': 'I need Thee every hour', 'language': 'english', 'lyrics': '1\n[C]I need Thee every hour', 'links': [4854, 6282, 8626, 7842]},
    '4854': {'title': 'Preciso, ó Jesus', 'language': 'português', 'lyrics': '1\n[C]Preciso, ó Jesus', 'links': [1306]},
    '303': {'title': 'Father Abraham', 'language': 'english', 'lyrics': '[C]Father Abraham'},
}
with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        for width in (390, 1200):
            browser = getattr(p, engine).launch()
            api = p.request.new_context(base_url=base)
            assert api.post('/api/auth/register', data={'name': 'Language fixture', 'email': uuid.uuid4().hex + '@example.test', 'password': 'SomePassword123!'}).ok
            context = browser.new_context(storage_state=api.storage_state(), viewport={'width': width, 'height': 844}, service_workers='block')
            api.dispose()
            context.route('**/api/songbase-library**', lambda r: r.fulfill(status=503))
            context.route('**/api/songs/*', lambda r: r.fulfill(json=songs[r.request.url.rsplit('/', 1)[1]]))
            context.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out', '1'); localStorage.setItem('atlcs:welcome-guide-seen', '1')")
            page = context.new_page()
            page.goto(base + '/#songs/1306')
            menu = page.get_by_role('combobox', name='Language: open this song in another language')
            menu.wait_for()
            labels = menu.locator('option').all_inner_texts()
            assert labels[0] == 'English' and set(labels[1:]) == {'Português', 'Nederlands', '한국어', '繁體中文'}, labels
            box = menu.bounding_box()
            assert box['height'] <= 40 and box['x'] + box['width'] <= width, box
            page.screenshot(path=f'/private/tmp/claude-501/s/808422640971/scratchpad/lang-{engine}-{width}.png')
            menu.select_option(label='Português')
            page.wait_for_url('**/#songs/4854')
            page.get_by_role('heading', name='Preciso, ó Jesus').wait_for()
            menu.wait_for()
            assert menu.input_value() == '4854'
            assert 'English' in menu.locator('option').all_inner_texts()
            page.goto(base + '/#songs/303')
            page.get_by_role('heading', name='Father Abraham').wait_for()
            page.wait_for_timeout(300)
            assert menu.count() == 0
            assert page.locator('[data-song-language]').inner_text() == 'English'
            browser.close()
        print(engine, 'ok')
