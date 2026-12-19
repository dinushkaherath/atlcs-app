"""Document fonts, pages and the text editor in the Team Library. Arguments: engine (chromium or webkit), screenshot folder.
Run npm ci in tools/library-editors first. It starts its own preview (ATLCS_FIXTURE_PORT picks the port)."""
import os,re,subprocess,sys,tempfile
from pathlib import Path
from playwright.sync_api import expect,sync_playwright
ROOT=Path(__file__).resolve().parents[1]
engine=sys.argv[1] if len(sys.argv)>1 else 'chromium'
OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
argv,sys.argv=sys.argv,['x',str(OUT)]
ns={'__file__':str(ROOT/'tools/browser-library-drive.py')};exec((ROOT/'tools/browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect\n')[0],ns)
sys.argv=argv

def round_trip():
    "Random formatted documents must read back exactly as they were written."
    # round-trip.mjs bundles the editor sources with esbuild, which needs the editors' own packages.
    assert (ROOT/'tools/library-editors/node_modules/@tiptap/core').exists(),'Run npm ci in tools/library-editors first'
    server=subprocess.Popen(['node','round-trip.mjs'],cwd=ROOT/'tools/library-editors',stdout=subprocess.PIPE,text=True)
    try:
        port=server.stdout.readline().strip()
        assert port,'round-trip.mjs did not start (see its build errors above)'
        with sync_playwright() as pw:
            b=getattr(pw,engine).launch();g=b.new_page();g.goto('http://127.0.0.1:'+port)
            result=g.evaluate("()=>import('/t.js').then(m=>m.run(2000))");assert result['failed']==0,result['failures'][:2];b.close()
    finally:server.terminate()

PASTE="""(html)=>{const d=new DataTransfer();d.setData('text/html',html);d.setData('text/plain','x');
  document.querySelector('.tiptap').dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))}"""
# Text that falls outside a page's margins, and words split between pages.
LAYOUT="""()=>{const top=document.querySelector('.paper').getBoundingClientRect(),scale=top.width/816,bad=[];
  for(const el of document.querySelectorAll('.tiptap p,.tiptap h1,.tiptap td')){const r=document.createRange();r.selectNodeContents(el);
    for(const b of r.getClientRects()){if(!b.width||b.height>60*scale)continue;const a=(b.top-top.top)/scale%1080,z=(b.bottom-top.top)/scale%1080;if(a<94||z>963||z<a)bad.push([el.textContent.slice(0,20),a,z])}}
  for(const n of document.querySelectorAll('span.page-gap')){const r=document.createRange();r.setStart(n.closest('p,h1'),0);r.setEndBefore(n);if(/\\S$/.test(r.toString()))bad.push('split word')}
  return bad.slice(0,4)}"""
KEY="""([key,data,type])=>{const el=document.querySelector('.cm-content');
  el.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
  return !el.dispatchEvent(new InputEvent('beforeinput',{data,inputType:type,bubbles:true,cancelable:true}))}"""

