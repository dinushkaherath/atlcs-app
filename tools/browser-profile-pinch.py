"""Verify profile framing supports pinch zoom and preserves the applied frame."""
import os
from playwright.sync_api import sync_playwright, expect

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:4189')
with sync_playwright() as p:
    browser = p.chromium.launch()
    context = browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True, service_workers='block')
    page = context.new_page()
    page.goto(base + '/#profile')
    page.locator('#browser-setup').get_by_role('button', name='Got it').click()
    page.evaluate("""async () => {
      const {photoFrameEditor}=await import('/features/photo-frame.js');
      const dialog=document.querySelector('.photo-frame-dialog').cloneNode(true);
      document.body.append(dialog);
      window.frameResult=photoFrameEditor(dialog)('/assets/acs-intro.jpg');
    }""")
    dialog = page.locator('.photo-frame-dialog').last
    expect(dialog).to_be_visible()
    crop = dialog.locator('.photo-frame-guide')
    box = crop.bounding_box()
    x, y = box['x'] + box['width']/2, box['y'] + box['height']/2
    cdp = context.new_cdp_session(page)
    def touch(kind, offsets):
        cdp.send('Input.dispatchTouchEvent', {'type':kind, 'touchPoints':[
            {'x':x+offset, 'y':y, 'id':i} for i, offset in offsets]})
    slider = dialog.locator('[data-frame-zoom]')
    touch('touchStart', [(1,-25),(2,25)])
    touch('touchMove', [(1,-50),(2,50)])
    expect(slider).to_have_value('200')
    touch('touchMove', [(1,-90),(2,90)])
    expect(slider).to_have_value('300')
    touch('touchMove', [(1,-10),(2,10)])
    expect(slider).to_have_value('100')
    touch('touchMove', [(1,-50),(2,50)])
    expect(slider).to_have_value('200')
    touch('touchEnd', [])
    touch('touchStart', [(1,-50)])
    touch('touchMove', [(1,-30)])
    touch('touchEnd', [])
    dialog.get_by_role('button', name='Apply framing').click()
    frame = page.evaluate('window.frameResult')
    assert frame['zoom']==200 and frame['x']<50, frame
    print('Chromium profile pinch, zoom limits, single-finger drag and apply passed')
    browser.close()
    browser = p.webkit.launch()
    context = browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True, service_workers='block')
    page = context.new_page()
    page.goto(base + '/#profile')
    page.locator('#browser-setup').get_by_role('button', name='Got it').click()
    page.evaluate("""async () => {
      const {photoFrameEditor}=await import('/features/photo-frame.js');
      const dialog=document.querySelector('.photo-frame-dialog').cloneNode(true);
      document.body.append(dialog);
      const crop=dialog.querySelector('.photo-frame-preview');
      // WebKit's Playwright interface has no multi-touch injection.
      crop.setPointerCapture=()=>{};
      window.frameResult=photoFrameEditor(dialog)('/assets/acs-intro.jpg');
      window.touch=(type,id,dx)=>{
        const r=crop.getBoundingClientRect();
        crop.dispatchEvent(new PointerEvent(type,{pointerId:id,pointerType:'touch',
          button:type==='pointermove'?-1:0,clientX:r.left+r.width/2+dx,clientY:r.top+r.height/2}));
      };
    }""")
    dialog = page.locator('.photo-frame-dialog').last
    expect(dialog).to_be_visible()
    page.evaluate("""()=>{
      touch('pointerdown',1,-25); touch('pointerdown',2,25);
      touch('pointermove',1,-50); touch('pointermove',2,50);
    }""")
    expect(dialog.locator('[data-frame-zoom]')).to_have_value('200')
    page.evaluate("""()=>{
      touch('pointerup',2,50);
      touch('pointermove',1,-30);
      touch('pointercancel',1,-30);
    }""")
    dialog.get_by_role('button', name='Apply framing').click()
    frame = page.evaluate('window.frameResult')
    assert frame['zoom']==200 and frame['x']<50, frame
    print('WebKit profile pinch, remaining-finger drag and apply passed (synthetic pointers)')
    browser.close()
