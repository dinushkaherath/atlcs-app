"""Staff import a Google Drive folder (with and without subfolders) and a Google Doc from their links.
Uses the public gdown test folder, so it needs the network. Optional arguments: an engine and a screenshot folder."""
import sys,tempfile
from pathlib import Path
engines=sys.argv[1:2] or ['chromium','webkit'];OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
src=(Path(__file__).parent/'browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect\ndef f(')[0]
argv,sys.argv=sys.argv,sys.argv[:1];exec(src);sys.argv=argv
from playwright.sync_api import expect
OUT=Path(argv[2]) if len(argv)>2 else OUT
DEEP='https://drive.google.com/drive/folders/1oow464Z4Et95RAwtRZn6dLOFb_YYpLwL?usp=sharing'
GDOWN='https://drive.google.com/drive/folders/15uNXeRBIhVvZJIhL4yTw4IsStMhUaaxl'
DOC='https://docs.google.com/document/d/1TFYNzuZJTgNGzGmjraZ58ZVOh9_YoKeBnU-opWgXQL4/edit?usp=sharing'
def f(page,base,ids,out):
    # deep_folder holds only empty files three folders down; the gdown folder holds a Doc, a Sheet, a PowerPoint and text files.
    cases=((1200,DEEP,'deep_folder','1 file and 2 folders','Everything','Imported 0 files and 4 folders.'),
           (390,GDOWN,'gdown','7 files and 9 folders','Only the files','Imported 7 files and 1 folder.'))
    for width,link,top,holds,depth,expected in cases:
        g=page(width,t=0 if width==1200 else 1)
        g.goto(base+'/#staff/coor/library/'+ids['Campus outreach']);row=lambda t:g.locator('.library-item').filter(has_text=t)
        status=g.locator('.library-main [role=status]').first
        def start(link):
            g.get_by_role('button',name='New',exact=True).click();g.get_by_role('menuitem',name='Import from Google Drive link').click()
            form=g.locator('dialog[open]');form.get_by_label('Google Drive, Docs, Sheets or Slides link').fill(link)
            form.get_by_role('button',name='Continue',exact=True).click();return form
        form=start('https://example.com/not-google');expect(form).to_contain_text('Paste a link');g.keyboard.press('Escape')
        if g.locator('dialog[open]').count():g.locator('dialog[open]').last.get_by_role('button',name='Discard').click()
        expect(g.locator('dialog[open]')).to_have_count(0)
        start(link)
        choice=g.get_by_role('dialog',name='Import “'+top+'”');expect(choice).to_contain_text('holds '+holds)
        g.screenshot(path=out/('google-choice-%d.png'%width))
        choice.get_by_label(depth,exact=False).check();choice.get_by_role('button',name='Import',exact=True).click()
        expect(status).to_contain_text(expected,timeout=90000)
        if top=='deep_folder':expect(status).to_contain_text('file.txt — the file is empty in Google Drive')
        row(top).first.get_by_role('link').click()
        if top=='deep_folder':
            expect(row('folder_1')).to_be_visible();expect(row('folder_2')).to_be_visible()
            row('folder_1').first.get_by_role('link').click();expect(row('folder_1_1')).to_be_visible()
        else:
            for name in ('gdown','spam.txt','spam4.txt'):expect(row(name).first).to_be_visible()
            expect(g.locator('.library-item')).to_have_count(7);expect(row('files_100')).to_have_count(0)
        g.goto(base+'/#staff/coor/library/'+ids['Campus outreach'])
        if width==390:
            # Importing the same folder again finishes an earlier import: what is already there is skipped.
            start(link);choice=g.get_by_role('dialog',name='Import “'+top+'”')
            choice.get_by_label(depth,exact=False).check();choice.get_by_role('button',name='Import',exact=True).click()
            expect(status).to_contain_text('Imported 0 files. 7 files already here were skipped.',timeout=90000)
        if width==1200:
            start(DOC);expect(status).to_contain_text('Imported 1 file.',timeout=60000)
            expect(row('gdown')).to_have_count(1)
        assert g.evaluate('document.documentElement.scrollWidth<=innerWidth');g.screenshot(path=out/('google-list-%d.png'%width))
    assert not errors,errors
for engine in engines:
    main(f,engine);print(engine,'Library Google import passed',flush=True)
