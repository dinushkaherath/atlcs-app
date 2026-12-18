"""Verify Sing keyboard shortcuts against an isolated song fixture."""
import os
from playwright.sync_api import sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4178')
with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        browser = getattr(p, engine).launch()
        context = browser.new_context(service_workers='block', viewport={'width': 1200, 'height': 800})
        context.route('**/api/songbase-library**', lambda r: r.fulfill(status=503))
        context.route('**/assets/song-index.json', lambda r: r.fulfill(json=[
            {'id': 125, 'title': 'Another song', 'lang': 'english'},
            {'id': 124, 'title': 'Another', 'lang': 'english'},
        ]))
        context.route('**/api/songs/124', lambda r: r.fulfill(json={
            'title': 'Another', 'language': 'english', 'lyrics': 'Another lyric'
        }))
        context.route('**/api/songs/123', lambda r: r.fulfill(json={
            'title': 'Shortcut fixture', 'language': 'english', 'lyrics': '[C]Amazing grace'
        }))
        context.add_init_script("localStorage.setItem('atlcs:guest:keyboard-shortcuts', 'true'); localStorage.setItem('atlcs:browser-setup-opt-out', '1')")
        page = context.new_page()
        page.goto(base + '/#songs/123')
        favorite = page.locator('[data-favorite]')
        chords = page.locator('[data-song-chords]')
        shift = page.locator('[data-transpose-reset]')
        favorite.wait_for()
        page.keyboard.press('f')
        assert favorite.get_attribute('aria-pressed') == 'true'
        page.keyboard.press('f')
        assert favorite.get_attribute('aria-pressed') == 'false'
        for mode in ('written', 'all', 'off'):
            page.keyboard.press('c')
            assert chords.get_attribute('data-chord-mode') == mode
        instrument = page.locator('[data-song-instrument]')
        charts = page.locator('.song-chord-charts')
        for current, next_name in (('ukulele', 'Guitalele'), ('guitalele', 'Piano'), ('piano', 'Guitar'), ('guitar', 'Ukulele')):
            page.keyboard.press('i')
            assert charts.get_attribute('data-chart-instrument') == current
            assert instrument.get_attribute('aria-label') == f'{current.title()} — switch to {next_name}'
        assert instrument.get_attribute('aria-keyshortcuts') == 'i'
        page.keyboard.down('i')
        page.keyboard.down('i')
        page.keyboard.up('i')
        assert charts.get_attribute('data-chart-instrument') == 'ukulele'
        for key, expected in [('=', '+1'), ('+', '+2'), ('-', '+1')]:
            page.keyboard.press(key)
            assert shift.inner_text() == expected
        for _ in range(10):
            page.keyboard.press('=')
        assert shift.inner_text() == '+6'
        page.keyboard.press('s')
        assert page.get_by_role('dialog', name='Share link').is_visible()
        page.keyboard.press('Escape')
        page.keyboard.press('?')
        assert page.get_by_role('dialog', name='Keyboard shortcuts').is_visible()
        page.keyboard.press('-')
        assert shift.inner_text() == '+6'
        page.keyboard.press('Escape')
        page.get_by_role('navigation', name='Main navigation').get_by_role('link', name='Home').click()
        page.keyboard.press('-')
        page.get_by_role('navigation', name='Main navigation').get_by_role('link', name='Sing').click()
        assert shift.inner_text() == '+6'
        page.get_by_role('link', name='Songbase', exact=True).click()
        field = page.locator('#song-search')
        field.fill('')
        field.press_sequentially('fcsi=+-')
        assert field.input_value() == 'fcsi=+-'
        page.goto(base + '/#songs/123')
        sidebar = page.get_by_role('complementary', name='Browse songs')
        side_field = sidebar.get_by_role('searchbox', name='Find a song')
        side_field.press('i')
        assert side_field.input_value() == 'i'
        assert charts.get_attribute('data-chart-instrument') == 'ukulele'
        side_field.fill('Another')
        first = sidebar.locator('.song-row').first
        first.wait_for()
        assert first.get_attribute('href') == '#songs/124'
        side_field.press('Enter')
        assert first.evaluate('(e) => document.activeElement === e')
        page.keyboard.press('Enter')
        page.wait_for_url('**/#songs/124')
        page.get_by_role('heading', name='Another', exact=True).wait_for()
        side_field.fill('no such song xyz')
        side_field.press('Enter')
        assert side_field.evaluate('(e) => document.activeElement === e')
        assert page.url.endswith('#songs/124')
        browser.close()
        print(engine + ': Sing shortcuts passed')
