"""Verify Gallery is an ordinary editable More resource in an isolated preview."""
import os
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

base=os.environ['ATLCS_TEST_URL'].rstrip('/')
assert urlsplit(base).hostname in {'127.0.0.1','localhost'}, 'Use an isolated local preview'
key=os.environ['ATLCS_PREVIEW_ADMIN_KEY']

with sync_playwright() as p:
    admin=p.request.new_context(base_url=base)
    response=admin.post('/api/auth/register',data={
        'email':f'gallery-resource-{uuid4().hex}@example.test',
        'name':'Gallery resource administrator',
        'password':f'Test-{uuid4().hex}'
    })
    assert response.status==201,response.text()
    response=admin.post('/api/admin/setup',data={'key':key})
    assert response.ok,response.text()
    path='/api/admin/more-resources'
    original=admin.get(path).json()['links']
    assert sum(link['href']=='#gallery' for link in original)==1

    for engine in ('chromium','webkit'):
        browser=getattr(p,engine).launch()
        context=browser.new_context(storage_state=admin.storage_state(),viewport={'width':390,'height':844},is_mobile=True,has_touch=True)
        context.add_init_script("localStorage.setItem('atlcs:welcome-guide-seen','1');localStorage.setItem('atlcs:browser-setup-opt-out','1');")
        context.route('**/api/songbase-library**',lambda route:route.fulfill(status=503,content_type='application/json',body='{"error":"Isolated fixture"}'))
        page=context.new_page()
        page.set_default_timeout(10000)
        try:
            page.goto(base+'/#admin',wait_until='domcontentloaded')
            page.get_by_role('checkbox',name='Show edit buttons throughout the app').check()
            page.get_by_role('navigation',name='Admin sections').get_by_role('button',name='More resources',exact=True).click()
            form=page.locator('[data-more-editor]')
            gallery=form.locator('.more-resource-fields').filter(has=page.locator('input[name=href][value="#gallery"]'))
            expect(gallery).to_have_count(1)
            picker=form.get_by_label('Available ACS pages')
            expect(picker.locator('option[value="#gallery"]')).to_have_text('Gallery (added)')
            expect(picker.locator('option[value="#gallery"]')).to_have_attribute("disabled","")
            expect(picker.locator('option[value="#events/calendar"]')).to_have_text('Events calendar')
            picker.select_option(label='Events calendar')
            form.get_by_role('button',name='Add selected page').click()
            calendar=form.locator('.more-resource-fields').last
            expect(calendar.locator('input[name=title]')).to_have_value('Events calendar')
            expect(calendar.locator('input[name=href]')).to_have_value('#events/calendar')
            expect(picker.locator('option[value="#events/calendar"]')).to_have_attribute("disabled","")
            assert not any(link['href']=='#events/calendar' for link in admin.get(path).json()['links'])
            form.get_by_role('button',name='Add custom resource').click()
            custom=form.locator('.more-resource-fields').last
            custom.locator('input[name=title]').fill('Campus website')
            custom.locator('input[name=href]').fill('https://example.com/')
            title=gallery.locator('input[name=title]')
            expect(title).to_have_value('Gallery')
            title.fill('Campus photos')
            gallery.locator('input[name=description]').fill('Shared memories')
            up=gallery.get_by_role('button',name='Move resource up')
            while up.is_enabled():
                up.click()
            form.get_by_role('button',name='Save resources').click()
            expect(form.get_by_role('status')).to_have_text('More resources saved.')
            form.get_by_role('link',name='View More').click()
            links=page.locator('[data-more-links]')
            gallery_link=links.locator('a[href="#gallery"]')
            expect(gallery_link).to_have_count(1)
            expect(links.locator('a[href="#events/calendar"]')).to_contain_text('Events calendar')
            expect(links.locator('a[href="https://example.com/"]')).to_contain_text('Campus website')
            expect(gallery_link).to_contain_text('Campus photos')
            expect(gallery_link).to_contain_text('Shared memories')
            expect(links.locator('a.list-row').first).to_have_attribute('href','#gallery')
            page.get_by_role('link',name='Edit Campus photos').click()
            expect(title).to_be_focused()
            gallery.get_by_role('checkbox',name='Show in More').uncheck()
            expect(picker.locator('option[value="#gallery"]')).to_have_text('Gallery (hidden in More)')
            expect(picker.locator('option[value="#gallery"]')).to_have_attribute("disabled","")
            form.get_by_role('button',name='Save resources').click()
            expect(form.get_by_role('status')).to_have_text('More resources saved.')
            form.get_by_role('link',name='View More').click()
            expect(links.locator('a[href="#gallery"]')).to_have_count(0)
            expect(links.locator('a[href="#groups"]')).to_be_visible()
            page.goto(base+'/#gallery',wait_until='domcontentloaded')
            expect(page.get_by_role('heading',name='Gallery',exact=True)).to_be_visible()
            print('PASS',engine,'ACS page picker, custom links, duplicate prevention, Gallery order, title, description, edit shortcut and visibility',flush=True)
        finally:
            current=admin.get(path).json()
            restored=admin.put(path,data={'revision':current['revision'],'links':[{**link,'visible':link.get('visible',True)} for link in original]})
            assert restored.ok,restored.text()
            context.close()
            browser.close()
    admin.dispose()
