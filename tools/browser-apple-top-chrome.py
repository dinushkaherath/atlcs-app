"""Verify the app-controlled Apple status-bar clearance and opaque top surfaces.

Actual iOS/iPadOS system blur is outside Playwright; simulate the reported
safe-area values and standalone/platform flags in both browser engines.
"""
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

root=Path(__file__).resolve().parents[1]/'public'
styles='\n'.join((root/name).read_text() for name in ('style.css','styles/layout.css','styles/glimmers.css','styles/theme.css','styles/refinements.css'))
script=(root/'viewport.js').read_text()
shell=(root/'index.html').read_text().splitlines()
metadata='\n'.join(line for line in shell if line.startswith('<meta '))
status_surface=next((line for line in shell if 'class="glimmer-status-surface"' in line),'')
markup=metadata+status_surface+'''
<div class="shell">
  <header class="topbar"><div class="mobile-brand">ACS</div><div class="header-actions"><button class="icon-button">Search</button></div></header>
  <div id="page-scroll"><main id="main"><div id="view"><div><section class="glimmer-immersive">
    <div class="glimmer-visual" style="background:#c12e40"></div>
    <header class="story-head"><strong>Author</strong><button class="story-circle">Close</button></header>
    <div class="story-progress"><span class="active"></span></div>
  </section></div></div><div id="view-after"></div></main></div>
  <nav class="mobile-nav"><a class="nav-item">Home</a></nav>
</div>'''
iphone='Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'
ipad='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/27.2 Safari/605.1.15'
android='Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36'

def assert_status_surface(page,width,height):
    surface=page.locator('.glimmer-status-surface')
    expect(surface).to_be_visible()
    box=surface.bounding_box()
    assert box=={'x':0,'y':0,'width':width,'height':height},box
    assert surface.evaluate("""el=>{
      const style=getComputedStyle(el);
      return style.position==='fixed'&&style.backgroundColor==='rgb(0, 0, 0)'&&
        (!style.backdropFilter||style.backdropFilter==='none')&&style.pointerEvents==='none';
    }""")

