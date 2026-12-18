"""Local isolated acceptance for account devices and optional authenticator MFA."""
import os,uuid,time,hmac,hashlib,struct,base64
from playwright.sync_api import sync_playwright,expect
base=os.environ.get('ATLCS_TEST_URL','http://127.0.0.1:4291').rstrip('/')
assert base.startswith('http://127.0.0.1:')
engine=os.environ.get('ATLCS_TEST_ENGINE','chromium')
def totp(secret):
    counter=int(time.time())//30
    mac=hmac.new(base64.b32decode(secret),struct.pack('>Q',counter),hashlib.sha1).digest();offset=mac[-1]&15
    return str((int.from_bytes(mac[offset:offset+4],'big')&0x7fffffff)%1000000).zfill(6)
with sync_playwright() as w:
    b=w.chromium.launch(channel='chrome',headless=True) if engine=='chromium' else w.webkit.launch()
    def context():
        ctx=b.new_context(viewport={'width':390,'height':844});ctx.add_init_script("localStorage.setItem('atlcs:welcome-guide-seen','1');localStorage.setItem('atlcs:browser-setup-opt-out','1')");return ctx
    main=context();email=uuid.uuid4().hex+'@example.test';password='Fixture-'+uuid.uuid4().hex
    r=main.request.post(base+'/api/auth/register',data={'email':email,'password':password,'name':'Security fixture'});assert r.status==201
    other=context();assert other.request.post(base+'/api/auth/sign-in',data={'email':email,'password':password}).status==200
    page=main.new_page();page.goto(base+'/#profile',wait_until='domcontentloaded')
    page.get_by_text('Signed-in devices and activity',exact=True).click()
    expect(page.get_by_text('This session',exact=False)).to_be_visible()
    page.get_by_role('button',name='Sign out this device').click()
    prompt=page.locator('dialog[data-action-dialog] input[type=password]');expect(prompt).to_be_visible();prompt.fill(password)
    page.get_by_role('button',name='Sign out device',exact=True).click()
    expect(page.get_by_role('button',name='Sign out this device')).to_have_count(0)
    assert other.request.get(base+'/api/auth/devices').status==401
    page.get_by_text('Two-factor authentication',exact=True).click()
    page.get_by_role('button',name='Set up authenticator').click();expect(prompt).to_be_visible();prompt.fill(password)
    page.get_by_role('button',name='Continue',exact=True).click()
    expect(page.get_by_role('heading',name='Add ACS to your authenticator')).to_be_visible()
    secret=page.locator('[data-mfa-content] code').inner_text()
    page.get_by_label('Six-digit code').fill(totp(secret));page.get_by_role('button',name='Enable two-factor authentication').click()
    expect(page.get_by_role('heading',name='Save your recovery codes')).to_be_visible()
    codes=page.locator('[data-mfa-content] code').all_text_contents();assert len(codes)==8
    page.get_by_role('button',name='I have saved the codes').click();expect(page.get_by_text('Enabled',exact=True)).to_be_visible()
    fresh=context();sp=fresh.new_page();sp.goto(base+'/#profile',wait_until='domcontentloaded')
    sp.get_by_label('Email address').fill(email);sp.get_by_label('Password',exact=True).fill(password)
    sp.get_by_role('button',name='Sign in',exact=True).last.click()
    field=sp.get_by_label('Authenticator or recovery code');expect(field).to_be_visible();field.fill(codes[0])
    sp.get_by_role('button',name='Verify and sign in').click()
    expect(sp.get_by_text(email,exact=True)).to_be_visible(timeout=20000)
    assert fresh.request.get(base+'/api/auth/devices').status==200
    assert main.request.get(base+'/api/account-mfa/status').json()['recoveryRemaining']==7
    push=sp.locator('dialog[data-sign-in-push-prompt]');
    if push.is_visible(): push.get_by_role('button',name='Not now').click()
    sp.get_by_text('Signed-in devices and activity',exact=True).click()
    sp.get_by_role('button',name='Sign out this device').click()
    sp.locator('dialog[data-action-dialog] input[type=password]').fill(password)
    sp.get_by_role('button',name='Sign out device',exact=True).click()
    step=sp.locator('dialog[data-action-dialog] input[name=response]');expect(step).to_be_visible();step.fill(codes[1])
    sp.get_by_role('button',name='Verify and continue').click()
    expect(sp.get_by_role('button',name='Sign out this device')).to_have_count(0)
    assert main.request.get(base+'/api/auth/devices').status==401
    print(engine+' mobile: device list/revoke, masked password setup, authenticator enrollment, recovery-code sign-in passed.')
    b.close()
