"""Mobile acceptance for polls and prayer requests using isolated local preview accounts."""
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


def accounts(database):
    now = int(time.time() * 1000)
    db = sqlite3.connect(database)
    tokens = []
    for name in ['Creator', 'Member']:
        user, token = str(uuid4()), base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip('=')
        digest = base64.urlsafe_b64encode(hashlib.sha256(token.encode()).digest()).decode().rstrip('=')
        db.execute('INSERT INTO accounts VALUES (?,?,?,?)', (user, user + '@example.test', 'fixture', 'fixture'))
        db.execute('INSERT INTO profiles(user_id,name) VALUES (?,?)', (user, name))
        db.execute('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)', (user, now))
        db.execute('INSERT INTO account_sessions VALUES (?,?,?)', (digest, user, now + 3600000))
        tokens.append(token)
    db.commit()
    db.close()
    return tokens


def exercise(browser, base, tokens, database):
    contexts = [browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True) for _ in tokens]
    for context, token in zip(contexts, tokens):
        context.add_cookies([{'name':'acs_account','value':token,'url':base}])
        context.route('**/api/songbase-library**',lambda route:route.fulfill(status=503,content_type='application/json',body='{"error":"Fixture offline"}'))
    creator, member = contexts
    created = creator.request.post(base + '/api/groups', data={'title':'Fellowship fixture'})
    assert created.ok, created.text()
    group = created.json()['id']
    path = base + '/api/groups/' + group
    assert member.request.post(path + '/join', data={}).ok

    def open_chat(context):
        page = context.new_page()
        page.goto(base + '/#messages/' + group, wait_until='domcontentloaded')
        setup = page.get_by_role('dialog', name='Set up ACS on this device')
        expect(setup).to_be_visible()
        setup.get_by_role('checkbox').check()
        setup.get_by_role('button', name='Got it').click()
        expect(page.get_by_role('button',name='Add to chat')).to_be_visible()
        return page

    def open_tool(page, label):
        page.get_by_role('button',name='Add to chat').tap()
        page.get_by_role('button',name=label).tap()
        return page.get_by_role('dialog',name=label)

    page = open_chat(creator)
    form = open_tool(page,'Create a poll')
    form.get_by_label('Question').fill('Which day works?')
    form.get_by_label('Choices (one per line)').fill('Monday\nTuesday\nWednesday after class')
    form.get_by_label('Selection').select_option('multiple')
    deadline = page.evaluate('''() => { const d = new Date(Date.now() + 3600000); return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16); }''')
    form.get_by_label('Voting deadline (optional)').fill(deadline)
    form.get_by_label('Allow other group members to edit').check()
    form.get_by_role('button',name='Create poll').tap()
    poll = page.locator('[data-chat-poll]')
    expect(poll).to_be_visible()
    expect(page.locator('.poll-question')).to_have_text('Which day works?')
    expect(poll.locator('.poll-choice')).to_have_count(3)
    expect(poll.locator('.poll-meta')).to_contain_text('Closes')
    assert poll.locator('.poll-choice').evaluate_all("els => els.map(el => el.style.getPropertyValue('--poll-share'))") == ['0%', '0%', '0%']
    assert poll.locator('.poll-choice').first.evaluate("el => el.getBoundingClientRect().height >= 44")
    peer = open_chat(member)
    peer_poll = peer.locator('[data-chat-poll]')
    peer.evaluate("""() => {
      const original = window.fetch;
      const race = window.pollRace = {original, requests: []};
      window.fetch = async (...args) => {
        const vote = String(args[0]).endsWith('/fellowship') && args[1]?.method === 'POST' && JSON.parse(args[1].body);
        if (vote?.kind !== 'vote') return original(...args);
        race.requests.push(vote.choices);
        const reply = await original(...args);
        if (race.requests.length === 1) await new Promise(resolve => { race.release = resolve; });
        return reply;
      };
    }""")
    first_choice = peer_poll.locator('.poll-choice').first
    first_choice.evaluate("""button => {
      window.firstPollChoice = button;
      getComputedStyle(button).backgroundSize;
      button.click();
      getComputedStyle(button).backgroundSize;
      if (!button.getAnimations().some(animation => animation.transitionProperty === 'background-size')) {
        throw new Error('The share bar did not animate');
      }
    }""")
    peer.wait_for_function('() => window.pollRace.release !== undefined')
    peer_poll.locator('.poll-choice').nth(2).tap()
    first_choice.tap()
    expect(first_choice).to_have_attribute('aria-pressed','false')
    first_choice.tap()
    expect(peer_poll.locator('.poll-choice').nth(0)).to_have_attribute('aria-pressed','true')
    expect(peer_poll.locator('.poll-choice').nth(2)).to_have_attribute('aria-pressed','true')
    assert peer.evaluate('window.pollRace.requests') == [[0]]
    with peer.expect_response(lambda reply: '/messages?' in reply.url and 'since=' in reply.url):
        peer.evaluate("window.dispatchEvent(new Event('online'))")
    assert peer_poll.locator('.poll-choice').evaluate_all("els => els.map(el => el.style.getPropertyValue('--poll-share'))") == ['50%', '0%', '50%']
    peer.evaluate('window.pollRace.release()')
    peer.wait_for_function('() => window.pollRace.requests.length === 2')
    assert [sorted(choices) for choices in peer.evaluate('window.pollRace.requests')] == [[0], [0,2]]
    expect(peer_poll.locator('.poll-choice').nth(2)).to_have_attribute('aria-pressed','true')
    expect(poll.locator('.poll-choice-count').nth(2)).to_have_text('1',timeout=35000)
    assert first_choice.evaluate('button => button === window.firstPollChoice')
    peer.evaluate('window.fetch = window.pollRace.original')
    assert peer_poll.locator('.poll-choice').first.evaluate("el => getComputedStyle(el).backgroundImage.includes('linear-gradient')")
    peer.emulate_media(reduced_motion='reduce')
    assert first_choice.evaluate("el => getComputedStyle(el).transitionProperty") != 'background-size'
    peer.emulate_media(reduced_motion='no-preference')
    peer_poll.get_by_role('button',name='Edit poll').tap()
    edit = peer.get_by_role('dialog',name='Edit poll')
    expect(edit.get_by_label('Allow other group members to edit')).not_to_be_visible()
    edit.get_by_label('Question').fill('Which meeting day works?')
    edit.get_by_role('button',name='Save changes').tap()
    expect(peer.locator('.poll-question')).to_have_text('Which meeting day works?')
    expect(peer_poll.locator('.poll-choice').nth(2)).to_have_attribute('aria-pressed','true')

    prayer_form = open_tool(page,'Add a prayer request')
    prayer_form.get_by_label('Prayer request',exact=True).fill('Pray for the students this week.')
    prayer_form.get_by_role('button',name='Share request').tap()
    prayer = page.locator('[data-chat-prayer]')
    expect(prayer.get_by_role('button',name='Prayed')).to_be_visible()
    prayer.get_by_role('button',name='Prayed').tap()
    expect(prayer.get_by_text('Yours: 1')).to_be_visible()
    expect(prayer.locator('.prayer-last-time')).to_be_visible()
    first_time = prayer.locator('.prayer-last-time time').get_attribute('datetime')
    page.wait_for_timeout(2100)
    prayer.get_by_role('button',name='Prayed').tap()
    expect(prayer.get_by_text('Yours: 2')).to_be_visible()
    assert prayer.locator('.prayer-last-time time').get_attribute('datetime') != first_time
    prayer.get_by_role('button',name='Undo my last prayer').tap()
    expect(prayer.get_by_text('Yours: 1')).to_be_visible()
    expect(prayer.get_by_text('1 prayer',exact=True)).to_be_visible()
    expect(prayer.locator('.prayer-last-time time')).to_have_attribute('datetime',first_time)
    expect(page.get_by_text('Pray for the students this week.',exact=True)).to_be_visible()
    if os.getenv('ATLCS_FELLOWSHIP_SCREENSHOT'):
        page.screenshot(path=os.environ['ATLCS_FELLOWSHIP_SCREENSHOT'])

    prayer.get_by_role('button',name='Mark answered').tap()
    expect(prayer.locator('.prayer-answered')).to_have_text('✓ Answered')
    peer_prayer = peer.locator('[data-chat-prayer]')
    expect(peer_prayer.locator('.prayer-answered')).to_be_visible(timeout=35000)
    expect(peer_prayer.get_by_role('button',name='Reopen request')).to_have_count(0)
    expect(peer_prayer.get_by_role('button',name='Mark answered')).to_have_count(0)
    prayer.get_by_role('button',name='Reopen request').tap()
    expect(prayer.locator('.prayer-answered')).to_have_count(0)

    # Retained history can be found without loading older chat messages.
    db = sqlite3.connect(database)
    owner = db.execute('SELECT owner FROM groups WHERE id=?',(group,)).fetchone()[0]
    now = int(time.time()*1000)
    old_prayer, old_poll = str(uuid4()), str(uuid4())
    for i in range(46):
        db.execute('INSERT INTO group_prayers(id,group_id,user_id,body,created) VALUES (?,?,?,?,?)',(
            old_prayer if i==0 else str(uuid4()),group,owner,
            'Ancient campus prayer' if i==0 else 'Earlier prayer '+str(i),now-200000+i))
    for i in range(25):
        db.execute('INSERT INTO group_polls(id,group_id,user_id,question,options,created) VALUES (?,?,?,?,?,?)',(
            old_poll if i==0 else str(uuid4()),group,owner,
            'Ancient meeting question' if i==0 else 'Earlier poll '+str(i),
            '["Ancient choice","Alternative"]' if i==0 else '["Yes","No"]',now-200000+i))
    db.commit()
    db.close()
    page.get_by_role('button',name='Prayer requests',exact=True).tap()
    history = page.get_by_role('dialog',name='Prayer & polls')
    expect(history.locator('[data-history-item]')).to_have_count(20)
    history.get_by_role('button',name='Load older').tap()
    expect(history.locator('[data-history-item]')).to_have_count(40)
    history.get_by_role('searchbox',name='Search history').fill('Ancient campus')
    expect(history.locator('[data-history-item]')).to_have_count(1)
    old = history.locator('[data-history-item]')
    expect(old.get_by_text('Ancient campus prayer')).to_be_visible()
    old.get_by_role('button',name='Prayed').tap()
    expect(old.get_by_text('Yours: 1')).to_be_visible()
    expect(old.locator('.prayer-last-time time')).to_be_visible()
    old.get_by_role('button',name='Undo my last prayer').tap()
    expect(old.get_by_text('Be the first to pray')).to_be_visible()
    expect(old.locator('.prayer-last-time')).to_have_count(0)
    old.get_by_role('button',name='Mark answered').tap()
    expect(old.locator('.prayer-answered')).to_be_visible()
    old.get_by_role('button',name='Reopen request').tap()
    expect(old.locator('.prayer-answered')).to_have_count(0)
    history.get_by_role('button',name='Polls',exact=True).tap()
    expect(history.locator('[data-history-item]')).to_have_count(20)
    history.get_by_role('searchbox',name='Search history').fill('Ancient choice')
    expect(history.locator('[data-history-item]')).to_have_count(1)
    expect(history.get_by_text('Ancient meeting question')).to_be_visible()
    history.get_by_role('button',name='View in chat').tap()
    expect(history).not_to_be_visible()
    expect(page.locator('.chat-log [data-dm-body]').get_by_text('Ancient meeting question',exact=True)).to_be_visible()
    page.get_by_role('button',name='Polls',exact=True).tap()
    expect(history.locator('[data-history-item]')).to_have_count(20)
    if os.getenv('ATLCS_HISTORY_SCREENSHOT'):
        page.screenshot(path=os.environ['ATLCS_HISTORY_SCREENSHOT'])

    history.get_by_role('button',name='Close').tap()
    # Blind polls are created in the usual composer. Use a short fixture deadline
    # to exercise the automatic reveal without waiting for the minute picker.
    blind_form = open_tool(page,'Create a poll')
    blind_form.get_by_label('Question').fill('Blind test')
    blind_form.get_by_label('Choices (one per line)').fill('First\nSecond')
    blind_form.get_by_label('Blind poll (hide results until voting ends)').check()
    blind_form.get_by_label('Voting deadline (optional)').fill(deadline)
    blind_form.get_by_role('button',name='Create poll').tap()
    blind = page.locator('[data-dm-id]').filter(has=page.get_by_text('Blind test',exact=True)).locator('[data-chat-poll]')
    expect(blind.locator('.poll-meta')).to_contain_text('Results hidden')
    expect(blind.locator('.poll-choice-count')).to_have_count(0)
    assert blind.locator('.poll-choice').evaluate_all("els => els.every(el => !el.style.getPropertyValue('--poll-share') && getComputedStyle(el).backgroundImage === 'none')")
    page.evaluate("""() => {
      const original = window.fetch;
      window.fetch = async (...args) => {
        if (String(args[0]).includes('/fellowship') && args[1]?.method === 'POST')
          await new Promise(resolve => setTimeout(resolve, 1500));
        return original(...args);
      };
    }""")
    first = blind.locator('.poll-choice').first
    first.tap()
    expect(first).to_have_attribute('aria-pressed','true',timeout=700)
    second = blind.locator('.poll-choice').nth(1)
    second.tap()
    expect(second).to_have_attribute('aria-pressed','true',timeout=700)
    first.tap()
    expect(second).to_have_attribute('aria-pressed','false',timeout=700)
    expect(blind.locator('.poll-choice-count')).to_have_count(0)
    page.wait_for_timeout(2000)
    db = sqlite3.connect(database)
    db.execute('UPDATE group_polls SET deadline=? WHERE group_id=? AND question=?',
               (int(time.time()*1000)+8000,group,'Blind test'))
    db.commit()
    db.close()
    page.reload(wait_until='domcontentloaded')
    expect(blind.locator('.poll-meta')).to_contain_text('Results hidden')
    page.get_by_role('button',name='Polls',exact=True).tap()
    history_blind = history.locator('[data-history-item]').filter(has_text='Blind test')
    expect(history_blind.locator('.poll-choice-count')).to_have_count(0)
    expect(history_blind.locator('.poll-choice-count').first).to_have_text('1',timeout=15000)
    assert history_blind.locator('.poll-choice').first.evaluate("el => el.style.getPropertyValue('--poll-share')") == '100%'
    expect(blind.locator('.poll-choice-count').first).to_have_text('1',timeout=15000)
    history.get_by_role('button',name='Close').tap()
    everyone_form = open_tool(page,'Create a poll')
    everyone_form.get_by_label('Question').fill('Everyone vote')
    everyone_form.get_by_label('Choices (one per line)').fill('First\nSecond')
    everyone_form.get_by_label('Selection').select_option('multiple')
    everyone_form.get_by_label('Blind poll (hide results until voting ends)').check()
    everyone_form.get_by_role('button',name='Create poll').tap()
    everyone = page.locator('[data-dm-id]').filter(has=page.get_by_text('Everyone vote',exact=True)).locator('[data-chat-poll]')
    expect(everyone.locator('.poll-meta')).to_contain_text('Reveals when everyone votes')
    for choice in everyone.locator('.poll-choice').all():
        choice.tap()
        expect(choice).to_have_attribute('aria-pressed','true')
    everyone.get_by_role('button',name='Submit choices').tap()
    expect(everyone.get_by_role('button',name='Submit choices')).to_be_disabled()
    saved = creator.request.get(path+'/fellowship?history=poll&q=Everyone%20vote').json()['items'][0]
    assert saved['resultsHidden'] and len(saved['votes']) == 2
    reply = member.request.post(path+'/fellowship',data={'kind':'vote','id':saved['id'],'choices':[1],'revision':saved['revision']})
    assert reply.ok and not reply.json()['poll']['resultsHidden']
    expect(everyone.locator('.poll-choice-count').nth(1)).to_have_text('2',timeout=35000)
    expect(everyone.locator('.poll-choice').first).to_be_disabled()

    for context in contexts:
        context.close()


def main():
    with tempfile.TemporaryDirectory(prefix='atlcs-fellowship-') as scratch:
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0))
            port = str(sock.getsockname()[1])
        base = 'http://127.0.0.1:' + port
        database = Path(scratch,'hub.sqlite')
        with open(Path(scratch,'preview.log'),'w+') as log:
            process = subprocess.Popen(['node','scripts/preview.mjs'],cwd=ROOT,env={**os.environ,'ATLCS_PREVIEW_DB':str(database),'ATLCS_PORT':port},stdout=log,stderr=log)
            try:
                for _ in range(150):
                    try:
                        with urlopen(base+'/version.json',timeout=1):
                            break
                    except OSError:
                        time.sleep(.1)
                else:
                    log.seek(0)
                    raise RuntimeError(log.read())
                with sync_playwright() as p:
                    for engine in ['chromium','webkit']:
                        browser = getattr(p,engine).launch()
                        try:
                            exercise(browser,base,accounts(database),database)
                            print(engine,'fellowship cards passed')
                        finally:
                            browser.close()
            finally:
                process.terminate()
                process.wait(timeout=5)


if __name__ == '__main__':
    main()
