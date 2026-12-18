"""Verify shared event manager tools (roll call and statistics routes) with an isolated preview.

Covers Admin → Events, the public event list, Staff → Events, route refresh and Back,
statistics drill-downs, one-time event statistics and non-manager access.
"""
import os
import re
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.request import urlopen
from uuid import uuid4
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
KEY = 'fixture-series-statistics-key-123456789'
ENGINES = [name for name in os.environ.get('ATLCS_ENGINES', 'chromium,webkit').split(',') if name]
VIEW = '#view > div:not([hidden]):not(.route-cover)'
TITLE = '#view > div:not([hidden]):not(.route-cover) [data-tool-title]'
SUBTITLE = '#view > div:not([hidden]):not(.route-cover) [data-tool-subtitle]'
LINKS = '#view > div:not([hidden]):not(.route-cover) [data-tool-links]'
INIT = """localStorage.setItem('atlcs:welcome-guide-seen','1');
    localStorage.setItem('atlcs:browser-setup-opt-out','1');"""


def no_overflow(locator, label):
    assert locator.evaluate('(el)=>el.scrollWidth <= el.clientWidth+2'), label + ' overflows'


def exercise(playwright, base):
    setup = playwright.request.new_context(base_url=base)
    response = setup.post('/api/auth/register', data={'email': 'series@example.test', 'password': 'Fixture-series-123456789!', 'name': 'Series manager'})
    assert response.status == 201, response.text()
    response = setup.post('/api/admin/setup', data={'key': KEY})
    assert response.ok, response.text()
    now = int(time.time() * 1000)
    starts = now + 3600000
    response = setup.post('/api/events', data={'title': 'Weekly series fixture', 'starts': starts, 'schedule': 'explicit', 'dates': [starts, starts + 86400000, starts + 172800000]})
    assert response.ok, response.text()
    series_id = response.json()['id']
    response = setup.put('/api/events/' + series_id + '/attendance', data={'id': str(uuid4()), 'status': 'present', 'revision': 0, 'walkInName': 'Fixture guest'})
    assert response.ok, response.text()
    response = setup.post('/api/events', data={'title': 'One-time retreat fixture', 'starts': starts + 259200000, 'category': 'Retreat', 'audience': 'Students'})
    assert response.ok, response.text()
    retreat_id = response.json()['id']
    response = setup.post('/api/events', data={'title': 'Live club meeting fixture', 'starts': now - 600000, 'ends': now + 3600000})
    assert response.ok, response.text()
    live_id = response.json()['id']
    state = setup.storage_state()
    member = playwright.request.new_context(base_url=base)
    response = member.post('/api/auth/register', data={'email': 'member@example.test', 'password': 'Fixture-member-123456789!', 'name': 'Regular member'})
    assert response.status == 201, response.text()
    member_state = member.storage_state()
    member.dispose()
    setup.dispose()

    checked = 1
    for engine in ENGINES:
        browser = getattr(playwright, engine).launch()
        for width in [320, 390, 1200]:
            context = browser.new_context(storage_state=state, viewport={'width': width, 'height': 844}, accept_downloads=True)
            context.add_init_script(INIT)
            page = context.new_page()
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))

            # Admin → Events: one shared tool row; Series statistics left the More menu.
            page.goto(base + '/#admin/events')
            card = page.locator('.event-management-card').filter(has_text='Weekly series fixture').first
            tools = card.locator('.event-manager-actions')
            expect(tools.get_by_role('link', name='Roll call')).to_be_visible()
            expect(tools.get_by_role('button', name='RSVPs')).to_be_visible()
            expect(tools.get_by_role('link', name='Stats')).to_be_visible()
            expect(card.get_by_role('button', name='Series statistics')).to_have_count(0)
            expect(page.locator('.event-management-card').filter(has_text='Live club meeting fixture').locator('.event-live-badge')).to_have_text('Now')
            tools.get_by_role('button', name='RSVPs').click()
            rsvps = page.get_by_role('dialog', name=re.compile('RSVPs for Weekly series fixture'))
            expect(rsvps).to_be_visible()
            page.keyboard.press('Escape')
            expect(rsvps).to_have_count(0)

            # Series stats page.
            tools.get_by_role('link', name='Stats').click()
            expect(page).to_have_url(re.compile('#events/' + series_id + '/stats$'))
            expect(page.locator(TITLE)).to_have_text('Series statistics')
            expect(page.locator(SUBTITLE)).to_contain_text('Weekly series fixture')
            stats = page.locator('.event-stats-page')
            expect(stats.locator('.series-kpi').first).to_have_text(f'Total check-ins{checked}')
            expect(stats.locator('.series-trend')).to_be_visible()
            no_overflow(page.locator('#page-scroll'), 'stats page')
            stats.get_by_label('Chart metric').select_option('rate')
            expect(stats.locator('[data-chart]')).to_contain_text('No Going RSVPs at recorded occurrences.')
            stats.get_by_text('Attendance history', exact=True).click()
            stats.get_by_role('button', name='Fixture guest').first.click()
            expect(stats.get_by_label('Find attendee')).to_have_value('Fixture guest')
            stats.get_by_label('Occurrence').select_option(series_id)
            expect(stats.get_by_role('link', name=re.compile('Open roll call for'))).to_be_visible()
            with page.expect_download():
                stats.get_by_role('button', name='Export totals').click()
            with page.expect_download():
                stats.get_by_role('button', name='Export attendance').click()
            stats.get_by_text('Occurrence totals', exact=False).first.click()
            stats.locator('details[open] .series-table').get_by_role('link', name='Roll call').first.click()

            # Roll call page: works as a page, survives refresh, Back returns to the opener.
            expect(page).to_have_url(re.compile('#events/' + series_id + '/roll-call$'))
            expect(page.locator(TITLE)).to_have_text('Roll call')
            expect(page.locator(SUBTITLE)).to_contain_text('Weekly series fixture')
            roll = page.locator('.event-attendance-page')
            expect(roll.locator('[data-sync-status]')).to_have_text('Live roster updates are on.')
            expect(page.locator(LINKS).get_by_role('link', name='Series stats')).to_be_visible()
            name = 'Door guest ' + engine + str(width)
            roll.get_by_label('Walk-in name').fill(name)
            roll.get_by_role('button', name='Check in walk-in').click()
            expect(roll.locator('[data-roster]')).to_contain_text(name)
            checked += 1
            expect(roll.locator('[data-summary]')).to_contain_text(f'{checked} Checked in')
            no_overflow(page.locator('#page-scroll'), 'roll call page')
            page.reload()
            expect(page.locator('.event-attendance-page [data-roster]')).to_contain_text(name)
            page.locator('#view > div:not([hidden]):not(.route-cover) [data-tool-back]').click()
            expect(page).to_have_url(re.compile('#events/' + series_id + '/stats$'))
            page.locator('#view > div:not([hidden]):not(.route-cover) [data-tool-back]').click()
            expect(page).to_have_url(re.compile('#admin'))
            expect(page.locator('.event-management-card').filter(has_text='Weekly series fixture').first.locator('[data-attendance-count]')).to_have_text(f'{checked} checked in')

            # All events statistics with filters.
            page.get_by_role('link', name='Event statistics', exact=True).click()
            expect(page).to_have_url(re.compile('#events/stats$'))
            stats = page.locator('.event-stats-page')
            expect(stats.locator('.series-kpi').first).to_have_text(f'Total check-ins{checked}')
            expect(stats.get_by_text('Distinct series', exact=True)).to_be_visible()
            stats.get_by_label('Category', exact=True).select_option('Retreat')
            stats.get_by_role('button', name='Apply filters').click()
            expect(stats.locator('.series-kpi').first).to_have_text('Total check-ins0')
            stats.get_by_role('button', name='Clear filters').click()
            expect(stats.locator('.series-kpi').first).to_have_text(f'Total check-ins{checked}')

            # One-time event statistics and the title comparison.
            page.goto(base + '/#events/' + retreat_id + '/stats')
            expect(page.locator(TITLE)).to_have_text('Event statistics')
            expect(page.locator('.event-stats-page')).to_contain_text('This event does not repeat')
            page.get_by_role('link', name='Compare with all events').click()
            expect(page).to_have_url(re.compile('#events/stats/find/'))
            expect(page.locator('.event-stats-page [name=query]')).to_have_value('One-time retreat fixture')
            expect(page.locator('.event-stats-page details').filter(has_text='Occurrence totals').locator('summary')).to_contain_text('1 occurrences')

            # Public event list: managers get the same tools; the live event leads with Roll call.
            page.goto(base + '/#events')
            live = page.locator(VIEW).locator('.event-card').filter(has_text='Live club meeting fixture')
            expect(live.get_by_role('link', name='Roll call')).to_have_class(re.compile('primary'))
            expect(live.locator('.event-live-badge')).to_be_visible()
            expect(live.get_by_role('link', name='Edit')).to_have_attribute('href', '#admin/events/' + live_id)
            live.get_by_role('button', name='RSVPs').click()
            expect(page.get_by_role('dialog', name=re.compile('RSVPs for Live club meeting fixture'))).to_be_visible()
            page.keyboard.press('Escape')
            live.get_by_role('link', name='Roll call').click()
            expect(page.locator(SUBTITLE)).to_contain_text('Live club meeting fixture')
            expect(page.locator(LINKS).get_by_role('link', name='Event stats')).to_be_visible()
            page.locator('#view > div:not([hidden]):not(.route-cover) [data-tool-back]').click()
            expect(page).to_have_url(re.compile('#events$'))

            # Staff → Events uses the same tools and links to all-event statistics.
            page.goto(base + '/#team/events')
            item = page.locator(VIEW).locator('.staff-event').filter(has_text='Weekly series fixture').first
            expect(item.locator('.event-manager-actions').get_by_role('link', name='Roll call')).to_be_visible()
            expect(item.locator('.event-manager-actions').get_by_role('link', name='Stats')).to_be_visible()
            expect(page.get_by_role('link', name='Event statistics', exact=True)).to_be_visible()
            item.get_by_role('button', name='RSVPs').click()
            expect(page.get_by_role('dialog', name=re.compile('RSVPs for Weekly series fixture'))).to_be_visible()
            page.keyboard.press('Escape')
            no_overflow(page.locator('#page-scroll'), 'staff events')
            assert not errors, errors
            context.close()

        # Non-managers see no tools and cannot open the routes.
        context = browser.new_context(storage_state=member_state, viewport={'width': 390, 'height': 844})
        context.add_init_script(INIT)
        page = context.new_page()
        page.goto(base + '/#events')
        expect(page.locator('.event-card').filter(has_text='Live club meeting fixture')).to_be_visible()
        expect(page.locator('.event-manager-actions')).to_have_count(0)
        page.goto(base + '/#events/' + series_id + '/roll-call')
        expect(page.get_by_text('Roll call and event statistics are for event managers.')).to_be_visible()
        context.close()
        browser.close()
        print(engine, 'event manager tools passed', flush=True)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as scratch:
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = str(sock.getsockname()[1])
        base = 'http://127.0.0.1:' + port
        with open(Path(scratch, 'preview.log'), 'w+') as log:
            process = subprocess.Popen(['node', 'scripts/preview.mjs'], cwd=ROOT, env={**os.environ, 'ATLCS_PREVIEW_DB': str(Path(scratch, 'hub.sqlite')), 'ATLCS_PORT': port, 'ATLCS_PREVIEW_ADMIN_KEY': KEY}, stdout=log, stderr=log)
            try:
                for _ in range(200):
                    try:
                        with urlopen(base + '/version.json', timeout=1):
                            break
                    except OSError:
                        time.sleep(.1)
                else:
                    log.seek(0)
                    raise RuntimeError(log.read())
                with sync_playwright() as p:
                    exercise(p, base)
            except Exception:
                log.seek(0)
                sys.stderr.write(log.read()[-3000:])
                raise
            finally:
                process.terminate()
                process.wait(timeout=5)
