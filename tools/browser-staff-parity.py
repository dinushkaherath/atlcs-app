"""Compare the standalone staff prototype with an isolated ACS preview.

Needs ATLCS_TEST_URL and ATLCS_PREVIEW_DB (a running preview), ATLCS_STAFF_PROTOTYPE_URL (for example
python3 -m http.server --directory docs/staff-portal, then …/timesheet-prototype.html) and
ATLCS_STAFF_SCREENSHOTS. Use a fresh preview database: each run registers six accounts, and
registration allows 50 attempts per ten minutes from one client."""
import csv
import io
import json
import os
import re
import sqlite3
import time
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

from PIL import Image
from playwright.sync_api import expect, sync_playwright

ACS = os.environ['ATLCS_TEST_URL'].rstrip('/')
PROTOTYPE = os.environ['ATLCS_STAFF_PROTOTYPE_URL']
DB = Path(os.environ['ATLCS_PREVIEW_DB']).resolve()
OUT = Path(os.environ['ATLCS_STAFF_SCREENSHOTS'])
OUT.mkdir(parents=True, exist_ok=True)
assert all(urlsplit(url).hostname in ('localhost', '127.0.0.1') for url in (ACS, PROTOTYPE))
assert DB.is_file()
PASSWORD = 'StaffFixturePassword123!'
POINTER_ONLY = os.environ.get('ATLCS_STAFF_POINTER_ONLY') == '1'
PPM = "()=>getComputedStyle(document.querySelector('.staff-calendar,[style*=--ppm]')||document.body).getPropertyValue('--ppm')"
LOCAL = """window.claude={use:async()=>null};
Object.defineProperty(navigator,'clipboard',{value:{writeText:async data=>window.fixtureCsv=data}});"""
BROWSER = """localStorage.setItem('atlcs:browser-setup-opt-out','1');
localStorage.setItem('atlcs:welcome-guide-seen','1');"""


def register(playwright, name, role=None):
    api = playwright.request.new_context(base_url=ACS)
    email = uuid4().hex + '@example.test'
    result = api.post('/api/auth/register', data={'name': name, 'email': email, 'password': PASSWORD})
    assert result.ok, result.text()
    with sqlite3.connect(DB) as connection:
        user = connection.execute('SELECT user_id FROM accounts WHERE email=?', (email,)).fetchone()[0]
        if role == 'administrator':
            connection.execute('INSERT INTO media_admins(user_id) VALUES(?)', (user,))
        elif role:
            connection.execute('INSERT INTO account_roles(user_id,role) VALUES(?,?)', (user, role))
    return api, user


def context(browser, width, state=None):
    result = browser.new_context(viewport={'width': width, 'height': 844 if width == 390 else 900},
                               is_mobile=width == 390, has_touch=width == 390, storage_state=state,
                               service_workers='block', reduced_motion='reduce')
    result.set_default_timeout(9000)
    return result


def until(page, predicate, timeout=9):
    """Poll a function in the page. The app's CSP refuses wait_for_function string expressions."""
    end = time.monotonic() + timeout
    while not page.evaluate(predicate):
        assert time.monotonic() < end, predicate
        page.wait_for_timeout(50)


def route(page, hash_, marker):
    page.goto(ACS + '/#team/' + hash_)
    expect(page.locator(marker).first).to_be_attached()
    page.wait_for_timeout(120)


def verify_footer(page, staff_access):
    page.goto(ACS + '/#home')
    nav = page.get_by_role('navigation', name='Main navigation')
    if not staff_access:
        # Signed-out visitors get the sign-in entry screen, without the tabs or any Team link.
        expect(page.locator('.account-entry')).to_be_visible()
        expect(nav).to_be_hidden()
        expect(page.locator('a[href^="#team"]:visible, [data-tab=staff]:visible')).to_have_count(0)
        page.goto(ACS + '/#team/sheet')
        expect(page.locator('.account-entry')).to_be_visible()
        expect(page.locator('.staff-grid, .staff-header')).to_have_count(0)
        return
    labels = ['Home', 'Hear', 'Read', 'Sing', 'More'] + (['Team'] if staff_access else [])
    expect(nav.get_by_role('link')).to_have_text(labels)
    bounds = nav.get_by_role('link').evaluate_all("""items => items.map(item => {
      const r=item.getBoundingClientRect();return [r.top,r.right];
    })""")
    assert len({top for top, right in bounds}) == 1 and bounds[-1][1] <= page.viewport_size['width']
    for tab in ['More', 'Home']:
        nav.get_by_role('link', name=tab, exact=True).click()
        expect(page.locator('main a[href^="#team"]')).to_have_count(0)
    if staff_access:
        team = nav.get_by_role('link', name='Team', exact=True)
        team.click()
        expect(page).to_have_url(ACS + '/#team/today')
        toggle = nav.locator('[data-tab=staff]')
        expect(toggle).to_have_accessible_name('Close Team menu')
        expect(toggle).to_have_text('')
        expect(toggle.locator('svg')).to_be_visible()
        menu = nav.get_by_role('group', name='Team portal')
        expect(toggle).to_have_attribute('aria-expanded', 'true')
        menu.get_by_role('link', name='Sheet').click()
        expect(page).to_have_url(ACS + '/#team/sheet')
        expect(page.locator('.staff-header').get_by_role('heading', name='Timesheet', exact=True)).to_be_visible()
        expect(page.locator('main .staff-tabs')).to_have_count(0)
        expect(menu.get_by_role('link', name='Sheet')).to_have_attribute('aria-current', 'page')
        links = menu.get_by_role('link')
        expect(links).to_have_text(['Today', 'Lists', 'Coord', 'Sheet'])
        offsets = links.evaluate_all("""links => {
          const bounds = links[0].closest('.staff-footer-menu').getBoundingClientRect();
          const width = bounds.width / links.length;
          return links.flatMap((link, index) => {
            const rect = link.getBoundingClientRect();
            return [Math.abs(rect.left - bounds.left - index * width), Math.abs(rect.width - width),
                    Math.abs(rect.top - bounds.top), Math.abs(rect.bottom - bounds.bottom)];
          });
        }""")
        assert max(offsets) <= 1, offsets
        toggle.click()
        expect(toggle).to_have_attribute('aria-expanded', 'false')
        expect(toggle).to_have_accessible_name('Open Team menu')
        expect(toggle).to_have_text('Team')
        expect(nav.get_by_role('link', name='Home')).to_be_visible()
        expect(page).to_have_url(ACS + '/#team/sheet')
        toggle.press('Enter')
        expect(toggle).to_have_attribute('aria-expanded', 'true')
        home = nav.get_by_role('link', name='Home', exact=True)
        expect(home).to_be_visible()
        home.click()
        expect(page).to_have_url(ACS + '/#home')
        expect(nav.get_by_role('link')).to_have_text(labels)


