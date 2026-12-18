"""Exercise the camera controller against synthetic streams on Apple and non-Apple platforms."""
import functools
import http.server
import threading
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

root = Path('public').resolve()
server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(http.server.SimpleHTTPRequestHandler, directory=root))
threading.Thread(target=server.serve_forever, daemon=True).start()
url = f'http://127.0.0.1:{server.server_port}'
markup = '''<div id="area" class="glimmer-camera-pick"><div class="glimmer-camera-stage" data-camera-stage><video data-camera-primary muted playsinline></video><video data-camera-secondary muted playsinline></video><canvas></canvas><button class="camera-dual" data-camera-dual>Dual</button><span data-camera-zoom></span><div class="camera-controls"><span data-camera-hint></span><div class="camera-actions"><label class="camera-gallery">Upload<input name="album" type="file"></label><button class="camera-shutter" data-shutter>Photo</button><button class="camera-flip" data-camera-flip>Flip</button></div></div></div><div data-camera-fallback hidden></div><button data-camera-retry></button></div>'''
try:
    with sync_playwright() as playwright:
        for engine in ('chromium', 'webkit'):
            browser = getattr(playwright, engine).launch()
            for ua, platform, touches, apple in [('iPhone','iPhone',5,True),('iPad','iPad',5,True),('Macintosh','MacIntel',5,True),('Android','Linux',5,False),('Macintosh','MacIntel',0,False)]:
                page = browser.new_page(viewport={'width':390,'height':844})
                page.route('**/fixture', lambda route: route.fulfill(content_type='text/html', body='<link rel="stylesheet" href="/styles/glimmers.css"><style>[hidden]{display:none!important}</style>'+markup))
                page.goto(url+'/fixture')
                page.evaluate('''async ({ua,platform,touches})=>{
                    for(const [key,value] of Object.entries({userAgent:ua,platform,maxTouchPoints:touches}))Object.defineProperty(navigator,key,{value,configurable:true});
                    window.requests=[];window.tracks=[];
                    Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async options=>{
                        const facing=options.video.facingMode.exact||options.video.facingMode.ideal;
                        requests.push(facing);
                        const canvas=document.createElement('canvas');canvas.width=320;canvas.height=480;
                        let n=0;const draw=()=>{const ctx=canvas.getContext('2d');ctx.fillStyle=n++%2?'red':'blue';ctx.fillRect(0,0,320,480);};draw();setInterval(draw,40);
                        const stream=canvas.captureStream(24);const track=stream.getVideoTracks()[0];tracks.push(track);
                        Object.defineProperty(track,'getSettings',{value:()=>({deviceId:facing,facingMode:facing})});
                        return stream;
                    }}});
                    const {bindGlimmerCamera}=await import('/features/glimmer-camera.js');
                    window.controller=bindGlimmerCamera(document.querySelector('#area'),{onCapture(){},onStatus(){}});
                    await controller.open();
                }''', {'ua':ua,'platform':platform,'touches':touches})
                dual=page.locator('[data-camera-dual]')
                flip=page.locator('[data-camera-flip]')
                expect(flip).to_be_enabled()
                expect(page.locator('[data-record-video]')).to_have_count(0)
                shot=page.locator('[data-shutter]').bounding_box()
                gallery=page.locator('.camera-gallery').bounding_box()
                flipped=flip.bounding_box()
                assert gallery['x']<shot['x']<flipped['x']
                for box in (gallery,flipped):
                    assert abs(box['y']+box['height']/2-shot['y']-shot['height']/2)<2
                if apple:
                    expect(dual).to_be_hidden()
                    expect(dual).to_be_disabled()
                    dual.evaluate("button=>button.dispatchEvent(new MouseEvent('click'))")
                    assert page.evaluate('requests.length')==1
                    shutter=page.locator('[data-shutter]')
                    assert abs(shutter.bounding_box()['x']+shutter.bounding_box()['width']/2-page.locator('.camera-actions').bounding_box()['x']-page.locator('.camera-actions').bounding_box()['width']/2)<2
                else:
                    expect(dual).to_be_visible()
                    expect(dual).to_be_enabled()
                    dual.click()
                    expect(dual).to_have_attribute('aria-pressed','true')
                    dual.click()
                    expect(dual).to_have_attribute('aria-pressed','false')
                flip.click()
                expect(flip).to_be_enabled()
                assert page.evaluate("requests.at(-1)==='user' && tracks.filter(t=>t.readyState==='live').length===1")
                page.evaluate('controller.dispose()')
                assert page.evaluate("tracks.every(t=>t.readyState==='ended')")
                page.close()
                print('PASS',engine,ua,touches,flush=True)
            browser.close()
finally:
    server.shutdown()
