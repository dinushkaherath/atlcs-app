"""Check Messages inbox header actions at mobile and desktop widths."""
import os
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

base = os.environ['ATLCS_TEST_URL'].rstrip('/')
assert urlsplit(base).hostname in {'127.0.0.1', 'localhost'}, 'Use an isolated preview'
token = os.environ['ATLCS_TEST_SESSION']

with sync_playwright() as playwright:
    for engine in ('chromium', 'webkit'):
        browser = getattr(playwright, engine).launch()
        context = browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
        context.add_cookies([{'name': 'acs_account', 'value': token, 'url': base}])
        context.add_init_script("localStorage.setItem('atlcs:welcome-guide-seen','1');localStorage.setItem('atlcs:browser-setup-opt-out','1');")
        page = context.new_page()
        page.goto(base + '/#messages')
        header = page.locator('.messages-inbox .messages-header')
        expect(header.get_by_role('heading', name='Messages', exact=True)).to_be_visible()
        admins = header.get_by_role('link', name='Message admins', exact=True)
        attachments = header.get_by_role('link', name='All attachments', exact=True)
        expect(admins).to_have_text('Message admins')
        expect(admins).to_have_attribute('title', 'Message admins')
        expect(attachments).to_have_attribute('title', 'All attachments')
        for width in (320, 360, 390, 430, 760, 1200):
            page.set_viewport_size({'width': width, 'height': 844})
            for scale in (1, 1.3):
                page.evaluate("scale=>document.documentElement.style.setProperty('--app-text-scale',scale)", scale)
                assert header.evaluate("""header=>{
                  const [title,actions]=header.children;
                  const [a,b]=actions.children;
                  const boxes=[title,a,b].map(el=>el.getBoundingClientRect());
                  const center=box=>box.top+box.height/2;
                  return header.scrollWidth<=header.clientWidth+1 &&
                    boxes[0].right<=boxes[1].left && boxes[1].right<boxes[2].left &&
                    boxes.every(box=>Math.abs(center(box)-center(boxes[0]))<=1) &&
                    boxes.slice(1).every(box=>box.width>=44&&box.height>=44) &&
                    boxes[2].width<=45 && a.scrollWidth<=a.clientWidth+1;
                }"""), f'{engine}: overflow or misaligned header at {width}px, scale {scale}'
        page.set_viewport_size({'width': 390, 'height': 844})
        page.get_by_role('button', name='Groups', exact=True).click()
        expect(admins).to_be_visible()
        expect(attachments).to_be_visible()
        admins.click()
        expect(page.get_by_role('heading', name='Message admins', exact=True)).to_be_visible()
        page.goto(base + '/#messages')
        expect(attachments).to_be_visible()
        attachments.click()
        expect(page.get_by_role('heading', name='All attachments', exact=True)).to_be_visible()
        print(engine, 'compact inline Messages header and both destinations passed', flush=True)
        context.close()
        browser.close()