def verify_tab_loading(page):
    page.add_init_script("""{
      const fetchData=window.fetch;
      window.teamRequests=[];
      window.fetch=async (...args)=>{
        const url=new URL(args[0].url??args[0],location.href);
        if(url.pathname.startsWith('/api/staff/')){
          teamRequests.push(url.pathname+url.search);
          if(window.holdTeamPath===url.pathname)await new Promise(resolve=>window.finishTeamRead=resolve);
        }
        return fetchData(...args);
      };
    }""")
    page.goto(ACS + '/#team/today')
    expect(page.locator('.staff-today-layout')).to_be_visible()
    menu = page.get_by_role('group', name='Team portal')
    # Students and Events sit in the Lists section's own tab bar.
    lists = page.get_by_role('navigation', name='Lists')
    menu.get_by_role('link', name='Lists').click()
    expect(page).to_have_url(ACS + '/#team/lists')
    page.evaluate("window.holdTeamPath='/api/staff/students'")
    lists.get_by_role('link', name='Students').click()
    # The section draws at once while its students are still loading.
    expect(page.locator('main').get_by_role('heading', name='Lists', exact=True)).to_be_visible()
    expect(page.get_by_text('Loading lists…')).to_be_visible()
    expect(lists.get_by_role('link', name='Students')).to_have_attribute('aria-current', 'page')
    until(page, '()=>typeof window.finishTeamRead==="function"')
    page.evaluate("window.holdTeamPath=null;window.finishTeamRead()")
    expect(page.get_by_role('heading', name='Student directory', exact=True)).to_be_visible()
    query = page.locator('[data-filter=q]')
    with page.expect_response(lambda r: '/api/staff/students?' in r.url and 'q=fixture' in r.url):
        query.fill('fixture')
    expect(page.locator('[data-student-results]')).to_contain_text('No students')
    menu.get_by_role('link', name='Sheet').click()
    week = page.locator('[data-act=pick-week]').first
    week.select_option('2')
    scroll = page.locator('#page-scroll')
    offset = scroll.evaluate('(el)=>el.scrollTop=500')
    menu.get_by_role('link', name='Lists').click()
    lists.get_by_role('link', name='Events').click()
    expect(page.get_by_role('heading', name='Team events')).to_be_visible()
    page.evaluate(r"""window.holdTeamPath=teamRequests.find(url=>/^\/api\/staff\/weeks\/[^/]+$/.test(url));
      window.finishTeamRead=null""")
    menu.get_by_role('link', name='Sheet').click()
    until(page, '()=>typeof window.finishTeamRead==="function"')
    expect(week).to_have_value('2')
    assert abs(scroll.evaluate('(el)=>el.scrollTop') - offset) < 6
    notes = page.locator('[data-week-note] textarea')
    original = notes.input_value()
    notes.fill('Draft during refresh')
    with page.expect_response(lambda r: '/api/staff/weeks/' in r.url):
        page.evaluate("window.holdTeamPath=null;window.finishTeamRead()")
    expect(notes).to_have_value('Draft during refresh')
    notes.fill(original)
    page.evaluate("window.holdTeamPath='/api/staff/students'")
    menu.get_by_role('link', name='Lists').click()
    lists.get_by_role('link', name='Students').click()
    expect(query).to_have_value('fixture')
    expect(page.locator('[data-student-results]')).to_contain_text('No students')
    requests = page.evaluate('teamRequests')
    assert requests.count('/api/staff/me') == 1
    assert not any('names=1' in url for url in requests)
    denied = lambda route: route.fulfill(status=403, json={'error': 'Staff access required.'})
    page.route('**/api/staff/today?**', denied)
    menu.get_by_role('link', name='Today').click()
    expect(page.locator('.staff-today-layout')).to_have_count(0)
    expect(page.get_by_role('button', name='Try again')).to_be_visible()
    page.route('**/api/staff/me', denied)
    menu.get_by_role('link', name='Lists').click()
    lists.get_by_role('link', name='Students').click()
    expect(page.get_by_text('Team access is required to open this area.')).to_be_visible()
    expect(query).to_have_count(0)
    page.close()


def proto_store(page):
    return page.evaluate("JSON.parse(localStorage.getItem('fts-timesheet-v1'))")


def pair(label, prefix, prototype, acs):
    captures = [Image.open(io.BytesIO(page.screenshot(animations='disabled'))).convert('RGB')
                for page in (prototype, acs)]
    size = (sum(img.width for img in captures), max(img.height for img in captures))
    combined = Image.new('RGB', size)
    combined.paste(captures[0], (0, 0))
    combined.paste(captures[1], (captures[0].width, 0))
    combined.save(OUT / (prefix + '-' + label + '.webp'), quality=84)


def choose_week(page, selector, week):
    page.locator(selector).select_option(str(week))
    expect(page.locator(selector)).to_have_value(str(week))


def steady(locator):
    """Scroll a locator into view and wait until it stops moving."""
    locator.scroll_into_view_if_needed()
    last = None
    for _ in range(40):
        box = locator.bounding_box()
        if box == last:
            return
        last = box
        locator.page.wait_for_timeout(60)


def set_day(page, selector, day, width):
    if width == 390:
        # Phones keep the hidden day headings in the grid next to the day tabs.
        page.locator(selector % day + ':visible').click()


def point(page, selector, minute, pixel_scale, *, origin=240, bring_into_view=True):
    column = page.locator(selector)
    expect(column).to_have_count(1)
    if bring_into_view:
        column.evaluate("""(el,dy) => {
          const page = document.querySelector('#page-scroll') ?? document.scrollingElement;
          page.scrollTop += el.getBoundingClientRect().top + dy - innerHeight * .39;
        }""", (minute - origin) * pixel_scale)
    rect = column.bounding_box()
    return rect['x'] + rect['width'] * .70, rect['y'] + (minute - origin) * pixel_scale


def drag(page, start, end, *, touch=False, hold=False, moving_ids=None):
    page.bring_to_front()
    source = page.evaluate("""([x,y]) => {
      const block=document.elementFromPoint(x,y)?.closest('.staff-block');
      return block && [block.getBoundingClientRect().width, block.style.getPropertyValue('--activity'),
        Boolean(document.elementFromPoint(x,y).closest('.staff-resize'))];
    }""", list(start))

    def verify_edit_preview():
        if page.url.startswith(ACS):
            assert page.evaluate("getSelection().toString()") == ''
            if touch:
                guide = page.locator('.staff-touch-time')
                expect(guide).to_be_visible()
                assert guide.evaluate("e => getComputedStyle(e,'::after').width") == '10px'
                assert guide.bounding_box()['width'] < page.locator('.staff-grid-overflow').bounding_box()['width'] / 2
        if hold and not source and page.url.startswith(ACS):
            expect(page.locator('.staff-grid-preview')).to_have_text(re.compile(r'\d.* – .*\d'))
            expect(page.locator('.staff-hover')).to_have_count(0)
        if moving_ids:
            for identity in moving_ids:
                expect(page.locator(f'[data-preview-block="{identity}"]').first).to_be_visible()
            expect(page.locator('.staff-drag-summary')).to_contain_text('Mon')
            if page.locator('[data-grid-column="1"]').count():
                expect(page.locator(f'[data-grid-column="1"] [data-preview-block="{moving_ids[-1]}"]')).to_be_visible()
        elif source:
            preview = page.locator('[data-resize-label]' if source[2] else '.staff-grid-preview')
            if source[2]:
                expect(preview).to_have_attribute('data-resize-label', re.compile(r' – .* · .* (hr|min)$'))
            expect(preview).to_be_visible()
            assert abs(preview.bounding_box()['width'] - source[0]) < 1
            assert preview.evaluate("el => el.style.getPropertyValue('--activity')") == source[1]

    if touch:
        page.evaluate("""([x,y,tx,ty]) => {
          const target=document.elementFromPoint(x,y);
          if(!target?.closest('.col, .staff-column'))throw new Error('Touch hit '+target?.outerHTML.slice(0,300)+' at '+[x,y]);
          const emit=(name,cx,cy)=>{
            const touch={target,identifier:1,clientX:cx,clientY:cy};
            const event=new Event(name,{bubbles:true,cancelable:true});
            Object.defineProperties(event,{touches:{value:name==='touchend'?[]:[touch]},changedTouches:{value:[touch]}});
            target.dispatchEvent(event);
          };
          emit('touchstart',x,y);
          window.staffFixtureMove=()=>emit('touchmove',tx,ty);
          window.staffFixtureRelease=()=>emit('touchend',tx,ty);
        }""", [*start, *end])
        if page.url.startswith(PROTOTYPE):
            page.wait_for_timeout(520)  # The reference draws its move preview on touchmove.
        else:
            preview_selector = '[data-resize-label]' if source and source[2] else '.staff-grid-preview'
            expect(page.locator(preview_selector).first).to_be_attached(timeout=4000)
        if not moving_ids:
            verify_edit_preview()
        page.evaluate('window.staffFixtureMove()')
        if moving_ids:
            verify_edit_preview()
        if source and source[2]:
            bottom = page.locator('[data-resize-label]').bounding_box()
            assert abs(bottom['y'] + bottom['height'] - end[1]) <= 6
        page.evaluate('window.staffFixtureRelease()')
    else:
        page.mouse.move(*start)
        page.mouse.down()
        if hold:
            expect(page.locator('.staff-grid-preview')).to_be_visible()
        page.mouse.move(*end, steps=7)
        verify_edit_preview()
        page.mouse.up()


