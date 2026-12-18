"""Verify the first-launch guide, device setup opt-out, and replay."""
import os
from playwright.sync_api import expect, sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4178')
with sync_playwright() as playwright:
    for engine in ('chromium', 'webkit'):
        browser = getattr(playwright, engine).launch()
        for installed in (False, True):
            context = browser.new_context(**playwright.devices['iPhone 13'])
            if installed:
                context.add_init_script("Object.defineProperty(navigator, 'standalone', {get: () => true})")
            page = context.new_page()
            page.goto(base + '/#home')
            guide = page.locator('#browser-setup')
            expect(guide).to_be_visible()
            expect(guide.get_by_text('Welcome to ACS!')).to_be_visible()
            if installed:
                expect(guide.locator('[data-device-setup]')).to_be_hidden()
            else:
                expect(guide.locator('[data-device-setup]')).to_be_visible()
            guide.get_by_role('button', name='Start tour').click()
            expect(guide).to_be_hidden()
            tour = page.locator('#app-tour')
            expect(tour).to_be_visible()
            steps = [
                ('home', 'Start on Home'), ('media', 'Hear the recordings'),
                ('bible', 'Read the Bible'), ('songs', 'Sing together'),
                ('more', 'Explore More'), ('home', 'Find what you need'),
                ('notifications', 'Stay up to date'), ('notifications', 'Set your Morning Revival'),
                ('messages', 'Connect through Messages'),
                ('profile', 'Are you a power user?'), ('profile', 'Make ACS yours'),
            ]
            for index, (route, title) in enumerate(steps):
                expect(tour.get_by_role('heading', name=title)).to_be_visible()
                expect(tour.locator('[data-tour-progress]')).to_have_text(f'Step {index + 1} of {len(steps)}')
                expect(page.locator('body')).to_have_attribute('data-page', 'community-access' if route == 'messages' else route)
                expect(page.locator('[data-tour-highlight]')).to_be_visible()
                if title == 'Stay up to date':
                    expect(page.locator('.header-announcements')).to_have_attribute('data-tour-highlight', '')
                    expect(page.locator('[data-enable]')).to_be_visible()
                if title == 'Set your Morning Revival':
                    settings = page.locator('#morning-revival-settings')
                    expect(settings).to_have_attribute('data-tour-highlight', '')
                    expect(page).to_have_url(base + '/#notifications/morning-revival')
                    page.wait_for_function(
                        "document.querySelector('#morning-revival-settings legend').getBoundingClientRect().top "
                        ">= document.querySelector('.topbar').getBoundingClientRect().bottom && "
                        "document.querySelector('#morning-revival-settings legend').getBoundingClientRect().bottom "
                        "< document.querySelector('#app-tour').getBoundingClientRect().top"
                    )
                if route == 'messages':
                    expect(page.locator('.header-messages')).to_have_attribute('data-tour-highlight', '')
                    expect(page.get_by_role('heading', name='Community access')).to_be_visible()
                if index in (1, 7, 8):
                    tour.get_by_role('button', name='Back').click()
                    expect(tour.get_by_role('heading', name=steps[index - 1][1])).to_be_visible()
                    expect(tour.locator('[data-tour-next]')).to_be_focused()
                    tour.get_by_role('button', name='Next').click()
                    expect(tour.get_by_role('heading', name=title)).to_be_visible()
                if title == 'Are you a power user?':
                    toggle = tour.get_by_role('checkbox', name='Enable keyboard shortcuts')
                    expect(toggle).not_to_be_checked()
                    toggle.check()
                    tour.locator('[data-tour-next]').focus()
                primary = tour.get_by_role('button', name='Finish' if index == len(steps) - 1 else 'Next')
                expect(primary).to_be_focused()
                page.keyboard.press('Enter')
            expect(tour).to_be_hidden()
            expect(page.locator('body')).to_have_attribute('data-page', 'home')
            expect(page.locator('[data-tour-highlight]')).to_have_count(0)
            page.wait_for_function("localStorage.getItem('atlcs:welcome-guide-seen') === '1'")
            page.reload()
            if not installed:
                expect(guide).to_be_visible()
                expect(guide.get_by_text('Welcome to ACS!')).to_be_hidden()
                guide.get_by_role('checkbox').check()
                guide.get_by_role('button', name='Got it').click()
            else:
                expect(page.locator('.home-compact')).to_be_visible()
            expect(guide).to_be_hidden()
            page.get_by_role('link', name='Profile', exact=True).first.click()
            toggle = page.get_by_role('checkbox', name='Enable keyboard shortcuts')
            expect(toggle).to_be_checked()
            help_dialog = page.locator('#keyboard-help-dialog')
            for key, section in [('3', 'Read'), ('4', 'Sing'), ('2', 'Hear')]:
                page.locator('#main').focus()
                page.keyboard.press(key)
                page.keyboard.press('?')
                expect(help_dialog.locator('h3:visible')).to_have_text(['App-wide shortcuts', section])
                page.keyboard.press('Escape')
            page.keyboard.press('0')
            toggle.uncheck()
            page.locator('#main').focus()
            page.keyboard.press('3')
            page.keyboard.press('?')
            expect(help_dialog).to_be_hidden()
            expect(page).to_have_url(base + '/#profile')
            replay = page.get_by_role('button', name='App guide')
            replay.click()
            expect(tour.get_by_role('heading', name='Start on Home')).to_be_visible()
            tour.get_by_role('button', name='Skip tour').click()
            expect(tour).to_be_hidden()
            expect(page.locator('body')).to_have_attribute('data-page', 'profile')
            expect(replay).to_be_focused()
            context.close()
        browser.close()
        print(engine, 'guide verified')
