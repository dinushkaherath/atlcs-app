"""Exercise full-screen song fitting and state restoration on both browser engines."""
import os
import uuid
from playwright.sync_api import sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:49275')


def signed_in(p, browser, **options):
    """Songs need a signed-in account: register a throwaway one, enable its keyboard shortcuts."""
    api = p.request.new_context(base_url=base)
    assert api.post('/api/auth/register', data={'name': 'Song fixture', 'email': uuid.uuid4().hex + '@example.test', 'password': 'SomePassword123!'}).ok
    storage = api.get('/api/profile').json()['storageId']
    context = browser.new_context(storage_state=api.storage_state(), **options)
    api.dispose()
    context.add_init_script(f"localStorage.setItem('atlcs:account:{storage}:keyboard-shortcuts', 'true'); localStorage.setItem('atlcs:welcome-guide-seen', '1')")
    return context

lyrics = '\n\n'.join(f'{i}\n[C]Amazing grace, how [G]sweet the sound,\nThat saved a soul like [C]me.\nI once was lost, but now am found,\nWas blind, but now I see.' for i in range(1, 7))
with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        browser = getattr(p, engine).launch()
        context = signed_in(p, browser, service_workers='block', viewport={'width': 390, 'height': 844}, is_mobile=True)
        context.route('**/api/songbase-library**', lambda r: r.fulfill(status=503))
        context.route('**/api/songs/123', lambda r: r.fulfill(json={'title': 'Full screen fixture', 'language': 'english', 'lyrics': '### Original\n'+lyrics+'\n\n### Alternate tune\n'+lyrics}))
        context.add_init_script("localStorage.setItem('atlcs:guest:keyboard-shortcuts', 'true'); localStorage.setItem('atlcs:browser-setup-opt-out', '1'); Element.prototype.requestFullscreen = () => Promise.reject(new Error('Mobile fallback'))")
        page = context.new_page()
        page.goto(base + '/#songs/123')
        opener = page.get_by_role('button', name='Full screen song')
        opener.click()
        dialog = page.locator('.song-fullscreen')
        stage = dialog.locator('.song-fullscreen-stage')
        dialog.locator('[data-presentation-search]').click()
        fallback_search = page.get_by_role('dialog', name='Search songs')
        fallback_field = fallback_search.get_by_role('searchbox')
        fallback_field.fill('')
        fallback_field.press('Enter')
        fallback_search.wait_for(state='detached')
        assert dialog.is_visible() and stage.evaluate('(e) => document.activeElement === e')
        assert dialog.locator('.song-stanza:visible').count() == 6
        assert dialog.locator('[data-song-key]').evaluate("(el) => getComputedStyle(el).fontFamily.includes('DM Sans') && parseFloat(getComputedStyle(el.querySelector('strong')).fontSize) > parseFloat(getComputedStyle(el).fontSize) && !el.textContent.includes('≈')")
        for width, height in [(390, 844), (844, 390), (1200, 800), (320, 568)]:
            page.set_viewport_size({'width': width, 'height': height})
            page.wait_for_timeout(350)
            assert dialog.locator('.song-stanza').count() == 6
            assert dialog.locator('.song-fullscreen-header').evaluate('''header => {
                const title = header.querySelector('h2').getBoundingClientRect();
                const controls = [...header.querySelectorAll('button,select')].filter(e=>e.getClientRects().length).map(e => e.getBoundingClientRect());
                const bounds = header.getBoundingClientRect(), stage=header.nextElementSibling.getBoundingClientRect();
                const rows=[...header.children].map(e=>e.getBoundingClientRect());
                return title.width > 0 && controls.every(r=>r.left>=bounds.left-1&&r.right<=bounds.right+1&&r.top>=bounds.top-1&&r.bottom<=bounds.bottom+1)
                    && bounds.bottom<=stage.top+1 && !header.parentElement.querySelector('footer')
                    && (innerWidth>=740?Math.abs(rows[0].top-rows[1].top)<5:rows[1].top>=rows[0].bottom-1)
                    && bounds.height <= (innerWidth>=740?43:82)
                    && (() => {
                        const key = header.querySelector('[data-song-key]');
                        const label = key.getBoundingClientRect();
                        const buttons = key.nextElementSibling.getBoundingClientRect();
                        return label.right <= buttons.left && Math.abs(buttons.right - bounds.right) < 1;
                    })();
            }'''), (engine, width, height)
            assert stage.evaluate('(e) => e.scrollHeight <= e.clientHeight + 1'), (engine, width, height, stage.evaluate('(e) => [e.scrollHeight,e.clientHeight,e.firstElementChild.style.cssText,e.clientWidth]'))
            assert stage.evaluate('(e) => e.scrollWidth <= e.clientWidth + 1')
            assert dialog.locator('.song-fullscreen-header').evaluate('''header => [...header.querySelectorAll('.icon-button')].every(e => {
                const r = e.getBoundingClientRect();
                return Math.abs(r.width-r.height) < 1;
            })'''), (engine,width,height)
            assert stage.evaluate('''e => {
                const lyrics = e.firstElementChild;
                const font = parseFloat(getComputedStyle(lyrics).fontSize);
                return [...lyrics.querySelectorAll('.song-line')].every(line =>
                    Math.abs(parseFloat(getComputedStyle(line).fontSize)-font) < .5);
            }'''), (engine,width,height)
        page.keyboard.press('Enter')
        page.wait_for_function("() => document.querySelectorAll('.song-fullscreen .song-stanza:not([hidden])').length === 1")
        assert dialog.locator('.song-fullscreen-header [data-song-mode]').get_attribute('aria-pressed') == 'true'
        assert dialog.locator('.song-fullscreen-header [data-song-prev]').is_visible()
        assert dialog.locator('.song-fullscreen-header [data-song-next]').is_visible()
        assert dialog.locator('.song-fullscreen-header [data-presentation-search]').is_visible()
        for scale in (1.3, 1):
            page.evaluate("(scale) => document.documentElement.style.setProperty('--app-text-scale',scale)", scale)
            assert dialog.locator('.song-presentation-nav').evaluate('''nav => {
                const bounds=nav.getBoundingClientRect();
                const key=nav.querySelector('[data-song-key]').getBoundingClientRect();
                const buttons=nav.querySelector('.song-transpose').getBoundingClientRect();
                const next=nav.querySelector('[data-song-next]').getBoundingClientRect();
                return next.right<=key.left && key.width>0 && key.right<=buttons.left && Math.abs(buttons.right-bounds.right)<1;
            }''')
        dialog.get_by_role('button', name='Next section').click()
        page.wait_for_function("() => document.querySelector('[data-song-position]').textContent === '2 / 6'")
        assert dialog.locator('.song-stanza:visible .song-stanza-label').inner_text() == '2'
        assert stage.evaluate('(e) => e.scrollWidth <= e.clientWidth + 1 && e.scrollHeight <= e.clientHeight + 1')
        page.keyboard.press('Enter')
        page.wait_for_function("() => document.querySelectorAll('.song-fullscreen .song-stanza:not([hidden])').length === 6")
        dialog.locator('[data-song-version]').select_option('1')
        assert dialog.locator('.song-stanza').count() == 6
        dialog.locator('[data-song-chords]').click()
        page.set_viewport_size({'width': 844, 'height': 390})
        page.wait_for_timeout(350)
        assert stage.evaluate('(e) => e.scrollHeight <= e.clientHeight + 1')
        instrument = dialog.locator('[data-song-instrument]')
        for current, next_name in (('ukulele', 'Guitalele'), ('guitalele', 'Piano'), ('piano', 'Guitar'), ('guitar', 'Ukulele')):
            page.keyboard.press('i')
            assert instrument.get_attribute('aria-label') == f'{current.title()} — switch to {next_name}'
            if current == 'guitalele':
                assert dialog.locator('.lyric-guitar-shape').first.is_visible()
        page.keyboard.press('i')
        assert instrument.get_attribute('aria-label') == 'Ukulele — switch to Guitalele'
        dialog.locator('[data-transpose-up]').click()
        assert dialog.locator('[data-transpose-reset]').inner_text() == '+1'
        assert 'D♭ major' in dialog.locator('[data-song-key]').inner_text()
        dialog.locator('[data-chord-chart]').first.click()
        page.get_by_role('button', name='Close chord chart').click()
        dialog.get_by_role('button', name='Exit full screen').click()
        assert not dialog.count()
        assert page.locator('[data-song-instrument]').get_attribute('aria-label') == 'Ukulele — switch to Guitalele'
        assert page.locator('[data-transpose-reset]').inner_text() == '+1'
        assert page.locator('[data-song-version]').input_value() == '1'
        assert page.locator('.song-stanza-numbered').count() == 6
        opener.click()
        page.keyboard.press('Escape')
        dialog.wait_for(state='detached')
        assert opener.is_visible()
        # Regression: varying section heights, indented and labeled choruses,
        # end-of-line chord labels, resize, and returning to a fitted slide.
        varied = '\n\n'.join([
            '#Capo 2',
            '1\n[C]Lord, I love You.\n[G]Lord, I need You.',
            'Chorus\n  [C]Hallelujah!\n  [G]Amen!',
            '2\nAmazing grace, how sweet the sound, that saved a wretch like me.\nA longer line with many more words and a chord [Cmaj7/G]\nI was blind but now I see.',
            '  [C]My [G]Lord, [Am7]You [D/F#]are [G]all [Cmaj7/G]I [G]need[Cmaj7/G]\n  [C]Hallelujah',
            '3\n'+'\n'.join(['[C]A longer line with words and many syllables at the end [Cmaj7/G]']*8),
            '4\nO',
            '  [C]O',
            '5\n[C]All [G]the [Am]way [F]my [C]Savior [G]leads [C]me\nWhat have I to ask beside?'
        ])
        context.route('**/api/songs/126', lambda r: r.fulfill(json={'title': 'Varied slides', 'language': 'english', 'lyrics': varied}))
        page.goto(base + '/#songs/126')
        page.set_viewport_size({'width': 320, 'height': 568})
        page.get_by_role('button', name='Full screen song').click()
        dialog.wait_for()
        while dialog.locator('[data-song-chords]').get_attribute('data-chord-mode') != 'off':
            page.keyboard.press('g')
        page.wait_for_function("""() => {
          const lyrics = document.querySelector('.song-fullscreen .song-lyrics');
          const verse = lyrics.querySelector('.song-stanza-numbered p');
          const chorus = lyrics.querySelector('.song-stanza-chorus p');
          return chorus.getBoundingClientRect().left > verse.getBoundingClientRect().left + 1;
        }""")
        page.keyboard.press('Enter')
        for width, height in [(320, 568), (844, 390), (1200, 800), (390, 844)]:
            page.set_viewport_size({'width': width, 'height': height})
            for chord_mode in ('off', 'written', 'all'):
                while dialog.locator('[data-song-chords]').get_attribute('data-chord-mode') != chord_mode:
                    page.keyboard.press('g')
                for _ in range(10):
                    page.keyboard.press('ArrowLeft')
                for index in range(10):
                    if index:
                        page.keyboard.press('ArrowRight')
                    page.wait_for_function("(index) => document.querySelector('[data-song-position]').textContent === (index+1)+' / 10'", arg=index)
                    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
                    geometry = stage.evaluate("""e => {
                        const lyrics = e.firstElementChild;
                        const section = lyrics.querySelector('.song-stanza:not([hidden])');
                        const r = section.getBoundingClientRect();
                        const bounds = e.getBoundingClientRect();
                        return {
                            count: lyrics.querySelectorAll('.song-stanza:not([hidden])').length,
                            size: parseFloat(getComputedStyle(lyrics).fontSize),
                            columns: getComputedStyle(lyrics).columnCount,
                            lineSize: parseFloat(getComputedStyle(section.querySelector('.song-line')).fontSize),
                            labelSize: parseFloat(getComputedStyle(section.querySelector('.song-stanza-label,.song-presentation-chorus-label') || section).fontSize),
                            width: e.clientWidth, scrollWidth: e.scrollWidth,
                            height: e.clientHeight, scrollHeight: e.scrollHeight,
                            sectionHeight: r.height,
                            inBounds: [...section.querySelectorAll('.chord')].every(chord => {
                                const c = chord.getBoundingClientRect();
                                return c.left >= bounds.left - 1 && c.right <= bounds.right + 1 &&
                                    c.top >= bounds.top - 1 && c.bottom <= bounds.bottom + 1;
                            })
                        };
                    }""")
                    assert geometry['count'] == 1 and geometry['columns'] == 'auto', (engine, width, height, chord_mode, index, geometry)
                    assert geometry['scrollWidth'] <= geometry['width'] + 1 and geometry['scrollHeight'] <= geometry['height'] + 1, (engine, width, height, chord_mode, index, geometry)
                    assert abs(geometry['lineSize'] - geometry['size']) < .5, (engine,width,height,chord_mode,index,geometry)
                    assert geometry['labelSize'] <= geometry['lineSize'] + .5, (engine,width,height,chord_mode,index,geometry)
                    assert geometry['inBounds'], (engine, width, height, chord_mode, index, geometry)
                    if index != 4:
                        assert geometry['size'] > 24, (engine, width, height, chord_mode, index, geometry)
                    if index in (6, 7):
                        assert geometry['size'] > min(100,geometry['height']/4), (engine, width, height, chord_mode, index, geometry)
                    if index in (1, 3, 5, 7, 9):
                        chorus = dialog.locator('.song-stanza-chorus:visible')
                        assert chorus.locator('.song-presentation-chorus-label').inner_text() == {1: 'C1', 3: 'C2', 5: 'C2', 7: 'C3', 9: 'C3'}[index]
                        expected = {1: 'Hallelujah!', 3: 'Hallelujah', 5: 'Hallelujah', 7: 'O', 9: 'O'}
                        assert expected[index] in chorus.inner_text()
                        assert chorus.evaluate("""e => {
                            const label = e.querySelector('.song-presentation-chorus-label').getBoundingClientRect();
                            const line = e.querySelector('p').getBoundingClientRect();
                            const stage = e.closest('.song-fullscreen-stage').getBoundingClientRect();
                            return label.left > stage.left + 1 && line.left > label.right;
                        }""")
        for expected in ('C1', 'C2', 'C3', 'C1'):
            page.keyboard.press('c')
            page.wait_for_function("expected => document.querySelector('.song-fullscreen .song-stanza-chorus:not([hidden]) .song-presentation-chorus-label')?.textContent === expected", arg=expected)
        dialog.get_by_role('button', name='Exit full screen').click()
        assert not dialog.count()
        assert not page.locator('.song-presentation-chorus-label').count()
        # Consecutive refrains repeat as a sequence, and an authored repeat
        # of the same lyric with different chords keeps its original number.
        context.route('**/api/songs/127', lambda r: r.fulfill(json={'title': 'Multiple refrains', 'language': 'english', 'lyrics': '1\nFirst verse\n\nChorus 1\n[C]Sing together\n\nChorus 2\n[G]Praise the Lord\n\n2\nSecond verse\n\n3\nThird verse\n\nChorus 1\n[D]Sing together'}))
        page.goto(base + '/#songs/127')
        page.get_by_role('button', name='Full screen song').click()
        page.keyboard.press('Enter')
        for index, expected in enumerate(('First verse', 'C1', 'C2', 'Second verse', 'C1', 'C2', 'Third verse', 'C1')):
            if index:
                page.keyboard.press('ArrowRight')
            page.wait_for_function("""index =>
                document.querySelector('[data-song-position]').textContent === (index+1)+' / 8' &&
                document.querySelectorAll('.song-fullscreen .song-stanza:not([hidden])').length === 1
            """, arg=index)
            assert expected in dialog.locator('.song-stanza:visible').inner_text()
        page.keyboard.press('c')
        page.wait_for_function("() => document.querySelector('.song-fullscreen .song-stanza-chorus:not([hidden]) .song-presentation-chorus-label')?.textContent === 'C2'")
        dialog.get_by_role('button', name='Exit full screen').click()
        # Desktop presentation uses the actual browser Fullscreen API.
        desktop = signed_in(p, browser, service_workers='block', viewport={'width': 1200, 'height': 800})
        desktop.add_init_script("localStorage.setItem('atlcs:guest:keyboard-shortcuts', 'true'); localStorage.setItem('atlcs:browser-setup-opt-out', '1')")
        desktop.route('**/api/songbase-library**', lambda r: r.fulfill(status=503))
        desktop.route('**/api/songs/124', lambda r: r.fulfill(json={'title': 'Presentation fixture', 'language': 'english', 'lyrics': '#Capo 2\n\n1\n[C]First stanza\n\n  [G]Sing together\n\n2\nSecond stanza'}))
        desktop.route('**/assets/song-index.json', lambda r: r.fulfill(json=[{'id': 125, 'title': 'Another presentation song', 'lang': 'english'}]))
        desktop.route('**/api/songs/125', lambda r: r.fulfill(json={'title': 'Another presentation song', 'language': 'english', 'lyrics': '1\n[C]Another lyric\n\n10.\nTenth stanza'}))
        presentation = desktop.new_page()
        presentation.goto(base + '/#songs/124')
        presentation.get_by_role('button', name='Full screen song').wait_for()
        presentation.keyboard.press('Space')
        overlay = presentation.locator('.song-fullscreen[open]')
        overlay.wait_for()
        if presentation.evaluate('document.fullscreenEnabled'):
            assert presentation.evaluate('document.fullscreenElement === document.documentElement'), engine
        favorite = presentation.locator('[data-favorite]')
        original_favorite = favorite.get_attribute('aria-pressed')
        presentation.keyboard.press('f')
        assert favorite.get_attribute('aria-pressed') == original_favorite
        presentation.keyboard.press('s')
        presentation.wait_for_function("() => document.querySelector('[data-song-position]').textContent === '1 / 4'")
        assert not presentation.get_by_role('dialog', name='Share link').count()
        assert overlay.locator('.song-fullscreen-stage').evaluate('(e) => document.activeElement === e')
        presentation.keyboard.press('?')
        help_dialog = presentation.get_by_role('dialog', name='Keyboard shortcuts')
        help_dialog.wait_for()
        help_dialog.get_by_role('button', name='Close shortcuts').click()
        presentation.keyboard.press('g')
        assert overlay.locator('[data-song-chords]').get_attribute('data-chord-mode') == 'written'
        presentation.keyboard.press('i')
        assert overlay.locator('[data-song-instrument]').get_attribute('aria-label') == 'Ukulele — switch to Guitalele'
        presentation.keyboard.down('i')
        presentation.keyboard.down('i')
        presentation.keyboard.up('i')
        assert overlay.locator('[data-song-instrument]').get_attribute('aria-label') == 'Guitalele — switch to Piano'
        presentation.keyboard.press('i')
        assert overlay.locator('[data-song-instrument]').get_attribute('aria-label') == 'Piano — switch to Guitar'
        presentation.keyboard.press('i')
        assert overlay.locator('[data-song-instrument]').get_attribute('aria-label') == 'Guitar — switch to Ukulele'
        presentation.keyboard.press('=')
        assert overlay.locator('[data-transpose-reset]').inner_text() == '+1'
        presentation.keyboard.press('g')
        assert overlay.locator('[data-song-chords]').get_attribute('data-chord-mode') == 'all'
        presentation.keyboard.press('2')
        presentation.wait_for_function("() => document.querySelector('[data-song-position]').textContent === '3 / 4'")
        presentation.keyboard.press('s')
        presentation.wait_for_function("() => document.querySelector('[data-song-position]').textContent === '1 / 4'")
        visible = overlay.locator('.song-stanza:visible')
        presentation.wait_for_function("() => document.querySelectorAll('.song-fullscreen .song-stanza:not([hidden])').length === 1")
        assert 'First stanza' in visible.inner_text()
        assert overlay.locator('[data-song-position]').inner_text() == '1 / 4'
        assert overlay.locator('.song-stanza:has-text("Capo"):visible').count() == 0
        presentation.wait_for_function("""() => {
            const stage = document.querySelector('.song-fullscreen-stage');
            return stage.scrollHeight <= stage.clientHeight + 1;
        }""")
        presentation.keyboard.press('/')
        search = presentation.get_by_role('dialog', name='Search songs')
        search.wait_for()
        field = search.get_by_role('searchbox')
        assert field.evaluate('(e) => document.activeElement === e')
        native_before_search = presentation.evaluate('document.fullscreenElement === document.documentElement')
        for empty_query in ('', '   '):
            field.fill(empty_query)
            field.press('Enter')
            search.wait_for(state='detached')
            assert overlay.is_visible()
            assert overlay.locator('[data-song-position]').inner_text() == '1 / 4'
            assert overlay.locator('.song-fullscreen-stage').evaluate('(e) => document.activeElement === e')
            assert presentation.evaluate('document.fullscreenElement === document.documentElement') == native_before_search
            presentation.keyboard.press('/')
            search.wait_for()
        field.fill('no such song xyz')
        field.press('Enter')
        assert search.is_visible()
        assert field.evaluate('(e) => document.activeElement === e')
        field.fill('')
        presentation.keyboard.press('Escape')
        search.wait_for(state='detached')
        presentation.keyboard.press('c')
        presentation.wait_for_function("() => document.querySelector('.song-fullscreen .song-stanza-chorus:not([hidden])') !== null")
        assert 'Sing together' in visible.inner_text()
        assert visible.locator('.song-presentation-chorus-label').inner_text() == 'C'
        presentation.keyboard.press('ArrowRight')
        presentation.wait_for_function("() => document.querySelector('[data-song-position]').textContent === '3 / 4'")
        assert 'Second stanza' in visible.inner_text()
        presentation.keyboard.press('ArrowRight')
        presentation.wait_for_function("() => document.querySelector('[data-song-position]').textContent === '4 / 4'")
        assert 'Sing together' in visible.inner_text()
        presentation.keyboard.press('ArrowLeft')
        presentation.wait_for_function("() => document.querySelector('[data-song-position]').textContent === '3 / 4'")
        assert 'Second stanza' in visible.inner_text()
        presentation.keyboard.press('2')
        presentation.keyboard.press('ArrowRight')
        presentation.wait_for_function("() => document.querySelector('[data-song-position]').textContent === '4 / 4'")
        assert 'Sing together' in visible.inner_text()
        presentation.keyboard.press('Enter')
        presentation.wait_for_function("() => document.querySelectorAll('.song-fullscreen .song-stanza:not([hidden])').length === 4")
        overlay.get_by_role('button', name='Exit full screen').click()
        overlay.wait_for(state='detached')
        assert presentation.locator('.song-stanza:visible').count() == 4
        presentation.wait_for_function('() => !document.fullscreenElement')
        presentation.keyboard.press('Space')
        overlay.wait_for()
        if presentation.evaluate('document.fullscreenElement !== null'):
            presentation.evaluate('document.exitFullscreen()')
            overlay.wait_for(state='detached')
            assert presentation.locator('.song-stanza:visible').count() == 4
        if not overlay.count():
            presentation.keyboard.press('Space')
            overlay.wait_for()
        presentation.keyboard.press('/')
        search.wait_for()
        field = search.get_by_role('searchbox')
        field.fill('Another presentation song')
        result = search.get_by_role('link', name='Another presentation song', exact=False)
        result.wait_for()
        field.press('Enter')
        assert result.evaluate('(e) => document.activeElement === e')
        result.press('Enter')
        presentation.wait_for_url('**/#songs/125')
        overlay.wait_for()
        assert overlay.locator('h2').inner_text() == 'Another presentation song'
        if presentation.evaluate('document.fullscreenEnabled'):
            assert presentation.evaluate('document.fullscreenElement === document.documentElement'), engine
        presentation.keyboard.press('0')
        presentation.wait_for_function("() => document.querySelector('.song-fullscreen .song-stanza:not([hidden]) .song-stanza-label')?.textContent === '10.'")
        presentation.keyboard.press('9')
        assert 'Tenth stanza' in overlay.locator('.song-stanza:visible').inner_text()
        presentation.keyboard.press('c')
        assert 'Tenth stanza' in overlay.locator('.song-stanza:visible').inner_text()
        presentation.keyboard.press('1')
        presentation.wait_for_function("() => document.querySelector('.song-fullscreen .song-stanza:not([hidden]) .song-stanza-label')?.textContent === '1'")
        presentation.keyboard.press('Space')
        overlay.wait_for(state='detached')
        # A single unnumbered song can use the wide stage without overlapping
        # adjacent sounding chords and their stacked guitalele shapes.
        guitalele_lyrics = '\n'.join(
            '[D]Play a [A]melody, [Em]sing al[D]o[A]ng!' if index % 2 else
            'And [D]here is [G]one line [D]more.' for index in range(12)
        )
        context.route('**/api/songs/128', lambda r: r.fulfill(json={
            'title': 'Guitalele presentation', 'language': 'english', 'lyrics': guitalele_lyrics
        }))
        presentation = context.new_page()
        overlay = presentation.locator('.song-fullscreen[open]')
        presentation.goto(base + '/#songs/128')
        presentation.set_viewport_size({'width': 1560, 'height': 980})
        presentation.get_by_role('button', name='Full screen song').click()
        while overlay.locator('[data-song-chords]').get_attribute('data-chord-mode') != 'written':
            presentation.keyboard.press('g')
        while overlay.locator('.song-lyrics').get_attribute('data-instrument') != 'guitalele':
            presentation.keyboard.press('i')
        for width, height, columns in [(1560, 980, '2'), (390, 844, '1'), (1560, 980, '2')]:
            presentation.set_viewport_size({'width': width, 'height': height})
            presentation.wait_for_function("""columns => {
                const stage = document.querySelector('.song-fullscreen-stage');
                const lyrics = stage.firstElementChild;
                const lines = [...lyrics.querySelectorAll('.song-line')];
                if (lyrics.style.columnCount !== columns || lines.length !== 12 ||
                    new Set(lines.map(line => line.getBoundingClientRect().left)).size !== Number(columns) ||
                    stage.scrollHeight > stage.clientHeight + 1 || stage.scrollWidth > stage.clientWidth + 1) return false;
                return lines.every(line => {
                    const bounds = line.getBoundingClientRect();
                    const labels = [...line.querySelectorAll('.chord')].map(label => label.getBoundingClientRect());
                    return labels.every((label, i) => label.left >= bounds.left - 1 &&
                        label.right <= bounds.right + 1 && label.top >= bounds.top - 1 &&
                        labels.slice(i + 1).every(next => Math.abs(next.bottom - label.bottom) > 1 ||
                            next.left >= label.right + 2));
                });
            }""", arg=columns)
        assert overlay.locator('.lyric-guitar-shape').first.inner_text() == '(A)'
        presentation.keyboard.press('Enter')
        presentation.wait_for_function("() => document.querySelector('.song-fullscreen.song-sectional .song-lyrics')?.style.columnCount === 'auto'")
        overlay.get_by_role('button', name='Exit full screen').click()
        overlay.wait_for(state='detached')
        assert presentation.locator('.song-lyrics .chord[style*="inset-inline-start"]').count() == 0
        browser.close()
        print(engine + ': full-screen song passed')
