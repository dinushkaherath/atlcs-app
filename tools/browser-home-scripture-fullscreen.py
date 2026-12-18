"""Check the daily Scripture presentation with native and viewport fullscreen."""
import os
from datetime import datetime, timezone
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

base = os.environ['ATLCS_TEST_URL'].rstrip('/')
assert urlsplit(base).hostname in {'127.0.0.1', 'localhost'}

with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        browser = getattr(p, engine).launch()
        for fallback in (False, True):
            context = browser.new_context(
                viewport={'width': 320 if fallback else 1200, 'height': 844},
                service_workers='block', timezone_id='America/New_York')
            context.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1')" +
                ("; Element.prototype.requestFullscreen = () => Promise.reject(new Error('Viewport fallback'))" if fallback else ""))
            scripture = {'date': '2026-12-10', 'reference': 'John 1:4',
                         'text': 'In Him was life, and the life was the light of men.'}
            context.route('**/api/home-scripture?month=*', lambda r: r.fulfill(json={'entries': [scripture]}))
            page = context.new_page()
            page.clock.set_fixed_time(datetime(2026, 12, 10, 17, tzinfo=timezone.utc))
            page.goto(base + '/#home')
            button = page.get_by_role('button', name='Full screen Scripture for today')
            verse = page.locator('[data-daily-passages] blockquote')
            reference = page.locator('[data-daily-passages] figcaption')
            expect(verse).to_have_text(scripture['text'])
            expect(button).to_be_enabled()
            seven_minutes = page.get_by_role('button', name='Seven Minutes with the Lord')
            completion = page.locator('[data-last-seven-minutes]')
            for width, scale, completed in ((320, 1, False), (320, 1.3, True), (402, 1, True), (1200, 1, False)):
                page.set_viewport_size({'width': width, 'height': 844})
                page.evaluate("""([scale, completed]) => {
                    document.documentElement.style.setProperty('--app-text-scale', scale);
                    const completion = document.querySelector('[data-last-seven-minutes]');
                    completion.hidden = !completed;
                    completion.textContent = 'Last completed Dec 10, 2026, 12:00 PM';
                }""", [scale, completed])
                action_row = button.locator('..').bounding_box()
                left, right = seven_minutes.bounding_box(), button.bounding_box()
                assert abs(left['y'] + left['height'] / 2 - right['y'] - right['height'] / 2) < 1
                assert left['x'] + left['width'] < right['x']
                assert abs(right['x'] + right['width'] - action_row['x'] - action_row['width']) < 1
                assert right['width'] >= 44 and right['height'] >= 44
                if completed:
                    assert completion.bounding_box()['y'] >= right['y'] + right['height']
            page.set_viewport_size({'width': 320 if fallback else 1200, 'height': 844})
            button.scroll_into_view_if_needed()
            scroll_before = page.locator('#page-scroll').evaluate('(e) => e.scrollTop')
            button.click()
            dialog = page.get_by_role('dialog', name='Scripture for today')
            expect(dialog).to_be_visible()
            expect(dialog.locator('blockquote')).to_have_text(scripture['text'])
            expect(dialog.locator('figcaption')).to_have_text(scripture['reference'])
            assert dialog.evaluate("""e => {
                const r = e.getBoundingClientRect();
                return Math.abs(r.top) < 1 && Math.abs(r.left) < 1 &&
                  Math.abs(r.width - innerWidth) < 1 && Math.abs(r.height - innerHeight) < 2;
            }""")
            assert dialog.locator('blockquote').evaluate(
                "e => parseFloat(getComputedStyle(e).fontSize) > parseFloat(getComputedStyle(document.querySelector('[data-daily-passages] blockquote')).fontSize)")
            if not fallback and page.evaluate('document.fullscreenEnabled'):
                assert page.evaluate('document.fullscreenElement === document.documentElement')
            if fallback:
                assert page.evaluate('document.fullscreenElement === null')

            dialog.get_by_role('button', name='Exit full screen Scripture').click()
            expect(dialog).to_have_count(0)
            page.wait_for_function('() => document.fullscreenElement === null')
            expect(button).to_be_focused()
            assert abs(page.locator('#page-scroll').evaluate('(e) => e.scrollTop') - scroll_before) < 2
            expect(verse).to_have_text(scripture['text'])

            # A changed daily passage updates the same open presentation.
            button.click()
            expect(dialog).to_be_visible()
            scripture.update(reference='John 1:4; Romans 8:28', text='First passage.\n\nSecond passage.')
            page.evaluate("window.dispatchEvent(new Event('online'))")
            for container in (page.locator('[data-daily-passages]'), dialog):
                figures = container.locator('figure')
                expect(figures).to_have_count(2)
                for index, (body, label) in enumerate(zip(['First passage.', 'Second passage.'], ['John 1:4', 'Romans 8:28'])):
                    expect(figures.nth(index).locator('blockquote')).to_have_text(body)
                    expect(figures.nth(index).locator('blockquote + figcaption')).to_have_text(label)
            expect(verse.locator('a')).to_have_count(2)
            scripture.update(reference='John 1:1–14', text='A long passage for scrolling.\n' * 80)
            page.evaluate("window.dispatchEvent(new Event('online'))")
            expect(reference).to_have_text([scripture['reference']])
            expect(dialog.locator('blockquote')).to_have_text(scripture['text'])
            stage = dialog.locator('.scripture-fullscreen-scroll')
            assert stage.evaluate('e => e.scrollHeight > e.clientHeight && e.scrollWidth <= e.clientWidth + 1')
            stage.evaluate('e => e.scrollTop = e.scrollHeight')
            expect(dialog.locator('figcaption')).to_be_in_viewport()
            expect(dialog.get_by_role('button', name='Exit full screen Scripture')).to_be_in_viewport()
            page.keyboard.press('Escape')
            expect(dialog).to_have_count(0)
            page.wait_for_function('() => document.fullscreenElement === null')

            # Route teardown releases the modal and any owned native fullscreen.
            button.click()
            expect(dialog).to_be_visible()
            page.evaluate('location.hash = "#bible"')
            expect(dialog).to_have_count(0)
            page.wait_for_function('() => document.fullscreenElement === null')
            context.close()
            print('PASS', engine, 'viewport fallback' if fallback else 'native fullscreen',
                  'same passage, refresh, scrolling, focus and teardown')
        browser.close()