def exercise(page,base,ids,out):
    L=base+'/#team/coord/library'
    g=page(1200,900);g.goto(L);row=lambda t:g.locator('.library-item').filter(has_text=t)
    row('Weekly coordination agenda').wait_for(timeout=20000)
    ed=g.locator('dialog.native-editor[open]');st=ed.get_by_role('status').first;saved=lambda:expect(st).to_have_text('Saved',timeout=9000)
    tool=lambda name:ed.get_by_role('button',name=name,exact=True)
    # A colleague watches the same document
    k=page(1200,900,1);k.goto(L+'/'+ids['Weekly coordination agenda']);k.locator('.tiptap').wait_for(timeout=20000)
    g.get_by_role('link',name='Weekly coordination agenda').click();b=ed.locator('.tiptap');b.wait_for(timeout=20000)
    b.locator('p').first.click(click_count=3)
    ed.get_by_label('Font',exact=True).select_option('Georgia');ed.get_by_label('Text size in points').select_option('18');tool('Underline').click()
    tool('Text color').click();g.get_by_role('menuitem',name='Red').click()
    tool('Highlight').click();g.get_by_role('menuitem',name='Yellow').click()
    tool('Alignment').click();g.get_by_role('menuitem',name='Center').click();saved()
    style="e=>{const s=getComputedStyle(e);return [s.fontFamily.split(',')[0],s.fontSize,s.color,s.backgroundColor,getComputedStyle(e.closest('p')).textAlign]}"
    want=['Georgia','24px','rgb(179, 38, 30)','rgb(255, 242, 168)','center']
    look=b.locator('p [data-look]').first;assert look.evaluate(style)==want,look.evaluate(style)
    # Formatted text is not caught by the toolbar's menu styles: normal weight unless bold, at its own size
    weight="e=>[getComputedStyle(e).fontWeight,getComputedStyle(e).fontSize]"
    assert look.evaluate(weight)==['400','24px'],look.evaluate(weight)
    tool('Bold').click();expect(b.locator('p strong [data-look], p [data-look] strong').first).to_be_attached()
    assert b.locator('p').first.locator('[data-look]').first.evaluate("e=>getComputedStyle(e.querySelector('strong')||e).fontWeight")=='700'
    tool('Bold').click();saved()
    peer=k.locator('.tiptap [data-look]').first;expect(peer).to_have_text('Review the retreat budget.',timeout=9000);assert peer.evaluate(style)==want
    k.close();g.reload();b.wait_for(timeout=20000);assert look.evaluate(style)==want;expect(b.locator('p').first.locator('u')).to_have_count(1)
    # Changing one property of mixed text keeps the rest
    b.click();g.keyboard.press('ControlOrMeta+a');ed.get_by_label('Text size in points').select_option('11');saved()
    now=look.evaluate(style);assert abs(float(now.pop(1)[:-2])-11*4/3)<.01 and now==[want[0],*want[2:]],now
    assert b.locator('li [data-look]').first.evaluate("e=>getComputedStyle(e).fontFamily").startswith('"DM Sans"')
    b.locator('p').first.click(click_count=3);tool('Clear formatting').click();expect(b.locator('p').first.locator('[data-look]')).to_have_count(0);saved()
    # Paste from Google Docs, then a long text with a table
    b.locator('p').first.click();g.keyboard.press('End');g.keyboard.press('Enter')
    g.evaluate(PASTE,'<b style="font-weight:normal;"><p style="text-align:right"><span style="font-size:14pt;font-family:\'Times New Roman\',serif;color:#1155cc;font-weight:700">From Google</span></p><p><span style="color:#000000">next</span></p></b>')
    pasted=b.locator('[data-look]',has_text='From Google');now=pasted.evaluate(style);assert abs(float(now[1][:-2])-14*4/3)<.01 and 'Times New Roman' in now[0] and now[2]=='rgb(17, 85, 204)' and now[4]=='right',now;expect(b.locator('p')).to_have_count(6);expect(b.locator('strong')).to_have_count(1)
    g.keyboard.press('Enter')
    g.evaluate(PASTE,''.join('<p>'+f'Paragraph {i} has enough words to wrap over several lines. '*7+'</p>' for i in range(30))+'<table>'+''.join(f'<tr><td>Row {i}</td><td>Cell</td></tr>' for i in range(40))+'</table><p>End</p>')
    sheets=ed.locator('.page-sheets div');expect(sheets.nth(4)).to_be_attached();g.wait_for_timeout(600)
    assert g.evaluate(LAYOUT)==[],g.evaluate(LAYOUT)
    assert b.locator('tr:not(.page-gap) td').first.evaluate('e=>e.offsetWidth')>250
    pages=sheets.count();expect(b.locator('.page-gap')).to_have_count(pages-1);saved();g.screenshot(path=out/f'{engine}-pages.png')
    # Typing re-flows the pages without moving the caret
    b.locator('p',has_text='Paragraph 3 ').click();g.keyboard.press('Home');g.keyboard.type('Caret stays here. ');g.wait_for_timeout(300);assert g.evaluate(LAYOUT)==[]
    expect(b.locator('p',has_text='Caret stays here.')).to_have_count(1)
    if engine=='chromium':
        shown=sheets.count();g.emulate_media(media='print');pdf=g.pdf(prefer_css_page_size=True);g.emulate_media(media='screen')
        (out/'document.pdf').write_bytes(pdf);printed=len(re.findall(rb'/Type\s*/Page\b',pdf));assert printed==shown,(printed,shown);expect(sheets).to_have_count(shown)
    tool('Show pages').click();expect(b.locator('.page-gap')).to_have_count(0);expect(sheets).to_have_count(0);saved()
    ed.get_by_label('File menu').click()
    with g.expect_download() as d:tool('Word (.docx)').click()
    assert Path(d.value.path()).read_bytes()[:2]==b'PK'
    g.reload();b.wait_for(timeout=20000);expect(tool('Show pages')).to_have_attribute('aria-pressed','false');tool('Show pages').click();expect(sheets.nth(4)).to_be_attached()
    tool('Close editor').click();expect(ed).to_have_count(0)

    # A new text file
    g.get_by_role('button',name='New',exact=True).click();g.get_by_role('menuitem',name='Text file').click()
    cm=ed.locator('.cm-content');cm.wait_for(timeout=20000);title=ed.get_by_label('File name');expect(title).to_be_focused();title.fill('setup.sh');g.keyboard.press('Enter');expect(st).to_have_text('Renamed')
    expect(cm).to_be_focused()
    for name,value in {'spellcheck':'false','autocorrect':'off','autocapitalize':'off','autocomplete':'off','writingsuggestions':'false'}.items():expect(cm).to_have_attribute(name,value)
    g.keyboard.type('for f in *.md; do\necho "$f" -- done...\n');text=lambda:cm.evaluate("e=>[...e.querySelectorAll('.cm-line')].map(l=>l.textContent).join('\\n')")
    expect(cm).to_contain_text('-- done...');before=text()
    # What macOS and iOS do when they expand a shortcut or curl a quote
    assert g.evaluate(KEY,[' ','on my way','insertReplacementText']);assert text()==before
    assert g.evaluate(KEY,['"','“','insertText']);assert text()==before+'"',text()
    assert not g.evaluate(KEY,['é','é','insertText'])
    g.keyboard.press('Backspace');saved()
    g.keyboard.press('Escape');g.wait_for_timeout(150);expect(ed).to_have_count(1)
    tool('Vim keys').click();status=ed.locator('.cm-vim-panel');expect(status).to_contain_text('NORMAL')
    g.keyboard.type('ggdd');expect(cm).not_to_contain_text('for f in');g.keyboard.type('u');expect(cm).to_contain_text('for f in')
    g.keyboard.type('Oset -e');expect(status).to_contain_text('INSERT');g.keyboard.press('Escape');expect(status).to_contain_text('NORMAL')
    for _ in range(3):g.keyboard.press('Escape')
    g.wait_for_timeout(200);expect(ed).to_have_count(1);assert text().startswith('set -e\nfor f')
    g.keyboard.type('/echo');g.keyboard.press('Enter');g.keyboard.type('x');expect(cm).to_contain_text('cho "$f"');g.keyboard.type('u');g.screenshot(path=out/f'{engine}-vim.png')
    g.keyboard.type(':w');g.keyboard.press('Enter');saved();g.keyboard.type(':q');g.keyboard.press('Enter');expect(ed).to_have_count(0)
    row('setup.sh').get_by_role('button',name='Actions for').click()
    with g.expect_download() as d:g.get_by_role('menuitem',name='Download').click()
    assert d.value.suggested_filename=='setup.sh' and Path(d.value.path()).read_text()=='set -e\n'+before

    # Uploads: text opens in the editor, anything else shows its preview
    def upload(name,data):
        with g.expect_file_chooser() as fc:
            g.get_by_role('button',name='New',exact=True).click();g.get_by_role('menuitem',name='Upload files').click()
        fc.value.set_files([{'name':name,'mimeType':'text/plain','buffer':data}]);expect(row(name)).to_be_visible()
    upload('guide.md',b'# Guide\r\n\r\nSome **bold** text\r\n');upload('broken.txt',b'\xff\xfe\x00bad')
    row('guide.md').get_by_role('link').click();expect(status).to_contain_text('NORMAL',timeout=20000)
    k=page(1200,900,1);k.goto(g.url);other=k.locator('.cm-content');other.wait_for(timeout=20000)
    g.keyboard.type('GoFirst person');saved();expect(other).to_contain_text('First person',timeout=9000)
    other.click();k.keyboard.press('ControlOrMeta+Home');k.keyboard.type('Second person ');expect(cm).to_contain_text('Second person # Guide',timeout=9000);expect(cm).to_contain_text('First person')
    expect(g.locator('.peer-name')).to_have_text('Daniel Reyes',timeout=9000);k.close()
    g.keyboard.press('Escape');tool('Preview Markdown').click();expect(ed.locator('.tiptap strong')).to_have_text('bold');tool('Edit text').click();cm.wait_for()
    ed.get_by_label('File menu').click()
    with g.expect_download() as d:tool('Text file').click()
    assert Path(d.value.path()).read_bytes()==b'Second person # Guide\r\n\r\nSome **bold** text\r\nFirst person\r\n' or Path(d.value.path()).read_bytes()==b'Second person # Guide\r\n\r\nSome **bold** text\r\n\r\nFirst person',Path(d.value.path()).read_bytes()
    tool('Close editor').click();expect(ed).to_have_count(0)
    row('broken.txt').get_by_role('link').click();expect(g.locator('dialog.library-viewer[open]')).to_be_visible(timeout=9000);g.get_by_role('button',name='Close preview').click()

    # Phones start without pages, and everything stays inside the screen
    for w in(320,390):
        h=page(w,760);h.goto(L+'/'+ids['Weekly coordination agenda']);h.locator('.tiptap').wait_for(timeout=20000);expect(h.locator('.page-sheets div')).to_have_count(0)
        assert h.evaluate('()=>{const b=document.querySelector(".native-editor [data-body]");return b.scrollWidth<=b.clientWidth+1}')
        h.locator('[data-command=pages]').click();expect(h.locator('.page-sheets div').nth(4)).to_be_attached();h.wait_for_timeout(500);assert h.evaluate(LAYOUT)==[],h.evaluate(LAYOUT)
        assert h.evaluate('()=>{const b=document.querySelector(".native-editor [data-body]");return b.scrollWidth<=b.clientWidth+1}')
        h.screenshot(path=out/f'{engine}-{w}.png');h.close()
    assert not ns['errors'],ns['errors']

round_trip()
ns['main'](exercise,engine)
print(engine,'passed; screenshots in',OUT)
