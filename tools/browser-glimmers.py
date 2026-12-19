"""Exercise published Glimmers with two disposable local preview accounts.

Needs ATLCS_TEST_URL and ATLCS_PREVIEW_DB of a running preview. The fixture registers both accounts and
approves their community access in that database; the test video comes from ATLCS_GLIMMER_TEST_VIDEO
or is made with ffmpeg."""
import base64
import os
import sqlite3
import subprocess
import tempfile
import time
from uuid import uuid4
from io import BytesIO
from PIL import Image
from pathlib import Path
from time import monotonic
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

base = os.environ.get('ATLCS_TEST_URL', 'http://127.0.0.1:43920').rstrip('/')
assert urlsplit(base).hostname in {'127.0.0.1', 'localhost'}, 'Use an isolated local preview'
database = os.environ.get('ATLCS_PREVIEW_DB')
viewer_name = os.environ.get('ATLCS_GLIMMER_VIEWER_NAME', 'Glimmer Viewer')


def make_video():
    """A short H.264 clip, from ATLCS_GLIMMER_TEST_VIDEO or made with ffmpeg."""
    if os.environ.get('ATLCS_GLIMMER_TEST_VIDEO'):
        return Path(os.environ['ATLCS_GLIMMER_TEST_VIDEO']).read_bytes()
    with tempfile.TemporaryDirectory() as folder:
        out = Path(folder, 'clip.mp4')
        subprocess.run(['ffmpeg', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=4:size=320x568:rate=30',
                        '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-movflags', '+faststart', str(out)], check=True)
        return out.read_bytes()


def account(playwright, name):
    """Register a disposable account and approve its community access in the preview database."""
    api = playwright.request.new_context(base_url=base)
    email = str(uuid4()) + '@example.test'
    result = api.post('/api/auth/register', data={'name': name, 'email': email, 'password': 'GlimmerFixture123!'})
    assert result.ok, result.text()
    token = next(c['value'] for c in api.storage_state()['cookies'] if c['name'] == 'acs_account')
    api.dispose()
    with sqlite3.connect(database) as db:
        user = db.execute('SELECT user_id FROM accounts WHERE email=?', (email,)).fetchone()[0]
        db.execute('INSERT OR IGNORE INTO community_memberships(user_id,approved_at) VALUES (?,?)', (user, int(time.time() * 1000)))
    return token


photo = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jC9sAAAAASUVORK5CYII=')


def color_photo(color):
    output=BytesIO()
    Image.new('RGB',(64,64),color).save(output,format='PNG')
    return output.getvalue()


def context_for(browser, token):
    context = browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
    context.add_cookies([{'name': 'acs_account', 'value': token, 'url': base}])
    context.route('**/api/songbase-library**', lambda route: route.fulfill(
        status=503, content_type='application/json', body='{"error":"Offline fixture"}'
    ))
    return context


def publish(context, caption, filename, mime, data):
    result = context.request.post(base + '/api/glimmers', multipart={
        'caption': caption,
        'media': {'name': filename, 'mimeType': mime, 'buffer': data},
    })
    assert result.ok, result.text()
    return result.json()['id']


def open_glimmer(page, glimmer_id):
    page.goto(base + '/#glimmers/' + glimmer_id, wait_until='domcontentloaded')
    expect(page.locator('#view [data-share-route]')).to_be_visible()
    assert page.evaluate('location.hash') == '#glimmers/' + glimmer_id
    setup=page.get_by_role('dialog',name='Set up ACS on this device')
    if setup.is_visible():
        setup.get_by_role('checkbox').check()
        setup.get_by_role('button',name='Got it').click()


def snapshot(locator):
    return locator.evaluate("""node => {
        const {x,y,width,height}=node.getBoundingClientRect(), css=getComputedStyle(node);
        return [x,y,width,height,css.opacity,css.filter,css.transform,css.objectFit,css.objectPosition]
    }""")


def until(page, predicate, arg=None, timeout=5):
    end = monotonic() + timeout
    while monotonic() < end:
        if page.evaluate(predicate, arg):
            return
        page.wait_for_timeout(35)
    raise AssertionError(predicate)


