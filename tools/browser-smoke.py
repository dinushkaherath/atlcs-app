"""Optional browser smoke test. Install: python3 -m pip install playwright; python3 -m playwright install chromium. Start npm run preview separately.

Signed-out visitors only see the sign-in screen, so the app is browsed with a
freshly registered (signed-in, not yet community-approved) preview account."""
from datetime import datetime, timezone
import os
import uuid
from playwright.sync_api import expect, sync_playwright
base=os.environ.get('ATLCS_TEST_URL','http://127.0.0.1:4178').rstrip('/')
routes=['home','bible','songs','media','more','groups','events','notifications','profile','history','downloads','new-glimmer','messages','direct-message','glimmers']
primary=['Home','Hear','Read','Sing','More']
primary_hashes=['#home','#media','#bible','#songs','#more']
with sync_playwright() as p:
    engine=os.environ.get('ATLCS_BROWSER','chromium')
    browser=getattr(p,engine).launch()
    # The signed-out entry screen has no app navigation and no setup dialog.
    entry=browser.new_page()
    entry.goto(base+'/#home',wait_until='domcontentloaded')
    entry.get_by_role('heading',name='Atlanta Christian Students').wait_for()
    assert entry.get_by_role('navigation',name='Main navigation').is_hidden()
    assert entry.get_by_role('dialog',name='Set up ACS on this device').count()==0 or entry.get_by_role('dialog',name='Set up ACS on this device').is_hidden()
    entry.close()
    api=p.request.new_context(base_url=base)
    registered=api.post('/api/auth/register',data={'name':'Smoke Fixture','email':uuid.uuid4().hex+'@example.test','password':'SmokeFixture123!'})
    assert registered.ok, registered.text()
    signed_in=api.storage_state()
    for width,height in [(320,740),(375,812),(390,844),(414,896),(430,932),(768,1024),(1440,900)]:
        context=browser.new_context(
            viewport={'width':width,'height':height},is_mobile=width<768,has_touch=width<768,
            color_scheme='dark' if width in (375,414,768,1440) else 'light',
            locale='en-US',timezone_id='America/New_York',storage_state=signed_in,
        )
        # The separate offline acceptance run exercises successful Songbase synchronization.
        context.route('**/api/songbase-library**',lambda route: route.fulfill(status=503,content_type='application/json',body='{"error":"Offline fixture"}'))
        page=context.new_page();errors=[]
        page.set_default_timeout(10000)
        page.on('pageerror',lambda error:errors.append(str(error)))
        page.clock.install(time=datetime(2026,12,2,4,59,30,tzinfo=timezone.utc))
        response=page.goto(base+'/#home',wait_until='domcontentloaded')
        assert "script-src 'self'" in response.headers.get('content-security-policy','')
        setup=page.get_by_role('dialog',name='Set up ACS on this device')
        setup.get_by_text('Turn on notifications',exact=True).wait_for()
        opt_out=setup.get_by_role('checkbox')
        assert not opt_out.is_checked()
        opt_out.check()
        setup.get_by_role('button',name='Got it').click()
        setup.wait_for(state='hidden')
        # The Home photo shows a compact weekday/date and local time.
        clock=page.locator('time.home-welcome-clock')
        assert 'Tue, Dec 1' in clock.text_content() and '11:59 PM' in clock.text_content(), clock.text_content()
        assert page.get_by_role('heading',name='Good evening.').is_visible()
        page.clock.fast_forward(60_000)
        assert 'Wed, Dec 2' in clock.text_content() and '12:00 AM' in clock.text_content(), clock.text_content()
        assert page.get_by_role('heading',name='Good morning.').is_visible()
        nav=page.get_by_role('navigation',name='Main navigation')
        assert nav.count()==1 and nav.is_visible()
        assert abs(nav.bounding_box()['y'] + nav.bounding_box()['height'] - height) <= 1
        assert nav.locator('a').all_text_contents()==primary
        assert nav.locator('a').evaluate_all("(links)=>links.map(a=>a.getAttribute('href'))")==primary_hashes
        nav.get_by_role('link',name='Hear').press('Enter')
        assert page.locator('#main').evaluate('(el)=>document.activeElement===el')
        assert page.evaluate('location.hash')=='#media'
        page.go_back()
        page.locator('body[data-page="home"]').wait_for()
        page.go_forward()
        page.locator('body[data-page="media"]').wait_for()
        gated={'groups','messages','direct-message','glimmers','new-glimmer'}
        for route in routes:
            page.evaluate('(route)=>location.hash=route',route)
            if route in gated:
                page.get_by_role('heading',name='Community access').wait_for()
            else:
                page.locator(f'body[data-page="{route}"]').wait_for()
            page.locator('#view > div:not([hidden])').first.wait_for(state='visible')
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'),f'Horizontal overflow: {width}px #{route}'
            # Same-origin pages (Privacy Policy, Terms of Service) are not outbound.
            outbound=page.evaluate('()=>[...document.querySelectorAll(\'a[href]:not([href^="#"]):not([data-more-links] a)\')].map(a=>a.href).filter(href=>new URL(href).origin!==location.origin)')
            assert not outbound, f'Outbound link: #{route} {outbound}'
            if route=='more':
                # Signed-in accounts see My Library first; the managed list starts with Find Small Groups.
                expect(page.locator('#view a.list-row').first).to_have_attribute('href','#library')
                managed=page.locator('#view a.list-row:not([href="#library"])').first
                expect(managed).to_have_text('Find Small Groups')
                expect(managed).to_have_attribute('href','#groups')
            if route=='profile':
                assert page.get_by_role('heading',name='Giving',exact=True).count()==0
            if route in ('history','groups','profile'):
                expected={'history':'#media','groups':'#more','profile':None}[route]
                current=nav.locator('[aria-current="page"]')
                assert (current.get_attribute('href') if current.count() else None)==expected
        page.evaluate('location.hash="home"')
        page.locator('body[data-page="home"]').wait_for()
        # Check shell positioning and reserved space, then scroll a long page.
        assert page.locator('.topbar').evaluate('(el)=>getComputedStyle(el).position') == 'sticky'
        assert page.locator('.topbar').bounding_box()['height'] <= page.locator('#main').bounding_box()['y'] + 1
        page.evaluate("""() => {const spacer=document.createElement('div');spacer.id='sticky-header-test-spacer';spacer.style.height='200vh';document.querySelector('#main').append(spacer);document.getElementById("page-scroll").scrollTo(0,400)}""")
        assert page.evaluate('document.getElementById("page-scroll").scrollTop >= 399')
        assert abs(page.locator('.topbar').bounding_box()['y']) <= 1, f'Header scrolled away at {width}px'
        if width <= 760:
            page.evaluate('location.hash="profile"')
            hand = page.get_by_label('Preferred hand')
            hand.select_option('left')
            assert nav.get_by_role('link',name='More').bounding_box()['x'] < width / 2
            for route in ['home','bible','songs','media','events','more']:
                page.evaluate('(route)=>location.hash=route',route)
                page.locator(f'body[data-page="{route}"]').wait_for()
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'),f'Left-handed layout overflow: {width}px #{route}'
            page.evaluate('location.hash="profile"')
            hand.select_option('right')
            page.evaluate('location.hash="home"')
            page.locator('body[data-page="home"]').wait_for()
            footer_position = """() => {
                const viewport = window.visualViewport;
                return [document.querySelector('#mobile-nav').getBoundingClientRect().bottom,
                        document.querySelector('.shell').getBoundingClientRect().bottom];
            }"""
            assert nav.evaluate('(el) => getComputedStyle(el).transform') == 'none'
            for scroll_top in [0, 450, 800, 300, 0]:
                assert page.evaluate('top => { document.getElementById("page-scroll").scrollTo(0, top); return document.getElementById("page-scroll").scrollTop; }', scroll_top) == scroll_top
                actual, expected = page.evaluate(footer_position)
                assert abs(actual - expected) <= 1, f'Footer scrolled away at {width}px and {scroll_top}px'
            page.evaluate("""() => {
                const viewport = window.visualViewport;
                Object.defineProperties(viewport, {
                    height: {value: viewport.height - 74, configurable: true},
                    offsetTop: {value: 20, configurable: true}
                });
                viewport.dispatchEvent(new Event('resize'));
            }""")
            actual, expected = page.evaluate(footer_position)
            assert abs(actual - expected) <= 1, f'Footer detached when the visible bottom moved at {width}px'
            page.evaluate("""() => {
                const viewport = window.visualViewport;
                Object.defineProperty(viewport, 'offsetTop', {value: -40, configurable: true});
                viewport.dispatchEvent(new Event('scroll'));
            }""")
            actual, expected = page.evaluate(footer_position)
            assert abs(actual - expected) <= 1, f'Footer followed the elastic scroll offset at {width}px'
            page.evaluate("""() => {
                const viewport = window.visualViewport;
                delete viewport.height;
                delete viewport.offsetTop;
                viewport.dispatchEvent(new Event('resize'));
            }""")
        page.evaluate("document.querySelector('#sticky-header-test-spacer').remove();document.getElementById('page-scroll').scrollTo(0,0)")
        assert 'maximum-scale=1' in page.locator('meta[name=viewport]').get_attribute('content')
        session=os.environ.get('ATLCS_TEST_APPROVED_SESSION') or os.environ.get('ATLCS_TEST_VERIFIED_SESSION')
        if session:
            context.add_cookies([{'name':'acs_account','value':session,'url':base}])
            page.reload(wait_until='domcontentloaded')
            for route,heading in [('groups','Small Groups'),('messages','Messages'),('glimmers','Glimmers')]:
                page.evaluate('(route)=>location.hash=route',route)
                if route=='glimmers':
                    # An empty feed opens the composer directly.
                    page.locator('body:is([data-page="glimmers"],[data-page="new-glimmer"],[data-page="glimmers-feed"])').wait_for()
                    if page.locator('body').get_attribute('data-page')!='glimmers-feed':
                        assert not page.locator('.topbar').is_visible()
                else:
                    page.locator(f'body[data-page="{route}"]').wait_for()
                    page.get_by_role('heading',name=heading,exact=True).wait_for()
                    assert nav.locator('[aria-current="page"]').get_attribute('href')=='#more'
            page.evaluate('location.hash="new-glimmer"')
            page.locator('body[data-page="new-glimmer"]').wait_for()
            assert not page.locator('.topbar').is_visible(), 'Header should be hidden in Glimmers composer'
            assert page.locator('.shell').evaluate('(el)=>getComputedStyle(el).paddingTop') == '0px'
            page.evaluate('location.hash="profile"')
            page.get_by_text('Account security and data',exact=True).click()
            page.get_by_label('Current password').fill('synthetic-only')
            delete=page.get_by_role('button',name='Delete account',exact=True)
            delete.focus()
            delete.click()
            confirmation=page.get_by_role('dialog')
            confirmation.wait_for()
            assert confirmation.get_by_role('button',name='Delete account',exact=True).is_disabled()
            confirmation.get_by_label('Type DELETE to confirm').fill('DELETE')
            assert confirmation.get_by_role('button',name='Delete account',exact=True).is_enabled()
            confirmation.get_by_role('button',name='Cancel').click()
            page.locator('dialog[data-action-dialog]').wait_for(state='detached')
            assert delete.evaluate('(el)=>document.activeElement===el')

            name=page.get_by_label('Display name')
            name.fill('Unsaved profile name')
            history_length=page.evaluate('history.length')
            more=nav.get_by_role('link',name='More')
            more.click()
            confirmation=page.get_by_role('dialog',name='Leave this page and discard unsaved changes?')
            confirmation.wait_for()
            assert page.evaluate('location.hash')=='#profile'
            confirmation.get_by_role('button',name='Cancel').click()
            confirmation.wait_for(state='detached')
            assert name.input_value()=='Unsaved profile name'
            assert page.evaluate('history.length')==history_length
            more.click()
            confirmation.get_by_role('button',name='Discard changes').click()
            page.locator('body[data-page="more"]').wait_for()
            assert page.evaluate('history.length')==history_length+1
        admin=os.environ.get('ATLCS_TEST_ADMIN_SESSION')
        if admin:
            context.add_cookies([{'name':'acs_account','value':admin,'url':base}])
            page.reload(wait_until='domcontentloaded')
            page.evaluate('location.hash="admin"')
            page.get_by_role('heading',name='Admin Panel').wait_for()
            admin_nav=page.get_by_role('navigation',name='Admin sections')
            admin_nav.get_by_role('button',name='Members').click()
            page.get_by_role('heading',name='Pending requests').wait_for()
            admin_nav.get_by_role('button',name='Backups').click()
            page.get_by_text('No successful backup has been reported.').wait_for()
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
        page.evaluate('location.hash="home"')
        page.locator('body[data-page="home"]').wait_for()
        page.get_by_role('button',name='Search the app').click()
        assert page.locator('#search-dialog').is_visible()
        page.locator('#hub-search').fill('Free Ebooks')
        page.locator('#hub-results a[href="#ebooks"]').wait_for()
        page.keyboard.press('Escape')
        page.locator('#search-dialog').wait_for(state='hidden')
        page.get_by_role('button',name='Search the app').click()
        page.get_by_role('button',name='Close search').click()
        # The dialog may still be animating closed when the click returns.
        expect(page.locator('#search-dialog')).to_be_hidden()
        assert not errors, errors
        context.close();print(f'PASS {engine} {width}x{height}',flush=True)
    if not (os.environ.get('ATLCS_TEST_APPROVED_SESSION') or os.environ.get('ATLCS_TEST_VERIFIED_SESSION')):
        print('Set ATLCS_TEST_APPROVED_SESSION to a local approved test account session to cover community-approved views.')
    browser.close()
