"""Verify live member lookups in the three pickers on an isolated local preview."""
import os
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4
from playwright.sync_api import expect, sync_playwright

base=os.environ['ATLCS_TEST_URL'].rstrip('/')
assert urlsplit(base).hostname in {'127.0.0.1','localhost'}
token=os.environ['ATLCS_LOOKUP_SESSION']
name=os.environ['ATLCS_LOOKUP_MEMBER_NAME']
partial=name[:1]


def exercise(browser,engine):
    context=browser.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True)
    context.add_cookies([{'name':'acs_account','value':token,'url':base}])
    context.route('**/api/songbase-library**',lambda route:route.fulfill(status=503,content_type='application/json',body='{"error":"Isolated fixture"}'))
    # Browser automation cannot summon the native iOS keyboard. Simulate the
    # same visual viewport resize and pan while exercising the actual routes.
    context.add_init_script("""(() => {
        const viewport=new EventTarget();
        viewport.height=innerHeight;viewport.width=innerWidth;viewport.offsetTop=0;viewport.offsetLeft=0;
        Object.defineProperty(window,'visualViewport',{value:viewport});
    })()""")
    page=context.new_page()
    page.set_default_timeout(10000)

    def open_page(route):
        page.goto(base+'/#'+route,wait_until='domcontentloaded')
        setup=page.get_by_role('dialog',name='Set up ACS on this device')
        try:
            setup.wait_for(state='visible',timeout=1800)
            setup.get_by_role('checkbox').check()
            setup.get_by_role('button',name='Got it').click()
        except Exception:
            if setup.is_visible():
                raise

    def keyboard(height=370, offset=35):
        page.evaluate("""([height,offset])=>{
            visualViewport.height=height;visualViewport.offsetTop=offset;
            visualViewport.dispatchEvent(new Event('resize'));
        }""",[height,offset])

    def visible_match(query,match):
        # A DOM-visible result may still be clipped below the inbox toolbar,
        # dialog, or visual viewport. Check the actual visible scrollport.
        page.wait_for_function("""([field,match])=>{
            const f=field.getBoundingClientRect(),r=match.getBoundingClientRect();
            const port=field.closest('dialog[open],.messages-inbox-content,#page-scroll').getBoundingClientRect();
            const top=Math.max(port.top,visualViewport.offsetTop);
            const bottom=Math.min(port.bottom,visualViewport.offsetTop+visualViewport.height);
            return document.activeElement===field && f.top>=top-1 && f.bottom<=bottom+1 &&
                r.top>=top-1 && r.bottom<=bottom+1 && window.scrollY===0;
        }""",arg=[query.element_handle(),match.element_handle()])

    open_page('messages')
    page.get_by_role('button',name='Direct',exact=True).click()
    page.get_by_role('button',name='New message').click()
    recipient=page.locator('input[name=recipient]')
    # Reproduce a form located after a substantial conversation history.
    page.locator('[data-direct-history]').evaluate("""history=>{
        const spacer=document.createElement('div');spacer.style.height='600px';history.prepend(spacer);
    }""")
    recipient.focus()
    keyboard()
    recipient.fill(partial)
    direct_match=page.locator('[data-recipient-matches] button').filter(has_text=name)
    expect(direct_match).to_be_visible()
    visible_match(recipient,direct_match)
    recipient.fill('')
    expect(page.locator('[data-recipient-name]')).to_be_empty()
    recipient.fill(name)
    expect(direct_match).to_be_visible()
    visible_match(recipient,direct_match)
    direct_match.click()
    keyboard(844,0)
    expect(page.locator('[data-recipient-name]')).to_contain_text('Recipient: '+name)
    recipient.fill('')
    page.get_by_role('button',name='New message').click()

    open_page('new-group/chat')
    query=page.locator('[data-group-lookup]')
    query.focus()
    keyboard()
    query.fill(partial)
    match=page.locator('[data-group-matches] button').filter(has_text=name)
    expect(match).to_be_visible()
    visible_match(query,match)
    query.fill(name)
    expect(match).to_be_visible()
    query.press('Enter')
    expect(match).to_be_focused()
    match.press('Enter')
    keyboard(844,0)
    expect(page.locator('[data-group-selected]')).to_contain_text(name)
    expect(query).to_have_value('')
    expect(page.locator('[data-group-matches] button')).to_have_count(0)
    page.locator('[data-group-selected] button').click()

    group=context.request.post(base+'/api/groups',data={'title':'Lookup fixture '+uuid4().hex[:8]})
    assert group.ok,group.text()
    open_page('messages/'+group.json()['id'])
    page.get_by_role('button',name='Add a group member').click()
    dialog=page.get_by_role('dialog',name='Add a group member')
    query=dialog.locator('[data-group-lookup]')
    keyboard()
    query.fill(partial)
    match=dialog.locator('[data-group-matches] button').filter(has_text=name)
    expect(match).to_be_visible()
    visible_match(query,match)
    match.click()
    keyboard(844,0)
    expect(dialog.locator('[data-group-selected]')).to_contain_text(name)
    expect(dialog.get_by_role('button',name='Add member',exact=True)).to_be_enabled()
    dialog.get_by_role('button',name='Add member',exact=True).click()
    expect(dialog).not_to_be_visible()

    open_page('new-glimmer')
    page.locator('input[name=album]').set_input_files(Path('public/assets/acs-icon.png'))
    caption=page.locator('textarea[name=caption]')
    expect(caption).to_be_visible()
    caption.focus()
    keyboard()
    caption.fill('@'+partial)
    mention=page.locator('.chat-mention-options button').filter(has_text=name)
    expect(mention).to_be_visible()
    visible_match(caption,mention)
    caption.fill('')
    query=page.locator('[data-tag-query]')
    expect(query).to_be_visible()
    query.fill(partial)
    match=page.locator('[data-tag-matches] button').filter(has_text=name)
    expect(match).to_be_visible()
    visible_match(query,match)
    query.fill(name)
    expect(match).to_be_visible()
    visible_match(query,match)
    match.click()
    keyboard(844,0)
    expect(page.locator('[data-tagged]')).to_contain_text(name)
    expect(query).to_have_value('')
    expect(page.locator('[data-tag-matches] button')).to_have_count(0)
    print('PASS',engine,'live direct, new group, add-member and Glimmer tag lookups',flush=True)
    context.close()


with sync_playwright() as p:
    for engine in ('chromium','webkit'):
        browser=getattr(p,engine).launch()
        try:
            exercise(browser,engine)
        finally:
            browser.close()
