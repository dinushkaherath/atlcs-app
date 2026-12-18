"""Browser acceptance against an isolated preview. Requires FFmpeg, Playwright, and Chromium or WebKit."""
import base64
import hashlib
import io
import os
from pathlib import Path
import socket
import sqlite3
import subprocess
import tempfile
import time
from datetime import datetime
from urllib.request import urlopen
from uuid import uuid4
import wave
from zoneinfo import ZoneInfo

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMycAAAAASUVORK5CYII='


def fixture(database):
    db = sqlite3.connect(database)
    now = int(time.time() * 1000)

    def member(name):
        user = str(uuid4())
        db.execute('INSERT INTO accounts VALUES (?,?,?,?)', (user, user + '@example.test', 'fixture', 'fixture'))
        db.execute('INSERT INTO profiles(user_id,name) VALUES (?,?)', (user, name))
        db.execute('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)', (user, now))
        db.execute("INSERT INTO profile_avatars(user_id,mime,photo) VALUES (?,'image/png',?)", (user, PNG))
        return user

    def session(user):
        token = base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip('=')
        digest = base64.urlsafe_b64encode(hashlib.sha256(token.encode()).digest()).decode().rstrip('=')
        db.execute('INSERT INTO account_sessions VALUES (?,?,?)', (digest, user, now + 3600000))
        return token

    user, peer = member('Fixture reader'), member('Fixture peer')
    tokens = (session(user), session(user), session(peer))
    day = datetime.now(ZoneInfo('America/New_York')).date().isoformat()
    db.execute('INSERT INTO home_scripture(date,reference,text) VALUES (?,?,?)',
               (day, 'Psalms 119:1–24', '\n'.join(['Blessed are those who seek Him with all their heart.'] * 24)))
    event = str(uuid4())
    db.execute("INSERT INTO account_roles VALUES (?,'events_manager')", (user,))
    db.execute("INSERT INTO hub_events(id,title,starts,location,details) VALUES (?,'Fixture event',?,'Campus','')",
               (event, now + 3600000))
    db.execute("INSERT INTO hub_event_rsvps(event_id,user_id,response,updated_at) VALUES (?,?,'going',?)", (event,peer,now))
    thread, group = str(uuid4()), str(uuid4())
    db.execute('INSERT INTO direct_conversations(id,first_user,second_user) VALUES (?,?,?)', (thread, *sorted([user, peer])))
    db.execute('INSERT INTO groups VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
               (group, 'Fixture group', '', 'English', 'John', '', '[1]', '2026-12-01', '18:00',
                'UTC', 30, 'In person', '', 'listed', 10, peer, now))
    db.executemany('INSERT INTO members VALUES (?,?,?)', [(group, user, now), (group, peer, now)])
    messages = []
    for index in range(3):
        key = str(uuid4()) + '.txt'
        length = 850 * 1024
        Path(str(database) + '.reels', key).write_bytes(bytes([65 + index]) * length)
        message = db.execute('''INSERT INTO direct_messages
            (conversation_id,sender_id,body,created,attachment_key,attachment_mime,attachment_size)
            VALUES (?,?,?,?,?,?,?)''', (thread, peer, 'Fixture match ' + str(index),
                                       now + index, key, 'text/plain', length)).lastrowid
        messages.append(message)
    db.executemany('INSERT INTO notification_inbox VALUES (?,?,?,?,?,?,?)', [
        (str(uuid4()), user, 'Fixture unread', 'Unread message body', '#notifications', now, None),
        (str(uuid4()), user, 'Fixture history', 'Historical test notification', '#notifications', now - 1, now),
        (str(uuid4()), user, 'Older notification', 'Paginated history', '#notifications', now - 102, now),
    ] + [
        (str(uuid4()), user, 'Archived notification', 'History', '#notifications', now - index, now)
        for index in range(2, 102)
    ])
    video = str(uuid4())
    db.execute('''INSERT INTO media_items
        (id,title,description,collection,video,audio,artwork,duration,reel,created,updated)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)''',
        (video, 'Fixture YouTube', '', 'ACS Media', 'https://youtu.be/M7lc1UVf-VE', '', '', 120, 0, now, now))
    native, media_key = str(uuid4()), str(uuid4()) + '.mp4'
    subprocess.run([
        'ffmpeg', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=navy:s=320x180:r=24',
        '-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=44100',
        '-t', '12', '-c:v', 'libx264', '-c:a', 'aac', '-movflags', '+faststart',
        str(Path(str(database) + '.reels', media_key))
    ], check=True)
    db.execute('''INSERT INTO media_items
        (id,title,description,collection,video,audio,artwork,duration,reel,created,updated)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)''',
        (native, 'Fixture native video', '', 'ACS Media', '/api/media/content/'+media_key,
         '', '', 12, 0, now, now))
    db.commit()
    db.close()
    return tokens, thread, group, messages, video, native, event, Path(str(database) + '.reels', media_key)


YT_STUB = """
let created = 0;
window.YT = { Player: class {
  constructor(iframe, {events}) {
    this.events = events;
    this.position = 31;
    created++;
    iframe.dataset.generation = String(created);
    setTimeout(() => events.onReady(), 0);
  }
  getDuration() { return 120 }
  getCurrentTime() { return this.position }
  getPlaybackRate() { return 1 }
  setVolume() {}
  setPlaybackRate() {}
  playVideo() { this.events.onStateChange({data: 1}) }
  pauseVideo() { this.events.onStateChange({data: 2}) }
  seekTo(position) { this.position = position }
  destroy() {}
}};
window.onYouTubeIframeAPIReady?.();
"""


def check_seven_minutes_control_row(dialog):
    buttons = dialog.locator('.seven-minutes-controls button')
    expect(buttons).to_have_count(2)
    bounds = [button.bounding_box() for button in buttons.all()]
    centers = [box['y'] + box['height'] / 2 for box in bounds]
    assert max(centers) - min(centers) < 1, bounds
    for button in buttons.all():
        expect(button).to_be_in_viewport()


