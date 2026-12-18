"""Exercise the More resource and shared feedback form without sending notifications."""
import os
from playwright.sync_api import expect, sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4178')
with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        browser = getattr(p, engine).launch()
        for signed_in in (False, True):
            context = browser.new_context(service_workers='block')
            context.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out', '1')")
            context.route('**/api/songbase-library**', lambda r: r.fulfill(status=503))
            if signed_in:
                context.route('**/api/profile', lambda r: r.fulfill(json={
                    'name':'Fixture user','email':'fixture@example.test','storageId':'fixture','communityApproved':False
                }))
            submissions = []
            def submit(route):
                submissions.append(route.request.post_data_json)
                if len(submissions) == 1:
                    route.fulfill(status=503, json={'error':'Fixture unavailable'})
                else:
                    route.fulfill(json={'ok':True})
            context.route('**/api/feedback', submit)
            page = context.new_page()
            page.goto(base + '/#more')
            link = page.get_by_role('link', name='Send feedback')
            expect(link).to_be_visible()
            link.click()
            expect(page.get_by_role('heading', name='Send feedback')).to_be_visible()
            form = page.locator('[data-feedback-form]')
            message = form.get_by_role('textbox', name='Your feedback')
            form.get_by_label('Feedback type').select_option('suggestion')
            message.fill('Fixture suggestion only')
            if signed_in:
                notify = form.get_by_role('checkbox', name='Notify me when this feedback is resolved')
                expect(notify).to_be_checked()
                notify.uncheck()
            else:
                expect(form.get_by_text('Sign in to receive a notification', exact=False)).to_be_visible()
            page.get_by_role('link', name='Back to More').click()
            confirm = page.locator('dialog[data-action-dialog]')
            expect(confirm).to_be_visible()
            confirm.get_by_role('button', name='Cancel').click()
            expect(message).to_have_value('Fixture suggestion only')
            form.get_by_role('button', name='Send feedback').click()
            expect(form.get_by_role('status')).to_have_text('Fixture unavailable')
            expect(message).to_have_value('Fixture suggestion only')
            form.get_by_role('button', name='Send feedback').click()
            expect(form.get_by_role('status')).to_have_text('Feedback saved. Thank you.')
            expect(message).to_have_value('')
            assert submissions == [{'category':'suggestion','message':'Fixture suggestion only','notifyOnResolution':False}]*2
            page.get_by_role('link', name='Back to More').click()
            expect(link).to_be_visible()
            # The existing Profile feedback dialog still uses the shared form.
            page.goto(base + '/#profile')
            page.get_by_role('button', name='Report a bug or suggest an improvement').click()
            dialog = page.get_by_role('dialog', name='Send feedback')
            dialog.get_by_role('textbox', name='Your feedback').fill('Profile fixture only')
            dialog.get_by_role('button', name='Send feedback').click()
            expect(dialog).not_to_be_visible()
            assert submissions[-1] == {'category':'bug','message':'Profile fixture only','notifyOnResolution':signed_in}
            context.close()
        browser.close()
        print(engine + ': More feedback passed for guest and signed-in users')