with sync_playwright() as p:
    for engine in ('chromium','webkit'):
        browser=getattr(p,engine).launch()
        for ua,platform,standalone,width,height,inset,apple_installed in (
            (iphone,'iPhone',True,390,844,47,True),
            (ipad,'MacIntel',True,820,1180,24,True),
            (ipad,'MacIntel',True,1180,820,24,True),
            (iphone,'iPhone',True,390,844,0,True),
            (ipad,'MacIntel',True,820,1180,0,True),
            (iphone,'iPhone',False,390,844,47,False),
            (android,'Linux armv8l',True,390,844,0,False),
        ):
            context=browser.new_context(viewport={'width':width,'height':height},is_mobile=True,has_touch=True,user_agent=ua)
            page=context.new_page()
            page.set_content(markup)
            page.add_style_tag(content=styles)
            page.evaluate("""([platform,standalone,inset])=>{
              Object.defineProperty(navigator,'platform',{value:platform});
              Object.defineProperty(navigator,'maxTouchPoints',{value:5});
              Object.defineProperty(navigator,'standalone',{value:standalone});
              document.documentElement.style.setProperty('--acs-safe-area-top',inset+'px');
              document.documentElement.dataset.theme='light';
              document.body.dataset.page='home';
            }""",[platform,standalone,inset])
            page.evaluate("""()=>{const v=new EventTarget();Object.assign(v,{height:innerHeight,width:innerWidth,offsetTop:0,offsetLeft:0});Object.defineProperty(window,'visualViewport',{value:v})}""")
            page.add_script_tag(content=script)
            assert page.evaluate("()=>document.documentElement.hasAttribute('data-apple-standalone')")==apple_installed
            expect(page.locator('meta[name=apple-mobile-web-app-status-bar-style]')).to_have_count(0)
            expect(page.locator('.glimmer-status-surface')).to_be_hidden()
            nav=page.locator('.mobile-nav')
            expected_bottom=34 if apple_installed and width<=760 and height>width else 0
            assert nav.evaluate("el=>parseFloat(getComputedStyle(el).paddingBottom)")==expected_bottom
            assert abs(nav.bounding_box()['y']+nav.bounding_box()['height']-height)<2
            header=page.locator('.topbar')
            control=header.locator('button')
            assert header.evaluate("el=>getComputedStyle(el).position")=='sticky'
            assert abs(header.bounding_box()['width']-width)<2
            assert abs(header.bounding_box()['y'])<2
            fit=page.locator('meta[name=viewport]').get_attribute('content')
            assert 'viewport-fit=cover' in fit
            assert header.evaluate("el=>{const s=getComputedStyle(el);return (!s.backdropFilter||s.backdropFilter==='none')&&(!s.webkitBackdropFilter||s.webkitBackdropFilter==='none');}")
            assert control.bounding_box()['y'] >= inset-1,(engine,width,control.bounding_box())
            assert abs(header.bounding_box()['height']-((52 if width<=760 else 58)+inset))<2
            assert header.evaluate("el=>getComputedStyle(el).backgroundColor")=='rgb(255, 255, 255)'
            assert page.evaluate("()=>getComputedStyle(document.documentElement).backgroundColor")=='rgb(255, 255, 255)'
            page.evaluate("()=>{const spacer=document.createElement('div');spacer.id='scroll-fixture';spacer.style.height='200vh';document.querySelector('#view').append(spacer);document.querySelector('#page-scroll').scrollTop=120;}")
            assert page.locator('#page-scroll').evaluate("el=>el.scrollTop")>=100
            assert abs(header.bounding_box()['y'])<2
            page.evaluate("()=>{document.querySelector('#page-scroll').scrollTop=0;document.querySelector('#scroll-fixture').remove();}")
            expect(page.locator('meta[name=theme-color]')).to_have_attribute('content','#fff')
            page.evaluate("()=>{document.documentElement.dataset.theme='dark'}")
            expect(page.locator('meta[name=theme-color]')).to_have_attribute('content','#202020')
            assert header.evaluate("el=>getComputedStyle(el).backgroundColor")=='rgb(32, 32, 32)'
            apple_touch=ua!=android
            page.evaluate("()=>{document.body.dataset.page='glimmers'}")
            expect(page.locator('meta[name=theme-color]')).to_have_attribute('content','#000000')
            expect(page.locator('meta[name=viewport]')).to_have_attribute('content',fit)
            expect(header).to_be_hidden()
            story=page.locator('.story-head')
            close=story.locator('button')
            glimmer_inset=max(16,inset) if apple_installed else inset
            assert abs(close.bounding_box()['y']-(glimmer_inset+8))<2,(engine,width,close.bounding_box())
            assert close.evaluate("el=>{const s=getComputedStyle(el);return (!s.backdropFilter||s.backdropFilter==='none')&&(!s.webkitBackdropFilter||s.webkitBackdropFilter==='none');}")
            assert page.evaluate("()=>getComputedStyle(document.documentElement).backgroundColor")=='rgb(0, 0, 0)'
            assert page.evaluate("()=>getComputedStyle(document.querySelector('.shell')).backgroundColor")=='rgb(0, 0, 0)'
            if apple_installed:
                assert_status_surface(page,width,glimmer_inset)
                assert story.evaluate("el=>getComputedStyle(el).backgroundColor")=='rgb(0, 0, 0)'
            else:
                expect(page.locator('.glimmer-status-surface')).to_be_hidden()
            assert page.locator('.story-progress').bounding_box()['y']+4<=height+1
            page.evaluate("document.documentElement.dataset.glimmerDismiss='down'")
            if page.evaluate("CSS.supports('view-transition-name: none')"):
                assert page.locator('html').evaluate("el=>getComputedStyle(el).viewTransitionName")=='none'
                assert page.locator('#page-scroll').evaluate("el=>getComputedStyle(el).viewTransitionName")=='glimmer-content'
            page.evaluate("delete document.documentElement.dataset.glimmerDismiss")
            # On iPhones Safari can report zero bottom inset.
            # Match dock clearance and keep the sheet attached to keyboard.
            page.evaluate("""()=>{const slide=document.querySelector('.glimmer-immersive');
              slide.insertAdjacentHTML('beforeend','<div class="glimmer-overlay">Caption</div><div class="glimmer-rail">Actions</div>');
              document.body.insertAdjacentHTML('beforeend','<dialog class="glimmer-comments-sheet"><header class="dialog-head">Comments<button autofocus>Close</button></header><div class="dialog-content"><input type="text" aria-label="Comment"></div></dialog>');
              document.querySelector('dialog').showModal();
            }""")
            sheet=page.locator('.glimmer-comments-sheet')
            page.wait_for_timeout(350)
            assert sheet.evaluate("el=>parseFloat(getComputedStyle(el).paddingBottom)")==expected_bottom
            assert page.locator('.glimmer-overlay').evaluate("el=>parseFloat(getComputedStyle(el).paddingBottom)")==14+expected_bottom
            assert page.locator('.glimmer-rail').evaluate("el=>parseFloat(getComputedStyle(el).bottom)")==110+expected_bottom
            sheet.locator('input').focus()
            for h,offset in ((height-300,0),(height-350,30),(height-260,0)):
                page.evaluate("([h,t])=>{visualViewport.height=h;visualViewport.offsetTop=t;visualViewport.dispatchEvent(new Event('resize'))}",[h,offset])
                box=sheet.bounding_box()
                assert abs(box['y']+box['height']-(h+offset))<2,(engine,width,box,h,offset)
                assert sheet.evaluate("el=>parseFloat(getComputedStyle(el).paddingBottom)")==0
            # iOS can report keyboard-sized innerHeight while fixed layers
            # still use the original layout viewport. Bottom inset arithmetic
            # would report zero here and leave the sheet behind the keyboard.
            h=height-320
            page.evaluate("h=>{window.fixtureHeightDescriptor=Object.getOwnPropertyDescriptor(window,'innerHeight');Object.defineProperty(window,'innerHeight',{configurable:true,value:h});visualViewport.height=h;visualViewport.offsetTop=0;visualViewport.dispatchEvent(new Event('resize'))}",h)
            box=sheet.bounding_box()
            assert abs(box['y']+box['height']-h)<2,(engine,width,box,h)
            assert sheet.locator('input').bounding_box()['y']+sheet.locator('input').bounding_box()['height']<=h
            page.evaluate("()=>{Object.defineProperty(window,'innerHeight',window.fixtureHeightDescriptor);delete window.fixtureHeightDescriptor;visualViewport.height=innerHeight;visualViewport.offsetTop=0;visualViewport.dispatchEvent(new Event('resize'))}")
            assert sheet.evaluate("el=>parseFloat(getComputedStyle(el).paddingBottom)")==expected_bottom
            page.evaluate("()=>{document.querySelector('dialog').close();document.querySelector('dialog').remove()}")
            page.evaluate("()=>{document.body.dataset.page='glimmers-feed'}")
            expect(page.locator('meta[name=theme-color]')).to_have_attribute('content','#202020')
            expect(header).to_be_visible()
            expect(page.locator('.glimmer-status-surface')).to_be_hidden()
            expect(page.locator('meta[name=viewport]')).to_have_attribute('content',fit)
            assert nav.evaluate("el=>parseFloat(getComputedStyle(el).paddingBottom)")==expected_bottom
            if apple_touch:
                # Assert no viewport writes and immediate theme restoration
                # through rapid entry/exit, visibility and pageshow.
                for theme,color,rgb in (('light','#fff','rgb(255, 255, 255)'),('dark','#202020','rgb(32, 32, 32)')):
                    page.evaluate("theme=>{document.documentElement.dataset.theme=theme}",theme)
                    expect(page.locator('meta[name=theme-color]')).to_have_attribute('content',color)
                    observed=page.evaluate("""async()=>{
                      const root=document.documentElement,body=document.body;
                      const viewport=document.querySelector('meta[name=viewport]');
                      const tint=document.querySelector('meta[name=theme-color]');
                      const changes=[],states=[];
                      const observer=new MutationObserver(records=>changes.push(...records.map(r=>r.target.name)));
                      for(const el of [viewport,tint])observer.observe(el,{attributes:true,attributeFilter:['content']});
                      for(const route of ['glimmers','new-glimmer','glimmers-feed','glimmers','home','new-glimmer','home']){
                        body.dataset.page=route;await Promise.resolve();
                        const surface=document.querySelector('.glimmer-status-surface');
                        states.push({route,fit:viewport.content,tint:tint.content,background:getComputedStyle(root).backgroundColor,surfaceHeight:surface.getBoundingClientRect().height,scheme:getComputedStyle(root).colorScheme});
                      }
                      document.dispatchEvent(new Event('visibilitychange'));
                      window.dispatchEvent(new Event('pageshow'));
                      await new Promise(r=>setTimeout(r,350));
                      observer.disconnect();return {changes,states};
                    }""")
                    assert set(observed['changes'])=={'theme-color'},observed
                    for state in observed['states']:
                        immersive=state['route'] in ('glimmers','new-glimmer')
                        assert state['fit']==fit
                        assert state['tint']==('#000000' if immersive else color)
                        assert state['background']==('rgb(0, 0, 0)' if immersive else rgb)
                        assert state['scheme']==('dark' if immersive else theme)
                        assert state['surfaceHeight']==(glimmer_inset if apple_installed and immersive else 0)
                    expect(header).to_be_visible()
                    # If the browser resumes a tab with stale metadata, the
                    # current route and theme win on either lifecycle event.
                    for event in ('pageshow','visibilitychange'):
                        page.evaluate("""event=>{
                          document.querySelector('meta[name=theme-color]').content='#abcdef';
                          (event==='pageshow'?window:document).dispatchEvent(new Event(event));
                        }""",event)
                        expect(page.locator('meta[name=theme-color]')).to_have_attribute('content',color)
            page.evaluate("document.documentElement.dataset.theme='system'")
            page.emulate_media(color_scheme='light')
            page.evaluate("document.body.dataset.page='new-glimmer'")
            expect(page.locator('meta[name=theme-color]')).to_have_attribute('content','#000000')
            page.emulate_media(color_scheme='dark')
            # Present the changed system appearance while the camera is open.
            page.evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))")
            expect(page.locator('meta[name=theme-color]')).to_have_attribute('content','#000000')
            page.evaluate("document.body.dataset.page='glimmers-feed'")
            expect(page.locator('meta[name=theme-color]')).to_have_attribute('content','#202020')
            page.emulate_media(color_scheme='light')
            expect(page.locator('meta[name=theme-color]')).to_have_attribute('content','#fff')
            context.close()
        browser.close()
        print('PASS',engine,'iPhone/iPad standalone top-edge surface including zero inset, keyboard geometry and route tint',flush=True)

