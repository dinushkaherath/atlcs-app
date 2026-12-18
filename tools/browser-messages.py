"""Exercise two disposable users and a preseeded direct thread in a local preview."""
import os
import re
from pathlib import Path
from urllib.parse import urljoin, urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

base=os.environ['ATLCS_TEST_URL'].rstrip('/')
assert urlsplit(base).hostname in {'127.0.0.1','localhost'}
thread=os.environ['ATLCS_TEST_DIRECT_THREAD']
path='/api/direct-messages/'+thread
engine=os.environ.get('ATLCS_BROWSER','chromium')
member=os.environ['ATLCS_TEST_APPROVED_SESSION']
admin=os.environ['ATLCS_TEST_ADMIN_SESSION']
suffix=uuid4().hex[:6]


def authenticated(browser,token,width):
    settings={'viewport':{'width':width,'height':844},'is_mobile':width<768,'has_touch':width<768}
    context=browser.new_context(**settings)
    context.add_cookies([{'name':'acs_account','value':token,'url':base}])
    context.route('**/api/songbase-library**',lambda route:route.fulfill(
        status=503,content_type='application/json',body='{"error":"Isolated browser test"}'))
    return context


with sync_playwright() as p:
    browser=getattr(p,engine).launch()
    peer=authenticated(browser,admin,390)
    for width in (320,390,1440):
        context=authenticated(browser,member,width)
        page=context.new_page()
        page.set_default_timeout(10000)
        page.goto(base+'/#direct-message/'+thread,wait_until='domcontentloaded')
        setup=page.get_by_role('dialog',name='Set up ACS on this device')
        setup.get_by_role('checkbox').check()
        setup.get_by_role('button',name='Got it').click()
        log=page.get_by_role('log',name='Direct messages',exact=True)
        message=page.get_by_role('textbox',name='Message',exact=True)
        expect(message).to_be_visible()
        assert log.evaluate('(el)=>el.scrollHeight > el.clientHeight')
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
        if width==1440:
            expect(page.get_by_role('complementary',name='Direct conversations')).to_be_visible()
        log.evaluate('(el)=>el.scrollTop=0')
        expect(page.get_by_role('button',name='Go to bottom')).to_be_visible()
        incoming=f'Incoming {engine} {width} {suffix}'
        posted=peer.request.post(base+path,data={'body':incoming})
        assert posted.ok,posted.text()
        page.get_by_role('region',name='Direct conversation',exact=True).get_by_role('button',name='Refresh',exact=True).click()
        expect(log.get_by_text(incoming,exact=True)).to_be_attached()
        assert log.evaluate('(el)=>el.scrollTop < 12')
        page.get_by_role('button',name='Go to bottom').click()
        incoming_article=log.locator('article').filter(has_text=incoming)
        incoming_article.get_by_role('button',name='Message actions').click()
        dialog=page.get_by_role('dialog',name='Message actions')
        dialog.get_by_role('button',name='Heart',exact=True).click()
        expect(incoming_article.get_by_role('button',name='Heart, 1')).to_be_visible()
        expect(dialog.get_by_text('You',exact=False)).to_be_visible()
        dialog.get_by_role('button',name='Reply').click()
        draft=page.locator('[data-dm-draft]')
        expect(draft.get_by_text(incoming,exact=True)).to_be_visible()
        reply=f'Reply {engine} {width} {suffix}'
        message.fill(reply)
        page.get_by_role('button',name='Send message').click()
        own=log.locator('article').filter(has=page.get_by_text(reply,exact=True))
        expect(own).to_be_visible()
        own.get_by_role('button',name='Original message '+incoming).click()
        own.get_by_role('button',name='Message actions').click()
        dialog.get_by_role('button',name='Edit',exact=True).click()
        message.fill(reply+' edited')
        page.get_by_role('button',name='Save edit').click()
        edited=log.locator('article').filter(has=page.get_by_text(reply+' edited',exact=True))
        expect(edited.get_by_text('Edited',exact=True)).to_be_visible()
        edited.get_by_role('button',name='Message actions').click()
        dialog.get_by_role('button',name='Delete for everyone').click()
        dialog.get_by_role('button',name='Delete for everyone').click()
        expect(log.get_by_text('Message deleted',exact=True).last).to_be_visible()
        if width==390:
            original=Path('public/assets/acs-icon.png')
            page.locator('[data-file]').set_input_files(original)
            expect(page.get_by_alt_text('Photo preview')).to_be_visible()
            photos=log.get_by_role('button',name='View photo fullscreen')
            previous_count=photos.count()
            page.get_by_role('button',name='Send message').click()
            expect(photos).to_have_count(previous_count+1)
            photos.last.click()
            photo=page.get_by_role('dialog',name='Conversation photos')
            image=photo.get_by_alt_text('Shared photo')
            expect(image).to_be_visible()
            original_width=image.evaluate('image=>image.offsetWidth')
            original_height=image.evaluate('image=>image.offsetHeight')
            stage=photo.locator('.photo-stage')
            image.dblclick()
            assert image.evaluate('image=>image.offsetHeight')>original_height
            assert image.evaluate('image=>image.offsetHeight')>=stage.evaluate('stage=>stage.clientHeight')-1
            zoom_in=photo.get_by_role('button',name='Zoom in')
            expect(zoom_in).to_be_disabled()
            image.dblclick()
            assert image.evaluate('image=>image.offsetWidth')==original_width
            zoom_in.click()
            assert image.evaluate('image=>image.offsetWidth')>original_width
            photo.get_by_role('button',name='Zoom out').click()
            assert image.evaluate('image=>image.offsetWidth')==original_width
            save=photo.locator('[data-photo-download]')
            expect(save).to_have_attribute('href',re.compile('/api/direct-messages/'))
            image_url=urljoin(base,save.get_attribute('href'))
            assert context.request.get(image_url).body()==original.read_bytes()
            photo.get_by_role('button',name='Close photo').click()
        context.close()
        print(f'PASS {engine} direct messages at {width}px',flush=True)
    browser.close()
