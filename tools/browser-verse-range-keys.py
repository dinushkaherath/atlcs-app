"""Check Shift range navigation, reversal, and Escape in Read."""
import os
from playwright.sync_api import expect, sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4178')
with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        browser = getattr(p, engine).launch()
        context = browser.new_context(service_workers='block')
        context.add_init_script("localStorage.setItem('atlcs:guest:keyboard-shortcuts', 'true'); localStorage.setItem('atlcs:browser-setup-opt-out', '1')")
        context.route('**/api/songbase-library**', lambda r: r.fulfill(status=503))
        page = context.new_page()
        page.goto(base + '/#bible/rcv/42/3/5')
        panel = page.locator('#view > div:not([hidden])')
        selection = panel.locator('[data-selection-reference]')
        selected = panel.locator('[data-verse-number].verse-selected')
        def verse(n):
            return panel.locator(f'[data-verse-number="{n}"]')
        expect(selection).to_have_text('John 3:5')
        page.keyboard.press('Escape')
        expect(selected).to_have_count(0)
        expect(panel.locator('[data-verse-number].bible-target')).to_have_count(0)
        verse(5).focus()
        for key, label, endpoint in [
            ('Shift+j', 'John 3:5–6', 6),
            ('Shift+ArrowRight','John 3:5–7',7),
            ('Shift+k','John 3:5–6',6),
            ('Shift+ArrowLeft','John 3:5',5),
            ('Shift+h','John 3:1–5',1),
            ('Shift+l','John 3:5–36',36),
            ('Shift+ArrowUp','John 3:5–35',35),
            ('Shift+ArrowDown','John 3:5–36',36),
        ]:
            page.keyboard.press(key)
            expect(selection).to_have_text(label)
            expect(verse(endpoint)).to_be_focused()
        page.keyboard.press('Escape')
        expect(selected).to_have_count(0)
        expect(verse(36)).to_be_focused()
        # An unfocused reader starts at the first verse.
        page.get_by_role('navigation', name='Main navigation').get_by_role('link', name='Read').focus()
        page.keyboard.press('Shift+j')
        expect(selection).to_have_text('John 3:1–2')
        expect(verse(2)).to_be_focused()
        panel.get_by_role('button', name='Copy', exact=True).focus()
        page.keyboard.press('Escape')
        expect(selected).to_have_count(0)
        expect(verse(1)).to_be_focused()
        # Omitted verse numbers must be skipped in a range.
        page.goto(base + '/#bible/esv/39/12/46')
        expect(selection).to_have_text('Matthew 12:46', timeout=15000)
        expect(verse(47)).to_have_count(0)
        verse(46).focus()
        page.keyboard.press('Shift+j')
        expect(selection).to_have_text('Matthew 12:46, 48')
        expect(verse(48)).to_be_focused()
        page.keyboard.press('Escape')
        expect(selected).to_have_count(0)
        browser.close()
        print(engine + ': verse range shortcuts passed')
