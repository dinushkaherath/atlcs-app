"""Tab and Shift+Tab stay inside the app and the active modal on both engines."""
import os
from playwright.sync_api import expect, sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4178')
with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        browser = getattr(p, engine).launch()
        context = browser.new_context(viewport={'width': 1200, 'height': 800}, service_workers='block')
        context.add_init_script("localStorage.setItem('atlcs:guest:keyboard-shortcuts', 'true'); localStorage.setItem('atlcs:browser-setup-opt-out', '1'); Element.prototype.requestFullscreen = () => Promise.reject(new Error('Use viewport presentation'))")
        context.route('**/api/songbase-library**', lambda r: r.fulfill(status=503))
        context.route('**/assets/song-index.json', lambda r: r.fulfill(json=[
            {'id': 123, 'title': 'Tab focus fixture', 'lang': 'english'},
        ]))
        context.route('**/api/songs/123', lambda r: r.fulfill(json={
            'title': 'Tab focus fixture', 'language': 'english', 'lyrics': '[C]Amazing grace'
        }))
        page = context.new_page()
        page.goto(base + '/#songs/123')
        page.get_by_role('heading', name='Tab focus fixture').wait_for()
        first = page.locator('.skip')
        last = page.get_by_role('navigation', name='Main navigation').get_by_role('link', name='More')
        page.keyboard.press('Tab')
        expect(first).to_be_focused()
        last.focus()
        page.keyboard.press('Tab')
        expect(first).to_be_focused()
        page.keyboard.press('Shift+Tab')
        expect(last).to_be_focused()

        # Repeated navigation from a focused song search result must never
        # cause focus to pass to the browser back/address controls.
        field = page.get_by_role('searchbox', name='Find a song')
        field.fill('Tab focus fixture')
        result = page.get_by_role('complementary', name='Browse songs').locator('.song-row').first
        result.wait_for()
        field.press('Enter')
        expect(result).to_be_focused()
        for key in ('Tab', 'Shift+Tab'):
            for _ in range(40):
                page.keyboard.press(key)
                assert page.evaluate("""() => document.hasFocus() &&
                    document.activeElement !== document.body &&
                    !document.activeElement.matches('.tab-focus-guard')"""), (engine, key)

        # Presentation is a real modal, not another tab stop in the shell.
        page.get_by_role('button', name='Full screen song').click()
        presentation = page.locator('.song-fullscreen')
        expect(presentation).to_be_visible()
        for key in ('Tab', 'Shift+Tab'):
            for _ in range(20):
                page.keyboard.press(key)
                assert presentation.evaluate('(e) => document.hasFocus() && e.contains(document.activeElement)'), (engine, key)
        presentation.get_by_role('button', name='Exit full screen').click()
        expect(presentation).not_to_be_visible()

        # A modal has its own loop, even when nested above another modal.
        trigger = page.get_by_role('button', name='Search the app')
        trigger.focus()
        page.keyboard.press('Enter')
        search = page.locator('#search-dialog')
        close = search.get_by_role('button', name='Close search')
        search_field = search.get_by_role('searchbox')
        expect(search_field).to_be_focused()
        for key in ('Tab', 'Shift+Tab'):
            for _ in range(12):
                page.keyboard.press(key)
                assert search.evaluate('(e) => document.hasFocus() && e.contains(document.activeElement)')
        close.focus()
        page.keyboard.press('Shift+Tab')
        assert search.evaluate('(e) => e.contains(document.activeElement)')
        page.evaluate("""async () => {
            const {showDialog}=await import('/ui.js');
            const nested=document.createElement('dialog');
            nested.id='nested-focus-fixture';
            nested.innerHTML='<button id="nested-first">First</button><button id="nested-last">Last</button>';
            document.body.append(nested);
            showDialog(nested);
            // A message-action style re-render replaces all dialog children.
            nested.innerHTML='<button id="nested-first">First</button><button disabled>Disabled</button><button hidden>Hidden</button><button id="nested-last">Last</button>';
        }""")
        nested_first = page.locator('#nested-first')
        nested_last = page.locator('#nested-last')
        nested_last.focus()
        page.keyboard.press('Tab')
        expect(nested_first).to_be_focused()
        page.keyboard.press('Shift+Tab')
        expect(nested_last).to_be_focused()
        page.keyboard.press('Escape')
        expect(page.locator('#nested-focus-fixture')).not_to_be_visible()
        assert search.evaluate('(e) => e.contains(document.activeElement)')
        page.keyboard.press('Escape')
        expect(search).not_to_be_visible()
        expect(trigger).to_be_focused()
        last.focus()
        page.keyboard.press('Tab')
        expect(first).to_be_focused()
        browser.close()
        print(engine + ': app, Sing results, presentation, and nested dialog Tab focus passed')