def expect_slide(page, direction):
    until(page, '''direction => {
        const outgoing=document.querySelector('.glimmer-outgoing');
        const incoming=document.querySelector('.glimmer-slide:not(.glimmer-outgoing)');
        if(!outgoing || !incoming) return false;
        const left=incoming.parentElement.getBoundingClientRect().left;
        const start=(outgoing.getBoundingClientRect().left-left)*direction;
        const end=(incoming.getBoundingClientRect().left-left)*direction;
        const synced=slide=>{
          const bounds=slide.getBoundingClientRect();
          const header=slide.querySelector('.story-head').getBoundingClientRect();
          const media=slide.querySelector('.glimmer-visual').getBoundingClientRect();
          const caption=slide.querySelector('.glimmer-overlay').getBoundingClientRect();
          const progress=slide.querySelector('.story-progress').getBoundingClientRect();
          const rail=slide.querySelector('.glimmer-rail').getBoundingClientRect();
          return [header,media,caption,progress].every(rect=>Math.abs(rect.left-bounds.left)<1)&&
            Math.abs(rail.right-(bounds.right-10))<=1;
        };
        return start < -2 && end > 2 && synced(outgoing)&&synced(incoming);
    }''', direction)
    expect(page.locator('.glimmer-outgoing')).to_have_count(0)


def expect_direct_swap(page):
    assert page.locator('.glimmer-slide').evaluate_all(
        "layers=>layers.every(layer=>layer.getAnimations().length===0)"
    )
    expect(page.locator('.glimmer-outgoing')).to_have_count(0)


def expect_dismiss(page,direction):
    until(page,'()=>location.hash==="#glimmers/browse"')
    expect(page.locator('.glimmer-feed')).to_be_visible()
    expect(page.locator('.glimmer-preload-bin')).to_have_count(0)
    until(page,"()=>!document.documentElement.dataset.glimmerDismiss && !document.querySelector('main').getAnimations().length")
    assert page.evaluate("direction=>window.__glimmerDismissals.some(event=>event[0]===direction && event[1])",direction)


def expect_progress(page, count, position):
    progress=page.locator('.glimmer-slide:not(.glimmer-outgoing) .story-progress')
    expect(progress).to_have_attribute('aria-label',f'Glimmer {position} of {count}')
    expect(progress.locator('[data-glimmer-segment]')).to_have_count(count)
    expect(progress.locator('.seen')).to_have_count(position-1)
    expect(progress.locator('.active')).to_have_count(1)
    expect(progress.locator('.upcoming')).to_have_count(count-position)
    expect(page.get_by_role('link',name='Previous glimmer')).to_have_count(0)
    expect(page.get_by_role('link',name='Next glimmer')).to_have_count(0)
    expect(page.locator('[data-enlarge-glimmer]')).to_have_count(0)
    assert progress.evaluate("""node=>{
        const bars=[...node.children].map(el=>el.getBoundingClientRect());
        const header=node.parentElement.querySelector('.story-head').getBoundingClientRect();
        const rect=node.getBoundingClientRect();
        if(Math.abs(rect.top-header.bottom)>1)return false;
        return bars.every((bar,i)=>bar.width>0&&Math.abs(bar.width-bars[0].width)<1&&
            (!i||bar.left>bars[i-1].right));
    }""")
    expect(page.locator('.glimmer-slide:not(.glimmer-outgoing) .story-age')).to_contain_text(f'{position}/{count}')


