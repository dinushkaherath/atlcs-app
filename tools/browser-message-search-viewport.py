"""Check inbox chrome stays stationary through a simulated mobile keyboard animation."""
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
styles = ''.join((root / 'public' / name).read_text() for name in (
    'style.css', 'styles/layout.css', 'styles/refinements.css'))
script = (root / 'public/viewport.js').read_text()

with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        browser = getattr(p, engine).launch()
        page = browser.new_page(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
        page.set_content('<meta name="viewport" content="width=device-width,initial-scale=1">'
                         '<div class="shell"><header class="topbar">ACS</header><div id="page-scroll"><main id="main"><div id="view"><div>'
                         '<div class="messages-page messages-inbox"><div class="messages-inbox-content">'
                         '<h1>Messages</h1><div class="message-tabs"><button>All</button><button>Direct</button><button>Groups</button></div>'
                         + '<p style="height:70px">Conversation</p>' * 40 +
                         '</div><div class="messages-search-float"><label class="dm-search">'
                         '<input type="search" aria-label="Search"></label></div></div></div></div></main></div>'
                         '<div id="mini" class="mini" hidden></div><nav id="mobile-nav" class="mobile-nav">Navigation</nav></div>')
        page.add_style_tag(content=styles)
        page.evaluate("""() => {
            const viewport = new EventTarget();
            viewport.height = 844; viewport.offsetTop = 0;
            Object.defineProperty(window, 'visualViewport', {value: viewport});
        }""")
        page.add_script_tag(content=script)
        content = page.locator('.messages-inbox-content')
        field = page.get_by_role('searchbox')
        for tab in ('All', 'Direct', 'Groups'):
            page.get_by_role('button', name=tab).click()
            content.evaluate('(el) => el.scrollTop = 210')
            before = page.evaluate("""() => ({
                header: document.querySelector('.topbar').getBoundingClientRect().top,
                content: document.querySelector('.messages-inbox-content').getBoundingClientRect().top,
                scroll: document.querySelector('.messages-inbox-content').scrollTop,
                outerScroll: document.querySelector('#page-scroll').scrollTop,
                documentScroll: window.scrollY
            })""")
            assert before['outerScroll']==0 and before['documentScroll']==0, before
            field.focus()
            for height, offset in ((820, 40), (700, 120), (540, 80), (500, 0), (844, 0)):
                page.evaluate("""([height, offset]) => {
                    visualViewport.height = height;
                    visualViewport.offsetTop = offset;
                    visualViewport.dispatchEvent(new Event('resize'));
                }""", [height, offset])
                assert page.evaluate("""() => ({
                    header: document.querySelector('.topbar').getBoundingClientRect().top - (document.documentElement.hasAttribute('data-keyboard-open') ? Math.max(0,visualViewport.offsetTop) : 0),
                    content: document.querySelector('.messages-inbox-content').getBoundingClientRect().top - (document.documentElement.hasAttribute('data-keyboard-open') ? Math.max(0,visualViewport.offsetTop) : 0),
                    scroll: document.querySelector('.messages-inbox-content').scrollTop,
                    outerScroll: document.querySelector('#page-scroll').scrollTop,
                    documentScroll: window.scrollY
                })""") == before, (engine, tab, height, offset)
                if height == 500:
                    assert page.evaluate("""() => {const toolbar=document.querySelector('.messages-search-float').getBoundingClientRect();const port=document.querySelector('#page-scroll').getBoundingClientRect();return toolbar.bottom <= port.bottom && port.bottom <= 501 && toolbar.bottom >= port.bottom-12;}"""), (engine, page.locator('.messages-search-float').bounding_box())
            field.blur()
        # A recipient editor is inside the independently scrolling inbox,
        # not the fixed search toolbar. Reveal it locally after resizing.
        page.evaluate("""() => {
            const form=document.createElement('form');
            form.className='panel v2-form';
            form.innerHTML='<label class="field">Recipient display name, email or phone<input id="recipient" data-live-member-search></label><p class="member-lookup-status">Finding members…</p><div id="matches" class="messages-list"></div><button type="button">Find recipient</button>';
            document.querySelector('.messages-inbox-content').append(form);
            form.querySelector('input').focus({preventScroll:true});
            visualViewport.height=360;visualViewport.offsetTop=65;
            visualViewport.dispatchEvent(new Event('resize'));
        }""")
        page.wait_for_function("""() => {
            const input=document.querySelector('#recipient').getBoundingClientRect();
            const port=document.querySelector('.messages-inbox-content').getBoundingClientRect();
            const bar=document.querySelector('.messages-search-float').getBoundingClientRect();
            return input.top>=port.top && input.bottom<=port.bottom+1 &&
                input.bottom<=bar.top && bar.bottom>=visualViewport.offsetTop+visualViewport.height-12 &&
                window.scrollY===0 && document.querySelector('#page-scroll').scrollTop===0;
        }""")
        # Results arriving after the keyboard opens must move the field to the
        # top, rather than expanding the form below the keyboard.
        page.evaluate("""() => {
            const field=document.querySelector('#recipient');
            document.querySelector('.member-lookup-status').textContent='Choose the intended recipient:';
            document.querySelector('#matches').innerHTML='<button type="button" style="height:60px" class="messages-item recipient-match">Member result</button>'.repeat(12);
            ACSViewport.revealMemberSearch(field);
        }""")
        page.wait_for_function("""() => {
            const field=document.querySelector('#recipient'),label=field.closest('label').getBoundingClientRect();
            const port=document.querySelector('.messages-inbox-content').getBoundingClientRect();
            const result=document.querySelector('#matches button').getBoundingClientRect();
            return label.top>=port.top+6 && label.top<=port.top+10 && result.bottom<=port.bottom &&
                document.activeElement===field && window.scrollY===0;
        }""")
        # The remaining matches can be scrolled; identical viewport reports
        # must not force the user back to the field.
        page.locator('.messages-inbox-content').evaluate('(port)=>port.scrollTop+=180')
        scrolled=page.locator('.messages-inbox-content').evaluate('(port)=>port.scrollTop')
        page.evaluate("visualViewport.dispatchEvent(new Event('resize'))")
        page.wait_for_timeout(100)
        assert page.locator('.messages-inbox-content').evaluate('(port)=>port.scrollTop')==scrolled
        browser.close()
        print(engine, 'All, Direct and Groups inbox viewport checks passed')
