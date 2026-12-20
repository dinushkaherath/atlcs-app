"""Team Library selection: a row click selects, a double-click opens, Star and Rename keep the selection, and the
folder path and selection toolbar stay pinned while the list scrolls (1200 and 390 px). Arguments: a screenshot
folder and the engine (chromium or webkit). Runs its own preview like browser-library-drive.py."""
import sys
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
src=(ROOT/'tools/browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect')[0]
ns={'__file__':str(ROOT/'tools/browser-library-drive.py'),'__name__':'fixture'};exec(src,ns)
from playwright.sync_api import expect
def f(page,base,ids,out):
  for w in (1200,390):
    g=page(w,700);g.goto(base+'/#team/coord/library')
    row=lambda t:g.locator('.library-item').filter(has_text=t)
    name='Retreat budget' if w==1200 else 'Retreat interest form'
    row(name).wait_for(timeout=20000)
    bar=g.get_by_role('toolbar',name='Selected items')
    def more(item): bar.get_by_role('button',name='More actions').click();g.get_by_role('menuitem',name=item,exact=True).click()
    if w==1200:
      row(name).locator('.library-size').click()
      expect(row(name).get_by_role('checkbox')).to_be_checked();expect(g.locator('dialog[open]')).to_have_count(0)
      bar.get_by_role('button',name='Star',exact=True).click()
    else:
      row(name).get_by_role('checkbox').check();more('Star')
    expect(row(name).locator('.library-starred')).to_be_visible();expect(row(name).get_by_role('checkbox')).to_be_checked()
    bar.get_by_role('button',name='Remove star').click() if w==1200 else more('Remove star')
    expect(row(name).locator('.library-starred')).to_have_count(0);expect(row(name).get_by_role('checkbox')).to_be_checked()
    bar.get_by_role('button',name='Rename',exact=True).click() if w==1200 else more('Rename')
    renamed='Renamed %d'%w;g.keyboard.type(renamed);g.keyboard.press('Enter')
    expect(row(renamed).get_by_role('checkbox')).to_be_checked();expect(g.locator('.library-columns')).to_contain_text('1 selected')
    if w==1200:row('Retreat flyer').locator('.library-size').click(modifiers=['ControlOrMeta'])
    else:row('Retreat flyer').get_by_role('checkbox').check()
    expect(g.locator('.library-columns')).to_contain_text('2 selected')
    scroller=g.locator('#page-scroll');scroller.evaluate('s=>s.scrollTop=s.scrollHeight')
    g.wait_for_timeout(200)
    top=scroller.bounding_box()['y']
    for pinned in (g.locator('.library-title h2'),bar.get_by_role('button',name='Clear selection')):
      box=pinned.bounding_box();assert top<=box['y']<top+140,(w,box,top)
    g.screenshot(path=str(out/('selection-%d.png'%w)))
    bar.get_by_role('button',name='Clear selection').click();expect(g.locator('.library-item input:checked')).to_have_count(0)
    if w==1200:
      scroller.evaluate('s=>s.scrollTop=0')
      row('Campus outreach').locator('.library-size').dblclick();expect(g.get_by_role('heading',name='Campus outreach')).to_be_visible()
    g.context.close()
for engine in sys.argv[2:] or ['chromium','webkit']:
  ns['main'](f,engine)
if ns['errors']:raise SystemExit('\n'.join(ns['errors']))
print('Library selection passed')
