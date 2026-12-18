"""Verify the song presentation wake-lock lifecycle in both browser engines."""
import os
from playwright.sync_api import sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4212')
with sync_playwright() as p:
    for engine in ('chromium', 'webkit'):
        browser = getattr(p, engine).launch()
        for fallback in (True, False):
            context = browser.new_context(viewport={'width':390,'height':844}, service_workers='block', has_touch=True)
            context.route('**/api/songbase-library**', lambda r: r.fulfill(status=503))
            context.route('**/api/songs/123', lambda r: r.fulfill(json={
                'title':'Wake lock fixture','language':'english','lyrics':'1\n[C]Start [G]sing [C]end\n\n2\nMore words'
            }))
            context.add_init_script("""
              localStorage.setItem('atlcs:browser-setup-opt-out','1');
              window.wakeLocks=[];
              Object.defineProperty(navigator,'wakeLock',{configurable:true,value:{
                request: async type => {
                  if(type!=='screen')throw Error('Unexpected wake lock type');
                  const lock=new EventTarget();
                  lock.released=false;
                  lock.release=async()=>{if(!lock.released){lock.released=true;lock.dispatchEvent(new Event('release'));}};
                  wakeLocks.push(lock);
                  return lock;
                }
              }});
              window.testVisibility='visible';
              Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>testVisibility});
            """ + ("Element.prototype.requestFullscreen=()=>Promise.reject(Error('Viewport fallback'));" if fallback else ""))
            page = context.new_page()
            page.goto(base+'/#songs/123')
            opener=page.get_by_role('button',name='Full screen song')
            opener.wait_for()
            assert page.evaluate('wakeLocks.length')==0
            opener.click()
            dialog=page.locator('.song-fullscreen[open]')
            dialog.wait_for()
            page.wait_for_function('wakeLocks.length === 1 && !wakeLocks[0].released')
            dialog.locator('[data-song-chords]').click()
            dialog.locator('[data-song-mode]').click()
            assert page.evaluate('wakeLocks.length === 1 && !wakeLocks[0].released')
            page.evaluate("testVisibility='hidden'; document.dispatchEvent(new Event('visibilitychange'))")
            page.wait_for_function('wakeLocks[0].released')
            page.evaluate("testVisibility='visible'; document.dispatchEvent(new Event('visibilitychange'))")
            page.wait_for_function('wakeLocks.length === 2 && !wakeLocks[1].released')
            dialog.get_by_role('button',name='Exit full screen').click()
            page.wait_for_function('wakeLocks.every(lock=>lock.released)')
            page.evaluate("window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange'))")
            assert page.evaluate('wakeLocks.length')==2
            opener.click()
            dialog.wait_for()
            page.wait_for_function('wakeLocks.length === 3 && !wakeLocks[2].released')
            page.evaluate("location.hash='songs'")
            page.wait_for_function('wakeLocks.every(lock=>lock.released)')
            context.close()
        browser.close()
        print(engine+': song wake lock passed in viewport and native modes')
