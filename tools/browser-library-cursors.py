"""Another editor's cursor stays visible in a Team Library document. Arguments: engine (chromium or webkit), screenshot folder."""
import sys,tempfile
from pathlib import Path
from playwright.sync_api import expect
ROOT=Path(__file__).resolve().parents[1]
engine=sys.argv[1] if len(sys.argv)>1 else 'chromium'
OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
sys.argv=['x',str(OUT)]
ns={'__file__':str(ROOT/'tools/browser-library-drive.py')};exec((ROOT/'tools/browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect\n')[0],ns)
# Count the frames that show a full-height cursor, and the lines it was on.
WATCH="""()=>{const c=window.seen={frames:0,shown:0,tops:[]};(function tick(){c.frames++;
  const box=document.querySelector('.peer-cursor')?.getBoundingClientRect();
  if(box?.height>10){c.shown++;const top=Math.round(box.top/8);if(c.tops.at(-1)!==top)c.tops.push(top)}
  window.watching=requestAnimationFrame(tick)})()}"""
# The largest gap between the cursor and the end of the second paragraph.
# Measured after each frame is drawn, since the cursor layer also paints in an animation frame. A keystroke can land
# between a measurement and the next paint, so a gap counts only when two measurements in a row show it.
STUCK="""()=>{const d=window.drift={frames:0,worst:0};(function tick(){setTimeout(()=>{
  const c=document.querySelector('.peer-cursor')?.getBoundingClientRect(),p=document.querySelectorAll('.tiptap p')[1],r=document.createRange();
  const t=p&&document.createTreeWalker(p,NodeFilter.SHOW_TEXT).lastChild();
  if(c&&t){r.setStart(t,t.length);r.collapse(true);d.frames++;const gap=Math.abs(r.getBoundingClientRect().left-c.left);d.worst=Math.max(d.worst,Math.min(gap,d.last??0));d.last=gap;}
},0);window.watching=requestAnimationFrame(tick)})()}"""
def exercise(page,base,ids,out):
    g=page(1200,900);k=page(1200,900,1)
    for p in(g,k):
        p.goto(base+'/#team/coord/library/'+ids['Weekly coordination agenda']);p.locator('.tiptap').wait_for(timeout=20000)
        if engine=='chromium':
            net=p.context.new_cdp_session(p);net.send('Network.enable')
            net.send('Network.emulateNetworkConditions',{'offline':False,'latency':150,'downloadThroughput':-1,'uploadThroughput':-1})
    def watch(act):
        g.evaluate(WATCH);act();g.wait_for_timeout(500)
        seen=g.evaluate('()=>{cancelAnimationFrame(window.watching);return window.seen}');assert seen['shown']==seen['frames'],seen;return seen
    k.locator('.tiptap p').first.click();k.keyboard.press('End');k.wait_for_timeout(1500)
    expect(g.locator('.peer-name')).to_have_text('Daniel Reyes')
    # Text arrives after the position does, and the cursor must not jump to the next paragraph
    seen=watch(lambda:k.keyboard.type(' and the van quotes for the trip',delay=110));assert len(seen['tops'])==1,seen
    expect(g.locator('.tiptap p').first).to_contain_text('for the trip',timeout=9000)
    k.keyboard.press('Enter');k.wait_for_timeout(1500);watch(lambda:None)
    k.keyboard.type('New')
    for _ in 'New':k.keyboard.press('ArrowLeft')
    k.wait_for_timeout(1500);watch(lambda:None)
    edge=g.locator('.tiptap p').nth(1).evaluate('e=>e.getBoundingClientRect().left');assert abs(g.locator('.peer-cursor').bounding_box()['x']-edge)<2
    # Typing before the other person's cursor carries it along with the text in every frame
    for _ in 'New':k.keyboard.press('ArrowRight')
    k.wait_for_timeout(1500)
    g.locator('.tiptap p').nth(1).click(position={'x':2,'y':5})
    g.evaluate(STUCK);g.keyboard.type('Bring ',delay=110);g.wait_for_timeout(500)
    drift=g.evaluate('()=>{cancelAnimationFrame(window.watching);return window.drift}');assert drift['frames'] and drift['worst']<2,drift
    k.wait_for_timeout(46000);watch(lambda:None);expect(g.locator('.peer-cursor')).to_have_css('opacity','0.5');g.screenshot(path=out/f'{engine}-idle.png')
    assert not ns['errors'],ns['errors']
ns['main'](exercise,engine)
print(engine,'passed; screenshots in',OUT)
