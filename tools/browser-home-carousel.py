"""Verify full-resolution Home rotation with isolated, delayed photo responses.

Signed-out visitors only see the sign-in screen, so Home is opened with a
freshly registered preview account."""
import base64
import os
import re
import uuid
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4178').rstrip('/')
assets = Path(__file__).resolve().parents[1] / 'public/assets'
full = (assets / 'acs-intro.jpg').read_bytes()
preview = 'data:image/jpeg;base64,' + base64.b64encode((assets / 'acs-intro-preview.jpg').read_bytes()).decode()
photos = [{'id': str(i), 'src': f'/api/home-photos/fixture-{i}', 'preview': preview} for i in range(4)]


def sized(index):
    return re.compile('^' + re.escape(photos[index]['src']) + r'\?w=(1280|2560)$')

with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        browser = getattr(p, engine).launch()
        api = p.request.new_context(base_url=base)
        registered = api.post('/api/auth/register', data={
            'name': 'Carousel Fixture', 'email': uuid.uuid4().hex + '@example.test', 'password': 'CarouselFixture123!'})
        assert registered.ok, registered.text()
        context = browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True,
                                      has_touch=True, service_workers='block', storage_state=api.storage_state())
        api.dispose()
        context.add_init_script('Math.random = () => 0.5')
        context.route('**/api/home-photos', lambda route: route.fulfill(json={'mode': 'carousel', 'photos': photos}))
        pending = {}
        loaded = set()
        def photo_request(route):
            # Home asks for a screen-sized copy (?w=1280 or 2560) of each uploaded photo.
            key = route.request.url.split('?', 1)[0].rsplit('-', 1)[-1]
            if key in loaded:
                route.fulfill(body=full, content_type='image/jpeg')
            else:
                pending[key] = route
        context.route('**/api/home-photos/fixture-*', photo_request)
        page = context.new_page()
        page.goto(base + '/#home')
        setup = page.get_by_role('dialog', name='Set up ACS on this device')
        setup.get_by_role('button', name='Got it').click()
        # The photo fading in is the last one; the previous photo is removed when the fade ends.
        image = page.locator('.home-welcome-photo').last
        opener = page.locator('[data-photo-open]')
        # Random value 0.5 shuffles four photos into the order 0, 3, 1, 2.
        expect(image).to_have_attribute('src', preview)
        assert '0' in pending and '3' not in pending
        loaded.add('0')
        pending.pop('0').fulfill(body=full, content_type='image/jpeg')
        expect(opener).to_be_enabled()
        expect(image).to_have_attribute('src', sized(0))
        # The next request starts before rotation, and the old full image
        # stays visible even after the seven-second countdown has elapsed.
        page.wait_for_timeout(1000)
        assert '3' in pending
        page.wait_for_timeout(6500)
        expect(image).to_have_attribute('src', sized(0))
        expect(opener).to_be_enabled()
        loaded.add('3')
        pending.pop('3').fulfill(body=full, content_type='image/jpeg')
        expect(image).to_have_attribute('src', sized(3))
        page.wait_for_timeout(300)
        assert '1' in pending, 'Rotation should preload the next shuffled photo.'
        loaded.add('1')
        pending.pop('1').fulfill(body=full, content_type='image/jpeg')
        # An already decoded next photo is shown directly on demand.
        opener.tap()
        page.get_by_role('button', name='Pause photo rotation').tap()
        page.get_by_role('button', name='Next photo').tap()
        expect(image).to_have_attribute('src', sized(1))
        expect(opener).to_be_enabled()
        page.wait_for_timeout(300)
        assert '2' in pending
        loaded.add('2')
        pending.pop('2').fulfill(body=full, content_type='image/jpeg')
        page.get_by_role('button', name='Next photo').tap()
        expect(image).to_have_attribute('src', sized(2))
        page.get_by_role('button', name='Next photo').tap()
        expect(image).to_have_attribute('src', sized(0))
        page.get_by_role('button', name='Previous photo').tap()
        expect(image).to_have_attribute('src', sized(2))
        page.wait_for_timeout(300)
        for route in pending.values():
            route.fulfill(body=full, content_type='image/jpeg')
        context.close()
        browser.close()
        print(f'{engine}: shuffled rotation, early preload, sharp slow transition, wraparound and manual next passed')
