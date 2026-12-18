"""Verify the default combined inbox and existing filters using an isolated preview."""
import base64
import hashlib
import os
from pathlib import Path
import socket
import sqlite3
import subprocess
import tempfile
import time
from urllib.request import urlopen
from uuid import uuid4
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def exercise(browser, base, database):
    now = int(time.time() * 1000)
    users = []
    with sqlite3.connect(database) as db:
        for name in ('Inbox owner', 'Direct peer'):
            user = str(uuid4())
            token = base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip('=')
            digest = base64.urlsafe_b64encode(hashlib.sha256(token.encode()).digest()).decode().rstrip('=')
            email = user + '@example.test'
            db.execute('INSERT INTO accounts VALUES (?,?,?,?)', (user, email, 'fixture', 'fixture'))
            db.execute('INSERT INTO profiles(user_id,name) VALUES (?,?)', (user, name))
            db.execute('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)', (user, now))
            db.execute('INSERT INTO account_sessions VALUES (?,?,?)', (digest, user, now + 3600000))
            users.append((user, email, token))
    context = browser.new_context(viewport={'width': 320, 'height': 844}, is_mobile=True, has_touch=True)
    context.add_cookies([{'name': 'acs_account', 'value': users[0][2], 'url': base}])
    context.add_init_script("localStorage.setItem('atlcs:welcome-guide-seen','1');localStorage.setItem('atlcs:browser-setup-opt-out','1');")
    context.route('**/api/songbase-library**', lambda route: route.fulfill(status=503, content_type='application/json', body='{"error":"Fixture offline"}'))
    group = context.request.post(base + '/api/groups', data={'title': 'Older group'}).json()['id']
    direct = context.request.post(base + '/api/direct-messages', data={'email': users[1][1], 'body': 'Hello'}).json()['id']
    recent = context.request.post(base + '/api/groups', data={'title': 'Newer group', 'readingPlanId': 'get-rooted'}).json()['id']
    assert context.request.post(base + '/api/groups/' + recent + '/messages', data={'body': 'Group greeting'}).status == 201
    with sqlite3.connect(database) as db:
        db.execute('UPDATE groups SET created=? WHERE id=?', (now - 1000, group))
        db.execute('UPDATE groups SET created=? WHERE id=?', (now + 1000, recent))
        db.execute('UPDATE direct_messages SET created=? WHERE conversation_id=?', (now, direct))
    page = context.new_page()
    page.goto(base + '/#messages')
    tabs = page.locator('.message-tabs')
    links = page.locator('[data-conversations] > a')
    expect(tabs.get_by_role('button', name='All', exact=True)).to_have_attribute('aria-pressed', 'true')
    expect(links).to_have_count(3)
    assert links.evaluate_all('(rows) => rows.map(row => row.getAttribute("href"))') == [f'#messages/{recent}', f'#direct-message/{direct}', f'#messages/{group}']
    add = page.get_by_role('button', name='New conversation')
    toolbar = page.locator('.messages-search-float')
    expect(toolbar.locator('.chat-icon:visible')).to_have_count(1)
    expect(add).to_be_visible()
    add.click()
    dialog = page.get_by_role('dialog', name='New conversation')
    expect(dialog.get_by_role('button', name='New group')).to_be_visible()
    dialog.get_by_role('button', name='Cancel').click()
    expect(dialog).to_have_count(0)
    add.click()
    dialog.get_by_role('button', name='New direct').click()
    expect(page.get_by_role('form', name='New message')).to_be_visible()
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    tabs.get_by_role('button', name='Direct', exact=True).click()
    expect(links).to_have_count(1)
    expect(page.get_by_role('link', name='Create group')).to_be_hidden()
    expect(toolbar.locator('.chat-icon:visible')).to_have_count(1)
    page.get_by_role('button', name='New message').click()
    expect(page.get_by_role('form', name='New message')).to_be_hidden()
    tabs.get_by_role('button', name='Groups', exact=True).click()
    expect(page.locator('[data-inbox=groups] .group-message-item')).to_have_count(2)
    expect(page.get_by_role('button', name='New message')).to_be_hidden()
    expect(toolbar.locator('.chat-icon:visible')).to_have_count(1)
    expect(page.get_by_role('link', name='Create group')).to_be_visible()
    tabs.get_by_role('button', name='All', exact=True).click()
    expect(links).to_have_count(3)
    page.get_by_role('searchbox').fill('Direct peer')
    expect(page.locator('[data-chat-results]')).to_be_visible()
    expect(links.first).to_be_hidden()
    page.get_by_role('searchbox').fill('')
    expect(links.first).to_be_visible()
    def open_and_check(link, path, title, message):
        # Sample actual painted frames while a deliberately delayed first page loads.
        page.evaluate('''path => {
          const fetch=window.fetch;
          window.restoreChatFetch=()=>{window.fetch=fetch;};
          window.fetch=async(input,options)=>{
            if(String(input).includes(path))await new Promise(resolve=>setTimeout(resolve,450));
            return fetch(input,options);
          };
        }''', '/api/' + path)
        page.evaluate('''() => {
          window.chatFrames=[];
          window.sampleChat=true;
          function frame(){
            if(!window.sampleChat)return;
            const visible=el=>el&&getComputedStyle(el).visibility==='visible'&&!el.hidden&&el.getClientRects().length;
            const panel=document.querySelector('#view > [data-chat-enter-pending]');
            const entering=document.querySelector('.chat-entering');
            const thread=document.querySelector('.direct-thread');
            const header=thread?.querySelector('.chat-header');
            const loading=[...document.querySelectorAll('#view [role=status]')].some(el=>visible(el)&&/Checking community access|Loading page|Loading conversation|Loading messages/.test(el.textContent));
            window.chatFrames.push({pending:!!panel,inbox:!!document.querySelector('.messages-inbox'),entering:!!entering,loading,
              headerX:header?.getBoundingClientRect().left,form:!!thread?.querySelector('.chat-form:not([hidden])'),
              messages:thread?.querySelector('.chat-log')?.textContent,progress:thread?.querySelector('[data-reading-preview]')?.textContent});
            requestAnimationFrame(frame);
          }
          requestAnimationFrame(frame);
        }''')
        link.click()
        expect(page.locator('.direct-thread .chat-form')).to_be_visible()
        expect(page.locator('.chat-inbox-underlay')).to_have_count(0)
        frames = page.evaluate('''() => {window.sampleChat=false;return window.chatFrames;}''')
        assert any(f['pending'] and f['inbox'] for f in frames), frames
        assert not any(f['loading'] for f in frames), frames
        entering = [f for f in frames if f['entering']]
        assert entering and all(f['form'] and message in f['messages'] for f in entering), frames
        assert any(f['headerX'] > 25 for f in entering), frames
        assert not any('Loading progress' in (f.get('progress') or '') for f in entering), frames
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        expect(page.locator('.direct-thread h1')).to_contain_text(title)
        page.evaluate('window.restoreChatFetch()')

    open_and_check(links.first, 'groups/' + recent + '/messages', 'Newer group', 'Group greeting')
    expect(page.get_by_role('button', name='Add to chat')).to_be_visible()
    page.evaluate("location.hash = 'messages'")
    expect(links).to_have_count(3)
    open_and_check(links.nth(1), 'direct-messages/' + direct, 'Direct peer', 'Hello')
    page.evaluate("location.hash = 'messages'")
    expect(links).to_have_count(3)
    # Leaving while the first page is in flight must not mount a stale chat.
    page.evaluate('''path => {
      const fetch=window.fetch;
      window.restoreChatFetch=()=>{window.fetch=fetch;};
      window.fetch=async(input,options)=>{
        if(String(input).includes(path))await new Promise(resolve=>setTimeout(resolve,800));
        return fetch(input,options);
      };
    }''', '/api/groups/' + recent + '/messages')
    links.first.click()
    expect(page.locator('[data-chat-enter-pending]')).to_have_count(1)
    page.evaluate("location.hash = 'messages'")
    expect(page).to_have_url(base + '/#messages')
    expect(links).to_have_count(3)
    page.wait_for_timeout(900)
    expect(page.locator('.direct-thread')).to_have_count(0)
    expect(page.locator('.chat-inbox-underlay')).to_have_count(0)
    page.evaluate('window.restoreChatFetch()')
    page.emulate_media(reduced_motion='reduce')
    links.first.click()
    expect(page.locator('.direct-thread .chat-form')).to_be_visible()
    expect(page.locator('.chat-entering')).to_have_count(0)
    expect(page.locator('.chat-inbox-underlay')).to_have_count(0)
    page.evaluate("location.hash = 'messages'")
    expect(tabs.get_by_role('button', name='All', exact=True)).to_have_attribute('aria-pressed', 'true')
    expect(links).to_have_count(3)
    add.click()
    dialog.get_by_role('button', name='New group').click()
    expect(page).to_have_url(base + '/#new-group/chat')
    context.close()


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='atlcs-all-messages-') as scratch:
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = str(sock.getsockname()[1])
        base = 'http://127.0.0.1:' + port
        database = Path(scratch, 'hub.sqlite')
        with open(Path(scratch, 'preview.log'), 'w+') as log:
            process = subprocess.Popen(['node', 'scripts/preview.mjs'], cwd=ROOT, env={**os.environ, 'ATLCS_PREVIEW_DB': str(database), 'ATLCS_PORT': port}, stdout=log, stderr=log)
            try:
                for _ in range(150):
                    try:
                        with urlopen(base + '/version.json', timeout=1):
                            break
                    except OSError:
                        time.sleep(.1)
                else:
                    log.seek(0)
                    raise RuntimeError(log.read())
                with sync_playwright() as p:
                    for engine in ('chromium', 'webkit'):
                        browser = getattr(p, engine).launch()
                        try:
                            exercise(browser, base, database)
                            print(engine, 'All, Direct and Groups inbox passed', flush=True)
                        finally:
                            browser.close()
            finally:
                process.terminate()
                process.wait(timeout=5)