def prototype_add(page, minute, name, width, duration=0):
    x, y = point(page, '.col[data-day="0"]', minute, 1.6, origin=360)
    if duration:
        drag(page, (x, y + 2), (x, y + (duration - 5) * 1.6 + 2), touch=width == 390)
    elif width == 390:
        page.touchscreen.tap(x, y + 2)
        expect(page.locator('.qt')).to_have_count(0)
        page.wait_for_timeout(400)
        drag(page, (x, y + 2), (x, y + 2), touch=True)
    else:
        page.mouse.click(x, y + 2)
    if width == 390:
        # Consume the prototype's synthetic-click suppression after our
        # dispatched touch event (the fixture emits no compatibility mouse event).
        page.locator('#main').dispatch_event('click')
    field = page.locator('.qt')
    field.fill(name)
    field.press('Enter')
    page.locator('[data-a=bclr]').click()
    return page.locator('.ev').filter(has_text=name)


def acs_add(page, minute, name, width, duration=0):
    # A tap near the previous one (500 ms with a mouse, 330 ms and 35 px by touch) is a
    # double-tap that zooms the grid, so let the last activity's taps expire first.
    page.wait_for_timeout(550)
    x, y = point(page, '.staff-column[data-grid-column="0"]', minute, 1.6)
    if width == 390 and not POINTER_ONLY:
        page.touchscreen.tap(x, y + 2)
    else:
        page.mouse.click(x, y + 2)
    page.wait_for_timeout(500)
    expect(page.locator('[data-quick-title]')).to_have_count(0)
    x, y = point(page, '.staff-column[data-grid-column="0"]', minute, 1.6)
    drag(page, (x, y + 2), (x, y + (max(5, duration) - 5) * 1.6 + 2),
         touch=width == 390 and not POINTER_ONLY, hold=not duration)
    selected = page.locator('.staff-block.selected')
    expect(selected).to_have_attribute('style', re.compile('--length:' + str(duration or 5) + ';'))
    block_id = selected.get_attribute('data-block')
    with sqlite3.connect(DB) as connection:
        saved = connection.execute('SELECT start_minute,end_minute,status FROM staff_entries WHERE id=?', (block_id,)).fetchone()
        assert saved == (minute, minute + (duration or 5), 'planned'), saved
    title = page.get_by_role('textbox', name='Activity name', exact=True)
    details = page.get_by_role('button', name='More details', exact=True)
    expect(details.locator('svg')).to_be_visible()
    field, icon = title.bounding_box(), details.bounding_box()
    assert 0 <= icon['x'] - field['x'] - field['width'] <= 8
    actions = page.locator('.staff-quick-actions button')
    assert actions.count() == 2
    boxes = sorted([icon, *(button.bounding_box() for button in actions.all())], key=lambda box: box['x'])
    right = field['x'] + field['width']
    assert field['x'] >= 0
    for box in boxes:
        assert 0 <= box['x'] - right <= 8
        assert abs(box['y'] + box['height']/2 - field['y'] - field['height']/2) < 1
        right = box['x'] + box['width']
    assert right <= width
    # A just-created activity offers repeat options instead of attendance marks;
    # name it, close it and reopen it to mark attendance.
    expect(page.get_by_role('group', name='Attendance')).to_have_count(0)
    title.fill(name)
    page.get_by_role('button', name='Close editor', exact=True).click()
    expect(page.locator('.staff-selection')).to_have_count(0)
    created = page.locator(f'.staff-block[data-block="{block_id}"]')
    expect(created).to_contain_text(name)
    # Two taps on one spot within 500 ms zoom the grid, so let the creating tap expire.
    page.wait_for_timeout(550)
    if width == 390 and not POINTER_ONLY:
        box = created.bounding_box()
        page.touchscreen.tap(box['x'] + box['width'] / 2, box['y'] + min(box['height'] / 2, 6))
    else:
        created.click(position={'x': created.bounding_box()['width'] / 2, 'y': 4})
    expect(page.get_by_role('group', name='Attendance')).to_be_visible()
    expect(title).to_have_value(name)
    for status, mark in [('Absent', 'A'), ('Tardy', 'T')]:
        page.get_by_role('button', name=status, exact=True).click()
        if status == 'Tardy':
            page.get_by_role('button', name='Mark Tardy', exact=True).click()
        expect(selected.locator('.staff-mark')).to_have_text(mark)
        expect(selected).to_have_attribute('aria-label', re.compile(status))
    expect(selected.locator('.staff-mark')).to_have_text('T')
    page.get_by_role('button', name='Tardy', exact=True).click()
    page.get_by_role('button', name='Clear mark', exact=True).click()
    expect(selected.locator('.staff-mark')).to_have_count(0)
    expect(page.locator('.staff-block.selected')).to_have_count(1)
    completed = page.get_by_role('button', name='Done', exact=True)
    completed.click()
    expect(completed).to_have_attribute('aria-pressed', 'true')
    expect(selected.locator('.staff-mark')).to_have_text('✓')
    completed.click()
    page.get_by_role('button', name='Cancel', exact=True).click()
    expect(completed).to_have_attribute('aria-pressed', 'true')
    completed.click()
    page.get_by_role('button', name='Clear mark', exact=True).click()
    expect(completed).to_have_attribute('aria-pressed', 'false')
    expect(selected.locator('.staff-mark')).to_have_count(0)
    save = page.get_by_role('button', name='Close editor', exact=True)
    expect(save.locator('svg')).to_be_visible()
    if duration:
        save.click()
    else:
        x, y = point(page, '.staff-column[data-grid-column="0"]', minute + 480, 1.6)
        grid = page.locator('.staff-grid')
        top_before_dismiss = grid.bounding_box()['y']
        if width == 390 and not POINTER_ONLY:
            page.touchscreen.tap(x, y)
        else:
            page.mouse.click(x, y)
    expect(page.locator('.staff-selection')).to_have_count(0)
    block = page.locator('.staff-block[data-block]').filter(has_text=name)
    expect(block).to_have_count(1)
    if not duration:
        assert abs(grid.bounding_box()['y'] - top_before_dismiss) <= 1
    return block


