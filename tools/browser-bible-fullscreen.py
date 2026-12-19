"""Verify scrollable Bible presentation, search, verse tools, and plan restoration."""
import os
import uuid
from playwright.sync_api import expect, sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:49275')
centered = """(e, selector) => {
    const port = e.getBoundingClientRect(), verse = e.querySelector(selector)?.getBoundingClientRect();
    return verse && Math.abs(verse.top + verse.height/2 - port.top - port.height/2) < 3;
}"""
with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        browser = getattr(p, engine).launch()
        for mobile in (False, True):
            # Bible text needs a signed-in account: register a throwaway one.
            api = p.request.new_context(base_url=base)
            assert api.post('/api/auth/register', data={'name': 'Bible fixture', 'email': uuid.uuid4().hex + '@example.test', 'password': 'SomePassword123!'}).ok
            storage = api.get('/api/profile').json()['storageId']
            context = browser.new_context(storage_state=api.storage_state(), service_workers='block', viewport={
                'width': 390 if mobile else 1200, 'height': 844 if mobile else 800
            }, is_mobile=mobile)
            api.dispose()
            context.add_init_script(f"localStorage.setItem('atlcs:account:{storage}:keyboard-shortcuts', 'true'); localStorage.setItem('atlcs:browser-setup-opt-out', '1'); localStorage.setItem('atlcs:welcome-guide-seen', '1')" +
                ("; Element.prototype.requestFullscreen = () => Promise.reject(new Error('Viewport fallback'))" if mobile else ""))
            context.route('**/api/songbase-library**', lambda r: r.fulfill(status=503))
            context.route('**/api/reading-schedule', lambda r: r.fulfill(json={'entries': [['2030-01-01', 'John 3-4']]}))
            page = context.new_page()
            page.goto(base + '/#bible/rcv/42/3/16')
            verse = lambda number: page.locator(f'#verses > [data-verse-number="{number}"]')
            selected = page.locator('#verses .verse-selected')
            expect(selected).to_have_count(1)
            normal_size = verse(16).evaluate('(e) => parseFloat(getComputedStyle(e).fontSize)')
            verse(16).focus()
            page.keyboard.press('Space')
            dialog = page.locator('.bible-fullscreen[open]')
            expect(dialog).to_be_visible()
            stage = dialog.locator('#verses')
            expect(dialog.locator('[data-reference]')).to_have_text('John 3')
            expect(dialog.locator('.bible-toolbar')).not_to_be_visible()
            expect(dialog.locator('[data-saved]')).not_to_be_visible()
            expect(dialog.locator('[data-bible-translation]')).to_be_visible()
            expect(dialog.locator('[data-bible-fullscreen]')).to_be_visible()
            assert dialog.locator('.bible-secondary').evaluate("(e) => getComputedStyle(e).position === 'absolute'")
            assert stage.evaluate("(e) => e.clientHeight >= e.closest('dialog').clientHeight - 30")
            expect(stage.locator(':scope > [data-verse-number]')).to_have_count(36)
            expect(verse(16).locator('.bible-verse-reference')).to_have_text('John 3:16')
            expect(verse(16).locator('.bible-verse-reference')).to_be_visible()
            expect(verse(16).locator('.bible-verse-number')).not_to_be_visible()
            # The bold reference shares the first line; continuation lines
            # return to the left edge of the paragraph.
            assert verse(16).evaluate("""(e) => {
                const label = e.querySelector('.bible-verse-reference');
                const ref = label.getBoundingClientRect();
                const range = document.createRange();
                range.selectNodeContents(e.querySelector('span'));
                const lines = [...range.getClientRects()];
                const style = getComputedStyle(label);
                return lines.length > 1 && lines[0].left > ref.right &&
                    Math.abs(lines[0].top - ref.top) < 3 &&
                    Math.abs(lines[1].left - ref.left) < 1 &&
                    style.fontSize === getComputedStyle(e).fontSize &&
                    Number(style.fontWeight) >= 700;
            }""")
            assert stage.evaluate('(e) => e.scrollHeight > e.clientHeight')
            assert verse(16).evaluate('(e) => parseFloat(getComputedStyle(e).fontSize)') > normal_size
            expect(stage.locator('.bible-flow-chapter')).to_have_count(2)
            assert stage.evaluate(centered, '.verse-selected')
            assert stage.locator('.bible-flow-chapter').first.locator('.bible-verse-reference').first.inner_text() == 'John 2:1'
            assert stage.locator('.bible-flow-chapter').last.locator('.bible-verse-reference').first.inner_text() == 'John 4:1'
            if not mobile and page.evaluate('document.fullscreenEnabled'):
                assert page.evaluate('document.fullscreenElement === document.documentElement')
            # Keyboard Enter and Shift+arrows do not change the selection while
            # presenting; a tap toggles a verse and the selection keeps its actions.
            actions = dialog.get_by_role('group', name='Selected verse actions')
            page.keyboard.press('Enter')
            expect(selected).to_have_count(1)
            expect(actions).to_be_visible()
            page.keyboard.press('ArrowDown')
            expect(verse(17)).to_be_focused()
            page.keyboard.press('Enter')
            page.keyboard.press('Shift+ArrowDown')
            expect(selected).to_have_count(1)
            expect(verse(16)).to_have_class('verse-selected bible-target')
            verse(17).click()
            expect(selected).to_have_count(2)
            expect(actions.locator('[data-selection-reference]')).to_have_text('John 3:16–17')
            verse(17).click()
            expect(selected).to_have_count(1)
            expect(verse(16)).to_have_class('verse-selected bible-target')
            assert verse(17).evaluate("e => (getComputedStyle(e).userSelect || getComputedStyle(e).webkitUserSelect) === 'none'")
            # A double tap toggles twice and never selects text.
            verse(17).locator("span").dblclick()
            assert page.evaluate("window.getSelection()?.toString() || ''") == ""
            expect(selected).to_have_count(1)
            previous_scroll = stage.evaluate('(e) => e.scrollTop')
            page.keyboard.press('PageDown')
            assert stage.evaluate('(e) => e.scrollTop') > previous_scroll
            # Search is a real overlay on the presentation, not a route change.
            page.keyboard.press('/')
            search = page.get_by_role('dialog', name='Search Bible')
            expect(search).to_be_visible()
            field = search.get_by_role('searchbox')
            expect(field).to_be_focused()
            native_before_search = page.evaluate('document.fullscreenElement === document.documentElement')
            for empty_query in ('', '   '):
                field.fill(empty_query)
                field.press('Enter')
                expect(search).to_have_count(0)
                expect(dialog).to_be_visible()
                assert page.evaluate('document.fullscreenElement === document.documentElement') == native_before_search
                page.keyboard.press('/')
                expect(field).to_be_focused()
            field.press_sequentially('hjkl')
            expect(field).to_have_value('hjkl')
            field.fill('John 3:16,18; 4:10')
            field.press('Enter')
            results = search.locator('.bible-result')
            expect(results).to_have_count(3)
            expect(results.first).to_be_focused()
            for key, index in [('j', 1), ('k', 0), ('l', 2), ('h', 0), ('ArrowDown', 1),
                               ('ArrowRight', 2), ('ArrowLeft', 1), ('ArrowUp', 0)]:
                page.keyboard.press(key)
                expect(results.nth(index)).to_be_focused()
            page.keyboard.press('ArrowUp')
            expect(field).to_be_focused()
            page.keyboard.press('ArrowDown')
            expect(results.first).to_be_focused()
            page.keyboard.press('l')
            expect(results.last).to_be_focused()
            page.keyboard.press('Enter')
            expect(dialog.locator('[data-reference]')).to_have_text('John 4')
            expect(verse(10)).to_be_focused()
            expect(stage.locator(':scope > [data-verse-number]')).to_have_count(54)
            expect(verse(10).locator('.bible-verse-reference')).to_have_text('John 4:10')
            expect(verse(10).locator('.bible-verse-reference')).to_be_visible()
            assert stage.evaluate(centered, '.bible-target')
            page.keyboard.press('Enter')
            expect(selected).to_have_count(0)
            # Verse editing shortcuts are inactive while presenting.
            for key in ('c', 'p', 'i', 'n', 'm', 'y'):
                page.keyboard.press(key)
                expect(page.locator('dialog[open]')).to_have_count(1)
            assert 'verse-highlight' not in verse(10).get_attribute('class')
            expect(verse(10)).to_be_focused()
            # The only floating controls remain functional.
            version = dialog.locator('[data-bible-translation]')
            for translation in ('niv', 'rcv'):
                version.select_option(translation)
                expect(version).to_have_value(translation)
                expect(verse(10)).to_be_focused()
                expect(selected).to_have_count(0)
                expect(verse(10).locator('.bible-verse-reference')).to_have_text('John 4:10')
                assert stage.evaluate(centered, '[data-verse-number="10"]:focus')
            page.keyboard.press('/')
            expect(search).to_be_visible()
            page.keyboard.press('Escape')
            expect(search).to_have_count(0)
            expect(dialog).to_be_visible()
            expect(selected).to_have_count(0)
            page.keyboard.press('Space')
            expect(dialog).to_have_count(0)
            expect(page.locator('[data-reference]')).to_have_text('John 4')
            expect(selected).to_have_count(0)
            verse(10).focus()
            page.keyboard.press('Enter')
            expect(selected).to_have_count(1)
            expect(page.get_by_role('group', name='Selected verse actions')).to_be_visible()
            expect(verse(10).locator('.bible-verse-reference')).not_to_be_visible()
            expect(verse(10).locator('.bible-verse-number')).to_be_visible()
            selection_color = verse(10).evaluate("e => getComputedStyle(e).backgroundColor")
            page.keyboard.press('i')
            assert 'verse-highlight' in verse(10).get_attribute('class')
            assert verse(10).evaluate("e => getComputedStyle(e).backgroundColor") != selection_color
            assert verse(10).evaluate("e => getComputedStyle(e).boxShadow") != 'none'
            page.keyboard.press('i')
            assert 'verse-highlight' not in verse(10).get_attribute('class')
            page.keyboard.press('c')
            compare = page.get_by_role('dialog', name='Compare verses')
            expect(compare).to_be_visible()
            compare.get_by_role('button', name='Close', exact=True).click()
            assert verse(10).evaluate('(e) => parseFloat(getComputedStyle(e).fontSize)') == normal_size
            if mobile:
                # First/last verse can be centered even near the limits of the
                # scrollport, and selection wins over a different focused verse.
                page.set_viewport_size({'width': 320, 'height': 568})
                for number in (1, 36):
                    page.goto(base + f'/#bible/rcv/42/3/{number}')
                    expect(verse(number)).to_have_class('verse-selected bible-target')
                    verse(5).focus()
                    page.keyboard.press('Space')
                    expect(dialog).to_be_visible()
                    expect(verse(number)).to_be_focused()
                    assert stage.evaluate(centered, '.verse-selected')
                    assert dialog.locator('.bible-secondary').evaluate("""e => {
                        const r = e.getBoundingClientRect();
                        return [...e.children].every(button => button.getBoundingClientRect().right <= r.right + 1);
                    }""")
                    page.keyboard.press('Space')
                    expect(dialog).to_have_count(0)
                    expect(verse(number)).to_have_class('verse-selected bible-target')
                # Daily readings retain their full plan on close, but only
                # present the chapter containing the selected verse.
                page.goto(base + '/#bible/plan/get-rooted/2030-01-01')
                sections = page.locator('.bible-plan-chapter')
                expect(sections).to_have_count(2)
                target = sections.nth(1).locator('[data-verse-number="10"]')
                target.click()
                expect(target).to_have_class('verse-selected')
                target.focus()
                page.keyboard.press('Space')
                expect(dialog).to_be_visible()
                expect(dialog.locator('[data-reference]')).to_have_text('John 4')
                expect(dialog.locator('.bible-plan-chapter:visible')).to_have_count(1)
                expect(target.locator('.bible-verse-reference')).to_have_text('John 4:10')
                expect(target.locator('.bible-verse-reference')).to_be_visible()
                # Only the presented chapter's selection actions remain.
                expect(dialog.locator('.bible-actions:visible')).to_have_count(1)
                expect(sections.nth(1).locator('.bible-actions')).to_be_visible()
                expect(dialog.locator('[data-complete]')).not_to_be_visible()
                assert stage.evaluate(centered, '.verse-selected')
                page.keyboard.press('Space')
                expect(dialog).to_have_count(0)
                expect(sections.nth(0)).to_be_visible()
                expect(sections.nth(1)).to_be_visible()
                expect(page.locator('[data-reference]')).to_have_text('John 3-4')
                expect(page.locator('[data-complete]')).to_be_visible()
                expect(target).to_have_class('verse-selected')
                # Without a selected verse, the chapter visible on screen wins
                # over an old focus left in a different chapter.
                page.keyboard.press('Escape')
                expect(page.locator('#verses .verse-selected')).to_have_count(0)
                sections.nth(0).locator('[data-verse-number="5"]').focus()
                target.evaluate('(e) => e.scrollIntoView({block:"center",behavior:"instant"})')
                page.keyboard.press('Space')
                expect(dialog).to_be_visible()
                expect(dialog.locator('[data-reference]')).to_have_text('John 4')
                expect(dialog.locator('.bible-plan-chapter:visible')).to_have_count(1)
                expect(dialog.locator('.verse-selected')).to_have_count(0)
                page.keyboard.press('Enter')
                expect(dialog.locator('.verse-selected')).to_have_count(0)
                expect(dialog.locator('.bible-actions:visible')).to_have_count(0)
                page.keyboard.press('Space')
                expect(dialog).to_have_count(0)
                # The reading shortcut completes the whole dated reading once,
                # even when a verse is focused in the second chapter.
                complete = page.locator('[data-complete]')
                expect(complete).to_have_attribute('aria-pressed', 'false')
                target.focus()
                page.keyboard.press('r')
                expect(complete).to_have_attribute('aria-pressed', 'true')
                page.keyboard.press('r')
                expect(page.locator('dialog[open]')).to_have_count(0)
                expect(complete).to_have_attribute('aria-pressed', 'true')
                progress = "() => import('/features/reading-storage.js').then(m => m.readingProgress('get-rooted'))"
                original = page.evaluate(progress)
                page.keyboard.press('Shift+R')
                undo = page.get_by_role('dialog', name='Mark this reading incomplete?')
                expect(undo).to_be_visible()
                undo.get_by_role('button', name='Cancel').click()
                expect(complete).to_have_attribute('aria-pressed', 'true')
                page.keyboard.press('Shift+R')
                undo.get_by_role('button', name='Mark incomplete').click()
                expect(complete).to_have_attribute('aria-pressed', 'false')
                page.keyboard.press('Shift+R')
                expect(page.locator('dialog[open]')).to_have_count(0)
                page.keyboard.press('r')
                expect(complete).to_have_attribute('aria-pressed', 'true')
                expect(page.locator('dialog[open]')).to_have_count(0)
                assert page.evaluate(progress) == original
                page.reload()
                expect(complete).to_have_attribute('aria-pressed', 'true')
                # Long and dotted Recovery Version labels still fit without
                # overlapping the text on a narrow phone.
                for book, chapter, number, reference in (
                    (12,29,30,'1 Chron 29:30'),
                    (21,1,1,'S.S. 1:1'),
                ):
                    page.goto(base+f'/#bible/rcv/{book}/{chapter}/{number}')
                    expect(verse(number)).to_be_visible()
                    verse(number).focus()
                    page.keyboard.press('Space')
                    expect(dialog).to_be_visible()
                    expect(verse(number).locator('.bible-verse-reference')).to_have_text(reference)
                    assert verse(number).evaluate("""e=>{
                        const ref=e.querySelector('sup').getBoundingClientRect();
                        const range=document.createRange();
                        range.selectNodeContents(e.querySelector('span'));
                        const lines=[...range.getClientRects()];
                        return ref.right<=e.getBoundingClientRect().right &&
                            lines.every(line=>line.right<=e.getBoundingClientRect().right+1) &&
                            (lines[0].top>ref.top || lines[0].left>=ref.right);
                    }""")
                    assert stage.evaluate('e=>e.scrollWidth<=e.clientWidth+1')
                    page.keyboard.press('Space')
                    expect(dialog).to_have_count(0)
            # Adjacent book boundaries are loaded without leaving the dialog.
            page.goto(base + '/#bible/rcv/42/1/1')
            expect(verse(1)).to_be_visible()
            verse(1).focus()
            page.keyboard.press('Space')
            expect(dialog).to_be_visible()
            neighbors = stage.locator('.bible-flow-chapter')
            expect(neighbors).to_have_count(2)
            assert neighbors.first.locator('.bible-verse-reference').first.inner_text() == 'Luke 24:1'
            assert neighbors.last.locator('.bible-verse-reference').first.inner_text() == 'John 2:1'
            assert stage.evaluate(centered, '.verse-selected')
            # Scrolling into the previous chapter loads one more chapter and
            # retains the existing visible verse's screen coordinate.
            previous = neighbors.first.locator('[data-verse-number="1"]')
            previous.evaluate("""e => {
                const stage=e.closest('#verses');
                stage.scrollTop += e.getBoundingClientRect().top-stage.getBoundingClientRect().top;
                window.flowAnchor=e;
                window.flowTop=e.getBoundingClientRect().top;
            }""")
            expect(stage.locator('.bible-flow-chapter').first.locator('.bible-verse-reference').first).to_have_text('Luke 23:1')
            assert page.evaluate('Math.abs(window.flowAnchor.getBoundingClientRect().top-window.flowTop)<2')
            # Move down into the following chapter as well, loading its successor.
            following = stage.locator('.bible-flow-chapter').last.locator('[data-verse-number]').last
            following.evaluate("""e => {
                const stage=e.closest('#verses');
                stage.scrollTop += e.getBoundingClientRect().top-stage.getBoundingClientRect().top;
            }""")
            expect(stage.locator('.bible-flow-chapter').last.locator('.bible-verse-reference').first).to_have_text('John 3:1')
            stage.locator('.bible-flow-chapter').filter(has_text='John 2:1').first.locator('[data-verse-number="1"]').evaluate("e=>{const stage=e.closest('#verses');stage.scrollTop+=e.getBoundingClientRect().top-stage.getBoundingClientRect().top;}")
            dialog.locator('[data-bible-fullscreen]').click()
            expect(dialog).to_have_count(0)
            expect(page.locator('[data-reference]')).to_have_text('John 2')
            context.close()
        browser.close()
        print(engine + ': Bible presentation passed (native and viewport fallback)')