def check_seven_minutes(page):
    page.get_by_role('button', name='Seven Minutes with the Lord').tap()
    dialog = page.get_by_role('dialog', name='Seven Minutes with the Lord')
    next_step = dialog.get_by_role('button', name='Next')
    expect(next_step).to_be_enabled()
    check_seven_minutes_control_row(dialog)
    fill = dialog.get_by_role('progressbar').locator('span')
    fill.evaluate("bar => {bar.dataset.initialTransform = getComputedStyle(bar).transform;}")
    page.wait_for_function("""() => {
      const bar = document.querySelector('.seven-minutes-progress span');
      return getComputedStyle(bar).transform !== bar.dataset.initialTransform;
    }""")
    for title in ('Pray', 'Pray-read'):
        next_step.tap()
        expect(dialog.get_by_role('heading', name=title, exact=True)).to_be_visible()
    expect(dialog.locator('.seven-minutes-reading figcaption')).to_have_text('Psalms 119:1–24')
    assert dialog.locator('blockquote').evaluate("""verse => parseFloat(getComputedStyle(verse).fontSize) >
      parseFloat(getComputedStyle(document.querySelector('[data-instruction]')).fontSize)""")
    card = dialog.locator('.seven-minutes-card')
    assert card.evaluate("card => {card.scrollTop = card.scrollHeight; return card.scrollTop;}") > 0
    expect(next_step).to_be_in_viewport()
    for title in ('Confess', 'Consecration', 'Thanksgiving', 'Petition'):
        next_step.tap()
        expect(dialog.get_by_role('heading', name=title, exact=True)).to_be_visible()
        assert card.evaluate('card => card.scrollTop') == 0
    check_seven_minutes_control_row(dialog)
    dialog.get_by_role('button', name='Complete').tap()
    expect(dialog).to_be_hidden()
    expect(page.locator('[data-last-seven-minutes]')).to_be_visible()


def check_seven_minutes_alerts(page):
    page.evaluate("""() => {
      window.cardChimes = 0;
      const prototype = AudioScheduledSourceNode.prototype;
      const start = prototype.start;
      prototype.start = function (...args) {
        if (this instanceof OscillatorNode) window.cardChimes++;
        return start.apply(this, args);
      };
      window.restoreCardAlertFixture = () => {
        prototype.start = start;
      };
    }""")
    opener = page.get_by_role('button', name='Seven Minutes with the Lord')
    opener.tap()
    dialog = page.get_by_role('dialog', name='Seven Minutes with the Lord')
    sound_toggle = dialog.get_by_role('button', name='Card alert sound')
    next_step = dialog.get_by_role('button', name='Next')
    expect(sound_toggle).to_have_attribute('aria-pressed', 'false')
    sound_toggle.tap()
    next_step.tap()
    assert page.evaluate('cardChimes') == 0

    for toggle, sound_on, chimes in ((False, 'true', 1), (True, 'false', 1), (True, 'true', 2)):
        if toggle:
            sound_toggle.tap()
        expect(sound_toggle).to_have_attribute('aria-pressed', sound_on)
        page.evaluate("""() => {
          const now = Date.now;
          Date.now = () => now() + 151000;
          window.dispatchEvent(new Event('focus'));
          window.dispatchEvent(new Event('focus'));
          Date.now = now;
        }""")
        assert page.evaluate('cardChimes') == chimes
        next_step.tap()

    dialog.get_by_role('button', name='Exit', exact=True).tap()
    page.get_by_role('button', name='Exit session', exact=True).tap()
    opener.tap()
    expect(sound_toggle).to_have_attribute('aria-pressed', 'true')
    dialog.get_by_role('button', name='Exit', exact=True).tap()
    page.get_by_role('button', name='Exit session', exact=True).tap()
    page.evaluate('restoreCardAlertFixture()')


def check_notification_status(page, navigate):
    navigate('notifications')
    show_read = page.get_by_role('checkbox', name='Show read notifications')
    row = page.locator('[data-inbox-id]').filter(has_text='Older notification')
    show_read.check()
    page.get_by_role('button', name='More notifications').click()
    row.get_by_role('button', name='Mark Older notification unread').click()
    expect(row.get_by_role('button', name='Mark Older notification read')).to_be_focused()
    show_read.uncheck()
    expect(row.get_by_text('Unread', exact=True)).to_be_visible()

    page.get_by_role('button', name='Select', exact=True).click()
    row.get_by_role('checkbox', name='Select Older notification').check()
    page.get_by_role('button', name='Mark selected read').click()
    expect(row.get_by_text('Read', exact=True)).to_be_visible()
    row.get_by_role('checkbox', name='Select Older notification').check()
    page.get_by_role('button', name='Mark selected unread').click()
    expect(row.get_by_text('Unread', exact=True)).to_be_visible()
    page.get_by_role('button', name='Done', exact=True).click()
    row.get_by_role('button', name='Mark Older notification read').click()
    expect(row.get_by_text('Read', exact=True)).to_be_visible()

    navigate('more')
    expect(page.get_by_role('heading', name='More', exact=True)).to_be_visible()
    navigate('notifications')
    expect(page.get_by_text('Fixture unread', exact=True)).to_be_visible()
    page.get_by_role('button', name='More notifications').click()
    expect(page.get_by_role('button', name='More notifications')).to_be_hidden()
    expect(row).to_have_count(0)