def compare_seed(prototype, me):
    store = proto_store(prototype)
    cats = store['cats']
    expected = [(c['code'], c['name'], c['group'], c['color'], c['min'], int(c['serving']))
                for c in sorted(cats.values(), key=lambda c: c['ord'])]
    ordered = sorted(me['categories'], key=lambda c: c['position'])
    # ACS adds the student-linked Appointment category (migration 0147) right after Shepherding.
    codes = [c['code'] for c in ordered]
    assert codes.index('APT') == codes.index('SHP') + 1, codes
    appointment = ordered[codes.index('APT')]
    assert (appointment['name'], appointment['group_name'], appointment['counts_serving']) == ('Appointment', 'serving', 1)
    actual = [(c['code'], c['name'], c['group_name'], c['color'], c['min_hours'], c['counts_serving'])
              for c in ordered if c['code'] != 'APT']
    assert actual == expected, (actual, expected)
    ids = {c['id']: c['code'] for c in me['categories']}
    expected = sorted((b['title'], cats[b['cat']]['code'], d, b['start'], b['start'] + b['dur'] * 60)
                      for b in store['tpl'].values() for d in b['days'])
    template = next(t for t in me['templates'] if t['id'] == me['standard'])
    actual = sorted((b['title'], ids[b['category_id']], b['weekday'], b['start_minute'], b['end_minute'])
                    for b in template['blocks'])
    assert actual == expected
    assert template['team_default'] == 1


def compare_week(prototype, acs, api, term, width, prefix):
    choose_week(prototype, '[data-a=wsel]', 1)
    choose_week(acs, '[data-act=pick-week]', 1)
    set_day(prototype, '[data-a=vday][data-d="%s"]', 0, width)
    set_day(acs, '[data-act=day][data-day="%s"]', 0, width)
    pa = prototype_add(prototype, 610, 'Fixture meeting', width)
    pd = prototype_add(prototype, 615, 'Fixture drag', width, 45)
    ad = acs_add(acs, 615, 'Fixture drag', width, 45)
    # Tap the empty five-minute slot immediately above an existing button.
    aa = acs_add(acs, 610, 'Fixture meeting', width)
    assert any(e['dur'] == .75 for e in proto_store(prototype)['weeks']['1']['entries'] if e['title'] == 'Fixture drag')
    expect(ad).to_have_attribute('style', re.compile('--length:45'))
    for pg, block, edit in [(prototype, pa, '[data-a=bedit]'), (acs, aa, '[data-act=quick-more]')]:
        block.click()
        if pg == acs:
            # Clicking the selected activity again keeps it selected without a dialog. Wait out
            # the 500 ms double-click window, which zooms the grid instead.
            pg.wait_for_timeout(550)
            block.click()
            expect(pg.get_by_role('dialog')).to_have_count(0)
            assert pg.evaluate(PPM) == '1.6px'
            expect(block).to_have_attribute('aria-pressed', 'true')
        pg.locator(edit).click()
        dialog = pg.locator('.staff-quick') if pg == acs else pg.get_by_role('dialog', name='Edit activity')
        if pg == acs:
            expect(pg.get_by_role('dialog')).to_have_count(0)
            choice = dialog.locator('[data-act=quick-category][aria-pressed=true]')
            expect(choice).to_have_count(1)
            assert dialog.evaluate("el=>el.style.getPropertyValue('--activity')") == choice.evaluate("el=>el.style.getPropertyValue('--activity')")
            tardy = dialog.get_by_role('button', name='Tardy', exact=True)
            tardy.click()
            expect(block).to_have_class(re.compile('tardy'))
            tardy.click()
            pg.get_by_role('button', name='Clear mark', exact=True).click()
            expect(tardy).to_have_attribute('aria-pressed', 'false')
        dialog.locator('[name=who]' if pg == prototype else '[name=person]').fill('Fixture person')
        dialog.locator('[name=note]').fill('Meeting note')
        if pg == acs:
            dialog.get_by_role('button', name='Fewer details').click()
            expect(dialog.locator('#staff-inline-details')).to_have_attribute('inert', '')
            dialog.get_by_role('button', name='More details').click()
            expect(dialog.locator('[name=note]')).to_have_value('Meeting note')
        # ACS saves the inline details when the editor closes (the check button).
        dialog.get_by_role('button', name='Close editor' if pg == acs else 'Save', exact=True).click()
        expect(dialog).to_be_hidden()
        if pg == acs:
            entry = block.get_attribute('data-block')
            with sqlite3.connect(DB) as connection:
                for _ in range(50):
                    saved = connection.execute('SELECT person,note FROM staff_entries WHERE id=?', (entry,)).fetchone()
                    if saved == ('Fixture person', 'Meeting note'):
                        break
                    pg.wait_for_timeout(100)
            assert saved == ('Fixture person', 'Meeting note'), saved
    acs.evaluate("async () => (await import('/ui.js')).put('keyboard-shortcuts', true)")
    for pg, block, name in [(prototype, pa, 'prototype'), (acs, aa, 'acs')]:
        pg.wait_for_timeout(450)
        block.click()
        expect(pg.get_by_role('dialog')).to_have_count(0)
        for key, status in [('t', 'tardy'), ('a', 'absent')]:
            pg.keyboard.press(key)
            if pg == acs and status == 'absent':
                pg.get_by_role('button', name='Mark Absent', exact=True).click()
            expect(block).to_have_class(re.compile(status))
        pg.keyboard.press('Escape')
    drag_ids = {prototype: pd.get_attribute('data-id'), acs: ad.get_attribute('data-block')}
    expect(acs.locator('[data-act=all-day], [data-act=end-day]')).to_have_count(0)
    for pg, block, other, multi, toolbar in [
        (prototype, pa, pd, '[data-a=selmode]', '.selbar'),
        (acs, aa, ad, '[data-act=select-mode]', '.staff-selection')
    ]:
        if pg == acs:
            pg.locator('.staff-menu summary').click()
        pg.locator(multi).click()
        if pg == acs:
            # Opening the menu scrolled the page to its top; bring the block back before clicking.
            steady(block)
            # A second click on the same spot within 500 ms is a double-click, which zooms the grid.
            pg.wait_for_timeout(550)
        block.click()
        if pg == acs:
            expect(pg.locator(toolbar)).to_contain_text('Enter to edit')
        other.click()
        expect(pg.locator(toolbar)).to_contain_text('2 selected')
        if pg == acs:
            expect(pg.locator(toolbar)).not_to_contain_text('Enter to edit')
            expect(pg.locator(toolbar)).to_contain_text('Use the pencil to rename all selected activities')
            expect(pg.locator('[data-act=set-status]')).to_have_text(['Absent', 'Tardy', 'Done'])
            expect(pg.locator('.staff-batch [data-act=batch-category]').first).to_be_visible()
            expect(pg.locator('.staff-batch').get_by_role('button', name='Done')).to_be_visible()
        pg.keyboard.press('Control+c')
        pg.keyboard.press('Control+v')
        expect(block).to_have_count(2)
        pg.keyboard.press('Control+z')
        expect(block).to_have_count(1)
        pg.keyboard.press('Control+Shift+z')
        expect(block).to_have_count(2)
        pg.keyboard.press('Escape')
    for pg, selector, origin, block, resize in [
        (prototype, '.col[data-day="0"]', 360, pd, '.rz'),
        (acs, '.staff-column[data-grid-column="0"]', 240, ad, '.staff-resize')
    ]:
        attribute = 'data-id' if pg == prototype else 'data-block'
        identity = drag_ids[pg]
        first = pg.locator(f'[{attribute}="{identity}"]').first
        point(pg, selector, 615, 1.6, origin=origin)
        rect = first.bounding_box()
        x, y = rect['x'] + rect['width'] * .4, rect['y'] + 8
        drag(pg, (x, y), (x, y + 48), touch=width == 390 and (pg == prototype or not POINTER_ONLY))
        timing = 'data-s' if pg == prototype else 'style'
        value = '645' if pg == prototype else re.compile('--start:405')
        expect(first).to_have_attribute(timing, value)
        if pg == acs:
            expect(pg.locator('.staff-selection')).to_have_count(0)
        if width == 390 and pg == prototype:
            pg.locator('#main').dispatch_event('click')
        # The block redraws once the move saves; wait for its resize handle.
        if pg == acs:
            expect(pg.locator('[data-save-status]')).to_have_text('Saved')
        expect(first.locator(resize)).to_be_attached()
        rect = first.locator(resize).bounding_box()
        x, y = rect['x'] + rect['width'] * .4, rect['y'] + rect['height'] - 2
        target = point(pg, selector, 705, 1.6, origin=origin, bring_into_view=False)[1]
        drag(pg, (x, y), (x, target), touch=width == 390 and (pg == prototype or not POINTER_ONLY))
        expect(first).to_have_attribute('data-m' if pg == prototype else 'style',
                                        '60' if pg == prototype else re.compile('--length:60'))
        if width == 390 and pg == prototype:
            pg.locator('#main').dispatch_event('click')
    menu = acs.locator('.staff-menu')
    menu.locator('summary').click()
    expect(menu.get_by_role('link', name='Template', exact=True)).to_be_visible()
    expect(menu.locator('[data-act=calendar-team], [data-act=apply], [data-act=counter], [aria-label="Timesheet zoom"]')).to_have_count(0)
    menu.locator('summary').click()
    prototype.locator('[data-a=notes]').fill('Week fixture note')
    prototype.locator('[data-a=notes]').press('Tab')
    acs.locator('[data-week-note] textarea').fill('Autosave fixture')
    # Notes autosave after a typing pause; the status still reads Saved after the week redraws.
    expect(acs.locator('[data-note-status]')).to_have_text('Unsaved')
    for _ in range(60):
        if api.get(f'/api/staff/weeks/{term}/1').json()['notes'] == 'Autosave fixture':
            break
        acs.wait_for_timeout(100)
    assert api.get(f'/api/staff/weeks/{term}/1').json()['notes'] == 'Autosave fixture'
    expect(acs.locator('[data-note-status]')).to_have_text('Saved')
    acs.wait_for_timeout(1500)
    expect(acs.locator('[data-note-status]')).to_have_text('Saved')
    acs.locator('[data-week-note] textarea').fill('Week fixture note')
    acs.locator('[data-week-note] textarea').press('Tab')
    expect(acs.locator('[data-save-status]')).to_have_text('Saved')
    assert proto_store(prototype)['weeks']['1']['notes'] == 'Week fixture note'
    row = api.get(f'/api/staff/weeks/{term}/1').json()
    assert (row['notes'], row['sickness'], row['fatigue']) == ('Week fixture note', 0, 0)
    prototype.locator('[data-a=submit]').click()
    acs.get_by_role('button', name='Review week').click()
    review = acs.get_by_role('dialog', name='Review week')
    expect(review.get_by_text('Week fixture note', exact=True)).to_be_visible()
    review.get_by_role('button', name='Submit week').click()
    expect(prototype.locator('.locked')).to_be_visible()
    expect(acs.locator('[data-act=unsubmit]')).to_be_visible()
    prototype.locator('[data-a=unsub]').click()
    prototype.locator('#yes').click()
    acs.locator('[data-act=unsubmit]').click()
    expect(acs.locator('[data-act=unsubmit]')).to_have_text('Reopen week')
    acs.get_by_role('dialog').get_by_role('button', name='Reopen week', exact=True).click()
    expect(acs.get_by_role('button', name='Review week')).to_be_visible()
    choose_week(prototype, '[data-a=wsel]', 2)
    choose_week(acs, '[data-act=pick-week]', 2)
    expect(prototype.locator('.od')).to_be_visible()
    # Staff onboarded by the standard setup have every past week filled, so several can be overdue.
    expect(acs.get_by_text(re.compile(r'^(Week 1 is overdue|\d+ weeks are overdue)$'))).to_be_visible()
    prototype.locator('.od [data-a=gow]').click()
    acs.get_by_role('button', name='Go to week 1').click()
    set_day(prototype, '[data-a=vday][data-d="%s"]', 0, width)
    set_day(acs, '[data-act=day][data-day="%s"]', 0, width)
    point(prototype, '.col[data-day="0"]', 610, 1.6, origin=360)
    point(acs, '.staff-column[data-grid-column="0"]', 610, 1.6)
    pair('week', prefix, prototype, acs)
    layout = acs.evaluate("""() => {
      const page=document.querySelector('#page-scroll'), head=document.querySelector('.staff-grid-head'),
        grid=document.querySelector('.staff-grid-overflow');
      return [page.scrollTop,head.getBoundingClientRect().top,page.getBoundingClientRect().top,grid.scrollTop,
         grid.scrollHeight-grid.clientHeight,document.querySelectorAll('.staff-column').length];
    }""")
    assert layout[0] > 0 and abs(layout[1] - layout[2]) < 2 and layout[3:5] == [0, 0], layout
    assert layout[5] == (1 if width == 390 else 7), layout
    if width == 390:
        bottom = acs.locator('.staff-week-picker').evaluate('el => el.getBoundingClientRect().bottom')
        assert bottom <= layout[2] + 1
        expect(acs.locator('.staff-grid-head .staff-days button')).to_have_count(7)
        expect(acs.locator('.staff-day-heading')).to_be_hidden()
    verify_week_view(acs, width)