# Optional real-route check with an approved disposable local account.
import os, base64, re
from urllib.parse import urlsplit
base=os.environ.get('ATLCS_TEST_URL')
if base:
    assert urlsplit(base).hostname in {'127.0.0.1','localhost'}
    token=os.environ['ATLCS_GLIMMER_OWNER_SESSION']
    photo=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jC9sAAAAASUVORK5CYII=')
    with sync_playwright() as p:
        for engine in ('chromium','webkit'):
            browser=getattr(p,engine).launch()
            context=browser.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True,user_agent=iphone)
            context.add_cookies([{'name':'acs_account','value':token,'url':base}])
            context.add_init_script("""Object.defineProperty(navigator,'standalone',{value:true});
                Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{getUserMedia:async()=>{throw new DOMException('Denied','NotAllowedError')}}});
                localStorage.setItem('atlcs:welcome-guide-seen','1');localStorage.setItem('atlcs:browser-setup-opt-out','1');""")
            context.route('**/api/songbase-library**',lambda route:route.fulfill(status=503,content_type='application/json',body='{"error":"Isolated fixture"}'))
            posted=context.request.post(base+'/api/glimmers',multipart={
                'caption':'Apple status area fixture',
                'media':{'name':'photo.png','mimeType':'image/png','buffer':photo}
            })
            assert posted.ok,posted.text()
            post=posted.json()['id']
            page=context.new_page()
            try:
                page.goto(base+'/#home',wait_until='domcontentloaded')
                topbar=page.locator('.topbar')
                expect(topbar).to_be_visible()
                for width,height,inset in ((390,844,0),(402,874,62),(820,1180,24),(1180,820,24)):
                    page.set_viewport_size({'width':width,'height':height})
                    page.evaluate("inset=>document.documentElement.style.setProperty('--acs-safe-area-top',inset+'px')",inset)
                    assert topbar.locator('[data-action=search]').bounding_box()['y']>=inset-1
                normal_tint=page.locator('meta[name=theme-color]').get_attribute('content')
                assert normal_tint in ('#fff','#202020')
                page.goto(base+'/#glimmers/'+post,wait_until='domcontentloaded')
                close=page.get_by_role('link',name='Close Glimmers')
                expect(close).to_be_visible()
                expect(page.locator('meta[name=theme-color]')).to_have_attribute('content','#000000')
                expect(page.locator('meta[name=viewport]')).to_have_attribute('content',re.compile('viewport-fit=cover'))
                for width,height,inset in ((390,844,0),(402,874,62),(820,1180,24),(1180,820,24)):
                    page.set_viewport_size({'width':width,'height':height})
                    page.evaluate("inset=>document.documentElement.style.setProperty('--acs-safe-area-top',inset+'px')",inset)
                    assert_status_surface(page,width,max(16,inset))
                    assert abs(close.bounding_box()['y']-(max(16,inset)+8))<3,(engine,width,close.bounding_box())
                    head=page.locator('.glimmer-immersive .story-head')
                    assert head.evaluate("el=>getComputedStyle(el).backgroundColor")=='rgb(0, 0, 0)'
                    assert head.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
                    assert page.locator('.story-progress').bounding_box()['y']+4<=height+1
                close.click()
                expect(page.locator('.glimmer-feed')).to_be_visible()
                expect(page.locator('meta[name=theme-color]')).to_have_attribute('content',normal_tint)
                for route in ('new-glimmer','home','new-glimmer','glimmers-feed','home'):
                    page.evaluate("route=>location.hash=route",'glimmers/browse' if route=='glimmers-feed' else route)
                    expect(page.locator('body')).to_have_attribute('data-page',route)
                    if route=='new-glimmer':
                        expect(page.get_by_role('link',name='Close composer')).to_be_visible()
                        assert_status_surface(page,1180,24)
                    else:
                        expect(topbar).to_be_visible()
                        expect(page.locator('.glimmer-status-surface')).to_be_hidden()
                    expect(page.locator('meta[name=theme-color]')).to_have_attribute('content','#000000' if route=='new-glimmer' else normal_tint)
                    expect(page.locator('meta[name=viewport]')).to_have_attribute('content',re.compile('viewport-fit=cover'))
                print('PASS',engine,'real Home, Glimmer viewer and camera routes, iPhone/iPad portrait and landscape',flush=True)
            finally:
                assert context.request.delete(base+'/api/glimmers/'+post).ok
                context.close()
                browser.close()
