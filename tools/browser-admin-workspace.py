"""Verify the unified role-aware admin workspace against an isolated preview."""
import os
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect
from uuid import uuid4
base=os.environ['ATLCS_TEST_URL'].rstrip('/')
assert urlsplit(base).hostname in {'127.0.0.1','localhost'}
key=os.environ['ATLCS_PREVIEW_ADMIN_KEY']
with sync_playwright() as p:
 admin=p.request.new_context(base_url=base)
 email='admin-'+uuid4().hex+'@example.test'
 r=admin.post('/api/auth/register',data={'email':email,'password':'FixturePassword123!','name':'Fixture administrator'});assert r.status==201,r.text()
 r=admin.post('/api/admin/setup',data={'key':key});assert r.ok,r.text()
 assert admin.get('/api/admin/overview').ok
 manager=p.request.new_context(base_url=base)
 manager_email='events-'+uuid4().hex+'@example.test'
 assert manager.post('/api/auth/register',data={'email':manager_email,'password':'FixturePassword123!','name':'Fixture events manager'}).ok
 assert admin.post('/api/payment-security/unlock',data={'password':'FixturePassword123!'}).ok
 assert admin.put('/api/admin/roles',data={'email':manager_email,'role':'events_manager','assign':True}).ok
 manager_state=manager.storage_state()
 assert set(manager.get('/api/admin/overview').json()['counts'])=={'events','eventDrafts'}
 state=admin.storage_state()
 for engine in ('chromium','webkit'):
  b=getattr(p,engine).launch()
  c=b.new_context(storage_state=state,viewport={'width':390,'height':844},is_mobile=True,has_touch=True,service_workers='block')
  c.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
  pg=c.new_page();pg.on('pageerror',lambda e:print('PAGEERROR',e));pg.goto(base+'/#admin')
  expect(pg.locator('.admin-workspace')).to_be_visible()
  expect(pg.get_by_text('Needs attention',exact=True)).to_be_visible()
  expect(pg.locator('.admin-metric')).not_to_have_count(0)
  expect(pg.get_by_text('Pending access requests',exact=True)).to_be_visible()
  pg.locator('[data-admin-open-nav]').click()
  nav=pg.get_by_role('navigation',name='Admin sections')
  expect(nav).to_be_visible()
  nav.get_by_role('button',name='Write announcement',exact=True).click()
  form=pg.locator('[data-announcement-form]')
  expect(form).to_be_visible()
  draft_title='Recover me '+engine
  form.locator('[name=title]').fill(draft_title)
  form.locator('[name=body]').fill('Fixture draft')
  expect(form.locator('[data-editor-state]')).to_have_text('Unsaved changes')
  form.get_by_role('button',name='Preview',exact=True).click()
  preview=pg.get_by_role('dialog',name='Announcement preview')
  expect(preview.get_by_text(draft_title)).to_be_visible()
  preview.get_by_role('button',name='Back to editor').click()
  pg.locator('[data-admin-favorite]').click()
  pg.reload()
  expect(form).to_be_visible()
  expect(form.get_by_role('button',name='Restore draft')).to_be_visible()
  form.get_by_role('button',name='Restore draft').click()
  expect(form.locator('[name=title]')).to_have_value(draft_title)
  # Preview and recovery must not publish; explicit submit does.
  assert not any(item['title']==draft_title for item in admin.get('/api/admin/announcements?view=all').json()['announcements'])
  form.locator('button[type=submit]').click()
  expect(form.locator('[role=status]').last).to_contain_text('Announcement published')
  pg.locator('[data-admin-open-nav]').click()
  nav.get_by_role('button',name='Announcements',exact=True).click()
  expect(pg.locator('[data-managed-announcements]').get_by_text(draft_title,exact=True)).to_be_visible()
  pg.locator('[data-announcement-filter]').select_option('scheduled')
  expect(pg.locator('[data-managed-announcements]').get_by_text(draft_title,exact=True)).to_have_count(0)
  pg.locator('[data-announcement-filter]').select_option('all')
  pg.locator('[data-admin-command]').click()
  palette=pg.get_by_role('dialog',name='Admin command palette')
  palette.locator('input').fill('create event')
  palette.get_by_role('button',name='Create event',exact=False).click()
  event=pg.get_by_role('dialog',name='Event editor')
  expect(event).to_be_visible()
  event.locator('[name=title]').fill('Fixture event')
  event.get_by_role('button',name='Preview',exact=True).click()
  expect(pg.get_by_role('dialog',name='Event preview')).to_be_visible()
  pg.get_by_role('button',name='Back to editor').click()
  event.locator('[data-cancel]').click()
  pg.get_by_role('button',name='Discard changes',exact=True).click()
  expect(event).to_be_hidden()
  # Test role-filtered dashboard and palette, plus desktop sidebar collapse.
  c.close()
  c=b.new_context(storage_state=manager_state,viewport={'width':1200,'height':900},service_workers='block')
  c.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
  pg=c.new_page();pg.goto(base+'/#admin')
  expect(pg.get_by_text('Upcoming published events',exact=True)).to_be_visible()
  expect(pg.get_by_text('Pending access requests',exact=True)).to_have_count(0)
  pg.locator('[data-admin-collapse]').click()
  expect(pg.locator('.admin-workspace')).to_have_class('admin-workspace admin-sidebar-collapsed')
  pg.locator('[data-admin-command]').click()
  palette=pg.get_by_role('dialog',name='Admin command palette')
  palette.locator('input').fill('People')
  expect(palette.get_by_text('No matching tools')).to_be_visible()
  palette.locator('input').fill('Events')
  expect(palette.get_by_role('button',name='Events',exact=False).first).to_be_visible()
  c.close();b.close()
  print(engine,'admin dashboard, navigation, draft recovery, preview, event editor, and role filtering passed')