def run_browser(browser, base, fixtures, disconnect, reconnect):
    tokens, thread, group, messages, video, native, event, practice_video = fixtures
    def create_context(token):
        context = browser.new_context(viewport={'width': 390, 'height': 844},
                                      is_mobile=True, has_touch=True, timezone_id='America/New_York')
        # Avoid downloading optional translations while this fixture deliberately cuts the connection.
        context.add_init_script("Object.defineProperty(navigator, 'connection', {get: () => ({saveData: true})});")
        context.add_cookies([{'name': 'acs_account', 'value': token, 'url': base}])
        context.route('**/api/songbase-library**', lambda route: route.fulfill(status=503))
        return context
    contexts = [create_context(token) for token in tokens]
    context, other, peer = contexts
    context.add_init_script("Object.defineProperty(navigator, 'clipboard', {value:{writeText:async text=>{window.fixtureClipboard=text;}}});")
    context.add_init_script(YT_STUB)
    context.route('https://www.youtube.com/embed/**', lambda route: route.fulfill(body='<html></html>'))
    page = context.new_page()
    page.set_default_timeout(10000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))

    def navigate(hash_route):
        page.goto(base + '/#' + hash_route, wait_until='domcontentloaded')

    navigate('home')
    setup = page.get_by_role('dialog', name='Set up ACS on this device')
    setup.get_by_role('checkbox').check()
    setup.get_by_role('button', name='Got it').click()
    check_seven_minutes(page)
    check_seven_minutes_alerts(page)

    thumb_context = create_context(tokens[0])
    thumb_page = thumb_context.new_page()
    thumb_page.goto(base + '/#profile', wait_until='domcontentloaded')
    thumb_setup = thumb_page.get_by_role('dialog', name='Set up ACS on this device')
    thumb_setup.get_by_role('checkbox').check()
    thumb_setup.get_by_role('button', name='Got it').click()

    def check_thumb_layout(hand):
        expect(thumb_page.locator('html')).to_have_attribute('data-hand', hand)
        for route, selector in (
            ('home', '#mobile-nav [data-tab=more]'),
            ('bible', '.bible-navigation [data-reading="1"]'),
            ('songs', '[data-custom-song]'),
            ('direct-message/' + thread, '.dm-composer [type=submit]'),
        ):
            thumb_page.goto(base + '/#' + route, wait_until='domcontentloaded')
            button = thumb_page.locator(selector)
            expect(button).to_be_visible()
            box = button.bounding_box()
            assert box['height'] >= 44 and box['width'] >= 44, (route, hand, box)
            assert (box['x'] + box['width'] / 2 < thumb_page.viewport_size['width'] / 2) == (hand == 'left'), (route, hand, box)
            assert thumb_page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), (route, hand)

    check_thumb_layout('right')
    thumb_page.goto(base + '/#profile', wait_until='domcontentloaded')
    hand_picker = thumb_page.get_by_label('Preferred hand')
    expect(hand_picker).to_have_value('right')
    hand_picker.select_option('left')
    expect(thumb_page.locator('html')).to_have_attribute('data-hand', 'left')
    thumb_page.reload(wait_until='domcontentloaded')
    expect(hand_picker).to_have_value('left')
    check_thumb_layout('left')
    thumb_context.close()

    page.get_by_role('button', name='Schedule', exact=True).click()
    scripture = page.get_by_role('dialog', name='Scripture schedule')
    scripture.get_by_label('Use my schedule').check()
    scripture.get_by_role('textbox', name='Personal passages').fill('John 1:1\nRomans 8:28')
    scripture.get_by_role('button', name='Save for this date', exact=True).click()
    expect(scripture.get_by_text('Personal passage saved on this device.')).to_be_visible()
    scripture.get_by_role('button', name='Close', exact=True).click()
    expect(page.locator('[data-daily-passages] figcaption')).to_have_text(['John 1:1', 'Romans 8:28'])
    page.get_by_role('button', name='Share event link').click()
    sharing = page.get_by_role('dialog', name='Share link')
    event_link = base + '/#events/' + event
    expect(sharing.locator('input')).to_have_value(event_link)
    sharing.get_by_role('button', name='Copy link').click()
    expect(sharing).to_have_count(0)
    assert page.evaluate('window.fixtureClipboard') == event_link
    for conversation in ['direct-message/' + thread, 'messages/' + group]:
        navigate(conversation)
        page.get_by_role('textbox', name='Message', exact=True).fill('See this event (' + event_link + ').')
        page.get_by_role('button', name='Send message').click()
        shared = page.get_by_role('link', name=event_link, exact=True)
        expect(shared).to_have_attribute('href', '#events/' + event)
        shared.click()
        expect(page.get_by_role('heading', name='Fixture event', exact=True)).to_be_visible()
    # App shares should open the conversation with a descriptive link in its draft.
    page.get_by_role('button', name='Share event link').click()
    sharing = page.get_by_role('dialog', name='Share link')
    sharing.get_by_role('link', name='Fixture group', exact=False).click()
    composer = page.get_by_role('textbox', name='Message', exact=True)
    expect(composer).to_have_value('[Fixture event](' + event_link + ')')
    page.get_by_role('button', name='Send message').click()
    named = page.get_by_role('link', name='Fixture event', exact=True)
    expect(named).to_have_attribute('href', '#events/' + event)
    named.click()
    expect(page.get_by_role('heading', name='Fixture event', exact=True)).to_be_visible()
    # The same editor is available in both group and direct threads.
    for conversation in ['direct-message/' + thread, 'messages/' + group]:
        navigate(conversation)
        composer = page.get_by_role('textbox', name='Message', exact=True)
        composer.fill('Learn more')
        composer.evaluate('(field) => field.setSelectionRange(0, field.value.length)')
        page.get_by_role('button', name='Insert link').click()
        link_dialog = page.get_by_role('dialog', name='Insert link')
        expect(link_dialog.get_by_label('Display text')).to_have_value('Learn more')
        link_dialog.get_by_label('Link', exact=True).fill('https://example.test/resource')
        link_dialog.get_by_role('button', name='Insert link').click()
        expect(composer).to_have_value('[Learn more](https://example.test/resource)')
        page.get_by_role('button', name='Send message').click()
        expect(page.get_by_role('link', name='Learn more', exact=True)).to_have_attribute(
            'href', 'https://example.test/resource')
    navigate('admin/events')
    page.locator('.event-management-card').filter(has_text='Fixture event').first.get_by_role('link', name='Roll call').click()
    roster = page.get_by_role('region', name='Roll call')
    actions = roster.get_by_role('group', name='Attendance for Fixture peer')
    check_in = actions.get_by_role('button', name='Checked in')
    expect(check_in.locator('svg')).to_have_count(1)
    assert check_in.bounding_box()['width'] <= 44
    check_in.click()
    expect(check_in).to_have_attribute('aria-pressed', 'true')
    page.get_by_role('button', name='Back').last.click()
    navigate('bible/rcv/42/3/16,18')
    expect(page.locator('[data-reference]')).to_have_text('John 3')
    assert page.locator('.verse-selected').evaluate_all('(verses) => verses.map(verse => verse.dataset.verseNumber)') == ['16', '18']

    navigate('bible')
    for query, reference in [('Mat','Matthew 1'), ('Matth 5:3','Matthew 5'), ('jdg 2','Judges 2'),
                             ('jud','Jude 1'), ('phm 1:4','Philemon 1')]:
        page.get_by_role('button', name='Search Bible', exact=True).click()
        bible_search = page.get_by_role('dialog', name='Search Bible')
        bible_search.get_by_role('searchbox', name='Reference, verse text, or link').fill(query)
        bible_search.get_by_role('button', name='Search', exact=True).click()
        expect(page.locator('[data-reference]')).to_have_text(reference)
        expect(bible_search).to_have_count(0)
    page.locator('[data-passage]').click()
    passage = page.get_by_role('dialog', name='Go to passage')
    passage.get_by_role('searchbox', name='Find a book').fill('jud')
    expect(passage.locator('[data-book-list] button').first).to_have_text('Jude')
    passage.get_by_role('button', name='Close', exact=True).click()
    page.get_by_role('button', name='Add custom reading plan').click()
    plan = page.get_by_role('dialog', name='New reading plan')
    plan.get_by_role('textbox', name='Plan name').fill('Fixture Bible plan')
    start = page.evaluate("""() => {
      const date = new Date();
      date.setDate(date.getDate() - 14);
      return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-');
    }""")
    plan.get_by_label('Start date').fill(start)
    plan.get_by_role('textbox', name='Daily readings').fill('\n'.join(
        [f'John {chapter}' for chapter in range(1, 22)] + [f'Acts {chapter}' for chapter in range(1, 15)]
    ))
    plan.get_by_role('button', name='Save plan').click()
    expect(page.locator('[data-plan-today-title]')).to_contain_text('Fixture Bible plan')
    page.get_by_role('button', name='Go to today’s reading').click()
    previous_reading = page.get_by_role('button', name='Previous reading', exact=True)
    next_reading = page.get_by_role('button', name='Next reading', exact=True)
    mark_complete = page.get_by_role('button', name='Mark reading complete', exact=True)
    for button in (previous_reading, next_reading):
        expect(button).to_be_enabled()
        expect(button.locator('svg')).to_have_count(1)
        expect(button).to_have_text('')
    previous_box, next_box, completed_box = [button.bounding_box() for button in (previous_reading, next_reading, mark_complete)]
    assert previous_box['x'] < next_box['x'] and previous_box['y'] == next_box['y']
    assert next_box['y'] + next_box['height'] <= completed_box['y']
    next_reading.click()
    expect(page.locator('[data-reference]')).to_have_text('John 16')
    previous_reading.click()
    expect(page.locator('[data-reference]')).to_have_text('John 15')
    mark_complete.click()
    expect(page.locator('[data-plan-today-progress]')).to_have_text('✓ Complete')
    completed = page.get_by_role('button', name='Reading complete', exact=True)
    expect(completed).to_have_attribute('aria-pressed', 'true')
    assert next_reading.bounding_box()['y'] + next_box['height'] <= completed.bounding_box()['y']
    completed.click()
    undo = page.get_by_role('dialog', name='Mark this reading incomplete?')
    undo.get_by_role('button', name='Cancel').click()
    expect(completed).to_have_attribute('aria-pressed', 'true')
    completed.click()
    undo.get_by_role('button', name='Mark incomplete').click()
    expect(mark_complete).to_have_attribute('aria-pressed', 'false')
    mark_complete.click()
    expect(completed).to_have_attribute('aria-pressed', 'true')
    page.get_by_role('button', name='View schedule').click()
    schedule = page.get_by_role('dialog', name='Fixture Bible plan schedule')
    assert schedule.locator('[aria-current=date]').evaluate("""row => {
      const list = row.closest('.get-rooted-schedule-list').getBoundingClientRect();
      const today = row.getBoundingClientRect();
      return Math.abs(today.top + today.height / 2 - list.top - list.height / 2) <= 2;
    }"""), 'Today should be centered in the scrollable schedule'
    expect(schedule.get_by_text('1 of 35 reading days complete', exact=False)).to_be_visible()
    plan_id = page.locator('[data-reading-plan]').input_value()
    following = schedule.get_by_role('button', name='John 16', exact=True)
    date = following.get_attribute('data-plan-date')
    refresh_progress = "async () => (await import('/account-content.js')).syncContent('reading-progress', {fresh: true})"
    page.evaluate(refresh_progress)
    marked = other.request.put(base + '/api/account-content/reading-progress', data={
        'item': plan_id + '|' + date, 'value': {'42:16': True}, 'revision': 0, 'mutation': str(uuid4())
    })
    assert marked.ok
    page.evaluate(refresh_progress)
    expect(schedule.get_by_text('2 of 35 reading days complete', exact=False)).to_be_visible()
    expect(following.locator('..').get_by_text('✓ Complete')).to_be_visible()
    schedule.get_by_role('button', name='John 1', exact=True).click()
    expect(previous_reading).to_be_visible()
    expect(previous_reading).to_be_disabled()
    expect(next_reading).to_be_enabled()
    page.get_by_role('button', name='View schedule').click()
    schedule.get_by_role('button', name='Acts 14', exact=True).click()
    expect(previous_reading).to_be_enabled()
    expect(next_reading).to_be_visible()
    expect(next_reading).to_be_disabled()

    navigate('songs')
    favorites_filter = page.get_by_role('button', name='Favorites only')
    add_song = page.get_by_role('button', name='Add custom song')
    expect(favorites_filter.locator('svg')).to_have_count(1)
    expect(add_song.locator('svg')).to_have_count(1)
    expect(page.get_by_text('My songs', exact=True)).to_have_count(0)
    add_song.click()
    editor = page.get_by_role('dialog', name='Add custom song')
    editor.get_by_role('textbox', name='Title').fill('Fixture custom song')
    editor.get_by_role('textbox', name='Lyrics').fill('[C]Grace shines in the morning\n' + '\n'.join(
        'Let us sing together, line ' + str(number) for number in range(1, 45)
    ))
    editor.get_by_role('textbox', name='Author').fill('Fixture author')
    editor.get_by_label('Lyrics photo').set_input_files({'name': 'lyrics.png', 'mimeType': 'image/png', 'buffer': base64.b64decode(PNG)})
    audio = io.BytesIO()
    with wave.open(audio, 'wb') as tone:
        tone.setparams((1, 2, 8000, 0, 'NONE', 'not compressed'))
        tone.writeframes(b'\x00\x00' * 8000)
    editor.get_by_label('Practice audio or video').set_input_files({'name': 'practice.wav', 'mimeType': 'audio/wav', 'buffer': audio.getvalue()})
    editor.get_by_role('button', name='Save song').click()
    expect(page.get_by_role('heading', name='Fixture custom song')).to_be_visible()
    page.wait_for_function("() => document.querySelector('[data-song-practice] audio')?.duration === 1")
    expect(page.get_by_role('img', name='Lyrics photo for Fixture custom song')).to_be_visible()
    page.get_by_role('button', name='No chords. Show written chords').click()
    expect(page.locator('.song-lyrics .chord')).to_have_text('C')
    page.get_by_role('button', name='Edit', exact=True).click()
    editor = page.get_by_role('dialog', name='Edit song')
    editor.get_by_role('textbox', name='Title').fill('Updated custom song')
    editor.get_by_role('button', name='Save song').click()
    expect(page.get_by_role('heading', name='Updated custom song')).to_be_visible()
    page.wait_for_function("() => document.querySelector('[data-song-practice] audio')?.duration === 1")
    song_url = page.url
    song_hash = page.evaluate('location.hash')
    for _ in range(3):
        page.get_by_role('button', name='Transpose up one semitone').click()
    page.evaluate('document.getElementById("page-scroll").scrollTo(0, 400)')
    page.wait_for_function('() => document.getElementById("page-scroll").scrollTop >= 399')
    footer = page.locator('#mobile-nav')
    footer.get_by_role('link', name='Home').click()
    expect(page.locator('body')).to_have_attribute('data-page', 'home')
    sing = footer.get_by_role('link', name='Sing')
    expect(sing).to_have_attribute('href', song_hash)
    sing.click()
    expect(page.get_by_role('heading', name='Updated custom song')).to_be_visible()
    expect(sing).to_have_attribute('aria-current', 'page')
    expect(page.get_by_role('button', name='Reset transposition', exact=False)).to_have_text('+3')
    expect(page.get_by_role('button', name='Written chords. Show all chords')).to_be_visible()
    page.wait_for_function('() => Math.abs(document.getElementById("page-scroll").scrollTop - 400) <= 1')
    page.go_back()
    expect(page.locator('body')).to_have_attribute('data-page', 'home')
    page.go_forward()
    expect(page.get_by_role('button', name='Reset transposition', exact=False)).to_have_text('+3')
    page.get_by_role('link', name='Songbase', exact=True).click()
    expect(page.get_by_role('heading', name='Songbase', exact=True)).to_be_visible()
    expect(sing).to_have_attribute('href', '#songs')
    private_song = page.get_by_role('link', name='Updated custom song', exact=False)
    expect(private_song).to_be_visible()
    favorites_filter.click()
    expect(favorites_filter).to_have_attribute('aria-pressed', 'true')
    expect(private_song).to_have_count(0)
    favorites_filter.click()
    expect(private_song).to_be_visible()
    page.goto(song_url, wait_until='domcontentloaded')
    expect(page.get_by_role('heading', name='Updated custom song')).to_be_visible()
    page.wait_for_function('navigator.serviceWorker.controller !== null')
    for _ in range(50):
        if any(row['value']['title'] == 'Updated custom song'
               for row in other.request.get(base + '/api/account-content/song').json()['items'] if row['value']):
            break
        time.sleep(.1)
    else:
        raise AssertionError('Custom song did not synchronize to a second session')
    saved_url = page.url
    disconnect()
    page.reload(wait_until='domcontentloaded')
    expect(page.get_by_role('heading', name='Updated custom song')).to_be_visible()
    navigate('home')
    expect(page.locator('[data-daily-passages] figcaption')).to_have_text(['John 1:1', 'Romans 8:28'])
    navigate('bible')
    expect(page.locator('[data-plan-today-title]')).to_contain_text('Fixture Bible plan')
    expect(page.locator('[data-plan-today-progress]')).to_have_text('✓ Complete')
    context.set_offline(True)
    assert page.evaluate('navigator.onLine') is False
    page.get_by_role('button', name='View schedule').click()
    offline_reading = schedule.get_by_role('button', name='John 1', exact=True)
    offline_date = offline_reading.get_attribute('data-plan-date')
    offline_reading.click()
    mark_complete.click()
    expect(completed).to_have_attribute('aria-pressed', 'true')
    # WebKit's offline emulation blocks reloads, so leave the origin stopped during its reload.
    webkit = browser.browser_type.name == 'webkit'
    if webkit:
        context.set_offline(False)
    page.reload(wait_until='domcontentloaded')
    page.get_by_role('button', name='View schedule').click()
    expect(offline_reading.locator('..').get_by_text('✓ Complete')).to_be_visible()
    schedule.get_by_role('button', name='Close', exact=True).click()
    if webkit:
        context.set_offline(True)
    reconnect()
    progress_url = base + '/api/account-content/reading-progress'
    offline_item = plan_id + '|' + offline_date
    assert not any(row['item'] == offline_item for row in other.request.get(progress_url).json()['items'])
    context.set_offline(False)
    for _ in range(50):
        if any(row['item'] == offline_item and row['value'].get('42:1')
               for row in other.request.get(progress_url).json()['items']):
            break
        time.sleep(.1)
    else:
        raise AssertionError('Reading marked offline did not synchronize after reconnecting')
    page.goto(saved_url)
    expect(page.get_by_text('Personal song', exact=False)).to_have_count(0)
    expect(page.get_by_role('button', name='Delete song', exact=True)).to_have_count(0)
    actions = page.locator('.song-item-actions')
    expect(actions.get_by_role('button', name='Favorite song')).to_be_visible()
    page.get_by_role('button', name='Edit', exact=True).click()
    editor = page.get_by_role('dialog', name='Edit song')
    remove = editor.get_by_role('button', name='Delete song', exact=True)
    remove.click()
    confirmation = page.get_by_role('dialog', name='Delete your song “Updated custom song”?')
    confirmation.get_by_role('button', name='Cancel', exact=True).click()
    expect(remove).to_be_enabled()
    remove.click()
    confirmation.get_by_role('button', name='Delete song', exact=True).click()
    expect(page.get_by_role('button', name='Add custom song')).to_be_visible()
    add_song.click()
    editor = page.get_by_role('dialog', name='Add custom song')
    editor.get_by_role('textbox', name='Title').fill('Photo and video practice')
    expect(editor.get_by_role('checkbox', name='Share with approved ACS members')).to_be_checked()
    editor.get_by_label('Lyrics photo').set_input_files({'name': 'lyrics.png', 'mimeType': 'image/png', 'buffer': base64.b64decode(PNG)})
    editor.get_by_label('Practice audio or video').set_input_files({'name': 'practice.mp4', 'mimeType': 'video/mp4', 'buffer': practice_video.read_bytes()})
    editor.get_by_role('button', name='Save song').click()
    expect(page.get_by_role('heading', name='Photo and video practice')).to_be_visible()
    practice = page.locator('[data-song-practice] video')
    expect(practice).to_be_visible()
    practice.evaluate('video => { video.muted = true; return video.play(); }')
    page.wait_for_function("() => document.querySelector('[data-song-practice] video')?.currentTime > 0")
    practice.evaluate('video => video.pause()')
    expect(page.get_by_role('img', name='Lyrics photo for Photo and video practice')).to_be_visible()
    expect(page.get_by_role('group', name='Transpose')).to_have_count(0)
    page.get_by_role('button', name='Share song link').click()
    sharing = page.get_by_role('dialog', name='Share link')
    song_link = sharing.locator('input').input_value()
    assert song_link.startswith(base + '/#songs/community/')
    sharing.get_by_role('button', name='Copy link').click()
    navigate('messages/' + group)
    page.get_by_role('textbox', name='Message', exact=True).fill(song_link)
    page.get_by_role('button', name='Send message').click()
    expect(page.get_by_role('link', name=song_link, exact=True)).to_be_visible()

    member_page = peer.new_page()
    member_page.goto(base + '/#songs', wait_until='domcontentloaded')
    setup = member_page.get_by_role('dialog', name='Set up ACS on this device')
    setup.get_by_role('checkbox').check()
    setup.get_by_role('button', name='Got it').click()
    member_page.get_by_role('link', name='Community songs', exact=True).click()
    expect(member_page.get_by_role('link', name='Photo and video practice', exact=False)).to_have_attribute('href', song_link.removeprefix(base + '/'))
    member_page.goto(base + '/#messages/' + group, wait_until='domcontentloaded')
    member_page.get_by_role('link', name=song_link, exact=True).click()
    expect(member_page.get_by_role('heading', name='Photo and video practice')).to_be_visible()
    expect(member_page.get_by_role('img', name='Lyrics photo for Photo and video practice')).to_be_visible()
    expect(member_page.get_by_role('button', name='Edit', exact=True)).to_have_count(0)
    member_practice = member_page.locator('[data-song-practice] video')
    member_practice.evaluate('video => { video.muted = true; return video.play(); }')
    member_page.wait_for_function("() => document.querySelector('[data-song-practice] video')?.currentTime > 0")
    member_page.close()

    check_notification_status(page, navigate)
    page.get_by_role('searchbox', name='Search notifications').fill('historical test')
    expect(page.get_by_role('link', name='Fixture history', exact=False)).to_be_visible()
    expect(page.get_by_text('Fixture unread', exact=True)).to_have_count(0)
    page.get_by_role('link', name='Notification settings').click()
    expect(page.get_by_role('checkbox', name='Direct messages push', exact=True)).to_be_checked()
    page.get_by_role('checkbox', name='Direct messages push', exact=True).uncheck()
    page.get_by_role('button', name='Save notification preferences').click()
    expect(page.get_by_text('Account preferences saved.')).to_be_visible()
    assert not other.request.get(base + '/api/push/delivery').json()['direct']['push']

    navigate('direct-message/' + thread)
    page.get_by_role('button', name='View profile picture', exact=True).click()
    viewer = page.get_by_role('dialog', name='Profile picture')
    expect(viewer.get_by_role('img')).to_be_visible()
    viewer.get_by_role('button', name='Close photo').click()
    navigate('messages/' + group)
    page.get_by_role('button', name='Fixture group', exact=True).click()
    members = page.get_by_role('dialog', name='Group members')
    expect(members.get_by_text('Fixture peer', exact=True)).to_be_visible()
    avatar = members.get_by_role('button', name='View profile picture of Fixture peer')
    assert avatar.evaluate("""button => {
      const box = button.getBoundingClientRect();
      const image = button.querySelector('img').getBoundingClientRect();
      return box.width === box.height && box.width === image.width && box.height === image.height;
    }"""), 'The avatar photo should fill its circular button'
    close_members = members.get_by_role('button', name='Close', exact=True)
    expect(close_members.locator('svg')).to_have_count(1)
    expect(close_members).to_have_text('')
    avatar.click()
    expect(viewer.get_by_role('img')).to_be_visible()
    viewer.get_by_role('button', name='Close photo').click()
    close_members.click()

    navigate('new-glimmer')
    page.locator('input[name=album]').set_input_files(
        {'name': 'fixture.png', 'mimeType': 'image/png', 'buffer': base64.b64decode(PNG)})
    page.get_by_role('searchbox', name='Display name, email, or phone').fill('Fixture peer')
    page.get_by_role('button', name='Find', exact=True).click()
    page.get_by_role('button', name='Fixture peer', exact=True).click()
    page.get_by_role('button', name='Share glimmer', exact=True).click()
    expect(page.locator('.reel-caption')).to_contain_text('Fixture peer')

    navigate('settings')
    page.get_by_label('Message attachments to keep on this device').select_option('all')
    page.get_by_label('Maximum per attachment (MiB)').fill('1')
    page.get_by_label('Total attachment storage (MiB)').fill('2')
    page.get_by_role('button', name='Save limits').click()
    expect(page.get_by_text('0 MiB used by cached attachments.')).to_be_visible()
    urls = ['/api/direct-messages/' + thread + '/attachment?message=' + str(message) for message in messages]
    usage = page.evaluate("""async urls => {
      const api = await import('/api.js');
      for (const index of [2, 0, 1]) await api.storedChatAttachment(urls[index], 'text/plain', 1000 + index);
      return api.attachmentUsage();
    }""", urls)
    assert usage == 2 * 850 * 1024, usage
    context.set_offline(True)
    assert page.evaluate("""async urls => {
      const {storedChatAttachment} = await import('/api.js');
      const files = await Promise.all(urls.map(url => storedChatAttachment(url, 'text/plain')));
      return files.map(file => Boolean(file));
    }""", urls) == [False, True, True]
    context.set_offline(False)
    assert context.request.get(base + urls[0]).ok
    page.get_by_label('Total attachment storage (MiB)').fill('1')
    page.get_by_role('button', name='Save limits').click()
    expect(page.get_by_text('0.83 MiB used by cached attachments.')).to_be_visible()

    navigate('play/' + video)
    iframe = page.locator('.youtube-stage iframe')
    expect(iframe).to_have_attribute('data-generation', '1')
    page.locator('#media-stage [data-player=toggle]').click()
    expect(page.locator('#media-stage [data-player=toggle]')).to_have_attribute('aria-label', 'Pause')
    page.evaluate("window.fixtureYouTubeFrame = document.querySelector('.youtube-stage iframe')")
    page.get_by_role('button', name='Minimize player', exact=True).click()
    expect(page.locator('body')).to_have_attribute('data-page', 'media')
    expect(page.locator('#media-stage')).to_have_class('player-stage youtube-mini')
    page.get_by_role('link', name='Home', exact=True).filter(visible=True).first.click()
    expect(page.locator('#media-stage')).to_have_class('player-stage youtube-mini')
    expect(iframe).to_have_attribute('data-generation', '1')
    assert iframe.bounding_box()['height'] == 200
    assert iframe.bounding_box()['width'] == 200
    controls = page.locator('#media-stage .playback-actions button:visible')
    boxes = [control.bounding_box() for control in controls.all()]
    assert len(boxes) == 4 and all(box['width'] >= 44 and box['height'] >= 44 for box in boxes)
    assert max(box['y'] for box in boxes) - min(box['y'] for box in boxes) < 1
    assert page.evaluate("""() => {
      const viewport = window.visualViewport;
      const player = document.querySelector('#media-stage');
      const footer = document.querySelector('#mobile-nav');
      const gap = footer.getBoundingClientRect().top - player.getBoundingClientRect().bottom;
      Object.defineProperty(viewport, 'height', {value: viewport.height - 60, configurable: true});
      viewport.dispatchEvent(new Event('resize'));
      const movedGap = footer.getBoundingClientRect().top - player.getBoundingClientRect().bottom;
      delete viewport.height;
      viewport.dispatchEvent(new Event('resize'));
      return gap >= 0 && Math.abs(movedGap - gap) <= 1;
    }"""), 'YouTube should stay above the footer as the visible viewport changes'
    expect(page.locator('#media-stage [data-player=toggle]')).to_have_attribute('aria-label', 'Pause')
    page.evaluate("""() => {
      Object.defineProperty(document, 'hidden', {value: true, configurable: true});
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    }""")
    expect(page.locator('#media-stage [data-player=toggle]')).to_have_attribute('aria-label', 'Play')
    expect(page.get_by_text('YouTube paused. Select Play to resume.')).to_be_visible()
    page.locator('#media-stage [data-player=toggle]').click()
    expect(page.locator('#media-stage [data-player=toggle]')).to_have_attribute('aria-label', 'Pause')
    page.evaluate("""() => {
      const viewport = window.visualViewport;
      Object.defineProperty(viewport, 'height', {value: 320, configurable: true});
      viewport.dispatchEvent(new Event('resize'));
    }""")
    expect(page.locator('#media-stage')).to_have_class('player-stage docked')
    expect(page.locator('#mini')).to_be_visible()
    expect(page.locator('#mini').get_by_text('Paused · 0:31 / 2:00')).to_be_visible()
    page.evaluate("delete window.visualViewport.height; window.visualViewport.dispatchEvent(new Event('resize'))")
    expect(page.locator('#media-stage')).to_have_class('player-stage youtube-mini')
    grip = page.get_by_role('button', name='Hide minimized YouTube player (arrow keys move it)')
    grip.press('ArrowRight')
    grip.press('ArrowDown')
    position = iframe.bounding_box()
    page.mouse.move(position['x'] + position['width'] / 2, position['y'] + position['height'] / 2)
    page.mouse.down()
    page.mouse.move(125, 270, steps=8)
    page.mouse.up()
    stage = page.locator('#media-stage')
    assert abs(stage.bounding_box()['x']-25)<3
    assert abs(stage.bounding_box()['y']-170)<3
    assert stage.bounding_box()['y'] >= page.locator('.topbar').bounding_box()['height']
    page.locator('#media-stage [data-player=toggle]').click()
    expect(page.locator('#media-stage [data-player=toggle]')).to_have_attribute('aria-label', 'Pause')
    grip.click()
    restore = page.get_by_role('button', name='Restore minimized YouTube player')
    expect(restore).to_be_visible()
    expect(stage).to_have_class('player-stage docked')
    expect(page.locator('#mini')).to_be_hidden()
    restore.click()
    expect(stage).to_have_class('player-stage youtube-mini')
    expect(page.locator('#media-stage [data-player=toggle]')).to_have_attribute('aria-label', 'Play')
    page.get_by_role('button', name='Open full player').click()
    expect(iframe).to_have_attribute('data-generation', '1')
    expect(page.locator('#media-stage [data-player=toggle]')).to_have_attribute('aria-label', 'Play')
    assert page.evaluate("document.querySelector('.youtube-stage iframe') === window.fixtureYouTubeFrame")
    navigate('play/' + native)
    page.locator('#media-stage [data-player=toggle]').click()
    page.wait_for_function("() => document.querySelector('#media-stage video').currentTime > 0")
    page.evaluate("""() => {
      const video = document.querySelector('#media-stage video');
      window.fixtureVideo = video;
      let pip;
      Object.defineProperty(document, 'pictureInPictureEnabled', {get: () => true});
      Object.defineProperty(document, 'pictureInPictureElement', {get: () => pip});
      video.requestPictureInPicture = async () => {pip = video; video.dispatchEvent(new Event('enterpictureinpicture'))};
      document.exitPictureInPicture = async () => {pip = null; video.dispatchEvent(new Event('leavepictureinpicture'))};
      video.dispatchEvent(new Event('webkitpresentationmodechanged'));
    }""")
    page.locator('#media-stage [data-player=pip]').click()
    page.get_by_role('link', name='Home', exact=True).filter(visible=True).first.click()
    mini = page.locator('#mini')
    expect(mini).to_be_visible()
    expect(mini.get_by_role('button', name='Exit picture in picture')).to_be_visible()
    assert mini.evaluate("""player => {
      const footer = document.querySelector('#mobile-nav');
      const viewport = window.visualViewport;
      const gap = footer.getBoundingClientRect().top - player.getBoundingClientRect().bottom;
      Object.defineProperty(viewport, 'height', {value: viewport.height - 60, configurable: true});
      viewport.dispatchEvent(new Event('resize'));
      const movedGap = footer.getBoundingClientRect().top - player.getBoundingClientRect().bottom;
      delete viewport.height;
      viewport.dispatchEvent(new Event('resize'));
      return gap >= 0 && Math.abs(movedGap - gap) <= 1;
    }"""), 'The mini-player should stay above the footer when the visible viewport changes'
    assert page.evaluate('document.pictureInPictureElement === window.fixtureVideo && !window.fixtureVideo.paused')
    mini.get_by_role('button', name='Exit picture in picture').click()
    mini.get_by_role('link', name='Fixture native video', exact=False).click()
    assert page.evaluate("document.querySelector('#media-stage video') === window.fixtureVideo")

    minute = int(time.time() // 60) % 1440
    schedule = {
        'zone': 'UTC', 'start_min': 0, 'end_min': 0, 'revival_mode': 'custom',
        'revival_start_min': (minute - 15) % 1440, 'revival_end_min': (minute + 15) % 1440,
        'revival_lock_min': 2
    }
    quiet = other.request.post(base + '/api/quiet-hours', data=schedule)
    assert quiet.ok
    page.reload(wait_until='domcontentloaded')
    first_timer = page.get_by_role('dialog', name='Morning Revival')
    expect(first_timer.get_by_role('timer')).to_be_visible()
    for _ in range(50):
        if other.request.get(base + '/api/revival-timer').json().get('running'):
            break
        time.sleep(.1)
    else:
        raise AssertionError('Morning Revival did not start the account timer')
    second_page = other.new_page()
    with second_page.expect_response(lambda response: response.url.endswith('/api/revival-timer') and response.request.method == 'GET'):
        second_page.goto(base + '/#home', wait_until='domcontentloaded')
    second_timer = second_page.get_by_role('dialog', name='Morning Revival')
    expect(second_timer.get_by_role('timer')).to_be_visible()
    for timer in (first_timer, second_timer):
        for label in ('Pause', 'Reset', 'Resume'):
            expect(timer.get_by_role('button', name=label, exact=True)).to_have_count(0)
    initial = second_timer.get_by_role('timer').inner_text()
    expect(second_timer.get_by_role('timer')).not_to_have_text(initial, timeout=12000)

    quiet = other.request.post(base + '/api/quiet-hours', data={**schedule, 'revival_content': 'seven_minutes'})
    assert quiet.ok
    second_page.reload(wait_until='domcontentloaded')
    guided = second_page.get_by_role('dialog', name='Seven Minutes with the Lord')
    next_step = guided.get_by_role('button', name='Next')
    expect(next_step).to_be_disabled()
    check_seven_minutes_control_row(guided)
    second_page.evaluate("""() => {
      const now = Date.now;
      Date.now = () => now() + 31000;
      window.dispatchEvent(new Event('focus'));
    }""")
    expect(next_step).to_be_enabled()
    next_step.tap()
    expect(guided.get_by_role('heading', name='Pray', exact=True)).to_be_visible()
    expect(next_step).to_be_disabled()
    assert not errors, errors
    for active in contexts:
        active.close()


def main():
    with tempfile.TemporaryDirectory(prefix='atlcs-browser-') as scratch:
        with socket.socket() as server:
            server.bind(('127.0.0.1', 0))
            port = str(server.getsockname()[1])
        base = 'http://127.0.0.1:' + port
        database = Path(scratch, 'hub.sqlite')
        with open(Path(scratch, 'preview.log'), 'w+', encoding='utf-8') as log:
            process = None

            def reconnect():
                nonlocal process
                process = subprocess.Popen(['node', 'scripts/preview.mjs'], cwd=ROOT,
                                           env={**os.environ, 'ATLCS_PORT': port, 'ATLCS_PREVIEW_DB': str(database)},
                                           stdout=log, stderr=log)
                for _ in range(150):
                    if process.poll() is not None:
                        break
                    try:
                        with urlopen(base + '/version.json', timeout=1):
                            return
                    except OSError:
                        time.sleep(.1)
                log.seek(0)
                raise RuntimeError('Isolated preview did not start: ' + log.read())

            def disconnect():
                if process and process.poll() is None:
                    process.kill()
                    process.wait(timeout=5)

            try:
                reconnect()
                fixtures = fixture(database)
                with sync_playwright() as playwright:
                    engine = os.getenv('ATLCS_BROWSER', 'chromium')
                    browser = getattr(playwright, engine).launch()
                    run_browser(browser, base, fixtures, disconnect, reconnect)
                    browser.close()
                    print(engine + ' browser improvements passed')
            finally:
                disconnect()


if __name__ == '__main__':
    main()