def expect_author_header(page, name):
    header = page.locator('.glimmer-slide:not(.glimmer-outgoing) .story-head')
    expect(header.locator('.story-author')).to_have_text(name)
    expect(header.locator('.story-age')).to_be_visible()
    expect(header.locator('.story-avatar')).to_be_visible()
    expect(page.locator('#view-after .story-identity')).to_have_count(0)
    assert header.evaluate("""head=>{
      const box=el=>el.getBoundingClientRect();
      const avatar=box(head.querySelector('.story-avatar'));
      const name=box(head.querySelector('.story-author'));
      const time=box(head.querySelector('.story-age'));
      const controls=[...head.querySelectorAll('.story-circle')].map(box);
      return avatar.left-box(head).left<=12 && avatar.width===avatar.height &&
        name.left>=avatar.right && time.left===name.left && time.top>=name.bottom &&
        controls.every(control=>control.left>=name.right-1 && control.right<=box(head).right+1);
    }""")


def exercise(browser, engine, owner_token, viewer_token):
    owner = context_for(browser, owner_token)
    viewer = context_for(browser, viewer_token)
    profile = owner.request.post(base + '/api/profile', multipart={
        'name': 'Glimmer Author',
        'photo': {'name': 'avatar.png', 'mimeType': 'image/png', 'buffer': photo},
    })
    assert profile.ok, profile.text()
    first = publish(owner, 'First photo', 'photo.png', 'image/png', photo)
    second = publish(owner, 'Video', 'clip.mp4', 'video/mp4', video)
    page = viewer.new_page()
    page.add_init_script("""(()=>{
      window.__glimmerDismissals=[];
      const native=document.startViewTransition?.bind(document);
      if(native)document.startViewTransition=callback=>{
        const direction=document.documentElement.dataset.glimmerDismiss;
        const transition=native(callback);
        transition.ready.then(()=>{
          if(direction)window.__glimmerDismissals.push([direction,
            document.getAnimations().some(a=>a.animationName==='glimmer-dismiss-'+direction)||
            getComputedStyle(document.documentElement,'::view-transition-old(glimmer-content)').animationName.includes('glimmer-dismiss-'+direction)]);
        }).catch(()=>{});
        return transition;
      };
      const animate=Element.prototype.animate;
      Element.prototype.animate=function(frames,options){
        if(this.tagName==='MAIN'&&frames[1]?.transform){
          const transform=frames[1].transform;
          window.__glimmerDismissals.push([transform.includes('translateY')?'down':transform.includes('-18%')?'left':'right',true]);
        }
        return animate.call(this,frames,options);
      };
    })()""")
    page.clock.install()
    page.set_default_timeout(8000)
    open_glimmer(page, first)
    expect_progress(page, 2, 1)
    expect_author_header(page, 'Glimmer Author')
    until(page, "()=>document.querySelector('.story-avatar img')?.naturalWidth>0")
    until(page, "()=>document.querySelector('.reel-photo')?.naturalWidth>0")
    expect(page.locator('.glimmer-preload-bin [data-glimmer-preload="'+second+'"]')).to_have_count(1)
    assert second not in viewer.request.get(base+'/api/glimmers').json()['seen']
    page.get_by_role('link', name='Close Glimmers').click()
    expect_dismiss(page,'down')
    rings = page.locator('.glimmer-profile')
    expect(rings).to_have_count(1)
    ring = page.get_by_role('link', name='Glimmer Author · New Glimmers')
    expect(ring).to_have_attribute('href', '#glimmers/' + second)
    until(page, "()=>document.querySelector('.glimmer-profile-photo img')?.naturalWidth>0")
    avatar_ring = ring.locator('.glimmer-profile-ring')
    assert avatar_ring.evaluate("node=>getComputedStyle(node).boxShadow!=='none' && Math.abs(node.offsetWidth-node.offsetHeight)<=1")
    name = ring.get_by_text('Glimmer Author', exact=True)
    expect(name).to_be_visible()
    avatar_box = avatar_ring.bounding_box()
    assert name.bounding_box()['y'] >= avatar_box['y'] + avatar_box['height']
    logo = page.locator('.logo-link:visible')
    logo.click()
    until(page, '(id) => location.hash==="#glimmers/"+id', second)
    expect(page.locator('.glimmer-video')).to_be_visible()
    expect(page.locator('[data-glimmer-step], .glimmer-step')).to_have_count(0)
    assert viewer.request.post(base + '/api/glimmers/' + second + '/seen').ok
    page.get_by_role('link', name='Close Glimmers').click()
    expect_dismiss(page,'down')
    expect(page.get_by_role('link', name='Glimmer Author · Viewed Glimmers')).to_have_attribute('href', '#glimmers/' + first)
    logo.click()
    until(page, '(id) => location.hash==="#glimmers/"+id', first)
    expect(page.locator('[data-glimmer-step], .glimmer-step')).to_have_count(0)
    photo_el = page.locator('.reel-photo')
    box = photo_el.bounding_box()
    x, y = round(box['x'] + box['width'] / 2), round(box['y'] + box['height'] / 2)
    until(page, "()=>document.querySelector('.reel-photo')?.naturalWidth>0")
    baseline = snapshot(photo_el)
    fill = lambda: page.locator('.glimmer-slide:not(.glimmer-outgoing) .story-progress .active').evaluate("node=>Number(node.style.getPropertyValue('--fill'))")
    cdp = viewer.new_cdp_session(page) if engine == 'chromium' else None

    def pointer(kind, px=x, py=y):
        if cdp:
            cdp.send('Input.dispatchTouchEvent', {
                'type': {'down': 'touchStart', 'move': 'touchMove', 'up': 'touchEnd'}[kind],
                'touchPoints': [] if kind == 'up' else [{'x': px, 'y': py}],
            })
        else:
            page.mouse.move(px, py)
            if kind == 'down':
                page.mouse.down()
            elif kind == 'up':
                page.mouse.up()

    def controls_opacity(value):
        until(page, '''expected=>{
          const active=document.querySelector('.glimmer-slide:not(.glimmer-outgoing)');
          const overlay=[...active.querySelectorAll(':scope > :is(.story-head,.story-progress,.glimmer-rail,.glimmer-overlay)')];
          return overlay.length===4&&overlay.every(el=>Number(getComputedStyle(el).opacity)===expected);
        }''',value)

    pointer('down')
    page.wait_for_timeout(450)
    held = fill()
    current = snapshot(photo_el)
    assert current == baseline, (baseline, current, page.evaluate('visualViewport.scale'))
    page.wait_for_timeout(240)
    assert fill() == held
    controls_opacity(0)
    assert snapshot(photo_el)==baseline
    pointer('move',x+90,y)
    pointer('move',x-90,y+120)
    page.wait_for_timeout(250)
    controls_opacity(0)
    assert fill()==held and page.evaluate('location.hash')=='#glimmers/'+first
    pointer('up',x-90,y+120)
    controls_opacity(1)
    assert fill()>held and page.evaluate('location.hash')=='#glimmers/'+first
    # Return from a backgrounded app even when Safari drops the touch-up
    # and sends page lifecycle events instead of visibilitychange.
    pointer('down')
    controls_opacity(0)
    page.evaluate("()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}))")
    background_fill=fill()
    page.clock.fast_forward(20000)
    assert fill()==background_fill and page.evaluate('location.hash')=='#glimmers/'+first
    page.evaluate("()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))")
    pointer('up')
    controls_opacity(1)
    until(page, "before=>Number(document.querySelector('.story-progress .active').style.getPropertyValue('--fill'))>before",background_fill)
    assert page.evaluate('location.hash')=='#glimmers/'+first
    page.get_by_role('button', name='Pause photo advancement').click()
    expect(page.get_by_role('button', name='Resume photo advancement')).to_be_visible()
    controls_opacity(1)
    paused = fill()
    page.evaluate("()=>{window.dispatchEvent(new Event('blur'));window.dispatchEvent(new Event('focus'));}")
    page.wait_for_timeout(200)
    assert fill()==paused
    pointer('down')
    page.wait_for_timeout(450)
    pointer('up')
    page.wait_for_timeout(130)
    assert fill() == paused and snapshot(photo_el) == baseline
    pointer('down')
    pointer('move', x, y - 85)
    pointer('up', x, y - 85)
    page.wait_for_timeout(300)
    assert page.evaluate('location.hash') == '#glimmers/' + first and fill() == paused
    swipe_comments=page.get_by_role('dialog',name='Comments')
    expect(swipe_comments).to_be_visible()
    assert swipe_comments.evaluate("node=>getComputedStyle(node).animationName==='glimmer-comments-rise'")
    until(page, """()=>{const sheet=document.querySelector('.glimmer-comments-sheet[open]');
        return sheet && Math.abs(sheet.getBoundingClientRect().bottom-innerHeight)<2;
    }""")
    swipe_comments.get_by_role('button',name='Close').click()

    page.emulate_media(reduced_motion='reduce')
    page.locator('[data-glimmer-comments]').click()
    expect(swipe_comments).to_be_visible()
    assert swipe_comments.evaluate("node=>getComputedStyle(node).animationName==='none'")
    swipe_comments.get_by_role('button',name='Close').click()
    page.emulate_media(reduced_motion='no-preference')

    page.touchscreen.tap(x - 45, y)
    assert page.evaluate('location.hash') == '#glimmers/' + first
    page.evaluate("id=>{window.__preloadedVideo=[...document.querySelectorAll('[data-glimmer-preload]')].find(node=>node.dataset.glimmerPreload===id);}",second)
    assert page.evaluate("()=>Boolean(window.__preloadedVideo)")
    page.touchscreen.tap(x + 45, y)
    until(page, '(id) => location.hash==="#glimmers/"+id', second)
    expect_direct_swap(page)
    assert page.evaluate("()=>window.__preloadedVideo===document.querySelector('.glimmer-video')")
    expect_progress(page, 2, 2)
    video_el = page.locator('.glimmer-video')
    expect(video_el).to_be_visible()
    for width in (320, 375, 390, 414, 430, 768, 1440):
        page.set_viewport_size({'width': width, 'height': 844})
        assert page.locator('.glimmer-immersive .story-head').evaluate(
            "(head)=>head.scrollWidth<=head.clientWidth+1"
        ), f'Glimmer header overflow at {width}px'
        expect_author_header(page, 'Glimmer Author')
    page.set_viewport_size({'width': 390, 'height': 844})
    if video_el.evaluate("node=>node.canPlayType('video/mp4')"):
        until(page, "()=>document.querySelector('.glimmer-video')?.readyState>=2")
        until(page, "()=>document.querySelector('.glimmer-video')?.paused===false")
        video_snapshot = snapshot(video_el)
        pointer('down')
        until(page, "()=>document.querySelector('.glimmer-video')?.paused===true")
        progress = fill()
        assert snapshot(video_el) == video_snapshot
        page.wait_for_timeout(450)
        controls_opacity(0)
        assert snapshot(video_el)==video_snapshot and fill() == progress
        pointer('move',x-90,y)
        pointer('move',x,y+120)
        page.wait_for_timeout(250)
        controls_opacity(0)
        assert fill()==progress and page.evaluate('location.hash')=='#glimmers/'+second
        pointer('up',x,y+120)
        controls_opacity(1)
        assert page.evaluate('location.hash')=='#glimmers/'+second
        until(page, "()=>document.querySelector('.glimmer-video')?.paused===false")
        page.evaluate("()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}))")
        until(page, "()=>document.querySelector('.glimmer-video')?.paused===true")
        position=video_el.evaluate("video=>video.currentTime")
        page.wait_for_timeout(350)
        assert abs(video_el.evaluate("video=>video.currentTime")-position)<.05
        page.evaluate("()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))")
        until(page, "()=>document.querySelector('.glimmer-video')?.paused===false")
        until(page, "before=>document.querySelector('.glimmer-video')?.currentTime>before+.05",position)
        # A late OS-induced pause must also recover after the foreground event.
        position=video_el.evaluate("video=>{video.pause();return video.currentTime;}")
        until(page, "()=>document.querySelector('.glimmer-video')?.paused===false")
        until(page, "before=>document.querySelector('.glimmer-video')?.currentTime>before+.05",position)
    page.touchscreen.tap(x - 45, y)
    until(page, '(id) => location.hash==="#glimmers/"+id', first)
    expect_direct_swap(page)

    until(page, "()=>document.querySelector('.reel-photo')?.naturalWidth>0")
    page.clock.run_for(6000)
    until(page, '(id) => location.hash==="#glimmers/"+id', second)
    expect_direct_swap(page)
    page.emulate_media(reduced_motion='reduce')
    page.locator('main').focus()
    page.evaluate("async () => (await import('/ui.js')).put('keyboard-shortcuts', true)")
    page.keyboard.press('ArrowUp')
    until(page, '(id) => location.hash==="#glimmers/"+id', first)
    expect_direct_swap(page)
    page.emulate_media(reduced_motion='no-preference')
    heart = page.locator('[data-glimmer-like]')
    expect(heart).to_be_enabled()
    heart.click()
    expect(heart).to_have_attribute('aria-pressed', 'true')
    page.reload(wait_until='domcontentloaded')
    expect(heart).to_have_attribute('aria-pressed', 'true')

    author_page = owner.new_page()
    open_glimmer(author_page, first)
    author_comments=author_page.locator('[data-glimmer-comments]')
    author_comments.click()
    comments = author_page.get_by_role('dialog', name='Comments')
    expect(comments.get_by_text('No comments yet.')).to_be_visible()
    expect(author_comments.locator('[data-comment-count]')).to_be_hidden()
    comments.get_by_role('textbox', name='Comment').fill('A Glimmer comment')
    comments.get_by_role('button', name='Send comment').click()
    expect(comments.get_by_text('A Glimmer comment', exact=False)).to_be_visible()
    expect(author_comments.locator('[data-comment-count]')).to_have_text('1')
    expect(author_comments).to_have_attribute('aria-label','Comments · 1 comment')
    comments.get_by_role('button', name='Close').click()
    expect(author_comments.locator('[data-comment-count]')).to_be_visible()

    page.locator('[data-glimmer-comments]').click()
    viewer_comments = page.get_by_role('dialog', name='Comments')
    expect(viewer_comments.get_by_text('A Glimmer comment', exact=False)).to_be_visible()
    expect(page.locator('[data-comment-count]')).to_have_text('1')
    expect(page.locator('[data-glimmer-comments]')).to_have_attribute('aria-label','Comments · 1 comment')
    expect(viewer_comments.locator('details, [data-glimmer-like], [data-emoji]')).to_have_count(0)
    comment_heart = viewer_comments.locator('[data-comment-heart]')
    comment_heart.click()
    expect(comment_heart).to_have_attribute('aria-pressed', 'true')
    expect(comment_heart).to_have_text('1')
    page.reload(wait_until='domcontentloaded')
    expect(page.locator('[data-comment-count]')).to_be_visible()
    expect(page.locator('[data-comment-count]')).to_have_text('1')
    page.locator('[data-glimmer-comments]').click()
    expect(comment_heart).to_have_attribute('aria-pressed', 'true')
    comment_heart.click()
    expect(comment_heart).to_have_attribute('aria-pressed', 'false')
    viewer_comments.get_by_role('button', name='Close').click()

    author_page.get_by_text('Options', exact=True).click()
    author_page.get_by_role('button', name='View activity').click()
    activity = author_page.get_by_role('dialog', name='Glimmer activity')
    expect(activity.get_by_text(viewer_name, exact=True)).to_be_visible()
    expect(activity.get_by_text(viewer_name + ' ❤️', exact=True)).to_be_visible()
    activity.get_by_role('button', name='Close').click()
    expect(activity).not_to_be_visible()
    heart.click()
    expect(heart).to_have_attribute('aria-pressed', 'false')

    # Interleave authors: the oldest unseen author goes first, despite
    # the other author having older already-viewed posts.
    third = publish(viewer, 'Other author first', 'photo.png', 'image/png', color_photo((30,180,70)))
    fifth = publish(owner, 'Author additional first', 'photo.png', 'image/png', photo)
    fourth = publish(viewer, 'Other author second', 'photo.png', 'image/png', color_photo((210,40,55)))
    sixth = publish(owner, 'Author additional second', 'photo.png', 'image/png', photo)
    page.reload(wait_until='domcontentloaded')
    until(page, "()=>document.querySelector('.reel-photo')?.naturalWidth>0")
    expect_progress(page, 4, 1)
    page.get_by_role('link', name='Close Glimmers').click()
    expect_dismiss(page,'down')
    rings=page.locator('.glimmer-profile')
    expect(rings).to_have_count(2)
    expect(rings.nth(0)).to_have_attribute('href','#glimmers/'+third)
    expect(rings.nth(1)).to_have_attribute('href','#glimmers/'+fifth)
    expect(page.locator('.glimmer-profile.is-new')).to_have_count(2)
    # Hold the adjacent photo's speculative decode, before it is first preloaded.
    page.evaluate("""id=>{
      const original=HTMLImageElement.prototype.decode;
      window.__restoreGlimmerDecode=()=>{HTMLImageElement.prototype.decode=original;};
      HTMLImageElement.prototype.decode=function(){
        const decoded=original.call(this);
        if(this.src.endsWith('/'+id))return decoded.then(()=>new Promise(resolve=>{window.__releaseGlimmerDecode=resolve;}));
        return decoded;
      };
    }""",fourth)
    logo.click()
    until(page, '(id) => location.hash==="#glimmers/"+id', third)
    expect_progress(page, 2, 1)
    until(page,"()=>typeof window.__releaseGlimmerDecode==='function'")
    assert page.locator('.glimmer-preload-bin [data-glimmer-preload]').count()<=4
    assert fourth not in viewer.request.get(base+'/api/glimmers').json()['seen']
    page.evaluate("id=>{window.__preloadedPhoto=[...document.querySelectorAll('[data-glimmer-preload]')].find(node=>node.dataset.glimmerPreload===id);}",fourth)
    page.touchscreen.tap(x + 45,y)
    until(page, '(id) => location.hash==="#glimmers/"+id', fourth)
    loader=page.locator('.glimmer-slide:not(.glimmer-outgoing) .glimmer-loading')
    expect(loader).to_be_visible()
    expect(loader.get_by_text('Loading Glimmer…')).to_be_visible()
    assert loader.locator('.glimmer-loading-logo img').evaluate("img=>img.complete&&img.naturalWidth>0&&getComputedStyle(img).animationName==='glimmer-logo-pulse'")
    expect(page.locator('.glimmer-slide:not(.glimmer-outgoing) .story-identity')).to_be_hidden()
    expect(page.locator('.glimmer-slide:not(.glimmer-outgoing) .story-pause')).to_be_hidden()
    expect(page.locator('.glimmer-slide:not(.glimmer-outgoing) .glimmer-rail')).to_be_hidden()
    assert page.locator('.glimmer-outgoing .glimmer-visual img').evaluate("(el,id)=>el.currentSrc.endsWith('/'+id)",third)
    assert page.evaluate("()=>window.__preloadedPhoto===document.querySelector('.reel-photo')")
    page.clock.run_for(9000)
    expect(loader.get_by_text('Still loading Glimmer…')).to_be_visible()
    assert fill()==0 and page.evaluate('location.hash')=='#glimmers/'+fourth
    assert fourth not in viewer.request.get(base+'/api/glimmers').json()['seen']
    # A foreground restore still recovers if the decode completion was lost.
    page.evaluate("()=>{window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));}")
    expect_direct_swap(page)
    expect(loader).to_be_hidden()
    expect_progress(page, 2, 2)
    page.evaluate("()=>{window.__releaseGlimmerDecode();window.__restoreGlimmerDecode();}")
    screenshot=Image.open(BytesIO(page.screenshot()))
    pixel=screenshot.getpixel((x,y))[:3]
    assert pixel[0]>150 and pixel[1]<100 and pixel[2]<100, pixel
    page.touchscreen.tap(x + 45,y)
    expect_slide(page, 1)
    until(page, '(id) => location.hash==="#glimmers/"+id', fifth)
    expect_progress(page, 4, 3)

    # The original first author remains first in this viewing session even
    # after being watched. Right at that boundary closes, not reorders.
    pointer('down')
    pointer('move', x + 85, y)
    pointer('up', x + 85, y)
    expect_slide(page, -1)
    until(page, '(id) => location.hash==="#glimmers/"+id', third)
    expect_progress(page, 2, 1)
    pointer('down')
    pointer('move', x + 85, y)
    pointer('up', x + 85, y)
    expect_dismiss(page,'right')
    expect(rings).to_have_count(2)
    # The remaining unseen owner now comes first, watched author at the end.
    expect(rings.nth(0)).to_have_attribute('href','#glimmers/'+sixth)
    expect(rings.nth(0)).to_have_class('glimmer-profile is-new')
    expect(rings.nth(1)).to_have_attribute('href','#glimmers/'+third)
    expect(rings.nth(1)).to_have_class('glimmer-profile is-viewed')
    assert rings.nth(1).locator('.glimmer-profile-ring').evaluate(
        "el=>getComputedStyle(el).boxShadow==='none' && getComputedStyle(el).backgroundImage==='none'"
    )
    rings.nth(0).click()
    until(page, '(id) => location.hash==="#glimmers/"+id', sixth)
    expect_progress(page, 4, 4)
    pointer('down')
    pointer('move', x - 85, y)
    pointer('up', x - 85, y)
    expect_slide(page, 1)
    until(page, '(id) => location.hash==="#glimmers/"+id', third)
    expect_progress(page, 2, 1)

    # Downward swipe exercises the older-browser animation fallback.
    page.evaluate("()=>{document.startViewTransition=undefined;window.__glimmerDismissals=[];}")
    pointer('down')
    pointer('move', x, y + 85)
    pointer('up', x, y + 85)
    expect_dismiss(page,'down')
    expect(rings).to_have_count(2)
    expect(page.locator('.glimmer-profile.is-viewed')).to_have_count(2)
    expect(rings.nth(0)).to_have_attribute('href','#glimmers/'+first)
    rings.nth(0).click()
    until(page, '(id) => location.hash==="#glimmers/"+id', first)
    expect_progress(page, 4, 1)

    page.emulate_media(reduced_motion='reduce')
    pointer('down')
    pointer('move', x - 85, y)
    pointer('up', x - 85, y)
    until(page, '(id) => location.hash==="#glimmers/"+id', third)
    expect_direct_swap(page)
    pointer('down')
    pointer('move', x + 85, y)
    pointer('up', x + 85, y)
    until(page, '(id) => location.hash==="#glimmers/"+id', first)
    expect_direct_swap(page)
    page.emulate_media(reduced_motion='no-preference')
    for glimmer in (third, fourth):
        assert viewer.request.delete(base + '/api/glimmers/' + glimmer).ok

    pause=page.get_by_role('button', name='Pause photo advancement')
    if pause.is_visible():
        pause.click()
    page.clock.fast_forward(86401000)
    expect(page.get_by_role('heading', name='Glimmers', exact=True)).to_be_visible()
    assert page.locator('.glimmer-profile').count() == 0
    print('PASS', engine, 'Glimmer preloads, synchronized slides, animated loading, press-and-hold control fade and swipe lock, background restoration, reduced motion, playback and social controls', flush=True)

    for glimmer in (first, second, fifth, sixth):
        assert owner.request.delete(base + '/api/glimmers/' + glimmer).ok
    owner.close()
    viewer.close()


with sync_playwright() as playwright:
    assert database, 'Set ATLCS_PREVIEW_DB to the preview database'
    video = make_video()
    for engine in os.environ.get('ATLCS_GLIMMER_BROWSERS', 'chromium,webkit').split(','):
        owner_token, viewer_token = account(playwright, 'Glimmer Owner'), account(playwright, viewer_name)
        browser = getattr(playwright, engine).launch()
        try:
            exercise(browser, engine, owner_token, viewer_token)
        finally:
            browser.close()
