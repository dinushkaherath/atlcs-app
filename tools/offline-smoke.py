"""Offline browser acceptance using a public Songbase API response captured once.

ATLCS_TEST_SONGBASE_SNAPSHOT may name a saved /api/songbase-library response
(JSON). Without it, the fixture downloads the catalog once from the preview
(which proxies songbase.life, so that one request needs the internet) and
serves that copy for the rest of the run. ATLCS_BROWSER picks one engine;
by default both Chromium and WebKit run.

Playwright's WebKit offline emulation also blocks requests that the service
worker would answer from its cache, so WebKit instead reaches the preview
through a small local relay (ATLCS_TEST_RELAY_PORT, default 8829) and goes
offline by stopping the relay, as if the server had stopped.
"""
import http.client
import os
import re
import tempfile
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

preview=os.environ.get('ATLCS_TEST_URL','http://127.0.0.1:4178').rstrip('/')
engines=[os.environ['ATLCS_BROWSER']] if os.environ.get('ATLCS_BROWSER') else ['chromium','webkit']
relay_port=int(os.environ.get('ATLCS_TEST_RELAY_PORT','8829'))


class Relay(BaseHTTPRequestHandler):
    """Forward every request to the preview unchanged, keeping the relay's Host."""
    protocol_version='HTTP/1.1'

    def relay(self):
        target=urlsplit(preview)
        body=self.rfile.read(int(self.headers.get('Content-Length') or 0))
        upstream=http.client.HTTPConnection(target.hostname,target.port,timeout=120)
        headers={k:v for k,v in self.headers.items() if k.lower() not in ('connection','keep-alive','proxy-connection')}
        upstream.request(self.command,self.path,body=body or None,headers=headers)
        response=upstream.getresponse()
        data=response.read()
        self.send_response_only(response.status,response.reason)
        for k,v in response.getheaders():
            if k.lower() not in ('connection','keep-alive','transfer-encoding','content-length'):
                self.send_header(k,v)
        self.send_header('Content-Length',str(len(data)))
        self.end_headers()
        self.wfile.write(data)
        upstream.close()

    do_GET=do_POST=do_PUT=do_PATCH=do_DELETE=do_HEAD=do_OPTIONS=relay

    def log_message(self,*args):
        pass


def register(p,base):
    """Songs and Bible text need a signed-in account: register a throwaway one."""
    api=p.request.new_context(base_url=base)
    assert api.post('/api/auth/register',data={'name':'Offline fixture','email':uuid.uuid4().hex+'@example.test','password':'SomePassword123!'}).ok
    return api


with sync_playwright() as p:
    if os.environ.get('ATLCS_TEST_SONGBASE_SNAPSHOT'):
        snapshot=Path(os.environ['ATLCS_TEST_SONGBASE_SNAPSHOT'])
    else:
        api=register(p,preview)
        response=api.get('/api/songbase-library',timeout=120000)
        assert response.ok,'Could not capture the Songbase catalog from the preview: HTTP '+str(response.status)
        snapshot=Path(tempfile.mkdtemp(prefix='acs-songbase-'))/'songbase-library.json'
        snapshot.write_bytes(response.body())
        api.dispose()
    for engine in engines:
        relay=None
        base=preview
        if engine=='webkit':
            relay=ThreadingHTTPServer(('127.0.0.1',relay_port),Relay)
            relay.daemon_threads=True
            threading.Thread(target=relay.serve_forever,daemon=True).start()
            base='http://127.0.0.1:'+str(relay_port)
        api=register(p,base)
        browser=getattr(p,engine).launch()
        context=browser.new_context(storage_state=api.storage_state(),viewport={'width':390,'height':844},is_mobile=engine!='firefox',has_touch=True)
        api.dispose()
        context.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
        # Avoid repeatedly downloading the complete upstream snapshot during the test.
        context.route('**/api/songbase-library**',lambda route:route.fulfill(path=snapshot,content_type='application/json'))
        page=context.new_page()
        page.set_default_timeout(15000)
        page.goto(base+'/#songs',wait_until='domcontentloaded')
        page.get_by_text(re.compile(r'^\d+ songs?$'),exact=True).wait_for()
        assert page.evaluate("()=>navigator.serviceWorker.ready.then(()=>true)")
        page.reload(wait_until='domcontentloaded')
        expect(page.locator('#mobile-nav .nav-item').first).to_be_visible()
        assert page.evaluate('()=>Boolean(navigator.serviceWorker.controller)')
        if relay:
            relay.shutdown()
            relay.server_close()
        else:
            context.set_offline(True)
        page.goto(base+'/#songs',wait_until='domcontentloaded')
        for query in ('396','#396','Hymn 396','Hymnal 396','new heights'):
            page.locator('#song-search').fill(query)
            link=page.locator('a[href="#songs/493"]')
            link.first.wait_for()
            assert 'Hymn #396' in link.first.text_content()
        link.first.click()
        page.get_by_role('heading',name="I'm pressing on the upward way").wait_for()
        page.get_by_role('button', name='No chords. Show written chords').click()
        for _ in range(2):
            page.get_by_role('button', name='Transpose up one semitone').click()
        assert page.locator('.song-lyrics').inner_text().strip()
        page.evaluate('()=>{location.hash="bible";}')
        page.get_by_role('button',name='Search Bible').click()
        page.get_by_label('Reference, verse text, or link').fill('Rom 8:1–4')
        page.get_by_role('button',name='Search',exact=True).click()
        page.get_by_text('Romans 8',exact=True).first.wait_for()
        assert page.evaluate("""async () => {
          const files=await Promise.all(Array.from({length:66},(_,i)=>fetch('/assets/rcv/'+i+'.json')));
          return files.every(result=>result.ok);
        }""")
        if not relay:
            context.set_offline(False)
        assert page.get_by_role('button',name='Search Bible').is_enabled()
        print(engine+': PASS cached app reload, 66 Bible books, offline reference search, English Hymnal and lyrics search, chords and transposition')
        browser.close()
