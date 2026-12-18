"""Upper Room headcount roll call and weekly Overview, each engine in its own isolated preview (ATLCS_ENGINES, default chromium,webkit)."""
import sys,time,importlib.util,tempfile,socket,subprocess,os,re
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright,expect
spec=importlib.util.spec_from_file_location('t','tools/browser-event-series-stats.py');t=importlib.util.module_from_spec(spec);spec.loader.exec_module(t)
def run(pw,base,engine):
    s=pw.request.new_context(base_url=base)
    s.post('/api/auth/register',data={'email':'a@example.test','password':'Fixture-series-123456789!','name':'Test Admin'})
    r=s.post('/api/admin/setup',data={'key':t.KEY}); assert r.ok,r.text()
    now=int(time.time()*1000); week=7*86400000
    dates=[now-3*week,now-2*week,now-week,now-600000]
    r=s.post('/api/events',data={'title':'Upper Room','starts':dates[0],'schedule':'explicit','dates':dates}); assert r.ok,r.text()
    eid=r.json()['id']
    occ=[e['id'] for e in s.get('/api/events/'+eid+'/series-stats').json()['occurrences']]
    assert s.patch('/api/events/'+eid+'/headcount',data={'enabled':True}).ok
    import random; random.seed(1)
    people=[('Aaron','gt','brother',2026),('Abel','gt','brother',None),('Alexa Stone','gt','sister',2026),('Anna Reed','gt','sister',2026),('Brian Hall','college','brother',None),('Elizabeth Hall','college','sister',None),('David Moore','community','brother',None),('Anna Ford','community','sister',None),('Dana','team','sister',None),('Gina','team','sister',None)]
    for n,g,gen,ny in people: s.post('/api/events/'+eid+'/headcount',data={'name':n,'group':g,'gender':gen,'newYear':ny})
    for o in occ[:3]:
        v=s.get('/api/events/'+o+'/headcount').json()
        for p in v['people']:
            if random.random()<.6: s.put('/api/events/'+o+'/headcount',data={'key':p['key'],'status':'present','revision':0})
    state=s.storage_state()
    b=getattr(pw,engine).launch()
    for width in [390,1200]:
        c=b.new_context(storage_state=state,viewport={'width':width,'height':900});c.add_init_script(t.INIT);p=c.new_page()
        errs=[];p.on('pageerror',lambda e:errs.append(str(e)))
        p.goto(base+'/#events/'+occ[3]+'/roll-call');p.wait_for_timeout(2500)
        hc=p.locator('.headcount')
        expect(hc).to_be_visible()
        hc.get_by_role('checkbox',name=re.compile('Aaron')).check()
        expect(hc.locator('.headcount-headline strong')).to_have_text('1' if width==390 else '2')
        hc.get_by_role('checkbox',name=re.compile('Dana')).check()
        p.wait_for_timeout(600)
        
        hc.get_by_role('button',name='Add someone').click()
        d=p.get_by_role('dialog',name='Add someone to the list')
        d.get_by_label('Name').fill('New Person');d.get_by_label('Sister').check();d.get_by_role('button',name='Add').click()
        expect(hc.get_by_text('New Person')).to_be_visible()
        p.reload();p.wait_for_timeout(2000)
        expect(p.locator('.headcount').get_by_role('checkbox',name=re.compile('Aaron'))).to_be_checked()
        p.goto(base+'/#events/'+eid+'/stats');p.wait_for_timeout(2500)
        ov=p.locator('[data-headcount-overview]');expect(ov).to_be_visible()
        ov.locator('.headcount-hit').nth(1).hover();p.wait_for_timeout(300)
        expect(ov.locator('[data-tip]')).to_be_visible()
        assert not errs,errs
        c.close()
        if width==390:
            # remove the person added so the next width can add again
            s.post('/api/events/'+eid+'/headcount',data={'key':[x for x in s.get('/api/events/'+eid+'/headcount').json()['people'] if x['name']=='New Person'][0]['key'],'group':'gt','gender':'sister','remove':True})
    b.close()
    print(engine,'Upper Room headcount passed',flush=True)
for engine in [e for e in os.environ.get('ATLCS_ENGINES','chromium,webkit').split(',') if e]:
  with tempfile.TemporaryDirectory() as scratch:
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0));port=str(sock.getsockname()[1])
    base='http://127.0.0.1:'+port
    pr=subprocess.Popen(['node','scripts/preview.mjs'],env={**os.environ,'ATLCS_PREVIEW_DB':str(Path(scratch,'h.sqlite')),'ATLCS_PORT':port,'ATLCS_PREVIEW_ADMIN_KEY':t.KEY},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    for _ in range(200):
        try: urlopen(base+'/version.json',timeout=1);break
        except OSError: time.sleep(.1)
    try:
        with sync_playwright() as pw: run(pw,base,engine)
    finally: pr.terminate()
