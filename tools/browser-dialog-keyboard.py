"""Regression: keyboard-aware shared prompts and long editing dialogs.

Uses a simulated visual viewport because desktop Playwright cannot summon the
native iOS/Android keyboard. Optionally exercise the actual shared prompt with
ATLCS_TEST_URL pointing at an isolated preview.
"""
import os
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

root = Path(__file__).resolve().parents[1] / 'public'
styles = '\n'.join((root / name).read_text() for name in (
    'style.css', 'styles/layout.css', 'styles/glimmers.css',
    'styles/theme.css', 'styles/refinements.css'))
script = (root / 'viewport.js').read_text()
viewport_fixture = """() => {
    const viewport = new EventTarget();
    viewport.height = innerHeight; viewport.offsetTop = 0;
    Object.defineProperty(window, 'visualViewport', {value: viewport});
}"""


def viewport(page, height, offset=0):
    page.evaluate("""([height, offset]) => {
        visualViewport.height = height; visualViewport.offsetTop = offset;
        visualViewport.dispatchEvent(new Event('resize'));
        visualViewport.dispatchEvent(new Event('scroll'));
    }""", [height, offset])


def visible(page, selector, height, offset=0):
    page.wait_for_function("""([selector,height,offset]) => {
        const field=document.querySelector(selector), dialog=field.closest('dialog');
        const f=field.getBoundingClientRect(), d=dialog.getBoundingClientRect();
        return dialog.hasAttribute('data-keyboard-dialog') &&
            d.top >= offset+7 && d.bottom <= offset+height-7 &&
            f.top >= d.top && f.bottom <= d.bottom &&
            f.top >= offset+7 && f.bottom <= offset+height-7;
    }""", arg=[selector, height, offset])


