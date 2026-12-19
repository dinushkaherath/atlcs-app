"""Verify member upload, administrator curation, and the signed-in full-quality Gallery.

Run against an isolated preview:
  ATLCS_TEST_URL=http://127.0.0.1:PORT ATLCS_PREVIEW_DB=... python3 tools/browser-asset-library.py
"""
import os
import sqlite3
import time
from pathlib import Path
from uuid import uuid4
from playwright.sync_api import expect, sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4388').rstrip('/')
assert base.startswith('http://127.0.0.1:'), 'Use a fresh isolated preview.'
database = Path(os.environ['ATLCS_PREVIEW_DB']).resolve()
assert database.is_file() and database.name != 'hub.sqlite', 'Use an isolated fixture database.'
photo = Path('public/assets/acs-intro-preview.jpg').resolve()
with sync_playwright() as p:
    def register(name):
        ctx = p.request.new_context(base_url=base)
        email = f'asset-{uuid4().hex}@example.test'
        response = ctx.post('/api/auth/register', data={'email':email,'name':name,'password':f'Test-{uuid4().hex}'})
        assert response.status == 201, response.text()
        return ctx,email
    admin,admin_email=register('Asset administrator')
    with sqlite3.connect(database) as db:
        user=db.execute('SELECT user_id FROM accounts WHERE email=?',(admin_email,)).fetchone()[0]
        db.execute('INSERT INTO media_admins(user_id) VALUES(?)',(user,))
    member,email=register('Asset member')
    response=admin.get('/api/admin/community-membership',params={'email':email})
    assert response.ok,response.text()
    response=admin.put('/api/admin/community-membership',data={'code':response.json()['code'],'approved':True})
    assert response.ok,response.text()
    # Gallery needs sign-in but not community approval.
    viewer,_=register('Gallery viewer')
    for engine in ('chromium','webkit'):
        browser=getattr(p,engine).launch()
        tag=engine+' '+uuid4().hex[:6]  # unique per run, so the fixture can rerun on the same database
        def open_page(route,account=None):
            ctx=browser.new_context(viewport={'width':390,'height':844}, **({'storage_state':account.storage_state()} if account else {}))
            ctx.add_init_script("localStorage.setItem('atlcs:welcome-guide-seen','1');localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:admin-guide-seen','1');")
            page=ctx.new_page()
            page.goto(base+'/'+route)
            return ctx,page
        def tool(page,name):
            # Admin tools are buttons in the sidebar; on phones the sidebar is a drawer opened from the toolbar.
            opener=page.locator('[data-admin-open-nav]')
            expect(opener).to_be_attached()
            if opener.is_visible() and opener.get_attribute('aria-expanded')!='true':opener.click()
            page.locator('#admin-navigation').get_by_role('button',name=name,exact=True).click()
        m,mp=open_page('#gallery',member)
        mp.get_by_role('link',name='Contribute a photo or video').click()
        mp.get_by_role('textbox',name='Title (optional)').fill('Retreat photo '+tag)
        mp.locator('input[type=file]').set_input_files(str(photo))
        mp.get_by_role('checkbox',name='I agree',exact=False).check()
        mp.get_by_role('button',name='Submit asset').click()
        expect(mp.get_by_text('Asset submitted for administrator review.')).to_be_visible()
        a,ap=open_page('#admin',admin)
        tool(ap,'Asset library')
        ap.get_by_role('searchbox',name='Search assets').fill('Retreat photo '+tag)
        card=ap.locator('.asset-card').filter(has_text='Retreat photo '+tag)
        expect(card).to_be_visible()
        expect(card.get_by_text('Member uploads · Stored original')).to_be_visible()
        ap.get_by_role('button',name='Manage categories').click()
        manager=ap.locator('dialog[open]').filter(has=ap.get_by_role('heading',name='Manage categories'))
        manager.get_by_role('button',name='Add category').click()
        ap.get_by_role('textbox',name='Category name').fill('Retreat '+tag)
        ap.locator('dialog[data-action-dialog]').get_by_role('button',name='Add category').click()
        expect(manager.get_by_role('button',name='Remove Retreat '+tag)).to_be_visible()
        manager.get_by_role('button',name='Done').click()
        card.get_by_role('button',name='Edit categories').click()
        editor=ap.locator('dialog[open]').filter(has=ap.get_by_role('heading',name='Edit categories'))
        editor.get_by_role('checkbox',name='Retreat '+tag).check()
        editor.get_by_role('button',name='Save categories').click()
        expect(card.get_by_text('Member uploads, Retreat '+tag+' · Stored original')).to_be_visible()
        ap.locator('[data-asset-library] [data-category]').select_option(label='Retreat '+tag)
        expect(card).to_be_visible()
        ap.get_by_role('button',name='Manage categories').click()
        manager.get_by_role('button',name='Remove Retreat '+tag).click()
        ap.locator('dialog[data-action-dialog]').get_by_role('button',name='Remove category').click()
        expect(manager.get_by_role('button',name='Remove Retreat '+tag)).to_have_count(0)
        manager.get_by_role('button',name='Remove Artwork').click()
        ap.locator('dialog[data-action-dialog]').get_by_role('button',name='Remove category').click()
        expect(manager.get_by_role('button',name='Remove Artwork')).to_have_count(0)
        manager.get_by_role('button',name='Restore default categories').click()
        expect(manager.get_by_role('button',name='Remove Artwork')).to_be_visible()
        manager.get_by_role('button',name='Done').click()
        expect(card.get_by_text('Member uploads · Stored original')).to_be_visible()
        card.get_by_role('button',name='View full-quality Retreat photo '+tag).click()
        expect(ap.locator('dialog.photo-viewer[open] img')).to_be_visible()
        ap.get_by_role('button',name='Close photo').click()
        card.get_by_role('button',name='Add to Gallery').click()
        ap.locator('dialog[data-action-dialog]').get_by_role('button',name='Add to Gallery').click()
        expect(card.get_by_role('button',name='Remove from Gallery')).to_be_visible()
        g,gp=open_page('#more',viewer)
        gp.get_by_role('link',name='Gallery',exact=False).click()
        tile=gp.locator('.gallery-tile').filter(has_text='Retreat photo '+tag)
        expect(tile).to_be_visible()
        tile.get_by_role('button',name='View full-quality Retreat photo '+tag).click()
        expect(gp.locator('dialog.photo-viewer[open] img')).to_be_visible()
        download=gp.locator('dialog.photo-viewer[open] [data-photo-download]')
        href=download.get_attribute('href')
        assert g.request.get(href).body()==photo.read_bytes()
        gp.get_by_role('button',name='Close photo').click()
        card.get_by_role('button',name='Remove from Gallery').click()
        expect(card.get_by_role('button',name='Add to Gallery')).to_be_visible()
        gp.reload()
        expect(gp.locator('.gallery-tile').filter(has_text='Retreat photo '+tag)).to_have_count(0)
        assert g.request.get(href).status==404
        # Pick the contributed original directly in the Home photos editor.
        tool(ap,'Home photos')
        editor=ap.locator('[data-home-photo-editor]')
        editor.get_by_role('button',name='Choose from Asset library').click()
        picker=ap.get_by_role('dialog',name='Choose Home photos')
        picker.get_by_role('searchbox').fill('Retreat photo '+tag)
        choice=picker.get_by_role('checkbox',name='Retreat photo '+tag)
        expect(choice).to_be_enabled()
        choice.check()
        picker.get_by_role('button',name='Add selected photos').click()
        expect(picker).not_to_be_visible()
        expect(editor.locator('ol').get_by_text('Retreat photo '+tag,exact=True)).to_be_visible()
        editor.get_by_label('Display mode').select_option('carousel')
        editor.get_by_role('button',name='Save Home photos').click()
        expect(editor.get_by_text('Home photos saved.')).to_be_visible()
        saved=g.request.get(base+'/api/home-photos').json()
        assert saved['mode']=='carousel'
        assert g.request.get(base+saved['photos'][-1]['src']).body()==photo.read_bytes()
        editor.get_by_role('button',name='Choose from Asset library').click()
        picker.get_by_role('searchbox').fill('Retreat photo '+tag)
        expect(picker.get_by_role('checkbox',name='Retreat photo '+tag)).to_be_disabled()
        picker.get_by_role('button',name='Cancel').click()
        tool(ap,'Asset library')
        ap.get_by_role('searchbox',name='Search assets').fill('Retreat photo '+tag)
        expect(card).to_be_visible()
        card.get_by_role('button',name='Move to Trash').click()
        ap.locator('dialog[data-action-dialog]').get_by_role('button',name='Move to Trash').click()
        expect(card).to_have_count(0)
        ap.locator('[data-trash-view]').click()
        expect(card.get_by_text('Expires',exact=False)).to_be_visible()
        assert g.request.get(base+saved['photos'][-1]['src']).body()==photo.read_bytes()
        card.get_by_role('button',name='Restore',exact=True).click()
        expect(card).to_have_count(0)
        ap.locator('[data-library-view]').click()
        expect(card).to_be_visible()
        # Events have separate Archive and Trash lists.
        title='Trash event '+tag
        response=admin.post('/api/events',data={'title':title,'starts':int(time.time()*1000)+86400000,'location':'Campus','details':'Trash fixture'})
        assert response.ok,response.text()
        tool(ap,'Events')
        event=ap.locator('.event-management-card').filter(has_text=title)
        expect(event).to_be_visible()
        # Delete event sits under More actions.
        event.locator('summary',has_text='More actions').click()
        event.get_by_role('button',name='Delete event').click()
        ap.locator('dialog[data-action-dialog]').get_by_role('button',name='Move to Trash').click()
        expect(event).to_have_count(0)
        ap.locator('[data-event-view="trash"]').click()
        expect(event.get_by_text('Trash · 30 days left')).to_be_visible()
        event.get_by_role('button',name='Restore as draft').click()
        expect(event).to_have_count(0)
        ap.locator('[data-event-view="active"]').click()
        expect(event.get_by_text('Draft',exact=True)).to_be_visible()
        for ctx in (m,a,g):ctx.close()
        browser.close()
        print(engine,'asset library and gallery passed')
