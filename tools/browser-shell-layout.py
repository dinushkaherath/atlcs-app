"""Test the coordinated shell layout on authenticated routes and both players.

Uses disposable SQLite accounts/media and simulated keyboard metrics; no live
account, playback service, or production write is involved.
"""
import base64
import importlib.util
import os
from pathlib import Path
import socket
import sqlite3
import subprocess
import tempfile
import time
from urllib.request import urlopen
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('hub_fixture', ROOT / 'tools/browser-hub-improvements.py')
hub = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hub)


def geometry(page):
    return page.evaluate("""() => {
        const rect = selector => {
            // Messages keeps earlier conversation panes mounted but hidden.
            const element=[...document.querySelectorAll(selector)].find(node=>node.getClientRects().length);
            if(!element)return null;
            const {top,bottom,left,right,width,height}=element.getBoundingClientRect();
            return {top,bottom,left,right,width,height};
        };
        return {header:rect('.topbar'),content:rect('#page-scroll'),footer:rect('#mobile-nav'),
                mini:rect('#mini'),thread:rect('.chat-header'),composer:rect('.chat-form'),
                stage:rect('#media-stage'),log:rect('.chat-log'),docScroll:window.scrollY};
    }""")


def keyboard(page, height, offset=0):
    page.evaluate("""([height,offset])=>{
        visualViewport.height=height;visualViewport.offsetTop=offset;
        visualViewport.dispatchEvent(new Event('resize'));
    }""", [height,offset])


def check_chat_underlay(log):
    log.evaluate('(el)=>el.scrollTop=0')
    log.evaluate("""el=>{
        const wrap=el.parentElement.getBoundingClientRect(), r=el.getBoundingClientRect();
        const panel=el.closest('.conversation');
        const frame=panel.getBoundingClientRect();
        const header=panel.querySelector('.chat-header').getBoundingClientRect();
        const form=panel.querySelector('.chat-form').getBoundingClientRect();
        if (Math.abs(header.top-frame.top-1)>1 || Math.abs(frame.bottom-form.bottom-1)>1 ||
            Math.abs(r.left-frame.left-1)>1 || Math.abs(frame.right-r.right-1)>1)
            throw new Error('Misaligned chat panel: '+JSON.stringify({frame,header,form,history:r}));
        const first=el.querySelector('article');
        if (Math.abs(r.top-header.top)>1 || Math.abs(r.bottom-form.bottom)>1 ||
            r.top>=wrap.top || r.bottom<=wrap.bottom || first.getBoundingClientRect().top<wrap.top)
            throw new Error('The history must extend behind both controls and leave the first message clear');
        el.scrollTop=first.getBoundingClientRect().top-header.top+5;
        const bubble=first.querySelector('.chat-bubble').getBoundingClientRect();
        if (bubble.top>=header.bottom) throw new Error('The first bubble should pass behind the header');
        const hit=document.elementFromPoint(bubble.left+bubble.width/2, Math.max(header.top+2,bubble.top+2));
        if (!hit?.closest('.chat-header')) throw new Error('The header should receive pointer input above the history');
        el.scrollTop=el.scrollHeight;
        const last=el.querySelector('article:last-of-type .chat-bubble');
        if (last.getBoundingClientRect().bottom>form.top)
            throw new Error('The newest message must clear the composer');
        el.scrollTop-=form.top-last.getBoundingClientRect().bottom+8;
        const lastBubble=last.getBoundingClientRect();
        const composerHit=document.elementFromPoint(lastBubble.left+lastBubble.width/2,form.top+3);
        if (lastBubble.bottom<=form.top || !composerHit?.closest('.chat-form'))
            throw new Error('The newest bubble should pass behind the composer and its controls');
        el.scrollTop=el.scrollHeight;
    }""")


