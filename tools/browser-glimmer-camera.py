"""Glimmer camera-first composer, using a synthetic local camera stream."""
import os
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:43920').rstrip('/')
assert urlsplit(base).hostname in {'127.0.0.1','localhost'}
token = os.environ['ATLCS_GLIMMER_OWNER_SESSION']

def run(browser, engine):
    context = browser.new_context(viewport={'width':390,'height':844}, is_mobile=True, has_touch=True)
    context.add_cookies([{'name':'acs_account','value':token,'url':base}])
    context.route('**/api/songbase-library**',lambda route: route.fulfill(status=503,content_type='application/json',body='{"error":"Offline fixture"}'))
    page = context.new_page()
    page.add_init_script("""(() => {
      window.__cameraTracks=[]; window.__denyCamera=false;window.__denyDual=false;window.__facings=[];window.__waitForPermission=true;window.__ultraWide=false;window.__zoomRequests=[];
      Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{getUserMedia:async options=>{
        while(window.__waitForPermission)await new Promise(resolve=>setTimeout(resolve,40));
        if(window.__denyCamera)throw new DOMException('Denied','NotAllowedError');
        const facing=options.video.facingMode.exact||options.video.facingMode.ideal;
        if(window.__denyDual&&window.__cameraTracks.some(t=>t.readyState==='live'))throw new DOMException('Busy','NotReadableError');
        window.__facings.push(facing);
        const canvas=document.createElement('canvas');canvas.width=320;canvas.height=480;
        const ctx=canvas.getContext('2d');let n=0;
        const draw=()=>{ctx.fillStyle=facing==='user'?'#147940':'#1457aa';ctx.fillRect(0,0,320,480);ctx.fillStyle='#ffba00';ctx.fillRect(120,190,80,100);ctx.fillStyle='#fff';ctx.fillRect(n++%320,0,3,10);};
        draw();
        const stream=canvas.captureStream(24);
        const timer=setInterval(draw,40);window.__cameraTracks.push(...stream.getTracks());
        const track=stream.getTracks()[0];
        let zoom=1;
        const ultraWide=window.__ultraWide&&facing==='environment';
        Object.defineProperty(track,'getSettings',{value:()=>({facingMode:facing,deviceId:facing,width:320,height:480,...(ultraWide?{zoom}:{})})});
        if(ultraWide){
          Object.defineProperty(track,'getCapabilities',{value:()=>({zoom:{min:.5,max:2,step:.1}})});
          Object.defineProperty(track,'applyConstraints',{value:async constraints=>{zoom=constraints.advanced[0].zoom;window.__zoomRequests.push(zoom);}});
        }
        const original=track.stop.bind(track);
        stream.getTracks()[0].stop=()=>{clearInterval(timer);original();};
        return stream;
      }}});
    })()""")
    page.goto(base+'/#new-glimmer')
    stage=page.locator('[data-camera-stage]')
    shutter=page.locator('[data-shutter]')
    expect(stage).to_be_visible(timeout=15000)
    expect(shutter).to_be_disabled()
    setup=page.get_by_role('dialog',name='Set up ACS on this device')
    if setup.is_visible():
        setup.get_by_role('checkbox').check()
        setup.get_by_role('button',name='Got it').click()
    expect(page.locator('.camera-gallery')).to_be_visible()
    flip=page.get_by_role('button',name='Flip camera')
    dual=page.locator('[data-camera-dual]')
    expect(page.locator('[data-record-video]')).to_have_count(0)
    controls=[stage,shutter,flip,dual,page.locator('[data-camera-zoom]'),page.locator('.camera-gallery')]
    for control in controls: expect(control).to_be_visible()
    for control in (shutter,flip,dual): expect(control).to_be_disabled()
    expect(page.locator('[data-camera-fallback]')).to_be_hidden()
    expect(page.locator('[data-status]')).to_have_text('Opening camera…')
    page.evaluate('()=>document.fonts.ready')
    before=[control.bounding_box() for control in controls]
    gallery=page.locator('.camera-gallery').bounding_box()
    shot=shutter.bounding_box()
    flipped=flip.bounding_box()
    assert gallery['x']<shot['x']<flipped['x']
    assert abs(gallery['y']+gallery['height']/2-shot['y']-shot['height']/2)<2
    assert abs(flipped['y']+flipped['height']/2-shot['y']-shot['height']/2)<2
    page.evaluate('()=>window.__waitForPermission=false')
    expect(shutter).to_be_enabled()
    assert all(abs(old[key]-new[key])<=1 for old,new in zip(before,[control.bounding_box() for control in controls]) for key in old), 'Camera controls moved after permission'
    flip.click()
    expect(shutter).to_be_enabled()
    expect(flip).to_be_enabled()
    assert page.evaluate("()=>window.__facings.at(-1)==='user' && window.__cameraTracks[0].readyState==='ended'")
    flip.click()
    expect(flip).to_be_enabled()
    assert page.evaluate("()=>window.__facings.at(-1)==='environment'")
    page.touchscreen.tap(*[round(shutter.bounding_box()[k]+shutter.bounding_box()[size]/2) for k,size in [('x','width'),('y','height')]])
    expect(page.locator('[data-reel-preview] img')).to_be_visible(timeout=15000)
    assert page.evaluate("()=>window.__cameraTracks.every(t=>t.readyState==='ended')")
    caption=page.locator('[name=caption]')
    caption.fill('Camera draft')
    page.locator('[data-change]').click()
    page.get_by_role('button',name='Cancel',exact=True).click()
    expect(caption).to_have_value('Camera draft')
    expect(page.locator('[data-reel-preview] img')).to_be_visible()
    page.locator('[data-change]').click()
    page.get_by_role('button',name='Discard glimmer',exact=True).click()
    expect(shutter).to_be_enabled()
    box=shutter.bounding_box(); x=box['x']+box['width']/2; y=box['y']+box['height']/2
    cdp=context.new_cdp_session(page) if engine=='chromium' else None
    if cdp:
        cdp.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':x,'y':y}]})
    else:
        page.mouse.move(x,y);page.mouse.down()
    page.wait_for_timeout(600)
    expect(stage).to_have_class('glimmer-camera-stage is-recording')
    expect(flip).to_be_enabled()
    expect(dual).to_be_enabled()
    if cdp:
        cdp.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':x,'y':y+40}]})
    else:
        page.mouse.move(x,y+40,steps=4)
    expect(page.locator('[data-camera-zoom]')).to_have_text('1.0×')
    if cdp:
        cdp.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':x,'y':y-160}]})
    else:
        page.mouse.move(x,y-160,steps=8)
    expect(page.locator('[data-camera-zoom]')).to_have_text('3.0×')
    if cdp:
        cdp.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':x,'y':y-320}]})
    else:
        page.mouse.move(x,y-320,steps=8)
    expect(page.locator('[data-camera-zoom]')).to_have_text('10.0×')
    if cdp:
        cdp.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':x,'y':y-160}]})
    else:
        page.mouse.move(x,y-160,steps=8)
    expect(page.locator('[data-camera-zoom]')).to_have_text('3.0×')
    page.wait_for_timeout(600)
    assert page.locator('[data-camera-stage] canvas').evaluate("canvas=>{const p=canvas.getContext('2d').getImageData(60,240,1,1).data;return p[0]>180&&p[1]>100&&p[2]<80;}")
    # Flipping with the hold still active must not end the recording.
    flip.evaluate('button=>button.click()')
    expect(flip).to_be_enabled()
    expect(stage).to_have_class('glimmer-camera-stage is-recording')
    assert page.evaluate("()=>window.__facings.at(-1)==='user'")
    flip.evaluate('button=>button.click()')
    expect(flip).to_be_enabled()
    expect(stage).to_have_class('glimmer-camera-stage is-recording')
    if cdp: cdp.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]})
    else: page.mouse.up()
    expect(page.locator('[data-reel-preview] video')).to_be_visible(timeout=15000)
    page.wait_for_function("()=>document.querySelector('[data-reel-preview] video')?.readyState>=2")
    expect(caption).to_have_value('')
    assert page.evaluate("()=>window.__cameraTracks.every(t=>t.readyState==='ended')")
    page.evaluate('()=>window.__ultraWide=true')
    page.locator('[data-change]').click()
    page.get_by_role('button',name='Discard glimmer',exact=True).click()
    expect(flip).to_be_enabled()
    box=shutter.bounding_box(); x=box['x']+box['width']/2; y=box['y']+box['height']/2
    if cdp: cdp.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':x,'y':y}]})
    else: page.mouse.move(x,y);page.mouse.down()
    expect(stage).to_have_class('glimmer-camera-stage is-recording')
    if cdp: cdp.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':x,'y':y+40}]})
    else: page.mouse.move(x,y+40,steps=4)
    expect(page.locator('[data-camera-zoom]')).to_have_text('0.5×')
    assert page.evaluate('()=>window.__zoomRequests.at(-1)===.5')
    if cdp: cdp.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':x+80,'y':y+40}]})
    else: page.mouse.move(x+80,y+40,steps=8)
    expect(stage).to_have_class('glimmer-camera-stage is-recording is-locked')
    if cdp: cdp.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]})
    else: page.mouse.up()
    page.wait_for_timeout(250)
    expect(stage).to_have_class('glimmer-camera-stage is-recording is-locked')
    expect(shutter).to_have_attribute('aria-label','Stop locked recording')
    flip.click()
    expect(flip).to_be_enabled()
    expect(stage).to_have_class('glimmer-camera-stage is-recording is-locked')
    assert page.evaluate("()=>window.__facings.at(-1)==='user'")
    dual.click()
    expect(dual).to_have_attribute('aria-pressed','true')
    expect(flip).to_be_enabled()
    expect(stage).to_have_class('glimmer-camera-stage is-recording is-locked')
    # The inset is actually composited from the other source.
    page.wait_for_function("""()=>{const c=document.querySelector('[data-camera-stage] canvas'),ctx=c.getContext('2d');
        const W=c.width,H=c.height,a=ctx.getImageData(Math.round(W*.05),Math.round(H*.6),1,1).data,b=ctx.getImageData(Math.round(W*.69),Math.round(H*.12),1,1).data;
        return a[1]>a[2]&&b[2]>b[1];}""")
    flip.click()
    page.wait_for_function("""()=>{const c=document.querySelector('[data-camera-stage] canvas'),ctx=c.getContext('2d');
        const W=c.width,H=c.height,a=ctx.getImageData(Math.round(W*.05),Math.round(H*.6),1,1).data,b=ctx.getImageData(Math.round(W*.69),Math.round(H*.12),1,1).data;
        return a[2]>a[1]&&b[1]>b[2];}""")
    dual.click()
    expect(dual).to_have_attribute('aria-pressed','false')
    page.evaluate("()=>window.__denyDual=true")
    dual.click()
    expect(page.locator('[data-status]')).to_contain_text('Dual camera unavailable')
    expect(stage).to_have_class('glimmer-camera-stage is-recording is-locked')
    page.get_by_role('button',name='Stop locked recording').click()
    expect(page.locator('[data-reel-preview] video')).to_be_visible(timeout=15000)
    page.wait_for_function("()=>document.querySelector('[data-reel-preview] video')?.readyState>=2")
    assert page.evaluate("()=>window.__cameraTracks.every(t=>t.readyState==='ended')")
    page.evaluate("()=>{window.__denyCamera=true;window.__denyDual=false;}")
    page.locator('[data-change]').click()
    page.get_by_role('button',name='Discard glimmer',exact=True).click()
    expect(page.locator('[data-camera-retry]')).to_be_visible()
    expect(page.locator('.camera-gallery')).to_be_visible()
    page.locator('[name=album]').set_input_files(Path('public/assets/acs-icon.png'))
    expect(page.locator('[data-reel-preview] img')).to_be_visible()
    expect(caption).to_have_value('')
    page.locator('[data-change]').click()
    page.get_by_role('button',name='Discard glimmer',exact=True).click()
    expect(page.locator('[data-camera-retry]')).to_be_visible()
    page.evaluate("()=>window.__denyCamera=false")
    page.locator('[data-camera-retry]').click()
    expect(shutter).to_be_enabled()
    shutter.focus()
    page.keyboard.down('Space')
    expect(stage).to_have_class('glimmer-camera-stage is-recording')
    page.wait_for_timeout(500)
    page.keyboard.up('Space')
    expect(page.locator('[data-reel-preview] video')).to_be_visible(timeout=15000)
    page.locator('[data-change]').click()
    page.get_by_role('button',name='Discard glimmer',exact=True).click()
    expect(shutter).to_be_enabled()
    page.get_by_role('link',name='Close composer').click()
    expect(page.locator('body')).to_have_attribute('data-page','glimmers-feed')
    assert page.evaluate("()=>window.__cameraTracks.every(t=>t.readyState==='ended')")
    context.close()
    print('PASS',engine,'camera flip, dual picture-in-picture, photo, video hold, recording zoom, upload fallback and cleanup',flush=True)

with sync_playwright() as playwright:
    for engine in os.environ.get('ATLCS_GLIMMER_BROWSERS','chromium,webkit').split(','):
        browser=getattr(playwright,engine).launch()
        try: run(browser,engine)
        finally: browser.close()
