"""Verify instrument chord charts with an isolated mobile song fixture."""
import os
import uuid
from playwright.sync_api import sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4189')
with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        browser = getattr(p, engine).launch()
        # Songs need a signed-in account; register a throwaway one and reuse its cookie.
        api = p.request.new_context(base_url=base)
        assert api.post('/api/auth/register', data={'name': 'Chord fixture', 'email': uuid.uuid4().hex + '@example.test', 'password': 'SomePassword123!'}).ok
        context = browser.new_context(storage_state=api.storage_state(), viewport={'width': 390, 'height': 844}, has_touch=True, service_workers='block')
        api.dispose()
        context.route('**/api/songbase-library**', lambda r: r.fulfill(status=503))
        context.route('**/api/songs/123', lambda r: r.fulfill(json={
            'title': 'Chord fixture', 'language': 'english', 'lyrics': '### Original\n1\n[C]Amazing [G/B]grace\n[C]Again [A#]and [G7]again\n\n2\nAmazing grace\n### Alternate\n[F]Another [Am]version [D]with [G]six [Em]distinct [C]chords'
        }))
        context.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out', '1'); localStorage.setItem('atlcs:welcome-guide-seen', '1')")
        page = context.new_page()
        page.goto(base + '/#songs/123')
        row = page.locator('.song-chord-charts')
        assert not row.is_visible()
        key_status = page.locator('[data-song-key]')
        assert 'C major' in key_status.inner_text()
        assert key_status.evaluate("(el) => getComputedStyle(el).fontFamily.includes('DM Sans') && parseFloat(getComputedStyle(el.querySelector('strong')).fontSize) > parseFloat(getComputedStyle(el).fontSize) && !el.textContent.includes('≈')")
        page.locator('[data-song-chords]').click()
        assert row.is_visible()
        assert row.locator('[data-chord-chart]').evaluate_all('(cards) => cards.map(card => card.dataset.chordChart)') == ['C', 'G/B', 'A#', 'G7']
        assert 'E: open' in row.locator('[data-chord-chart="C"] svg').get_attribute('aria-label')
        # The shared icon stylesheet must not force diagrams into a 21px height.
        diagram = row.locator('[data-chord-chart="C"] svg').bounding_box()
        card = row.locator('[data-chord-chart="C"]').bounding_box()
        assert diagram['height'] > 55 and diagram['width'] > 60, diagram
        assert card['width'] <= 76, card
        assert row.locator('.song-chart-card').evaluate_all('(cards) => new Set(cards.map(card => card.offsetTop)).size') == 1
        assert card['height'] < 120, card
        barre = page.locator('[data-song-barre]')
        barre.tap()
        assert barre.get_attribute('aria-pressed') == 'true'
        assert row.locator('[data-chord-chart="C"] [data-barre-mark]').count() == 0
        assert row.locator('[data-chord-chart="A#"] [data-barre-mark]').is_visible()
        assert 'barre at fret 1' in row.locator('[data-chord-chart="A#"] svg').get_attribute('aria-label')
        assert 'mute' not in row.locator('[data-chord-chart="G7"] svg').get_attribute('aria-label')
        assert row.locator('[data-chord-chart="G7"] [data-barre-mark]').count() == 0
        page.locator('[data-song-instrument]').tap()
        assert row.locator('[data-chord-chart="C"] [data-barre-mark]').count() == 0
        assert row.locator('[data-chord-chart="G/B"] [data-barre-mark]').count() == 0
        barre.tap()
        assert barre.get_attribute('aria-pressed') == 'false'
        assert row.locator('[data-barre-mark]').count() == 0
        assert 'A: fret 3' in row.locator('[data-chord-chart="C"] svg').get_attribute('aria-label')
        uke = row.locator('[data-chord-chart="C"] svg').bounding_box()
        assert uke['width'] < diagram['width'] * .75 and abs(uke['height'] - diagram['height']) < 5, uke
        page.locator('[data-song-instrument]').tap()
        assert row.get_attribute('data-chart-instrument') == 'guitalele'
        page.locator('[data-song-instrument]').tap()
        assert row.get_attribute('data-chart-instrument') == 'piano'
        page.locator('[data-song-instrument]').tap()
        page.get_by_role('button', name='Show chord chart for C', exact=True).first.tap()
        chart = page.get_by_role('dialog', name='C chord chart')
        assert chart.is_visible()
        assert chart.get_by_role('group', name='Instrument').get_by_role('button').all_text_contents() == ['Guitar', 'Ukulele', 'Guitalele', 'Piano']
        assert chart.get_by_role('img').bounding_box()['height'] > 150
        assert 'E: open' in chart.get_by_role('img').get_attribute('aria-label')
        chart.get_by_role('button', name='Ukulele').tap()
        assert chart.get_by_role('button', name='Ukulele').get_attribute('aria-pressed') == 'true'
        assert 'A: fret 3' in chart.get_by_role('img').get_attribute('aria-label')
        chart.get_by_role('button', name='Close chord chart').tap()
        assert not chart.is_visible()
        assert 'A: fret 3' in row.locator('[data-chord-chart="C"] svg').get_attribute('aria-label')
        page.locator('[data-transpose-up]').tap()
        assert 'D♭ major' in page.locator('[data-song-key]').inner_text()
        assert row.locator('[data-chord-chart]').evaluate_all('(cards) => cards.map(card => card.dataset.chordChart)') == ['Db', 'Ab/C', 'B', 'Ab7']
        row.get_by_role('button', name='View Db ukulele diagram', exact=True).tap()
        chart = page.get_by_role('dialog', name='Db chord chart')
        assert chart.get_by_role('button', name='Ukulele').get_attribute('aria-pressed') == 'true'
        assert chart.get_by_role('img').is_visible()
        chart.get_by_role('button', name='Guitar').tap()
        chart = page.get_by_role('dialog', name='C chord chart')
        assert chart.get_by_role('img').is_visible()
        chart.get_by_role('button', name='Piano').tap()
        chart = page.get_by_role('dialog', name='Db chord chart')
        assert chart.is_visible()
        assert chart.get_by_role('img').is_visible()
        assert chart.locator('svg[data-chart-instrument="piano"]').is_visible()
        assert chart.locator('[data-piano-note]').count() == 3
        assert 'Left-hand piano keys:' in chart.get_by_role('img').get_attribute('aria-label')
        assert not chart.get_by_role('button', name='Prefer barre chords').is_visible()
        chart.get_by_role('button', name='Guitar').tap()
        chart = page.get_by_role('dialog', name='C chord chart')
        chart.get_by_role('button', name='Close chord chart').tap()
        assert 'D♭ major' in page.locator('[data-song-key]').inner_text()
        page.wait_for_function("() => document.querySelector('[data-song-key]').textContent.includes('Capo 1')")
        assert row.get_by_role('button', name='View C guitar diagram', exact=True).is_visible()
        page.locator('[data-song-version]').select_option('1')
        assert row.locator('[data-chord-chart]').evaluate_all('(cards) => cards.map(card => card.dataset.chordChart)') == ['F', 'Am', 'D', 'G', 'Em', 'C']
        def check_rows(first_row_count):
            cards = row.locator('.song-chart-card').evaluate_all('(cards) => cards.map(card => ({top: card.offsetTop, right: card.getBoundingClientRect().right}))')
            assert sum(card['top'] == cards[0]['top'] for card in cards) == first_row_count, cards
            assert all(card['right'] <= row.bounding_box()['x'] + row.bounding_box()['width'] + 1 for card in cards), cards
        for width in (320, 390):
            page.set_viewport_size({'width': width, 'height': 844})
            check_rows(4)
            assert key_status.evaluate('''el => {
              const label=el.getBoundingClientRect();
              const buttons=el.nextElementSibling.getBoundingClientRect();
              const row=el.closest('.song-options').getBoundingClientRect();
              return label.right<=buttons.left && Math.abs(buttons.right-row.right)<1;
            }''')
            def fixed_positions():
                return page.locator('[data-song-chords], [data-song-instrument]').evaluate_all(
                    '(buttons) => buttons.map(button => {const r=button.getBoundingClientRect();return [r.left,r.top,r.width,r.height]})')
            positions = fixed_positions()
            assert barre.bounding_box()['x'] + barre.bounding_box()['width'] <= positions[0][0] + 1
            page.locator('[data-song-instrument]').tap()
            assert fixed_positions() == positions
            check_rows(6)
            page.locator('[data-song-instrument]').tap()
            assert row.get_attribute('data-chart-instrument') == 'guitalele'
            assert barre.is_visible()
            assert fixed_positions() == positions
            page.locator('[data-song-instrument]').tap()
            assert row.get_attribute('data-chart-instrument') == 'piano'
            assert row.locator('svg').count() == 0
            assert not barre.is_visible()
            assert fixed_positions() == positions
            page.locator('[data-song-instrument]').tap()
            assert fixed_positions() == positions
            assert page.locator('.song-tools').evaluate('''tools => {
              const rows=[...tools.children].filter(el=>el.getBoundingClientRect().height);
              if(rows.length!==2)return false;
              const bounds=tools.getBoundingClientRect();
              return rows[0].getBoundingClientRect().height<=44 && rows[1].getBoundingClientRect().height<=48 && rows.every(row => [...row.querySelectorAll('button,select,[data-song-key]')].filter(el=>el.getClientRects().length).every(el=>{
                const r=el.getBoundingClientRect(), rr=row.getBoundingClientRect();
                return r.left>=bounds.left-1 && r.right<=bounds.right+1 && r.top>=rr.top-1 && r.bottom<=rr.bottom+1;
              })) && rows[1].querySelector('select').getBoundingClientRect().width>40;
            }''')
        page.locator('[data-song-chords]').tap()
        assert row.is_visible()
        page.locator('[data-song-chords]').tap()
        assert not row.is_visible()
        context.route('**/api/songs/124', lambda r: r.fulfill(json={
            'title': 'D shape preference', 'language': 'english',
            'lyrics': '1\n[D]One [G]two [A]three [D]four [Bm]five [Em]six [A7]seven [D]eight'
        }))
        page.goto(base + '/#songs/124')
        page.locator('[data-song-key]').wait_for()
        if 'D major' not in page.locator('[data-song-key]').inner_text():
            raise AssertionError(page.locator('[data-song-key]').inner_text())
        for i in range(1, 5):
            page.locator('[data-transpose-up]').tap()
            if i >= 2:
                assert ['E major', 'F major', 'F♯ major'][i-2] in page.locator('[data-song-key]').inner_text()
                assert 'Capo ' + str(i) in page.locator('[data-song-key]').inner_text()
        page.locator('[data-transpose-down]').tap()
        page.locator('[data-song-instrument]').tap()
        page.locator('[data-song-instrument]').tap()
        if not row.is_visible():
            page.locator('[data-song-chords]').tap()
        assert row.locator('[data-chord-chart="Bb"]').is_visible()
        assert not row.locator('[data-chord-chart="A#"]').count()
        assert key_status.locator('strong').inner_text() == 'F major'
        page.locator('[data-song-instrument]').tap()
        page.locator('[data-song-instrument]').tap()
        page.locator('[data-transpose-reset]').tap()
        assert 'No capo' in page.locator('[data-song-key]').inner_text()
        context.route('**/api/songs/125', lambda r: r.fulfill(json={
            'title': 'E minor shape preference', 'language': 'english',
            'lyrics': '1\n[Em]One [Am]two [B7]three [Em]four'
        }))
        page.goto(base + '/#songs/125')
        page.locator('[data-song-key]').wait_for()
        assert 'E minor' in page.locator('[data-song-key]').inner_text()
        for i in range(1, 5):
            page.locator('[data-transpose-up]').tap()
            if i >= 2:
                assert ['F♯ minor', 'G minor', 'G♯ minor'][i-2] in page.locator('[data-song-key]').inner_text()
                assert 'Capo ' + str(i) in page.locator('[data-song-key]').inner_text()
        page.locator('[data-transpose-reset]').tap()
        assert 'E minor' in page.locator('[data-song-key]').inner_text()
        assert 'No capo' in page.locator('[data-song-key]').inner_text()
        context.route('**/api/songs/126', lambda r: r.fulfill(json={
            'title': 'Piano sounding chords', 'language': 'english',
            'lyrics': '# Capo 3\n\n1\n[G]One [C]two [D/F#]three [G]four'
        }))
        page.goto(base + '/#songs/126')
        page.locator('[data-song-key]').wait_for()
        assert 'Capo 3' in page.locator('[data-song-key]').inner_text()
        for _ in range(3):
            page.locator('[data-song-instrument]').tap()
        assert 'No capo' in page.locator('[data-song-key]').inner_text()
        if not row.is_visible():
            page.locator('[data-song-chords]').tap()
        assert row.locator('[data-chord-chart]').evaluate_all('(cards) => cards.map(card => card.dataset.chordChart)') == ['Bb', 'Eb', 'F/A']
        assert row.locator('svg').count() == 0
        row.get_by_role('button', name='View F/A left-hand piano chart').tap()
        chart = page.get_by_role('dialog', name='F/A chord chart')
        assert chart.is_visible()
        assert chart.get_by_role('img').bounding_box()['width'] > 220
        assert chart.locator('[data-piano-bass]').get_attribute('data-piano-note') == 'A2'
        assert chart.locator('[data-piano-note]').count() == 3
        assert chart.locator('[data-piano-note]').evaluate_all("(keys) => keys.map(key=>key.getAttribute('data-piano-note')).sort()") == ['A2','C3','F3']
        chart.get_by_role('button',name='Close chord chart').tap()
        page.locator('[data-transpose-up]').tap()
        assert row.locator('[data-chord-chart]').evaluate_all('(cards) => cards.map(card => card.dataset.chordChart)') == ['B', 'E', 'F#/A#']
        assert 'No capo' in page.locator('[data-song-key]').inner_text()
        page.locator('[data-transpose-reset]').tap()
        assert row.locator('[data-chord-chart]').first.get_attribute('data-chord-chart') == 'Bb'
        page.reload()
        row.wait_for()
        assert row.get_attribute('data-chart-instrument') == 'piano'
        assert page.locator('[data-song-key]').inner_text().endswith('No capo')
        row.get_by_role('button', name='View F/A left-hand piano chart').tap()
        chart = page.get_by_role('dialog', name='F/A chord chart')
        chart.get_by_role('button', name='Guitalele').tap()
        chart.get_by_role('button', name='Close chord chart').tap()
        page.locator('.song-chord-charts[data-chart-instrument="guitalele"]').wait_for()
        assert key_status.inner_text().endswith('No capo')
        slash_card = row.locator('[data-chord-chart="F/A"]')
        assert slash_card.locator('.song-chart-shape').inner_text() == 'C/E guitar shape'
        slash_lyric = page.locator('.song-lyrics [data-chord-chart="F/A"]')
        assert slash_lyric.locator('.lyric-guitar-shape').inner_text() == '(C/E)'
        slash_lyric.tap()
        chart = page.get_by_role('dialog', name='F/A chord chart')
        assert chart.get_by_role('button', name='Guitalele').get_attribute('aria-pressed') == 'true'
        assert chart.locator('.guitalele-shape-label').inner_text() == 'C/E guitar shape'
        assert chart.locator('svg[data-chart-instrument="guitalele"]').is_visible()
        chart.get_by_role('button', name='Guitar').tap()
        chart = page.get_by_role('dialog', name='D/F# chord chart')
        chart.get_by_role('button', name='Guitalele').tap()
        chart = page.get_by_role('dialog', name='F/A chord chart')
        chart.get_by_role('button', name='Close chord chart').tap()
        page.locator('[data-transpose-up]').tap()
        assert row.locator('[data-chord-chart="F#/A#"] .song-chart-shape').inner_text() == 'C#/F guitar shape'
        page.reload()
        row.wait_for()
        assert row.get_attribute('data-chart-instrument') == 'guitalele'
        page.locator('[data-song-instrument]').tap()
        page.locator('[data-song-instrument]').tap()
        assert 'Capo 3' in page.locator('[data-song-key]').inner_text()
        browser.close()
        print(engine + ': chord charts passed')