def exercise(browser, base, fixtures):
    tokens, thread, group, _, youtube, native, _, _ = fixtures
    for width,height in ((390,844),(820,1000),(1440,900)):
        context = browser.new_context(viewport={'width':width,'height':height},is_mobile=width<1000,
                                      has_touch=width<1000,service_workers='block')
        context.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
        context.add_init_script(hub.YT_STUB)
        # Earlier conversations stay mounted but hidden; look only at the shown one.
        context.add_init_script("window.shown=selector=>[...document.querySelectorAll(selector)].find(node=>node.getClientRects().length)")
        context.add_init_script("""(() => {
            const viewport=new EventTarget();
            viewport.height=innerHeight;viewport.width=innerWidth;viewport.offsetTop=0;viewport.offsetLeft=0;
            Object.defineProperty(window,'visualViewport',{value:viewport});
        })()""")
        context.add_cookies([{'name':'acs_account','value':tokens[0],'url':base}])
        context.route('**/api/songbase-library**',lambda route:route.fulfill(status=503))
        context.route('https://www.youtube.com/embed/**',lambda route:route.fulfill(body='<html></html>'))
        page=context.new_page()
        page.goto(base+'/#play/'+native)
        expect(page.locator('#media-stage')).not_to_have_class('player-stage docked')
        page.locator('#mobile-nav [data-tab=home]').click()
        expect(page.locator('#mini')).to_be_visible()
        g=geometry(page)
        assert g['content']['bottom'] <= g['mini']['top'] <= g['mini']['bottom'] <= g['footer']['top'],g
        assert g['docScroll']==0
        # Mini must remain in the shell while scrolling or opening a conversation.
        safe_top=24 if width==390 else 0
        page.evaluate("top=>document.documentElement.style.setProperty('--acs-top-safe',top+'px')",safe_top)
        for route in ('direct-message/'+thread,'messages/'+group):
            page.evaluate('(route)=>location.hash=route',route)
            kind='Group' if route.startswith('messages/') else 'Direct'
            log=page.locator('.chat-log[aria-label="%s messages"]:visible'%kind)
            # The previous conversation stays on screen until the next one slides in.
            expect(log).to_have_count(1)
            expect(page.locator('.chat-log:visible')).to_have_count(1)
            composer=page.locator('.chat-form:visible textarea')
            expect(composer).to_be_visible()
            expect(log.locator('article').first).to_be_attached()
            print(browser.browser_type.name,width,route.split('/')[0],flush=True)
            page.wait_for_function("() => shown('.chat-log').scrollHeight > shown('.chat-log').clientHeight",timeout=5000)
            check_chat_underlay(log)
            if width==390 and route.startswith('messages/'):
                header=page.locator('.group-chat-header:visible')
                expect(header.locator('[data-peer-avatar]')).to_be_visible()
                expect(header.locator('.chat-header-actions .chat-icon:visible')).to_have_count(4)
                for narrow in (320,360,390):
                    page.set_viewport_size({'width':narrow,'height':height})
                    assert header.evaluate("""el=>{
                        const controls=[...el.querySelectorAll('.chat-icon,.chat-peer-name,[data-peer-avatar]')]
                            .map(node=>node.getBoundingClientRect()).filter(box=>box.width);
                        const center=box=>box.top+box.height/2;
                        return controls.length===7 && el.scrollWidth<=el.clientWidth+1 &&
                            controls.every(box=>Math.abs(center(box)-center(controls[0]))<=1);
                    }"""),(browser.browser_type.name,narrow)
            initial=geometry(page)
            assert initial['composer']['bottom'] <= initial['content']['bottom']+1,initial
            assert initial['thread']['top'] >= initial['content']['top']-1,initial
            assert initial['log']['height'] > 0,initial
            if width<1000:
                composer.focus()
                for h,offset in ((height-160,30),(420,60),(340,0),(height,0)):
                    keyboard(page,h,offset)
                    page.wait_for_timeout(60)
                    if h==height:
                        assert page.evaluate("!document.documentElement.hasAttribute('data-keyboard-open')"),(page.evaluate("() => ({innerHeight,innerWidth,visual:visualViewport.height,active:document.activeElement?.outerHTML.slice(0,100),bounds:ACSViewport.bounds()})"),g if 'g' in locals() else None)
                    g=geometry(page)
                    if h==height:
                        assert g['header']==initial['header'] and g['thread']['top']==initial['thread']['top'],g
                    else:
                        assert g['header'] is None and abs(g['content']['top']-offset-safe_top)<=1,g
                        reclaimed=initial['header']['height']-safe_top
                        assert abs(g['thread']['top']-offset-initial['thread']['top']+reclaimed)<=1,g
                        expect(page.locator('.chat-header:visible h1')).to_be_visible()
                        expect(page.locator('.chat-header:visible a[href="#messages"]')).to_be_visible()
                    assert g['composer']['bottom'] <= g['content']['bottom']+1 and g['log']['height']>0,g
                    assert log.evaluate('(e)=>Math.abs(e.scrollHeight-e.clientHeight-e.scrollTop) < 2'),g
                if width==390:
                    keyboard(page,510)
                    composer.fill('One\nTwo\nThree\nFour\nFive\nSix')
                    page.wait_for_function("""() => {
                        const form=shown('.chat-form'), log=shown('.chat-log');
                        return form.offsetHeight>110 && parseFloat(log.style.getPropertyValue('--chat-underlay-bottom'))===form.offsetHeight;
                    }""")
                    check_chat_underlay(log)
                    composer.fill('One\nTwo\nThree')
                    for key in ('Enter', 'D', 'Backspace', 'Backspace'):
                        composer.press(key)
                        page.wait_for_function("""() => {
                            const form=shown('.chat-form');
                            const log=shown('.chat-log');
                            const last=log.querySelector('article:last-of-type');
                            const gap=form.getBoundingClientRect().top-last.getBoundingClientRect().bottom;
                            return Math.abs(gap-10)<=1 && log.scrollHeight-log.clientHeight-log.scrollTop<=1;
                        }""", timeout=2000)
                    # WebKit can resize the content-sized composer a frame late; let it
                    # settle so the scroll below is not undone by that earlier keystroke.
                    sizes=[]
                    while len(sizes)<4 or len(set(sizes[-4:]))>1:
                        sizes.append(page.evaluate("()=>shown('.chat-form').offsetHeight+','+shown('.chat-log').clientHeight"))
                        page.wait_for_timeout(50)
                    log.evaluate('(el)=>el.scrollTop-=120')
                    expect(page.get_by_role('button', name='Go to bottom')).to_be_visible()
                    scroll=log.evaluate('(el)=>el.scrollTop')
                    composer.press('Enter')
                    composer.press('D')
                    page.wait_for_function("""() => {
                        const form=shown('.chat-form'), log=shown('.chat-log');
                        return parseFloat(log.style.getPropertyValue('--chat-underlay-bottom'))===form.offsetHeight;
                    }""")
                    assert abs(log.evaluate('(el)=>el.scrollTop')-scroll)<=1
                    page.get_by_role('button', name='Go to bottom').click()
                    composer.focus()
                    composer.fill('')
                    keyboard(page,height)
                    page.wait_for_timeout(60)
                composer.blur()
                # Open the actual shared prompt above a scrolled conversation.
                # The keyboard may pan the visual viewport but must never
                # resize or reposition the page or scroll its history.
                log.evaluate('(el)=>el.scrollTop=el.scrollHeight-el.clientHeight-90')
                prior=geometry(page)
                prior_scroll=log.evaluate('(el)=>el.scrollTop')
                page.evaluate("""async()=>{const {promptAction}=await import('/ui.js');
                    window.fixturePrompt=promptAction('Keyboard fixture',{inputLabel:'Text'});}""")
                popup=page.locator('dialog[data-action-dialog]')
                expect(popup).to_be_visible()
                for h,offset in ((height-160,30),(420,60),(340,0)):
                    keyboard(page,h,offset)
                    page.wait_for_timeout(60)
                    g=geometry(page)
                    for name in ('header','content','mini','footer','thread','composer','log'):
                        assert abs(g[name]['top']-offset-prior[name]['top'])<=1,(name,g,prior)
                        assert abs(g[name]['height']-prior[name]['height'])<=1,(name,g,prior)
                    assert abs(log.evaluate('(el)=>el.scrollTop')-prior_scroll)<=1
                popup.get_by_role('button',name='Cancel').click()
                expect(popup).to_have_count(0)
                keyboard(page,height,0)
                page.wait_for_timeout(60)
                g=geometry(page)
                assert g['header']==prior['header'] and g['footer']==prior['footer'],(g,prior)
                assert abs(log.evaluate('(el)=>el.scrollTop')-prior_scroll)<=1
                if width==390 and route.startswith('direct-message'):
                    # Opening a popup while a composer already has the
                    # keyboard must not restore a different full-height
                    # background or make the dock reappear.
                    composer.focus()
                    keyboard(page,420,0)
                    page.wait_for_timeout(60)
                    compact=geometry(page)
                    compact_scroll=log.evaluate('(el)=>el.scrollTop')
                    page.evaluate("""async()=>{const {promptAction}=await import('/ui.js');
                        window.fixturePrompt=promptAction('Compact keyboard fixture',{inputLabel:'Text'});}""")
                    expect(popup).to_be_visible()
                    assert abs(log.evaluate('(el)=>el.scrollTop')-compact_scroll)<=1
                    keyboard(page,340,30)
                    page.wait_for_timeout(60)
                    g=geometry(page)
                    assert g['header'] is None and g['mini'] is None and g['footer'] is None,g
                    for name in ('content','thread','composer','log'):
                        assert abs(g[name]['top']-30-compact[name]['top'])<=1,(name,g,compact)
                        assert abs(g[name]['height']-compact[name]['height'])<=1,(name,g,compact)
                    assert abs(log.evaluate('(el)=>el.scrollTop')-compact_scroll)<=1,(compact_scroll,log.evaluate('(el)=>el.scrollTop'),g,compact)
                    popup.get_by_role('button',name='Cancel').click()
                    expect(popup).to_have_count(0)
                    composer.blur()
                    keyboard(page,height,0)
                    page.wait_for_timeout(60)
            assert page.evaluate('window.scrollY')==0
        page.evaluate("document.documentElement.style.removeProperty('--acs-top-safe')")
        # Floating YouTube must not be reparented or clipped by the scrollport.
        page.evaluate('(id)=>location.hash="play/"+id',youtube)
        iframe=page.locator('.youtube-stage iframe')
        expect(iframe).to_have_attribute('data-generation','1')
        page.evaluate("window.fixtureFrame=document.querySelector('.youtube-stage iframe')")
        page.get_by_role('button',name='Minimize player',exact=True).click()
        expect(page.locator('#media-stage')).to_have_class('player-stage youtube-mini')
        page.locator('#mobile-nav [data-tab=home]').click()
        expect(page.locator('#media-stage')).to_have_class('player-stage youtube-mini')
        page.evaluate("""()=>{const spacer=document.createElement('div');spacer.style.height='200vh';spacer.id='shell-test-spacer';document.querySelector('#main').append(spacer)}""")
        for scroll in (0,400,900,100):
            page.evaluate('(y)=>document.querySelector("#page-scroll").scrollTop=y',scroll)
            g=geometry(page)
            assert g['stage']['bottom'] <= g['content']['bottom']-8 and g['stage']['top']>=g['content']['top'],g
            assert page.evaluate("""()=>{const f=document.querySelector('.youtube-stage iframe'),r=f.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)!==f && document.querySelector('#media-stage').contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}"""),g
            assert page.evaluate("window.fixtureFrame===document.querySelector('.youtube-stage iframe')"),g
        page.evaluate("document.querySelector('#shell-test-spacer').remove()")
        grip=page.get_by_role('button',name='Hide minimized YouTube player (arrow keys move it)')
        grip.press('ArrowUp');grip.press('ArrowLeft')
        g=geometry(page)
        assert g['stage']['top']>=g['content']['top']+12,g
        grip.click()
        restore=page.get_by_role('button',name='Restore minimized YouTube player')
        expect(restore).to_be_visible()
        restore.click()
        expect(page.locator('#media-stage')).to_have_class('player-stage youtube-mini')
        assert page.evaluate("window.fixtureFrame===document.querySelector('.youtube-stage iframe')")
        if width == 390:
            # Actual presentation entry points use the shared full-viewport
            # base while their content, controls, and close behavior stay intact.
            page.locator('#media-stage [data-player=collapse]').click()
            page.evaluate("location.hash='ebooks/himself'")
            pdf=page.get_by_role('dialog',name='Himself PDF reader')
            expect(pdf).to_be_visible()
            expect(pdf.locator('.pdf-paper canvas')).to_be_visible(timeout=20000)
            assert abs(pdf.bounding_box()['height']-height)<=1
            pdf.get_by_role('link',name='Back to ebooks').click()
            expect(pdf).to_have_count(0)
            page.evaluate("location.hash='home'")
            expect(page.locator('body')).to_have_attribute('data-page','home')
            page.evaluate("""async () => {
                const {createPhotoViewer}=await import('/features/photo-viewer.js');
                const viewer=createPhotoViewer(document.body,{label:'Layout photo'});
                viewer.open('/assets/acs-icon.png',document.querySelector('[data-action=search]'),'Fixture photo','fixture.png');
            }""")
            photo=page.get_by_role('dialog',name='Layout photo')
            expect(photo.get_by_alt_text('Fixture photo')).to_be_visible()
            assert abs(photo.bounding_box()['height']-height)<=1
            photo.get_by_role('button',name='Close photo').click()
            expect(photo).to_have_count(0)
            page.locator('[data-start-seven-minutes]').click()
            seven=page.locator('.seven-minutes[open]')
            expect(seven).to_be_visible()
            assert abs(seven.bounding_box()['height']-height)<=1
            seven.get_by_role('button',name='Exit',exact=True).click()
            page.get_by_role('button',name='Exit session',exact=True).click()
            expect(seven).to_be_hidden()
            import base64
            posted=context.request.post(base+'/api/glimmers',multipart={
                'caption':'Shell layout fixture',
                'media':{'name':'layout.png','mimeType':'image/png','buffer':base64.b64decode(hub.PNG)}
            })
            assert posted.ok,posted.text()
            post=posted.json()['id']
            page.evaluate('(id)=>location.hash="glimmers/"+id',post)
            expect(page.locator('.glimmer-immersive')).to_be_visible()
            expect(page.locator('.topbar')).to_be_hidden()
            expect(page.locator('#mobile-nav')).to_be_hidden()
            assert abs(page.locator('.glimmer-immersive').bounding_box()['height']-height)<=1, page.evaluate("()=>[...document.querySelectorAll('.shell,#page-scroll,#main,#view,#view > div,.glimmer-immersive')].map(e=>[e.id||e.className,e.getBoundingClientRect().top,e.getBoundingClientRect().height,getComputedStyle(e).paddingTop,getComputedStyle(e).paddingBottom,getComputedStyle(e).height])")
            page.get_by_role('link',name='Close Glimmers').click()
            expect(page.locator('.glimmer-feed')).to_be_visible()
            expect(page.locator('#mobile-nav')).to_be_visible()
            share=page.locator('.glimmer-feed-share')
            expect(share).to_be_visible()
            feed=page.locator('.glimmer-feed').bounding_box()
            for hand in ('right','left'):
                page.locator('html').evaluate('(node,hand)=>node.dataset.hand=hand',hand)
                button=share.bounding_box()
                assert abs(button['y']+button['height']+16-geometry(page)['content']['bottom'])<=1
                gap=button['x']-feed['x'] if hand=='left' else feed['x']+feed['width']-button['x']-button['width']
                assert abs(gap-12)<=1,(hand,gap)
            assert context.request.delete(base+'/api/glimmers/'+post).ok
        context.close()


