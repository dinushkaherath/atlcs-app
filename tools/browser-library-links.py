"""Staff create, open, edit and share Library links. Optional arguments: an engine and a screenshot folder."""
import sys,tempfile
from pathlib import Path
engines=sys.argv[1:2] or ['chromium','webkit'];OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
src=(Path(__file__).parent/'browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect\ndef f(')[0]
argv,sys.argv=sys.argv,sys.argv[:1];exec(src);sys.argv=argv
from playwright.sync_api import expect
OUT=Path(argv[2]) if len(argv)>2 else OUT
def f(page,base,ids,out):
    L=base+'/#team/coord/library'
    for width in (1200,390,320):
        g=page(width,t=0 if width==1200 else 1)
        g.context.route('https://example.com/**',lambda r:r.fulfill(body='<title>Opened</title>opened',content_type='text/html'))
        g.goto(L+'/'+ids['Campus outreach']);row=lambda t:g.locator('.library-item').filter(has_text=t)
        status=g.locator('.library-main [role=status]').first;name='Guide %d'%width
        g.get_by_role('button',name='New',exact=True).click();g.get_by_role('menuitem',name='Link Opens a website').click()
        form=g.locator('dialog[open]');form.get_by_label('Web address').fill('javascript:alert(1)');form.get_by_role('button',name='Create',exact=True).click()
        expect(form).to_contain_text('HTTP or HTTPS')
        form.get_by_label('Web address').fill('example.com/a%d'%width);form.get_by_label('Name (optional)').fill(name)
        g.screenshot(path=out/('link-new-%d.png'%width));form.get_by_role('button',name='Create',exact=True).click()
        expect(row(name)).to_be_visible();expect(g.locator('dialog[open]')).to_have_count(0)
        # A click on the name, a double-click on the rest of the row, Enter and the menu each open the site in a new tab.
        def opens(work,path):
            with g.context.expect_page() as tab: work()
            tab.value.wait_for_load_state();assert tab.value.url=='https://example.com/'+path,tab.value.url;tab.value.close()
        opens(lambda:row(name).get_by_role('link').click(),'a%d'%width)
        if width==1200:
            opens(lambda:row(name).locator('.library-when').dblclick(),'a1200')
            row(name).get_by_role('checkbox').focus();opens(lambda:g.keyboard.press('Enter'),'a1200')
        def menu(item): row(name).get_by_role('button',name='Actions').click();g.screenshot(path=out/('link-menu-%d.png'%width));g.get_by_role('menuitem',name=item,exact=True).click()
        opens(lambda:menu('Open'),'a%d'%width)
        menu('Edit link');form.get_by_label('Web address').fill('https://example.com/b');form.get_by_role('button',name='Save',exact=True).click()
        expect(row(name).get_by_role('link')).to_have_attribute('href','https://example.com/b')
        menu('History');h=g.get_by_role('dialog',name='History · '+name);expect(h).to_contain_text('https://example.com/a%d'%width);expect(h.get_by_role('button',name='View')).to_have_count(0)
        h.get_by_role('button',name='Restore').click();g.locator('dialog[open]').last.get_by_role('button',name='Restore').click();expect(h).to_contain_text('Version restored.');g.keyboard.press('Escape')
        expect(row(name).get_by_role('link')).to_have_attribute('href','https://example.com/a%d'%width)
        assert g.evaluate('document.documentElement.scrollWidth<=innerWidth');g.screenshot(path=out/('link-list-%d.png'%width))
        # A shared link to the item goes on to the site, and Back returns to its folder.
        item=row(name).get_attribute('data-row');g.goto(base+'/#home');g.wait_for_timeout(300);g.evaluate('id=>{location.hash="staff/coor/library/"+id}',item)
        g.wait_for_url('https://example.com/a%d'%width);g.go_back();expect(row(name)).to_be_visible(timeout=20000);g.wait_for_timeout(500);assert g.url.endswith(ids['Campus outreach']),g.url
    assert not errors,errors
for engine in engines:
    main(f,engine);print(engine,'Library links passed',flush=True)