def verify_week_view(page, width):
    set_day(page, '[data-act=day][data-day="%s"]', 3, width)
    grid = page.locator('.staff-grid')
    grid.evaluate("el => document.querySelector('#page-scroll').scrollTop += el.getBoundingClientRect().top + 730")
    page.evaluate("document.fonts.ready")

    def time_offset():
        return grid.evaluate("""el => document.querySelector('#page-scroll').getBoundingClientRect().top
            + document.querySelector('.staff-grid-head').offsetHeight - el.getBoundingClientRect().top""")

    for next_week in (2, 1):
        page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
        before = time_offset()
        # Trigger the picker at the current scroll position, including on desktop where it scrolls away.
        page.locator('[data-act=pick-week]').evaluate("""(el, week) => {
            el.value = week;
            el.dispatchEvent(new Event('change', {bubbles:true}));
        }""", str(next_week))
        back = page.locator('[data-act=step-week][data-direction="-1"]')
        if next_week == 1:
            expect(back).to_be_disabled()
        else:
            expect(back).to_be_enabled()
        assert abs(time_offset() - before) < 3, (before, time_offset())
        if width == 390:
            expect(page.locator('[data-act=day][data-day="3"]:visible')).to_have_attribute('aria-pressed', 'true')
        grid.evaluate("el => document.querySelector('#page-scroll').scrollTop += 200")


def compare_summary(prototype, acs, prefix):
    prototype.goto(PROTOTYPE + '#summary')
    route(acs, 'sheet/summary/1', '[data-fold=ring]')
    for pg, opens in [(prototype, ['Hours by week', 'Semester summary', 'People met']),
                      (acs, ['[data-fold=bars]>summary', '[data-fold=matrix]>summary', '[data-fold=people]>summary'])]:
        for name in opens:
            target = pg.get_by_role('button', name=name, exact=True) if pg == prototype else pg.locator(name)
            target.click()
    prototype.locator('[data-a=piep][value=week]').check()
    acs.get_by_role('radio', name='Week 1', exact=True).check()
    prototype.locator('[data-a=piepers]').uncheck()
    acs.locator('[data-act=ring-personal]').uncheck()
    expect(prototype.locator('svg').filter(has=prototype.locator('path')).first).to_be_attached()
    expect(acs.locator('[data-ring]').first).to_be_visible()
    chart = acs.locator('.staff-ring-layout svg').bounding_box()
    assert chart['width'] >= 240 and abs(chart['width'] - chart['height']) < 1, chart
    # The first meeting is absent. A copy is planned and keeps its person/note.
    prototype.get_by_role('button', name='Fixture person', exact=True).last.click()
    acs.get_by_role('button', name='Fixture person', exact=True).last.click()
    for pg in (prototype, acs):
        dialog = pg.get_by_role('dialog', name='Fixture person')
        expect(dialog).to_contain_text('Meeting note')
    pair('people-met', prefix, prototype, acs)
    prototype.locator('[data-x]').first.click()
    acs.get_by_role('dialog').get_by_role('button', name='Close').click()
    for pg, button in [(prototype, '[data-a=csvme]'), (acs, '[data-act=csv-mine]')]:
        if pg == prototype:
            pg.locator(button).click()
            pg.wait_for_function('typeof window.fixtureCsv === "string"')
            payload = pg.evaluate('window.fixtureCsv')
        else:
            with pg.expect_download() as downloaded:
                pg.locator(button).click()
            payload = Path(downloaded.value.path()).read_text()
        data = list(csv.reader(payload.splitlines()))
        assert any('Sickness' in row for row in data)
    prototype.evaluate('window.scrollTo(0,0)')
    acs.locator('#page-scroll').evaluate('(el) => el.scrollTop=0')
    pair('summary', prefix, prototype, acs)


