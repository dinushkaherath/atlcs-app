"""Exercise private admin conversations with unapproved accounts and two admins."""
import os
from uuid import uuid4
from playwright.sync_api import sync_playwright, expect

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4294').rstrip('/')
assert base.startswith('http://127.0.0.1:')
key = os.environ['ATLCS_PREVIEW_ADMIN_KEY']

with sync_playwright() as p:
    def register(name):
        ctx = p.request.new_context(base_url=base)
        email = f'admin-messages-{uuid4().hex}@example.test'
        response = ctx.post('/api/auth/register', data={'email':email,'name':name,'password':f'Test-{uuid4().hex}'})
        assert response.status == 201, response.text()
        return ctx, email
    user, _ = register('Unapproved user')
    admin, _ = register('First admin')
    second, email = register('Second admin')
    response = admin.post('/api/admin/setup', data={'key':key})
    assert response.ok, response.text()
    response = admin.put('/api/admin/roles', data={'email':email,'role':'administrator','assign':True})
    assert response.ok, response.text()
    for engine in ('chromium','webkit'):
        browser = getattr(p,engine).launch()
        def open_page(account,route):
            ctx=browser.new_context(storage_state=account.storage_state(),viewport={'width':390,'height':844})
            ctx.add_init_script("""localStorage.setItem('atlcs:welcome-guide-seen','1');localStorage.setItem('atlcs:browser-setup-opt-out','1');""")
            page=ctx.new_page()
            page.goto(base+'/'+route)
            return ctx,page
        u, page = open_page(user,'#admin-messages')
        body = f'Question {engine}'
        page.get_by_role('textbox',name='Message',exact=True).fill(body)
        page.get_by_role('button',name='Send message',exact=True).click()
        expect(page.get_by_text(body,exact=True)).to_be_visible()
        a, ap = open_page(admin,'#admin/messages')
        ap.get_by_role('link').filter(has_text=body).click()
        expect(ap.get_by_text(body,exact=True)).to_be_visible()
        assert not ap.get_by_role('checkbox',name='Reveal my display name in this reply').is_checked()
        anon=f'Anonymous {engine}'
        ap.get_by_role('textbox',name='Message',exact=True).fill(anon)
        ap.get_by_role('button',name='Send message',exact=True).click()
        expect(ap.get_by_text(anon,exact=True)).to_be_visible()
        thread=ap.url.split('#')[1]
        b,bp=open_page(second,'#'+thread)
        expect(bp.get_by_text(anon,exact=True)).to_be_visible()
        named=f'Named {engine}'
        bp.get_by_role('checkbox',name='Reveal my display name in this reply').check()
        bp.get_by_role('textbox',name='Message',exact=True).fill(named)
        bp.get_by_role('button',name='Send message',exact=True).click()
        expect(bp.get_by_text(named,exact=True)).to_be_visible()
        expect(bp.get_by_role('checkbox',name='Reveal my display name in this reply')).not_to_be_checked()
        page.get_by_role('button',name='Refresh',exact=True).click()
        expect(page.get_by_text(anon,exact=True)).to_be_visible()
        expect(page.get_by_text(named,exact=True)).to_be_visible()
        expect(page.get_by_text('First admin',exact=True)).to_have_count(0)
        expect(page.get_by_text('Second admin',exact=True).first).to_be_visible()
        for ctx in (u,a,b):ctx.close()
        browser.close()
        print(engine, 'admin messages passed')
