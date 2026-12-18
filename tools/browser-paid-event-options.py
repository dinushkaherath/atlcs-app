"""Sandbox-only mobile acceptance of event payment options; requires an isolated admin fixture."""
import json,time,uuid,os
from datetime import datetime,timedelta
from playwright.sync_api import sync_playwright,expect
base=os.environ.get('ATLCS_TEST_URL','http://127.0.0.1:4189').rstrip('/');assert base.startswith('http://127.0.0.1:'), 'Use only an isolated sandbox preview.'
pilot=json.load(open(os.environ.get('ATLCS_TEST_ADMIN_COOKIE_FILE','.preview/payments/pilot.json')))
admin_cookies=[{'name':x.split('=',1)[0],'value':x.split('=',1)[1],'url':base} for x in pilot['cookie'].split('; ')]
with sync_playwright() as w:
 admin_api=w.request.new_context(base_url=base,extra_http_headers={'cookie':pilot['cookie']})
 title='Sandbox payment options '+uuid.uuid4().hex[:8]
 res=admin_api.post('/api/events',data={'title':title,'starts':int(time.time()*1000)+86400000*7,'published':False});assert res.ok,res.text();eid=res.json()['id']
 engine=os.environ.get('ATLCS_TEST_ENGINE','chromium');browser=w.chromium.launch(channel='chrome',headless=True) if engine=='chromium' else w.webkit.launch()
 def context(cookies):
  c=browser.new_context(viewport={'width':390,'height':844});c.add_init_script("localStorage.setItem('atlcs:welcome-guide-seen','1');localStorage.setItem('atlcs:browser-setup-opt-out','1')");c.add_cookies(cookies);return c
 ac=context(admin_cookies);pg=ac.new_page();pg.goto(base+'/#admin/events',wait_until='domcontentloaded')
 card=pg.locator('.event-management-card').filter(has_text=title);expect(card).to_be_visible(timeout=20000);card.get_by_role('button',name='Payment settings').click()
 dlg=pg.get_by_role('dialog',name='Registration payment settings');expect(dlg).to_be_visible();dlg.get_by_label('Regular registration fee (USD)').fill('30');dlg.get_by_label('Capacity').fill('3');dlg.get_by_label('Early-bird fee (USD)').fill('20');dlg.get_by_label('Early-bird deadline').fill((datetime.now()+timedelta(days=1)).strftime('%Y-%m-%dT%H:%M'));dlg.get_by_label('Discount codes (one per line)').fill('STUDENT5, 5.00, 1');dlg.get_by_label('Allow cash or check').check();dlg.get_by_label('Accept scholarship requests').check();dlg.get_by_label('Refund policy').fill('Full refunds by request.');dlg.get_by_role('button',name='Save payment settings').click();expect(dlg).not_to_be_visible();expect(card.get_by_text('Early-bird registration',exact=False)).to_be_visible();card.get_by_role('button',name='Publish',exact=True).click();expect(card.get_by_role('button',name='Payment status')).to_be_visible()
 def new_student(name):
  ctx=w.request.new_context(base_url=base);r=ctx.post('/api/auth/register',data={'email':uuid.uuid4().hex+'@example.test','password':'Fixture-'+uuid.uuid4().hex,'name':name});assert r.status==201,r.text();cookies=ctx.storage_state()['cookies'];return context(cookies),ctx
 sc,student=new_student('Cash test student');sp=sc.new_page();sp.goto(base+'/#events/'+eid,wait_until='domcontentloaded');sp.get_by_role('button',name='Register & pay — $20.00').click();d=sp.get_by_role('dialog',name='Paid registration');expect(d.get_by_text('Early-bird price',exact=False)).to_be_visible();d.get_by_label('Discount code (optional)').fill('student5');d.get_by_label('Payment method').select_option('cash');d.get_by_role('button',name='Review registration').click();expect(sp.get_by_text('Reserve a place and request cash payment of $15.00?',exact=False)).to_be_visible();sp.get_by_role('button',name='Submit request').click();expect(d.get_by_text('Request submitted')).to_be_visible();d.get_by_role('button',name='Done').click()
 card.get_by_role('button',name='Payment status').click();review=pg.get_by_role('dialog',name='Payment status · '+title);row=review.locator('article').filter(has_text='Cash test student');expect(row.get_by_text('Fee $15.00 · Received $0.00')).to_be_visible();row.get_by_role('button',name='Confirm receipt').click();pg.get_by_role('button',name='Confirm receipt',exact=True).last.click();expect(review.locator('article').filter(has_text='Cash test student').get_by_text('Fee $15.00 · Received $15.00')).to_be_visible(timeout=15000)
 sp.reload(wait_until='domcontentloaded');sp.get_by_role('button',name='Registration confirmed').click();expect(d.get_by_text('$15.00 · Cash',exact=False)).to_be_visible();expect(d.get_by_role('button',name='Show Stripe receipt')).to_have_count(0)
 wc,waiver=new_student('Scholarship test student');wp=wc.new_page();wp.goto(base+'/#events/'+eid,wait_until='domcontentloaded');wp.get_by_role('button',name='Register & pay — $20.00').click();wd=wp.get_by_role('dialog',name='Paid registration');wd.get_by_label('Payment method').select_option('waiver');expect(wd.get_by_label('Discount code (optional)')).to_be_disabled();wd.get_by_role('button',name='Review registration').click();wp.get_by_role('button',name='Submit request').click();expect(wd.get_by_text('Request submitted')).to_be_visible();wd.get_by_role('button',name='Done').click()
 review.get_by_role('button',name='Close').click();card.get_by_role('button',name='Payment status').click();wr=review.locator('article').filter(has_text='Scholarship test student');wr.get_by_role('button',name='Approve scholarship').click();pg.get_by_role('button',name='Approve scholarship',exact=True).last.click();expect(review.locator('article').filter(has_text='Scholarship test student').get_by_text('Fee $20.00 · Received $0.00')).to_be_visible(timeout=15000)
 wp.reload(wait_until='domcontentloaded');wp.get_by_role('button',name='Registration confirmed').click();expect(wd.get_by_text('Fee waived — no payment received',exact=False)).to_be_visible();expect(wd.get_by_role('button',name='Show Stripe receipt')).to_have_count(0)
 # Retain audited test records but remove the synthetic occurrence from the public list.
 for account in (student,waiver):
  r=account.post('/api/events/'+eid+'/request-refund');assert r.ok,r.text()
 review_data=admin_api.get('/api/events/'+eid+'/payment-review').json()
 for row in review_data['registrations']:
  if row['refundStatus']=='requested':
   r=admin_api.post('/api/events/'+eid+'/issue-refund',data={'orderId':row['id']});assert r.ok,r.text()
 r=admin_api.delete('/api/events/'+eid);assert r.ok,r.text()
 print('Mobile '+engine+': settings, early-bird discount, cash approval, scholarship approval, confirmed views and fixture archive passed.');browser.close()