def compare_templates(prototype, acs, api, term, width, prefix):
    prototype.goto(PROTOTYPE + '#template')
    route(acs, 'sheet/template/1', '.staff-grid')
    set_day(prototype, '[data-a=vday][data-d="%s"]', 0, width)
    set_day(acs, '[data-act=day][data-day="%s"]', 0, width)
    point(prototype, '.col[data-day="0"]', 480, 1.6, origin=360)
    point(acs, '.staff-column[data-grid-column="0"]', 480, 1.6)
    pair('template', prefix, prototype, acs)
    # A new staff member has no personal template yet: create an empty one, then import the team template into it.
    # Without a personal template the page shows the team template read-only.
    expect(acs.get_by_text('Viewing team template')).to_be_visible()
    acs.locator('[data-act=template-mine]').click()
    acs.locator('[data-act=new-template]').click()
    dialog = acs.get_by_role('dialog', name='Create template')
    dialog.locator('[name=name]').fill('Regular week')
    expect(dialog.locator('[name=base]')).to_have_value('blank')
    dialog.get_by_role('button', name='Create', exact=True).click()
    expect(dialog).to_be_hidden()
    expect(acs.locator('.staff-block')).to_have_count(0)
    acs.locator('.staff-template-management summary').click()
    acs.locator('[data-act=import]').click()
    dialog = acs.get_by_role('dialog', name='Import into personal template')
    expect(dialog.locator('[name=destination] option:checked')).to_have_text('Regular week')
    dialog.get_by_role('button', name='Import', exact=True).click()
    expect(dialog).to_be_hidden()
    expect(acs.locator('.staff-block').filter(has_text='Morning revival').first).to_be_visible()
    for pg, block, selector in [
        (prototype, '.ev', '[data-a=bedit]'), (acs, '.staff-block', '[data-act=edit-selected]'),
    ]:
        pg.locator(block).filter(has_text='Morning revival').first.click()
        pg.locator(selector).click()
        dialog = pg.get_by_role('dialog', name='Edit activity' if pg == prototype else 'Edit template activity')
        dialog.locator('[name=title]').fill('Morning revival fixture')
        dialog.get_by_role('button', name='Save', exact=True).click()
        if pg == prototype:
            pg.locator('[data-r=all]').click()
        expect(dialog).to_be_hidden()
    for modes in [('empty', 'empty-only'), ('tpl', 'replace-template'), ('all', 'replace-all')]:
        for pg, action, start, end, mode in [
            (prototype, '[data-a=apply]', 'a', 'b', modes[0]),
            (acs, '[data-act=apply]', 'from', 'through', modes[1])
        ]:
            pg.locator(action).click()
            dialog = pg.get_by_role('dialog', name='Apply schedule template')
            dialog.locator(f'[name={start}]').select_option('1')
            dialog.locator(f'[name={end}]').select_option('2')
            if pg == prototype:
                dialog.locator(f'[name=m][value={mode}]').check()
            else:
                dialog.locator('[name=mode]').select_option(mode)
            if modes[0] == 'tpl' and pg == acs:
                pair('apply', prefix, prototype, acs)
            dialog.get_by_role('button', name='Apply', exact=True).click()
            if mode not in ('empty', 'empty-only'):
                pg.get_by_role('button', name='Replace' if pg == prototype else 'Replace activities', exact=True).click()
            expect(dialog).to_be_hidden()
        p = proto_store(prototype)['weeks']
        a = {str(w['week']):w for w in api.get(f'/api/staff/weeks/{term}').json()}
        for n in ('1', '2'):
            assert sorted(e['title'] for e in p[n]['entries']) == sorted(e['title'] for e in a[n]['entries'])
    for button in ('undo', 'redo'):
        expect(acs.locator(f'.staff-history [data-act={button}]')).to_be_visible()
        with acs.expect_response(lambda response: response.url.endswith('/api/staff/entries/weeks')) as replay:
            acs.locator(f'[data-act={button}]').click()
            if button == 'redo':
                acs.get_by_role('dialog').get_by_role('button', name='Redo', exact=True).click()
        assert replay.value.ok, replay.value.text()
        expect(acs.locator('[data-save-status]')).to_have_text('Saved')
        rows = {str(w['week']):w for w in api.get(f'/api/staff/weeks/{term}').json()}
        assert any(e['title'] == 'Fixture drag' for e in rows['1']['entries']) == (button == 'undo'), button
        assert len(rows['2']['entries']) == len(p['2']['entries'])


def compare_settings(prototype, acs, api, prefix):
    prototype.goto(PROTOTYPE + '#activities')
    route(acs, 'sheet/settings/1', '[data-act=new-category]')
    pair('settings', prefix, prototype, acs)
    for pg, action in [(prototype, '[data-a=addcat]'), (acs, '[data-act=new-category]')]:
        pg.locator(action).click()
        dialog = pg.get_by_role('dialog', name='Add category' if pg == prototype else 'Add activity category')
        dialog.locator('[name=name]').fill('Fixture category')
        dialog.locator('[name=code]').fill('FX')
        dialog.locator('[name=min]').fill('1.25')
        dialog.get_by_role('button', name='Add', exact=True).click()
        expect(dialog).to_be_hidden()
        expect(pg.get_by_text('Fixture category', exact=True)).to_be_visible()
    source = next(c for c in api.get('/api/staff/me').json()['categories'] if c['code'] == 'FX')
    for mode in ['split', 'merge']:
        acs.locator(f'[data-act=edit-category][data-id="{source["id"]}"]').click()
        acs.locator(f'[data-act={mode}-category]').click()
        dialog = acs.get_by_role('dialog', name=mode.title() + ' FX', exact=True)
        if mode == 'split':
            dialog.locator('[name=name]').fill('Fixture visits')
            dialog.locator('[name=code]').fill('VST')
        dialog.get_by_role('button', name='Review changes').click()
        confirm = acs.get_by_role('dialog').filter(has_text='0 submitted weeks').last
        expect(confirm).to_contain_text('0 entries')
        confirm.get_by_role('button', name='Split category' if mode == 'split' else 'Merge categories').click()
        expect(dialog).to_be_hidden()
    expect(acs.get_by_text('Fixture visits', exact=True)).to_be_visible()
    prototype.locator('#settings [name=sleep]').fill('8')
    prototype.locator('#settings [name=hfmt]').select_option('hm')
    prototype.locator('#settings button').click()
    acs.locator('[data-act=edit-settings]').click()
    dialog = acs.get_by_role('dialog', name='Timesheet settings')
    dialog.locator('[name=sleep]').fill('8')
    dialog.locator('[name=format]').select_option('hm')
    dialog.get_by_role('button', name='Save', exact=True).click()
    expect(dialog).to_be_hidden()
    data = api.get('/api/staff/me').json()
    assert (data['settings']['sleep'], data['settings']['hour_format']) == (8, 'hm')
    assert (proto_store(prototype)['settings']['sleep'], proto_store(prototype)['settings']['hfmt']) == (8, 'hm')