with tempfile.TemporaryDirectory(prefix='atlcs-shell-') as scratch:
    port=os.environ.get('ATLCS_FIXTURE_PORT')
    if not port:
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0))
            port=str(sock.getsockname()[1])
    base='http://127.0.0.1:'+port
    db=Path(scratch,'hub.sqlite')
    with open(Path(scratch,'preview.log'),'w+') as log:
        process=subprocess.Popen(['node','scripts/preview.mjs'],cwd=ROOT,
            env={**os.environ,'ATLCS_PREVIEW_DB':str(db),'ATLCS_PORT':port},stdout=log,stderr=log)
        try:
            for _ in range(150):
                try:
                    with urlopen(base+'/version.json',timeout=1):break
                except OSError:time.sleep(.1)
            else:
                log.seek(0)
                raise RuntimeError(log.read())
            fixtures=hub.fixture(db)
            tokens,thread,group,*_=fixtures
            with sqlite3.connect(db) as conn:
                user=conn.execute("SELECT user_id FROM profiles WHERE name='Fixture reader'").fetchone()[0]
                conn.execute("UPDATE groups SET title='Bible Readers and Fellowship' WHERE id=?",(group,))
                conn.execute("INSERT INTO group_leaders(group_id,user_id) VALUES (?,?)",(group,user))
                photo=base64.b64encode((ROOT/'public/assets/acs-icon.png').read_bytes()).decode('ascii')
                conn.execute("INSERT INTO group_pictures(group_id,mime,photo) VALUES (?,'image/png',?)",(group,photo))
                conn.execute('UPDATE direct_messages SET read_at=? WHERE conversation_id=?',(int(time.time()*1000),thread))
                now=int(time.time()*1000)
                conn.executemany('INSERT INTO direct_messages(conversation_id,sender_id,body,created) VALUES (?,?,?,?)',
                    [(thread,user,'Layout fixture message '+str(i),now+i) for i in range(40)])
                conn.executemany('INSERT INTO messages(group_id,user_id,body,created) VALUES (?,?,?,?)',
                    [(group,user,'Group layout fixture '+str(i),now+i) for i in range(40)])
            with sync_playwright() as p:
                for engine in os.environ.get('ATLCS_SHELL_BROWSERS','chromium,webkit').split(','):
                    browser=getattr(p,engine).launch()
                    exercise(browser,base,fixtures)
                    browser.close()
                    print(engine,'shell player geometry, mounted YouTube iframe, direct and group layouts passed')
        finally:
            process.terminate()
            process.wait(timeout=5)
