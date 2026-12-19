"""Exercise mobile launch and service worker recovery against a local npm preview.

Signed-out visitors only see the sign-in screen, so the launch uses a freshly
registered preview account (its cookies are host-only, so they also apply to
the relay's port)."""
import http.client
import os
import uuid
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4178').rstrip('/')

upstream = urlsplit(base)
preview = base


class PreviewRelay(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.server.offline:
            return
        conn = http.client.HTTPConnection(upstream.hostname, upstream.port)
        try:
            # Forward the request headers so the account cookie reaches the preview.
            headers = {key: value for key, value in self.headers.items()
                       if key.lower() not in ('host', 'connection', 'accept-encoding')}
            conn.request('GET', self.path, headers=headers)
            response = conn.getresponse()
            self.send_response(response.status)
            for key, value in response.getheaders():
                if key.lower() not in ('connection', 'transfer-encoding', 'date', 'server'):
                    self.send_header(key, value)
            self.end_headers()
            self.wfile.write(response.read())
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            conn.close()

    def log_message(self, *args):
        pass


class RelayServer(ThreadingHTTPServer):
    request_queue_size = 128
    offline = False


# Emulate an unreachable origin at the socket. WebKit's offline option blocks
# navigations before they reach the service worker.
with RelayServer(('127.0.0.1', 0), PreviewRelay) as server, sync_playwright() as playwright:
    Thread(target=server.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{server.server_port}'
    for engine in os.environ.get('ATLCS_STARTUP_BROWSERS', 'chromium,webkit').split(','):
        server.offline = False
        browser = getattr(playwright, engine).launch()
        # The relay only passes GET requests; register directly with the preview.
        api = playwright.request.new_context(base_url=preview)
        registered = api.post('/api/auth/register', data={
            'name': 'Startup Fixture', 'email': uuid.uuid4().hex + '@example.test', 'password': 'StartupFixture123!'})
        assert registered.ok, registered.text()
        context = browser.new_context(**playwright.devices['iPhone 13'], storage_state=api.storage_state())
        api.dispose()
        page = context.new_page()
        page.goto(base + '/#home', wait_until='domcontentloaded')
        expect(page.locator('.home-compact')).to_be_visible()
        setup = page.get_by_role('dialog', name='Set up ACS on this device')
        expect(setup).to_be_visible()
        setup.get_by_role('checkbox').check()
        setup.get_by_role('button', name='Got it').click()
        page.evaluate("""() => new Promise((resolve, reject) => {
          const workers = navigator.serviceWorker;
          if (workers.controller) return resolve();
          const timeout = setTimeout(() => reject(new Error('No offline worker activated')), 30000);
          workers.addEventListener('controllerchange', () => {
            clearTimeout(timeout);
            resolve();
          }, {once: true});
        })""")
        page.evaluate("""async () => {
          const version = new URL(navigator.serviceWorker.controller.scriptURL).searchParams.get('v');
          const shell = await caches.open('atlcs-static-' + version);
          await shell.put('/app.js', new Response('broken holdover from another release', {
            headers: {'Content-Type': 'text/javascript'}
          }));
        }""")

        # Open a new document with the home-screen flag instead of reusing the browser tab.
        page.close()
        context.add_init_script("Object.defineProperty(navigator, 'standalone', {get: () => true});")
        page = context.new_page()
        page.goto(base + '/?source=homescreen#home', wait_until='domcontentloaded')
        expect(page.locator('.home-compact')).to_be_visible(timeout=25000)
        expect(page.get_by_role('dialog', name='Set up ACS on this device')).not_to_be_visible()
        assert page.evaluate("new URL(navigator.serviceWorker.controller.scriptURL).searchParams.has('repair')")
        assert page.evaluate("localStorage.getItem('atlcs:browser-setup-opt-out')") == '1'
        page.close()
        server.offline = True
        page = context.new_page()
        page.goto(base + '/index.html?source=homescreen#home', wait_until='domcontentloaded')
        expect(page.locator('.home-compact')).to_be_visible()
        assert page.evaluate("fetch('/version.json').then(() => false, () => true)")
        print(f'PASS {engine}: mobile launch, automatic shell repair, offline home-screen reopen', flush=True)
        browser.close()