def verify_offline_notes(acs, api, term):
    # Offline, only the current and previous weeks stay editable. The Sheet reopens the
    # last week viewed (week 1 here), so open the current week.
    from datetime import date
    info = api.get('/api/staff/me').json()['term']
    current = min(info['weeks'], max(1, (date.today() - date.fromisoformat(info['start_date'])).days // 7 + 1))
    route(acs, f'sheet/week/{current}', '[data-week-note]')
    week = acs.locator('[data-act=pick-week]').first.input_value()
    assert week == str(current), (week, current)
    path = f'/api/staff/weeks/{term}/{week}'
    original = api.get(path).json()['notes']
    acs.context.set_offline(True)
    try:
        field = acs.locator('[data-week-note] textarea')
        field.fill('Offline week note')
        field.press('Tab')
        expect(acs.locator('[data-note-status]')).to_have_text('Saved on this device')
        acs.get_by_role('button', name='Undo', exact=True).click()
        expect(field).to_have_value(original)
        acs.get_by_role('button', name='Redo', exact=True).click()
        expect(field).to_have_value('Offline week note')
        assert api.get(path).json()['notes'] == original
    finally:
        acs.context.set_offline(False)
    acs.wait_for_function("""async path => (await (await fetch(path)).json()).notes === 'Offline week note'""", arg=path)
    expect(acs.locator('[data-week-note] textarea')).to_have_value('Offline week note')


def verify_editor_history(page, api, term, width):
    from datetime import date, timedelta
    week = term['weeks']
    day = date.fromisoformat(term['start_date']) + timedelta(weeks=week - 1)
    # Staff may add their own categories only under Personal activities.
    category = api.put('/api/staff/categories', data=dict(scope='mine', code='HST', name='History appointment',
        is_appointment=True, group_name='personal', revision=0, position=0, color='#5678a6', min_hours=0)).json()
    assert 'id' in category, category
    student = api.post('/api/staff/students', data=dict(name='History ' + uuid4().hex, revision=0)).json()
    entry = dict(id=str(uuid4()), date=day.isoformat(), start_minute=600, end_minute=655, category_id=category['id'],
                 status='planned', title='History appointment', studentIds=[student['id']], revision=0)
    path = f"/api/staff/weeks/{term['id']}/{week}"
    revision = api.get(path).json()['revision']
    saved = api.post('/api/staff/entries/batch', data=dict(term_id=term['id'], week=week, revision=revision, changes=[entry]))
    assert saved.ok, saved.text()
    route(page, f'sheet/week/{week}', '.staff-grid')
    set_day(page, '[data-act=day][data-day="%s"]', 0, width)
    page.evaluate("async () => (await import('/ui.js')).put('keyboard-shortcuts', true)")
    block = page.locator(f'[data-block="{entry["id"]}"]').first
    block.click()
    page.locator('[data-act=quick-more]').click()
    quick = page.locator('.staff-quick')
    picked = quick.locator('[data-linked-student]')
    quick.locator('[name=note]').fill('Earlier edit')
    picked.locator('[data-act=remove-student]').click()
    undo = page.locator('.staff-history [data-act=undo]')
    redo = page.locator('.staff-history [data-act=redo]')
    undo.click()
    expect(picked).to_have_count(1)
    expect(quick.locator('[name=note]')).to_have_value('Earlier edit')
    redo.click()
    expect(picked).to_have_count(0)
    undo.click()
    quick.locator('[data-act=close-editor]').click()
    expect(quick).to_have_count(0)
    block.click(modifiers=['Shift'])
    page.locator('[data-act=edit-selected]').click()
    dialog = page.locator('dialog.staff-activity-dialog')
    picked = dialog.locator('[data-linked-student]')
    picked.locator('[data-act=remove-student]').click()
    page.keyboard.press('Control+z')
    expect(picked).to_have_count(1)
    dialog.get_by_role('button', name='Redo', exact=True).click()
    expect(picked).to_have_count(0)
    dialog.get_by_role('button', name='Save activity', exact=True).click()
    expect(dialog).to_have_count(0)
    for control, count in [(undo, 1), (redo, 0)]:
        control.click()
        page.wait_for_function("""async ([path,id,count]) => {
          const row=await (await fetch(path)).json();
          return row.entries.find(entry=>entry.id===id)?.students.length===count;
        }""", arg=[path, entry['id'], count])
        expect(block).to_have_attribute('aria-pressed', 'true' if control == undo else 'false')

    block.click(modifiers=['Shift'])
    page.locator('[data-act=delete-selected]').click()
    page.get_by_role('dialog').get_by_role('button', name='Delete', exact=True).click()
    expect(block).to_have_count(0)
    page.reload()
    undo.click()
    expect(block).to_have_attribute('aria-pressed', 'true')
    expect(page.locator('[data-act=delete-selected]')).to_be_visible()
    redo.click()
    expect(block).to_have_count(0)
    expect(page.locator('[data-act=delete-selected]')).to_have_count(0)


def verify_cross_day_drag(page, api, term, width):
    from datetime import date, timedelta
    date0 = date.fromisoformat(term['start_date'])
    path = f"/api/staff/weeks/{term['id']}/1"
    category = api.get('/api/staff/me').json()['categories'][0]['id']
    entries = [dict(id=str(uuid4()), date=date0.isoformat(), start_minute=start, end_minute=start+20,
                    category_id=category, title='Boundary drag', status='planned', revision=0) for start in (1610, 1655)]
    result = api.post('/api/staff/entries/batch', data=dict(term_id=term['id'], week=1,
                      revision=api.get(path).json()['revision'], changes=entries))
    assert result.ok, result.text()
    route(page, 'sheet/week/1', '.staff-grid')
    set_day(page, '[data-act=day][data-day="%s"]', 0, width)
    blocks = [page.locator(f'[data-block="{e["id"]}"]') for e in entries]
    for block in blocks:
        block.click(modifiers=['Shift'])
    for accept in (False, True):
        block = blocks[-1]
        block.evaluate('el=>el.scrollIntoView({block:"center"})')
        r = block.bounding_box()
        x, y = r['x']+r['width']*.4, r['y']+7
        drag(page, (x,y), (x,y+32), touch=width==390, moving_ids=[e['id'] for e in entries])
        dialog = page.get_by_role('dialog')
        expect(dialog).to_contain_text('2 activities across the 4 AM boundary')
        dialog.get_by_role('button', name='Move' if accept else 'Cancel', exact=True).click()
        if not accept:
            expect(block).to_have_attribute('data-column','0')
            assert api.get(path).json()['revision']==result.json()['revision']
    page.wait_for_function("""async ([path,id])=>(await (await fetch(path)).json()).entries.find(e=>e.id===id).end_minute>1680""",
                           arg=[path,entries[-1]['id']])
    saved = {e['id']:e for e in api.get(path).json()['entries']}
    for entry in entries:
        actual = saved[entry['id']]
        assert actual['date'] == entry['date'] and actual['end_minute']-actual['start_minute']==20
    assert saved[entries[-1]['id']]['start_minute']-saved[entries[0]['id']]['start_minute']==45
    # Undo is unavailable until the move finishes saving on this page too.
    expect(page.locator('[data-save-status]')).to_have_text('Saved')
    expect(page.locator('.staff-history [data-act=undo]')).to_be_enabled()
    page.locator('.staff-history [data-act=undo]').click()
    for block in blocks:
        # The continuation in the next day's column goes away once the undo redraws.
        expect(block).to_have_count(1)
        expect(block).to_have_attribute('data-column','0')
        expect(block).to_have_attribute('aria-pressed','true')
    page.locator('.staff-history [data-act=redo]').click()
    expect(blocks[-1].first).to_have_attribute('aria-pressed','true')
    set_day(page, '[data-act=day][data-day="%s"]', 1, width)
    continuation=page.locator(f'[data-column="1"][data-block="{entries[-1]["id"]}"]')
    expect(continuation).to_have_attribute('aria-pressed','true')


def compare_team(browser, coach_state, store, user, width, prefix):
    # Team is hidden in local mode. Supply a second, in-memory Claude store
    # for this one screen and keep the ordinary prototype fixtures in local mode.
    proto_context = context(browser, width)
    proto_context.add_init_script("""(() => {
      const sheet = %s;
      const docs = {
        'sheets': [{uid:'coach'},{uid:'staff'}], 'sheets/staff/items':[sheet.settings,...Object.values(sheet.weeks)],
        'sheets/staff/cats':Object.values(sheet.cats),'sheets/staff/tpl':Object.values(sheet.tpl),
        'sheets/coach/items':[sheet.settings], 'sheets/coach/cats':Object.values(sheet.cats),'sheets/coach/tpl':Object.values(sheet.tpl)
      };
      const read = path => ({docs:(docs[path]??[]).map(value=>({data:()=>value}))});
      window.claude={use:async key=>key==='db'?{collection:path=>({get:async()=>read(path),
        onSnapshot:callback=>queueMicrotask(()=>callback(read(path)))})}
        :key==='user'?{id:async()=>'coach',canEdit:async()=>true,profiles:async()=>({staff:{name:'Fixture staff'}})}
        :key==='downloads'?{save:async file=>window.fixtureCsv=file.data}:null};
    })()""" % json.dumps(store))
    proto_team = proto_context.new_page()
    proto_team.goto(PROTOTYPE + '#team')
    expect(proto_team.get_by_role('heading', name='Team timesheets')).to_be_visible()
    acs_context = context(browser, width, coach_state)
    acs_context.add_init_script(BROWSER)
    team = acs_context.new_page()
    route(team, 'sheet/submissions', '[data-act=team-filter]')
    pair('team', prefix, proto_team, team)
    proto_team.locator('[data-a=tfilter]').check()
    team.locator('[data-act=team-filter]').check()
    for pg, button in [(proto_team, '[data-a=csvteam]'), (team, 'a[download]')]:
        if pg == proto_team:
            pg.locator(button).click()
            pg.wait_for_function('typeof window.fixtureCsv === "string"')
            assert len(pg.evaluate('window.fixtureCsv')) > 60
        else:
            with pg.expect_download() as downloaded:
                pg.locator(button).click()
            assert Path(downloaded.value.path()).stat().st_size > 60
    proto_team.locator('[data-a=open][data-id=staff][data-w="1"]').click()
    team.locator(f'[data-act=open-sheet][data-user="{user}"][data-week="1"]').last.click()
    expect(proto_team.get_by_text('’s timesheet · read-only', exact=False)).to_be_visible()
    # The coach sees the staff member's week without editing; an unsubmitted week offers
    # Apply team template… where a submitted one reads Read-only.
    banner = team.locator('.staff-banner').filter(has_text='Viewing')
    expect(banner).to_contain_text('Fixture staff')
    expect(banner.locator('[data-act=apply]')).to_have_text('Apply team template…')
    assert team.locator('[data-act=add]').count() == 0
    pair('read-only', prefix, proto_team, team)
    verify_week_view(team, width)
    proto_context.close()
    acs_context.close()


with sync_playwright() as p:
    admin, _ = register(p, 'Fixture administrator', 'administrator')
    coach, _ = register(p, 'Fixture coach', 'staff_coach')
    for engine in os.environ.get('ATLCS_STAFF_ENGINES', 'chromium,webkit').split(','):
        browser = getattr(p, engine).launch()
        for width in map(int, os.environ.get('ATLCS_STAFF_WIDTHS', '390,1200').split(',')):
            prefix = f'{engine}-{width}'
            print(prefix, 'setup', flush=True)
            staff, user = register(p, 'Fixture staff', 'staff')
            staff_context = context(browser, width, staff.storage_state())
            staff_context.add_init_script(BROWSER)
            acs = staff_context.new_page()
            proto_context = context(browser, width)
            proto_context.add_init_script(LOCAL)
            prototype = proto_context.new_page()
            prototype.goto(PROTOTYPE)
            if not admin.get('/api/staff/me').json()['term']:
                route(acs, 'sheet', '.staff-header')
                expect(acs.get_by_text('Ask an ACS administrator', exact=False)).to_be_visible()
                expect(acs.locator('[data-act=standard-setup]')).to_have_count(0)
                admin_context = context(browser, width, admin.storage_state())
                admin_context.add_init_script(BROWSER)
                admin_page = admin_context.new_page()
                route(admin_page, 'sheet/submissions', '[data-act=standard-setup]')
                route(admin_page, 'sheet', '[data-act=standard-setup]')
                admin_page.locator('[data-act=standard-setup]').click()
                dialog = admin_page.get_by_role('dialog', name='Load standard setup')
                for field, value in [('name', 'Fall 2026'), ('start', '2026-08-02'), ('weeks', '20')]:
                    expect(dialog.locator(f'[name={field}]')).to_have_value(value)
                pair('setup', prefix, prototype, admin_page)
                dialog.get_by_role('button', name='Load standard setup').click()
                expect(admin_page.locator('.staff-grid')).to_be_attached()
                admin_context.close()
                acs.reload()
            prototype.locator('#setup button').click()
            me = staff.get('/api/staff/me').json()
            guest_context = context(browser, width)
            guest_context.add_init_script(BROWSER)
            verify_footer(guest_context.new_page(), False)
            guest_context.close()
            verify_footer(acs, True)
            verify_tab_loading(staff_context.new_page())
            compare_seed(prototype, me)
            # Staff present when the standard setup loads get the team template on every week;
            # the prototype's weeks start empty, so clear the two weeks the comparison uses.
            for number in (1, 2):
                filled = staff.get(f"/api/staff/weeks/{me['term']['id']}/{number}").json()
                if filled['entries']:
                    cleared = staff.post('/api/staff/entries/batch', data=dict(term_id=me['term']['id'], week=number,
                        revision=filled['revision'], changes=[dict(id=e['id'], revision=e['revision'], remove=True)
                                                              for e in filled['entries']]))
                    assert cleared.ok, cleared.text()
            route(acs, 'sheet', '.staff-grid')
            print(prefix, 'week', flush=True)
            compare_week(prototype, acs, staff, me['term']['id'], width, prefix)
            print(prefix, 'summary', flush=True)
            compare_summary(prototype, acs, prefix)
            print(prefix, 'template', flush=True)
            compare_templates(prototype, acs, staff, me['term']['id'], width, prefix)
            print(prefix, 'settings', flush=True)
            compare_settings(prototype, acs, staff, prefix)
            verify_offline_notes(acs, staff, me['term']['id'])
            print(prefix, 'team', flush=True)
            compare_team(browser, coach.storage_state(), proto_store(prototype), user, width, prefix)
            verify_editor_history(acs, staff, me['term'], width)
            verify_cross_day_drag(acs, staff, me['term'], width)
            proto_context.close()
            staff_context.close()
            print(prefix, 'passed', flush=True)
        browser.close()
