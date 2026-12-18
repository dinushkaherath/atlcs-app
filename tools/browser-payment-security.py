"""Verify the payment reauthentication gate with a local sandbox account only."""
import json, os
from playwright.sync_api import sync_playwright,expect
base=os.environ.get('ATLCS_TEST_URL','http://127.0.0.1:4189').rstrip('/')
assert base.startswith('http://127.0.0.1:')
pilot=json.load(open('.preview/payments/pilot.json'))
engine=os.environ.get('ATLCS_TEST_ENGINE','chromium')
with sync_playwright() as w:
    browser=w.chromium.launch(channel='chrome',headless=True) if engine=='chromium' else w.webkit.launch()
    ctx=browser.new_context(viewport={'width':390,'height':844})
    ctx.add_init_script("localStorage.setItem('atlcs:welcome-guide-seen','1');localStorage.setItem('atlcs:browser-setup-opt-out','1')")
    ctx.add_cookies([{'name':x.split('=',1)[0],'value':x.split('=',1)[1],'url':base} for x in pilot['cookie'].split('; ')])
    r=ctx.request.post(base+'/api/payment-security/lock');assert r.status==200
    page=ctx.new_page();page.goto(base+'/#finance',wait_until='domcontentloaded')
    field=page.locator('dialog[data-action-dialog] input[type=password]')
    expect(field).to_be_visible(timeout=15000)
    field.fill(pilot['password'])
    page.get_by_role('button',name='Unlock payment tools').click()
    expect(page.get_by_role('heading',name='Transactions',exact=True)).to_be_visible(timeout=15000)
    page.get_by_role('button',name='Security history').click()
    expect(page.get_by_role('heading',name='Payment security history')).to_be_visible()
    expect(page.get_by_text('unlock',exact=True).first).to_be_visible()
    page.get_by_role('button',name='Close',exact=True).last.click()
    page.get_by_role('button',name='Lock payment tools').click()
    expect(page.get_by_role('heading',name='Payment readiness',exact=True)).to_be_visible()
    assert ctx.request.get(base+'/api/finance').status==428
    page.goto(base+'/#finance',wait_until='domcontentloaded');expect(field).to_be_visible()
    page.get_by_role('button',name='Cancel',exact=True).last.click()
    expect(page.get_by_text('Payment tools remain locked.',exact=False).first).to_be_visible()
    assert ctx.request.get(base+'/api/finance').status==428
    print(engine+' sandbox: masked password confirmation, protected Finance, audit, lock and cancel passed.')
    browser.close()
