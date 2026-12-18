"""Verify that transient visual viewport changes cannot detach the bottom dock."""
import os
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

root = Path(__file__).resolve().parents[1] / 'public'
styles = '\n'.join((root / name).read_text() for name in (
    'style.css', 'styles/layout.css', 'styles/glimmers.css',
    'styles/theme.css', 'styles/refinements.css'))
script = (root / 'viewport.js').read_text()

with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        browser = getattr(p, engine).launch()
        page = browser.new_page(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
        page.set_content('<meta name="viewport" content="width=device-width,initial-scale=1">'
                         '<div class="shell"><header class="topbar">ACS</header><div id="page-scroll"><main style="height:3000px"><input type="text"></main></div>'
                         '<section id="mini" class="mini">Playing</section><nav id="mobile-nav" class="mobile-nav">' +
                         ''.join(f'<a class="nav-item" href="#{tab}">{tab}</a>' for tab in ('Home','Hear','Read','Sing','More')) +
                         '</nav></div>')
        page.add_style_tag(content=styles)
        page.evaluate("""() => {
            const viewport = new EventTarget();
            viewport.height = innerHeight; viewport.offsetTop = 0;
            Object.defineProperty(window, 'visualViewport', {value: viewport});
        }""")
        page.add_script_tag(content=script)

        def assert_docked():
            assert page.evaluate("""() => {
                const nav = document.querySelector('.mobile-nav');
                const rect = nav.getBoundingClientRect();
                const mini = document.querySelector('.mini').getBoundingClientRect();
                const shell = document.querySelector('.shell').getBoundingClientRect();
                const header = document.querySelector('.topbar').getBoundingClientRect();
                const scroller = document.querySelector('#page-scroll').getBoundingClientRect();
                return getComputedStyle(nav).position === 'relative' && window.scrollY === 0 &&
                    Math.abs(header.top - shell.top) < 1 && Math.abs(scroller.top - header.bottom) < 1 &&
                    Math.abs(scroller.bottom - (mini.top - 4)) < 1 &&
                    Math.abs(rect.bottom - innerHeight) < 1 &&
                    rect.left === 0 && Math.abs(rect.right - innerWidth) < 1 &&
                    mini.bottom <= rect.top;
            }"""), (engine, page.viewport_size)

        def viewport(height, offset):
            page.evaluate("""([height, offset]) => {
                visualViewport.height = height;
                visualViewport.offsetTop = offset;
                visualViewport.dispatchEvent(new Event('resize'));
                visualViewport.dispatchEvent(new Event('scroll'));
            }""", [height, offset])

        for width, height in ((390, 844), (320, 568), (700, 390), (900, 700), (390, 844)):
            page.set_viewport_size({'width': width, 'height': height})
            for scroll in (0, 600, 2200):
                actual = page.evaluate('(y) => { const scroller = document.querySelector("#page-scroll"); scroller.scrollTo(0, y); window.scrollTo(0, y); return scroller.scrollTop; }', scroll)
                assert actual == scroll, (engine, scroll, actual)
                for reported, offset in ((height, 0), (height-74, 0),
                                         (height-120, 38), (height-74, -45),
                                         (0, 0), (height+80, 120), (height, 0)):
                    viewport(reported, offset)
                    assert_docked()
        page.locator('input').focus()
        viewport(500, 0)
        assert not page.locator('.mobile-nav').is_visible()
        page.locator('input').blur()
        viewport(844, 0)
        assert page.locator('.mobile-nav').is_visible()
        assert_docked()
        browser.close()
        print(engine, 'footer anchored in shell through content scroll, invalid/stale viewport reports, resizing and keyboard transitions')

# Optional full-app acceptance against an isolated running preview. This
# catches overflow caused by real page children (not just the mock viewport).
base = os.environ.get('ATLCS_TEST_URL')
if base:
    with sync_playwright() as p:
        for engine in ('chromium', 'webkit'):
            browser = getattr(p, engine).launch()
            for width, height in ((320, 640), (390, 844), (768, 1024), (1440, 900)):
                context = browser.new_context(viewport={'width': width, 'height': height},
                                              is_mobile=width < 768, has_touch=width < 768,
                                              service_workers='block')
                context.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1')")
                context.route('**/api/songbase-library**', lambda route: route.fulfill(status=503))
                page = context.new_page()
                page.goto(base + '/#home')
                for route in ('home', 'media', 'bible', 'songs', 'more', 'profile', 'messages'):
                    page.evaluate('(route) => location.hash=route', route)
                    expect(page.locator('body')).to_have_attribute('data-page',
                        'community-access' if route == 'messages' else route)
                    page.evaluate("""() => {
                        const spacer=document.createElement('div');
                        spacer.style.height='200vh'; spacer.id='dock-test';
                        document.querySelector('#main').append(spacer);
                    }""")
                    for y in (0, 400, 700, 100, 0):
                        geometry = page.evaluate("""y => {
                            const scroller=document.querySelector('#page-scroll');
                            scroller.scrollTop=y; window.scrollTo(0,y);
                            const nav=document.querySelector('#mobile-nav').getBoundingClientRect();
                            const header=document.querySelector('.topbar').getBoundingClientRect();
                            const content=scroller.getBoundingClientRect();
                            return [scroller.scrollTop,window.scrollY,header.top,nav.bottom,
                                    content.bottom,nav.top,nav.right,innerWidth];
                        }""", y)
                        scroll, document_scroll, header_top, footer_bottom, content_bottom, footer_top, right, viewport_width = geometry
                        assert scroll == y and document_scroll == 0, (engine, width, route, geometry)
                        assert abs(header_top) <= 1 and abs(footer_bottom - height) <= 1, (engine, width, route, geometry)
                        assert abs(content_bottom - footer_top) <= 1 and abs(right - viewport_width) <= 1, (engine, width, route, geometry)
                    page.evaluate("document.querySelector('#dock-test').remove()")
                # Back navigation restores the previous content position without
                # moving either chrome row. Keep a spacer across route mounts.
                page.evaluate("location.hash='home'")
                expect(page.locator('body')).to_have_attribute('data-page','home')
                page.evaluate("""() => {const spacer=document.createElement('div');spacer.style.height='200vh';document.querySelector('#main').append(spacer);document.querySelector('#page-scroll').scrollTop=500;}""")
                page.locator('#mobile-nav [data-tab=media]').click()
                expect(page.locator('body')).to_have_attribute('data-page','media')
                page.go_back()
                expect(page.locator('body')).to_have_attribute('data-page','home')
                page.wait_for_function("() => document.querySelector('#page-scroll').scrollTop === 500")
                assert page.evaluate('window.scrollY') == 0
                context.close()
            browser.close()
            print(engine, 'real app routes, widths, and scrolling passed')
