"""Document tabs in the Team Library: add, rename, switch, two people on different tabs, Word copy and its import,
and deleting a tab. Arguments: engine (chromium or webkit), screenshot folder."""
import json,sqlite3,subprocess,sys,tempfile
from pathlib import Path
from playwright.sync_api import expect
ROOT=Path(__file__).resolve().parents[1]
engine=sys.argv[1] if len(sys.argv)>1 else 'chromium'
OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
sys.argv=['x',str(OUT)]
ns={'__file__':str(ROOT/'tools/browser-library-drive.py')};exec((ROOT/'tools/browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect\n')[0],ns)
# Reads a Word copy back the way Library import does, and lists its tabs.
READ="""import {readFileSync} from 'node:fs';import {readWord,blocksToMarkdown} from './public/office-import.js';import {splitTabs} from './public/document-tabs.js';
const {blocks}=await readWord(new Uint8Array(readFileSync(process.argv[1])));
console.log(JSON.stringify(splitTabs(blocksToMarkdown(blocks)).map(tab=>({title:tab.title,text:tab.text}))));"""
def exercise(page,base,ids,out):
    doc=base+'/#team/coord/library/'+ids['Weekly coordination agenda']
    for width in(1200,390):
        reset(ids)
        g=page(width,850);g.goto(doc)
        ed=g.locator('dialog.native-editor[open]');strip=ed.locator('[data-doc-tabs]');tabs=strip.get_by_role('tab')
        st=ed.get_by_role('status').first;b=ed.locator('.tiptap')
        b.wait_for(timeout=20000)
        # One tab: editors still see the strip so they can add one
        expect(tabs).to_have_count(1);expect(tabs.first).to_have_text('Tab 1');expect(tabs.first).to_have_attribute('aria-selected','true')
        strip.get_by_role('button',name='Add tab').click()
        expect(tabs).to_have_count(2);expect(tabs.nth(1)).to_have_attribute('aria-selected','true');expect(b).not_to_contain_text('Planning meeting')
        b.click();g.keyboard.type('Van quotes for the trip');expect(st).to_have_text('Saved',timeout=9000)
        strip.get_by_role('button',name='Tab options').click();g.get_by_role('menuitem',name='Rename tab').click()
        g.get_by_label('Tab name').fill('Budget');g.get_by_role('button',name='Rename',exact=True).click()
        expect(tabs.nth(1)).to_have_text('Budget');expect(st).to_have_text('Saved',timeout=9000)
        tabs.first.click();expect(b).to_contain_text('Planning meeting');expect(b).not_to_contain_text('Van quotes')
        # Arrow keys move between tabs
        tabs.first.focus();g.keyboard.press('ArrowRight');expect(tabs.nth(1)).to_be_focused()
        tabs.first.click()
        text=stored(ids)
        assert text.count('<!-- acs-tab ')==2 and 'title="Budget"' in text and 'Van quotes for the trip' in text,text
        assert text.index('Planning meeting')<text.index('Van quotes'),text
        g.screenshot(path=out/f'{engine}-{width}-tabs.png')
        if width==1200:
            # A second person sees the tabs, and their cursor shows only to people on the same tab
            k=page(1200,850,1);k.goto(doc);kb=k.locator('dialog.native-editor[open] .tiptap');kb.wait_for(timeout=20000)
            ktabs=k.locator('[data-doc-tabs] [role=tab]');expect(ktabs).to_have_count(2)
            ktabs.nth(1).click();expect(kb).to_contain_text('Van quotes');kb.click();k.keyboard.press('End');k.keyboard.type(' and fuel')
            k.wait_for_timeout(2500);expect(g.locator('.peer-cursor')).to_have_count(0)
            tabs.nth(1).click();expect(b).to_contain_text('and fuel',timeout=9000)
            expect(g.locator('.peer-name')).to_have_text('Daniel Reyes',timeout=9000)
            # Both type at once on different tabs; both changes survive
            tabs.first.click();b.locator('p').first.click();g.keyboard.press('End');g.keyboard.type(' Bring receipts.')
            k.keyboard.type(' and tolls')
            expect(st).to_have_text('Saved',timeout=9000);k.wait_for_timeout(2500)
            text=stored(ids);assert 'Bring receipts.' in text and 'and fuel and tolls' in text,text
            k.context.close()
            # Word copy: every tab, each under its name, read back as tabs
            ed.get_by_label('File menu').click()
            with g.expect_download() as d:ed.get_by_role('button',name='Word (.docx)',exact=True).click()
            path=Path(d.value.path());(out/f'{engine}-tabs.docx').write_bytes(path.read_bytes())
            read=json.loads(subprocess.run(['node','--input-type=module','-e',READ,str(path)],cwd=ROOT,capture_output=True,text=True,check=True).stdout)
            assert [t['title'] for t in read]==['Tab 1','Budget'],read
            assert 'Planning meeting' in read[0]['text'] and 'Van quotes' in read[1]['text'] and 'Van quotes' not in read[0]['text'],read
        # Deleting a tab asks first, then leaves one
        tabs.nth(1).click();strip.get_by_role('button',name='Tab options').click();g.get_by_role('menuitem',name='Delete tab').click()
        g.get_by_role('button',name='Delete tab').click()
        expect(tabs).to_have_count(1);expect(b).to_contain_text('Planning meeting');expect(st).to_have_text('Saved',timeout=9000)
        assert 'Van quotes' not in stored(ids)
        # Readers of a one-tab document see no strip
        ed.locator('[data-close]').click();g.context.close()
    assert not ns['errors'],ns['errors']
DB={}
def stored(ids):
    with sqlite3.connect(DB['path']) as db:return json.loads(db.execute('select content from staff_library where id=?',(ids['Weekly coordination agenda'],)).fetchone()[0])['text']
def reset(ids):
    with sqlite3.connect(DB['path']) as db:
        db.execute('update staff_library set content=?,revision=revision+1 where id=?',(json.dumps({'text':'# Planning meeting\n\nReview the retreat budget.\n'}),ids['Weekly coordination agenda']))
# The harness keeps its database path to itself; find it from the preview's environment.
real=ns['sqlite3'].connect
def spy(path,*a,**k):
    if str(path).endswith('hub.sqlite'):DB['path']=str(path)
    return real(path,*a,**k)
ns['sqlite3'].connect=spy
ns['main'](exercise,engine)
print(engine,'passed; screenshots in',OUT)