with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        browser = getattr(p, engine).launch()
        for width, height in ((320, 568), (390, 844), (820, 1180), (1180, 820)):
            page = browser.new_page(viewport={'width': width, 'height': height},
                                    is_mobile=True, has_touch=True)
            page.set_content('<meta name="viewport" content="width=device-width, initial-scale=1">'
                             '<div class="shell"><header class="topbar">ACS</header><div id="page-scroll">'
                             '<main><button id="opener">Open</button><div style="height:900px"></div>'
                             '<input id="code" inputmode="numeric"><div style="height:1200px"></div></main></div><section id="mini" class="mini">Playing</section><nav id="mobile-nav" class="mobile-nav">Menu</nav></div>'
                             '<dialog class="action-dialog" id="prompt"><form class="stack">'
                             '<p>Confirm your ACS password to change account security.</p>'
                             '<label class="field">Current password<input id="password" type="password"></label>'
                             '<button type="button" id="continue">Continue</button></form></dialog>'
                             '<dialog id="long"><div style="height:620px">Long editing form</div>'
                             '<label class="field">Note<textarea id="note"></textarea></label>'
                             '<button type="button">Save</button></dialog>')
            page.add_style_tag(content=styles)
            page.evaluate(viewport_fixture)
            page.add_script_tag(content=script)
            def background():
                return page.evaluate("""() => {
                    const offset = Math.max(0,visualViewport.offsetTop);
                    return [...document.querySelectorAll('.shell,.topbar,#page-scroll,#mini,#mobile-nav')].map(el=>{
                        const r=el.getBoundingClientRect();
                        return [Math.round(r.top-offset),Math.round(r.height),el.scrollTop];
                    });
                }""")
            page.locator('#page-scroll').evaluate("el=>el.scrollTop=275")
            original_background=background()
            page.evaluate("document.querySelector('#prompt').showModal()")
            page.locator('#password').focus()
            assert page.locator('#prompt').get_attribute('data-keyboard-dialog') is None
            for visible_height, offset in ((height-20, 10), (height-120, 0), (min(320, height-180), 0),
                                           (min(250, height-220), 55), (min(260, height-220), -20)):
                viewport(page, visible_height, offset)
                visible(page, '#password', visible_height, max(0, offset))
                assert page.evaluate('window.scrollY') == 0
                assert background()==original_background,(engine,width,visible_height,offset,background(),original_background)
            # A zero-height transient measurement does not collapse the modal.
            viewport(page, 0)
            assert page.locator('#prompt').bounding_box()['height'] > 0
            page.locator('#password').fill('test-only-password')
            page.locator('#continue').focus()
            assert page.locator('#prompt').get_attribute('data-keyboard-dialog') is not None
            viewport(page, height)
            assert page.locator('#prompt').get_attribute('data-keyboard-dialog') is None
            assert page.locator('#password').input_value() == 'test-only-password'
            assert background()==original_background
            # Some browsers also resize the layout viewport. Keep the exact
            # same underlying geometry even when CSS dvh changes.
            page.locator('#password').focus()
            layout_height=height-180
            page.set_viewport_size({'width':width,'height':layout_height})
            # The layout viewport may resize first, before visualViewport.
            assert background()==original_background,(engine,width,'before visual resize',background(),original_background)
            viewport(page,layout_height)
            visible(page,'#password',layout_height)
            assert background()==original_background,(engine,width,'layout resize',background(),original_background)
            page.set_viewport_size({'width':width,'height':height})
            viewport(page,height)
            assert background()==original_background
            page.evaluate("document.querySelector('#prompt').close(); document.querySelector('#long').showModal()")
            page.locator('#note').focus()
            viewport(page, 250, 40)
            visible(page, '#note', 250, 40)
            assert page.locator('#long').evaluate('(e) => e.scrollTop > 0')
            # The user must be able to scroll away from a focused field
            # without identical visualViewport events yanking it back.
            page.locator('#long').evaluate('(el) => el.scrollTop=0')
            viewport(page,250,40)
            page.wait_for_timeout(100)
            assert page.locator('#long').evaluate('(el) => el.scrollTop') == 0
            assert background()==original_background
            page.evaluate("document.querySelector('#long').close(); document.querySelector('#opener').focus({preventScroll:true})")
            assert background()==original_background
            viewport(page, height)
            assert background()==original_background
            assert page.locator('#long').get_attribute('data-keyboard-dialog') is None
            if width <= 1180:
                # The second MFA step is an inline code field, not a popup.
                page.locator('#code').focus()
                viewport(page, 260)
                page.wait_for_function("""() => {
                    const field=document.querySelector('#code').getBoundingClientRect();
                    const port=document.querySelector('#page-scroll').getBoundingClientRect();
                    return field.top >= port.top && field.bottom <= port.bottom;
                }""")
                assert page.evaluate('window.scrollY') == 0
            page.close()
        print(engine, 'password, long dialog, keyboard transitions, and inline code field passed')
        if base := os.environ.get('ATLCS_TEST_URL'):
            context = browser.new_context(viewport={'width':390,'height':844}, is_mobile=True,
                                          has_touch=True, service_workers='block')
            context.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1')")
            # Install before viewport.js initializes its resize listeners.
            context.add_init_script(f"({viewport_fixture})()")
            page = context.new_page()
            page.goto(base.rstrip('/') + '/#profile')
            expect(page.locator('body')).to_have_attribute('data-page','profile')
            page.evaluate("""async () => {
                const {promptAction}=await import('/ui.js');
                window.promptResult=promptAction('Confirm your ACS password to change account security.',
                    {label:'Continue',inputLabel:'Current password',inputType:'password',maxLength:128});
            }""")
            field=page.locator('dialog[data-action-dialog] input')
            field.focus()
            viewport(page, 350, 60)
            visible(page, 'dialog[data-action-dialog] input', 350, 60)
            field.fill('fixture-password')
            page.get_by_role('button',name='Continue',exact=True).click()
            assert page.evaluate('() => window.promptResult') == 'fixture-password'
            viewport(page, 844)
            assert page.locator('dialog[data-action-dialog]').count() == 0
            context.close()
            print(engine, 'actual shared password prompt submitted above keyboard')
        browser.close()
