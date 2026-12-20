"""Team Library names already in use: an upload, rename or restore whose name an item of the same type already has
asks Keep both, Replace or Skip; "Don't ask again" saves the choice on the device and Library settings changes it
(1200 and 390 px). Arguments: a screenshot folder and the engine (chromium or webkit). Runs its own preview like
browser-library-drive.py."""
import sys
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
src=(ROOT/'tools/browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect')[0]
ns={'__file__':str(ROOT/'tools/browser-library-drive.py'),'__name__':'fixture'};exec(src,ns)
from playwright.sync_api import expect
def f(page,base,ids,out):
  # Each width works on its own seeded upload, since both share one preview database.
  for w,(stem,ext,other) in ((1200,('Retreat flyer','.pdf','Group photo.jpg')),(390,('Group photo','.jpg','Retreat flyer.pdf'))):
    name=stem+ext
    g=page(w,760);g.goto(base+'/#team/coord/library')
    row=lambda t:g.locator('.library-item').filter(has_text=t)
    named=lambda t:g.locator('.library-item .library-link').get_by_text(t,exact=True)
    status=g.locator('.library [role=status]').first
    row(name).first.wait_for(timeout=20000)
    picker=g.locator('.library input[type=file]:not([data-import]):not([data-folder-pick])')
    send=lambda n:picker.set_input_files(files=[{'name':n,'mimeType':'application/octet-stream','buffer':b'test bytes'}])
    clash=g.locator('dialog.library-clash[open]')
    # A name in another case is the same name: Keep both numbers it.
    send(name.upper())
    expect(clash).to_be_visible();expect(clash.get_by_role('heading')).to_contain_text('“'+name.upper()+'” is already in')
    expect(clash.get_by_role('button',name='Replace')).to_be_visible()
    box=clash.bounding_box();assert box['x']>=0 and box['x']+box['width']<=w,(w,box)
    g.screenshot(path=str(out/('clash-%d.png'%w)))
    clash.get_by_role('button',name='Keep both').click()
    expect(named(stem.upper()+' (2)'+ext.upper())).to_be_visible(timeout=15000)
    expect(named(name)).to_be_visible()
    # Replace, remembered: the earlier file goes to trash and the next upload of that name does not ask.
    send(name)
    expect(clash).to_be_visible();clash.get_by_label('Don’t ask again').check();clash.get_by_role('button',name='Replace').click()
    expect(status).to_contain_text('in trash',timeout=15000)
    expect(named(name)).to_have_count(1);expect(named(stem+' (3)'+ext)).to_have_count(0)
    send(name)
    expect(status).to_contain_text('Upload complete',timeout=15000);expect(status).to_contain_text('in trash');expect(clash).to_have_count(0)
    expect(named(name)).to_have_count(1)
    # Settings shows the saved choice and puts Ask back.
    g.get_by_role('button',name='Settings',exact=True).click()
    settings=g.locator('dialog[open]').filter(has_text='When a name is already used')
    expect(settings.locator('input[value=replace]')).to_be_checked()
    settings.locator('input[value=ask]').check();settings.get_by_role('button',name='Save').click()
    expect(settings).to_have_count(0);expect(status).to_contain_text('Ask me each time')
    # A rename to a used name asks too; Skip keeps the rename dialog open with a note.
    row(other).first.get_by_role('button',name='Actions for '+other).click()
    g.get_by_role('menuitem',name='Rename').click()
    field=g.locator('dialog[open] input[name=name]');field.fill(name.upper());field.press('Enter')
    expect(clash).to_be_visible();clash.get_by_role('button',name='Skip').click()
    rename=g.locator('dialog[open]:has(input[name=name])')
    expect(rename).to_contain_text('already used here')
    rename.get_by_role('button',name='Cancel').click()
    # The typed name is an unsaved edit, so closing asks first.
    g.get_by_role('button',name='Discard changes').click();expect(g.locator('dialog:has(input[name=name])')).to_have_count(0)
    # Restoring a replaced file whose name is taken again: Keep both gives it the next free number.
    g.goto(base+'/#team/coord/library/trash')
    trashed=g.locator('.library-item').filter(has_text=name).first
    trashed.get_by_role('button',name='Restore').click()
    expect(clash).to_be_visible();expect(clash.get_by_role('button',name='Skip')).to_contain_text('Leave it in trash')
    clash.get_by_role('button',name='Keep both').click()
    expect(status).to_contain_text('Restored',timeout=15000)
    g.goto(base+'/#team/coord/library')
    expect(named(stem+' (3)'+ext)).to_be_visible(timeout=15000)
    g.screenshot(path=str(out/('restored-%d.png'%w)))
    g.context.close()
for engine in sys.argv[2:] or ['chromium','webkit']:
  ns['main'](f,engine)
if ns['errors']:raise SystemExit('\n'.join(ns['errors']))
print('Library name clashes passed')
