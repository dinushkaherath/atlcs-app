"""Verify the independent online repair page against an isolated preview."""
import os
from uuid import uuid4
from playwright.sync_api import expect, sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4178').rstrip('/')
assert base.startswith('http://127.0.0.1:'), 'Run against an isolated local preview.'

with sync_playwright() as playwright:
    for engine in os.environ.get('ATLCS_STARTUP_BROWSERS', 'chromium,webkit').split(','):
        browser = getattr(playwright, engine).launch()
        context = browser.new_context(**playwright.devices['iPhone 13'])
        context.add_init_script("Object.defineProperty(navigator, 'standalone', {get: () => true});")
        email = f'repair-{uuid4().hex}@example.test'
        password = f'Fixture-{uuid4().hex}'
        assert context.request.post(base + '/api/auth/register', data={
            'email': email, 'password': password, 'name': 'Repair fixture'
        }).status == 201
        page = context.new_page()
        page.goto(base + '/#profile', wait_until='domcontentloaded')
        expect(page.locator('[data-account]').get_by_text(email, exact=True)).to_be_visible(timeout=15000)
        page.wait_for_function("() => navigator.serviceWorker.controller?.state === 'activated'", timeout=30000)
        page.evaluate("""async () => {
          const {storageId}=await fetch('/api/profile').then(r=>r.json());
          localStorage.setItem('atlcs:account:'+storageId+':chat-draft:fixture', JSON.stringify({body:'Preserve this draft'}));
          const data=await caches.open('atlcs-device-data-v1');
          await data.put('/fixture', new Response('Preserve offline data'));
          const version=new URL(navigator.serviceWorker.controller.scriptURL).searchParams.get('v');
          const shell=await caches.open('atlcs-static-'+version);
          await shell.put('/ui.js', new Response('invalid cached module', {headers:{'Content-Type':'text/javascript'}}));
        }""")
        page.goto(base + '/recover.html', wait_until='domcontentloaded')
        expect(page.get_by_role('heading', name='Repair ACS')).to_be_visible()
        page.get_by_role('button', name='Repair app files').click()
        expect(page.locator('[data-account]').get_by_text(email, exact=True)).to_be_visible(timeout=20000)
        assert page.evaluate("""async () => {
          const {storageId}=await fetch('/api/profile').then(r=>r.json());
          const preserved=await (await caches.open('atlcs-device-data-v1')).match('/fixture');
          return JSON.parse(localStorage.getItem('atlcs:account:'+storageId+':chat-draft:fixture')).body==='Preserve this draft' && await preserved.text()==='Preserve offline data';
        }""")
        expect(page).to_have_url(base + '/#profile')
        print(f'PASS {engine}: independent shell repair preserves sign-in, chat draft and offline data', flush=True)
        browser.close()
