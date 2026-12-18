"""Verify manual update shortcuts without changing the preview's actual build."""
import os
from playwright.sync_api import expect, sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4178').rstrip('/')
with sync_playwright() as playwright:
    for engine in ('chromium', 'webkit'):
        browser = getattr(playwright, engine).launch()
        context = browser.new_context(service_workers='block')
        context.add_init_script("""
            localStorage.setItem('atlcs:guest:keyboard-shortcuts', 'true'); localStorage.setItem('atlcs:browser-setup-opt-out', '1');
            Object.defineProperty(navigator, 'serviceWorker', {value: undefined});
        """)
        manifest = {'version': 'fixture-original'}
        def version(route):
            if manifest['version'] is None:
                route.fulfill(status=503, json={'error': 'Offline fixture'})
            else:
                route.fulfill(json=manifest)
        context.route('**/version.json', version)
        page = context.new_page()
        with page.expect_response('**/version.json'):
            page.goto(base + '/#more')
        expect(page.locator('[data-startup-status]')).to_have_count(0)
        notice = page.locator('#notice')
        page.keyboard.press('Meta+u')
        expect(notice).to_have_text('You’re up to date.')
        expect(page).to_have_url(base + '/#more')
        manifest['version'] = None
        page.keyboard.press('Control+u')
        expect(notice).to_have_text('Could not check for updates. Try again in a moment.')
        page.evaluate("""async () => {
            const {protectInput} = await import('/features/forms.js');
            const editor = document.createElement('form');
            editor.id = 'test-editor';
            editor.innerHTML = '<input>';
            document.querySelector('#view').append(editor);
            protectInput(editor);
            editor.querySelector('input').value = 'unsaved draft';
            editor.querySelector('input').focus();
        }""")
        manifest['version'] = 'fixture-new'
        page.keyboard.press('Meta+u')
        expect(notice).to_have_text('Update available. Save your changes, then check again.')
        expect(page.locator('#test-editor input')).to_have_value('unsaved draft')
        expect(page).to_have_url(base + '/#more')
        page.locator('#test-editor').evaluate('(form) => form.remove()')
        with page.expect_navigation(wait_until='domcontentloaded'):
            page.keyboard.press('Control+u')
        expect(page.locator('[data-startup-status]')).to_have_count(0)
        expect(page).to_have_url(base + '/#more')
        print(f'PASS {engine}: both shortcuts, current/error feedback, unsaved input protection and route-preserving update reload', flush=True)
        browser.close()
