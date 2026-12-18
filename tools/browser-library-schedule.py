"""Two staff members build a retreat schedule. Arguments: engine (chromium or webkit), optional screenshot folder."""
from pathlib import Path
import json,re,sqlite3,sys,tempfile
from playwright.sync_api import expect
src=(Path(__file__).parent/'browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect\ndef f(')[0]
engine=sys.argv[1] if len(sys.argv)>1 else 'chromium'
out=sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp()
sys.argv=[sys.argv[0],out]
exec(src)

def f(page,base,ids,out):
    L=base+'/#team/coord/library';g=page(1280)
    g.goto(L);g.locator('.library-item').first.wait_for(timeout=20000)
    ed=g.locator('dialog.native-editor[open]');st=ed.get_by_role('status').first
    panel=ed.locator('.schedule-panel');blocks=ed.locator('.staff-block:not([data-continuation])')
    block=lambda t:blocks.filter(has_text=t)
    saved=lambda:expect(st).to_have_text('Saved',timeout=10000)
    # Create from the New menu, name it and set the dates.
    g.get_by_role('button',name='New',exact=True).click();g.get_by_role('menuitem',name='Schedule').click()
    expect(ed.get_by_label('File name')).to_be_focused(timeout=20000);g.keyboard.type('Winter retreat plan');g.keyboard.press('Enter');expect(st).to_have_text('Renamed')
    expect(ed.locator('.staff-day-heading')).to_have_text(['Day 1','Day 2','Day 3'])
    panel.get_by_label('First day').fill('2027-01-15');panel.get_by_label('First day').blur()
    expect(ed.locator('.staff-day-heading').first).to_contain_text('Friday')
    g.screenshot(path=out/'empty-schedule.png')
    def at(day,minute):
        r=ed.locator(f'[data-grid-column="{day}"]').bounding_box();return r['x']+r['width']/2,r['y']+(minute-240)*r['height']/1440
    def show(minute):
        ed.locator('.schedule-page').evaluate('(p,m)=>{const c=p.querySelector(".staff-column");p.scrollTop+=c.getBoundingClientRect().top+(m-240)*c.offsetHeight/1440-p.getBoundingClientRect().top-190}',minute)
        g.wait_for_timeout(80)
    def drag(a,b,steps=8):
        g.mouse.move(*a);g.mouse.down();g.mouse.move(*b,steps=steps);g.mouse.up()
    # Drag to add, then describe it.
    show(1080);drag(at(0,1081),at(0,1168));expect(panel.get_by_label('Name')).to_be_focused()
    g.keyboard.type('Dinner');panel.get_by_role('button',name='Meal').click();panel.get_by_label('Where').fill('Dining hall');panel.get_by_label('Who').fill('Grace')
    expect(block('Dinner')).to_contain_text('6:00 – 7:30 PM');expect(block('Dinner')).to_contain_text('Dining hall');saved()
    # Move it a day later and 30 minutes on, then resize it.
    drag(at(0,1100),at(1,1130));expect(block('Dinner')).to_contain_text('6:30 – 8:00 PM');assert block('Dinner').get_attribute('data-column')=='1'
    b=block('Dinner').bounding_box();drag((b['x']+40,b['y']+b['height']-3),(b['x']+40,at(1,1230)[1]));expect(block('Dinner')).to_contain_text('6:30 – 8:30 PM')
    # Undo and redo by keyboard, then set exact times.
    g.keyboard.press('ControlOrMeta+z');expect(block('Dinner')).to_contain_text('8:00 PM');g.keyboard.press('ControlOrMeta+Shift+z');expect(block('Dinner')).to_contain_text('8:30 PM')
    panel.get_by_label('Start').fill('17:30');panel.get_by_label('Start').blur();expect(block('Dinner')).to_contain_text('5:30 – 7:30 PM')
    panel.get_by_label('End').fill('00:30');panel.get_by_label('End').blur();expect(block('Dinner')).to_contain_text('5:30 PM – 12:30 AM')
    panel.get_by_label('End').fill('18:30');panel.get_by_label('End').blur();expect(block('Dinner')).to_contain_text('5:30 – 6:30 PM')
    # Copy to every other day. Esc leaves the activity without closing the file.
    panel.get_by_label('Copy to another day').select_option('all');expect(block('Dinner')).to_have_count(3)
    panel.get_by_label('Notes').click();g.keyboard.press('Escape');g.keyboard.press('Escape');expect(ed).to_be_visible();expect(panel.get_by_role('heading',name='Schedule')).to_be_visible()
    # Keyboard: step, nudge, group copy and paste, delete.
    block('Dinner').first.click();g.keyboard.press('ArrowRight');expect(ed.locator('.staff-block.selected')).to_have_attribute('data-column','1')
    g.keyboard.press('Alt+ArrowUp');expect(ed.locator('.staff-block.selected')).to_contain_text('5:25 – 6:25 PM')
    block('Dinner').first.click(modifiers=['Shift']);expect(panel.get_by_role('heading',name='2 selected')).to_be_visible()
    panel.get_by_role('button',name='15 min later').click();expect(block('5:45 – 6:45 PM')).to_have_count(1)
    ed.locator('.staff-block.selected').first.focus();g.keyboard.press('Delete');expect(block('Dinner')).to_have_count(1);g.keyboard.press('ControlOrMeta+z');expect(block('Dinner')).to_have_count(3);saved()
    # Day menu: insert and delete.
    ed.locator('.staff-day-heading').nth(1).click();g.screenshot(path=out/'day-menu.png');g.get_by_role('menuitem',name='Insert day after').click();expect(ed.locator('.staff-day-heading')).to_have_count(4)
    assert block('Dinner').last.get_attribute('data-column')=='3'
    ed.locator('.staff-day-heading').nth(2).click();g.get_by_role('menuitem',name='Delete day').click();expect(ed.locator('.staff-day-heading')).to_have_count(3)
    # Shortening asks first, and undo brings the activity back.
    g.keyboard.press('Escape');panel.get_by_label('Days').fill('2');panel.get_by_label('Days').blur();g.get_by_role('button',name='Shorten').click();expect(block('Dinner')).to_have_count(2)
    ed.get_by_role('button',name='Undo',exact=True).click();expect(block('Dinner')).to_have_count(3);saved()
    # A late activity continues past 4 AM and still counts as one.
    g.keyboard.press('Escape');url=g.url
    # A colleague sees it live, and both can add at once.
    h=page(1280,t=1);h.goto(url);hd=h.locator('dialog.native-editor[open]');hb=hd.locator('.staff-block:not([data-continuation])')
    expect(hb.filter(has_text='Dinner')).to_have_count(3,timeout=20000)
    hd.get_by_role('button',name='Add activity',exact=True).click();h.keyboard.type('Van pickup')
    ed.get_by_role('button',name='Add activity',exact=True).click();g.keyboard.type('Opening session')
    for d in (ed,hd):
        each=d.locator('.staff-block')
        expect(each.filter(has_text='Van pickup')).to_have_count(1,timeout=15000);expect(each.filter(has_text='Opening session')).to_have_count(1,timeout=15000)
    expect(panel.get_by_label('Name')).to_have_value('Opening session');saved()
    expect(hd.locator('.editor-marks .peer-name').first).to_be_attached(timeout=15000);h.wait_for_timeout(300);h.screenshot(path=out/'colleague.png')
    # Types: rename, recolor, remove.
    g.keyboard.press('Escape');g.keyboard.press('Escape');panel.get_by_label('Type 2 name').fill('Food');panel.get_by_label('Type 2 name').blur()
    panel.get_by_role('button',name='Add type').click();g.keyboard.type('Worship');expect(panel.get_by_label('Type 7 name')).to_have_value('Worship');saved()
    g.screenshot(path=out/'calendar.png')
    # List, CSV and print.
    ed.get_by_role('button',name='List',exact=True).click();expect(ed.locator('.schedule-row')).to_have_count(5);ed.locator('.schedule-row').first.click();expect(panel.get_by_label('Name')).to_be_visible();g.screenshot(path=out/'list.png')
    ed.get_by_label('File menu').click()
    with g.expect_download() as d: ed.locator('[data-export]').click()
    text=Path(d.value.path()).read_text();assert 'Opening session' in text and 'Friday' in text and 'Dining hall' in text,text
    ed.get_by_label('File menu').click()
    with g.expect_download() as d: ed.locator('[data-command=office]').click()
    assert Path(d.value.path()).read_bytes()[:2]==b'PK'
    g.evaluate("dispatchEvent(new Event('beforeprint'))");g.emulate_media(media='print');expect(ed.locator('.schedule-print')).to_contain_text('Winter retreat plan');expect(panel).to_be_hidden()
    if engine=='chromium':g.pdf(path=out/'schedule.pdf')
    g.evaluate("dispatchEvent(new Event('afterprint'))");g.emulate_media(media='screen')
    # The File menu prints either view from a clean tab; the browser's own print follows the view on screen.
    sheet=ed.locator('.schedule-print')
    g.context.add_init_script("window.__printed=0;Object.defineProperty(window,'print',{value:()=>window.__printed++,configurable:true})")
    for name,kind,text in(('Print calendar or save PDF','calendar','5:45 – 6:45 PM · Dining hall · Grace'),('Print list or save PDF','list','Winter retreat plan')):
        ed.get_by_label('File menu').click()
        with g.context.expect_page() as p:ed.get_by_role('button',name=name).click()
        t=p.value
        for _ in range(60):
            if t.evaluate('window.__printed')==1:break
            t.wait_for_timeout(200)
        assert t.evaluate('window.__printed')==1
        printed=t.locator('.library-print .schedule-print');expect(printed).to_have_attribute('data-print',kind);expect(printed).to_contain_text(text)
        if kind=='calendar':expect(printed.locator('.schedule-sheet-grid p')).to_have_count(5);t.screenshot(path=out/'print-tab-calendar.png')
        t.close()
    g.evaluate("dispatchEvent(new Event('beforeprint'))");expect(sheet).to_have_attribute('data-print','list');g.evaluate("dispatchEvent(new Event('afterprint'))")
    # Reload keeps the file and the chosen view. Version history opens read-only.
    g.reload();expect(ed.locator('.schedule-row')).to_have_count(5,timeout=20000);ed.get_by_role('button',name='Calendar',exact=True).click()
    ed.get_by_label('File menu').click();ed.get_by_role('button',name='Version history').click();g.get_by_role('button',name='View',exact=True).first.click()
    old=g.locator('dialog.native-editor[open]').last;expect(old.get_by_role('button',name='List',exact=True)).to_have_attribute('aria-pressed','true',timeout=10000);expect(old.locator('.schedule-panel')).to_have_count(0)
    old.get_by_role('button',name='Calendar',exact=True).click();expect(old.locator('.staff-grid')).to_be_visible();expect(old.locator('.staff-resize')).to_have_count(0);old.get_by_role('button',name='Close editor').click();g.keyboard.press('Escape');expect(ed).to_have_count(1)
    g.get_by_role('button',name='Close editor').click();expect(ed).to_have_count(0)
    row=g.locator('.library-item').filter(has_text='Winter retreat plan');row.get_by_role('button',name='Actions').click();g.get_by_role('menuitem',name='Make a copy').click();expect(g.locator('.library-item').filter(has_text='Winter retreat plan')).to_have_count(2)
    h.get_by_role('button',name='Close editor').click()
    # Printed calendars: a full weekend, and sixteen days over three pages.
    def item(day,start,minutes,title,kind='meeting',where='',who='',note=''):return {'day':day,'start':start,'end':start+minutes,'category':kind,'title':title,'where':where,'who':who,'note':note}
    daily=[(450,30,'Morning revival','meeting'),(480,60,'Breakfast','meal'),(540,15,'Announcements','meeting'),(555,90,'Session one: The all-inclusive Christ','meeting'),(645,5,'Group photo','activity'),(650,40,'Small groups','meeting'),(720,60,'Lunch','meal'),(780,180,'Hike and free time','activity'),(780,120,'Service team setup','setup'),(1080,60,'Dinner','meal'),(1170,90,'Session two','meeting'),(1380,120,'Late drive home','travel')]
    for days,pages in ((3,1),(16,3)):
        rows=[item(d,s,n,t,k,'Main hall','Grace','Bring a Bible, a notebook and a pen.') for d in range(days) for s,n,t,k in daily]
        key=g.evaluate('''async({days,rows})=>{const send=async(path,method,body)=>{const r=await fetch('/api/staff/library'+path,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)});if(!r.ok)throw new Error(r.status+await r.text());return r.json();};
          const {newSchedule}=await import('/schedule-calc.js'),{id}=await send('','POST',{name:'Printed '+days,kind:'schedule'});
          await send('/'+id,'PATCH',{revision:0,content:{...newSchedule(),start:'2027-01-15',days,entries:Object.fromEntries(rows.map((row,i)=>['r'+i,row]))}});return id;}''',{'days':days,'rows':rows})
        g.goto(L+'/'+key);expect(ed.locator('.schedule-page')).to_be_visible(timeout=20000)
        ed.get_by_role('button',name='Calendar',exact=True).click();g.evaluate("dispatchEvent(new Event('beforeprint'))");g.emulate_media(media='print');g.set_viewport_size({'width':979,'height':739})
        sheets=ed.locator('.schedule-sheet');expect(sheets).to_have_count(pages)
        assert sheets.evaluate_all('s=>s.every(x=>x.getBoundingClientRect().height<=739&&x.scrollWidth<=x.clientWidth+1)')
        # Every activity shows at least its name on a whole line.
        bad=ed.locator('.schedule-sheet-grid p').evaluate_all('''all=>all.filter(p=>{const b=p.parentElement.getBoundingClientRect(),r=p.getBoundingClientRect();return r.height>b.height+1.5||r.height<5}).map(p=>p.innerText+' '+p.getBoundingClientRect().height+'/'+p.parentElement.getBoundingClientRect().height)''');assert not bad,bad[:5]
        g.screenshot(path=out/f'print-{days}.png')
        if engine=='chromium':
            g.pdf(path=out/f'calendar-{days}.pdf',prefer_css_page_size=True)
            data=(out/f'calendar-{days}.pdf').read_bytes();assert len(re.findall(rb'/Type\s*/Page\b',data))==pages;assert b'/MediaBox [0 0 792 612]' in data
        g.emulate_media(media='screen');g.set_viewport_size({'width':1280,'height':850});g.get_by_role('button',name='Close editor').click()
    # Two weekends: a second set of days leaves the week between them out.
    g.goto(L);g.locator('.library-item').first.wait_for(timeout=20000);g.get_by_role('button',name='New',exact=True).click();g.get_by_role('menuitem',name='Schedule').click()
    expect(ed.get_by_label('File name')).to_be_focused(timeout=20000);g.keyboard.type('Two weekends');g.keyboard.press('Enter');expect(st).to_have_text('Renamed')
    heads=ed.locator('.staff-day-heading');sets=panel.locator('[data-set]')
    panel.get_by_role('button',name='Add another set of days').click();expect(heads).to_have_text(['Day 1','Day 2','Day 3','Day 8','Day 9','Day 10'])
    expect(sets.nth(1).get_by_label('Starts on day')).to_have_value('8')
    panel.get_by_label('First day').first.fill('2027-01-15');panel.get_by_label('First day').first.blur()
    expect(heads.nth(3)).to_contain_text('01/22');expect(ed.locator('.staff-column.after-gap')).to_have_count(1)
    sets.nth(1).get_by_label('First day').fill('2027-01-29');sets.nth(1).get_by_label('First day').blur();expect(heads.nth(3)).to_contain_text('01/29')
    sets.nth(1).get_by_label('First day').fill('2027-01-16');sets.nth(1).get_by_label('First day').blur();expect(st).to_contain_text('overlap');expect(heads.nth(3)).to_contain_text('01/29')
    sets.nth(1).get_by_label('First day').fill('2027-01-22');sets.nth(1).get_by_label('First day').blur();sets.nth(1).get_by_label('Days').fill('2');sets.nth(1).get_by_label('Days').blur();expect(heads).to_have_count(5)
    show(600);drag(at(2,600),at(2,655));g.keyboard.type('Closing meeting')
    drag(at(2,620),at(3,620));assert block('Closing').get_attribute('data-column')=='3';expect(ed.locator('.staff-block.selected')).to_have_count(1)
    expect(panel.locator('[data-part=day]').locator('option:checked')).to_contain_text('January 22')
    g.keyboard.press('Escape');g.keyboard.press('Escape')
    heads.nth(1).click();g.get_by_role('menuitem',name='Skip this day').click();expect(heads).to_have_count(4);expect(heads.nth(1)).to_contain_text('01/17');expect(sets).to_have_count(3)
    g.keyboard.press('ControlOrMeta+z');expect(heads).to_have_count(5);saved()
    # A second schedule starts with a copy, beside the first.
    show(600);total=blocks.count();panel.get_by_role('button',name='Add a second schedule').click();dialog=g.get_by_role('dialog',name='Add a schedule')
    dialog.get_by_label('Name for the current schedule').fill('Brothers');dialog.get_by_label('Name for the new schedule').fill('Sisters');g.screenshot(path=out/'add-schedule.png');dialog.get_by_role('button',name='Add',exact=True).click()
    tracks=ed.locator('.schedule-track-head');expect(tracks).to_have_count(10);expect(heads).to_have_count(5);expect(blocks).to_have_count(total*2)
    # Drag between schedules, share one with everyone, then split the space when another overlaps it.
    show(700);drag(at(0,700),at(0,755));g.keyboard.type('Hike');expect(panel.locator('[data-part=track]').locator('option:checked')).to_have_text('Brothers')
    drag(at(0,720),at(1,720));expect(panel.locator('[data-part=track]').locator('option:checked')).to_have_text('Sisters');assert block('Hike').get_attribute('data-column')=='1'
    panel.locator('[data-part=track]').select_option('');expect(block('Hike')).to_have_count(1);w=block('Hike').bounding_box()['width'];assert w>1.9*ed.locator('[data-grid-column="0"]').bounding_box()['width'],w
    # Holding the far half of a shared activity moves it by whole days.
    x,y=at(1,720);drag((x,y),(at(3,720)[0],y));assert block('Hike').get_attribute('data-column')=='2'
    x,y=at(3,720);drag((x,y),(at(1,720)[0],y));assert block('Hike').get_attribute('data-column')=='0'
    g.keyboard.press('Escape');g.keyboard.press('Escape');drag(at(1,765),at(1,800));g.keyboard.type('Sisters’ tea')
    expect(block('Hike')).to_have_count(1);panel.get_by_label('Start').fill('12:00');panel.get_by_label('Start').blur();expect(block('Hike')).to_have_count(2)
    ed.get_by_role('button',name='Undo',exact=True).click();expect(block('Hike')).to_have_count(1)
    block('Hike').click();g.keyboard.press('ArrowRight');expect(ed.locator('.staff-block.selected')).not_to_contain_text('Hike')
    g.keyboard.press('Escape');g.keyboard.press('Escape');saved();g.screenshot(path=out/'side-by-side.png')
    # A colleague sees where this person is working, in the right schedule.
    h=page(1280,t=1);h.goto(g.url);hd=h.locator('dialog.native-editor[open]');expect(hd.locator('.schedule-track-head')).to_have_count(10,timeout=20000)
    block('tea').click();expect(hd.locator('.editor-marks .peer-name').first).to_be_attached(timeout=15000);h.wait_for_timeout(300)
    mark=hd.locator('.editor-marks .peer-range').first.bounding_box();column=hd.locator('[data-grid-column="1"]').bounding_box();assert abs(mark['x']-column['x'])<4 and abs(mark['width']-column['width'])<6,(mark,column)
    h.context.close();g.keyboard.press('Escape');g.keyboard.press('Escape')
    # Copy a day across, show one schedule alone, print it.
    tracks.nth(1).click();g.screenshot(path=out/'schedule-menu.png');g.get_by_role('menuitem',name='Copy this day to Brothers').click();expect(block('tea')).to_have_count(2);g.keyboard.press('ControlOrMeta+z');expect(block('tea')).to_have_count(1)
    filters=ed.get_by_role('group',name='Show',exact=True);filters.get_by_role('button',name='Brothers').click();expect(tracks).to_have_count(0);expect(block('tea')).to_have_count(0);expect(block('Hike')).to_have_count(1)
    g.evaluate("dispatchEvent(new Event('beforeprint'))");expect(sheet.locator('h1')).to_have_text('Two weekends · Brothers');expect(sheet).not_to_contain_text('tea');g.evaluate("dispatchEvent(new Event('afterprint'))")
    filters.get_by_role('button',name='All',exact=True).click();g.evaluate("dispatchEvent(new Event('beforeprint'))");g.emulate_media(media='print');g.set_viewport_size({'width':979,'height':739});expect(ed.locator('.schedule-sheet')).to_have_count(2);expect(ed.locator('.schedule-sheet em')).to_have_count(10)
    assert ed.locator('.schedule-sheet').evaluate_all('s=>s.every(x=>x.getBoundingClientRect().height<=716&&x.scrollWidth<=x.clientWidth+1)')
    if engine=='chromium':
        g.pdf(path=out/'side-by-side.pdf',prefer_css_page_size=True);assert len(re.findall(rb'/Type\s*/Page\b',(out/'side-by-side.pdf').read_bytes()))==2
    g.emulate_media(media='screen');g.set_viewport_size({'width':1280,'height':850})
    ed.get_by_role('button',name='List',exact=True).click();expect(ed.locator('.schedule-tag').filter(has_text='Sisters').first).to_be_visible();g.screenshot(path=out/'side-list.png')
    ed.get_by_label('File menu').click()
    with g.expect_download() as d: ed.locator('[data-export]').click()
    text=Path(d.value.path()).read_text();assert 'Schedule' in text.splitlines()[0] and 'Sisters' in text and 'All' in text,text
    ed.get_by_role('button',name='Calendar',exact=True).click()
    # Removing a schedule asks first. Undo brings it back. A third can be added.
    panel.get_by_role('button',name='Remove Sisters').click();g.get_by_role('button',name='Remove schedule').click();expect(tracks).to_have_count(0);expect(block('tea')).to_have_count(0)
    ed.get_by_role('button',name='Undo',exact=True).click();expect(tracks).to_have_count(10);expect(block('tea')).to_have_count(1);g.keyboard.press('Escape')
    panel.get_by_role('button',name='Add schedule').click();dialog.get_by_role('button',name='Add',exact=True).click();expect(tracks).to_have_count(15);panel.get_by_label('Schedule 3 name').fill('Children');expect(tracks.nth(2)).to_have_text('Children');saved()
    g.reload();expect(tracks).to_have_count(15,timeout=20000);expect(tracks.nth(2)).to_have_text('Children');g.screenshot(path=out/'three.png');side=g.url
    for width in (320,390):
        m=page(width,700,has_touch=True,**({'is_mobile':True} if engine=='chromium' else {}));m.goto(side);md=m.locator('dialog.native-editor[open]')
        expect(md.locator('.staff-column')).to_have_count(3,timeout=20000);expect(md.locator('[data-day-tab]')).to_have_count(5);assert md.evaluate('d=>d.scrollWidth<=d.clientWidth+1')
        assert md.locator('.staff-grid-overflow').evaluate('d=>d.scrollWidth<=d.clientWidth+1');m.screenshot(path=out/f'phone-side-{width}.png')
        md.get_by_role('button',name='Sisters',exact=True).tap();expect(md.locator('.staff-column')).to_have_count(1)
        md.get_by_role('button',name='Dates, schedules and types').tap();expect(md.get_by_role('button',name='Add another set of days')).to_be_visible();m.screenshot(path=out/f'phone-options-{width}.png');m.context.close()
    g.get_by_role('button',name='Close editor').click()
    # Phone: one day at a time, hold to add, swipe between days.
    for width in (320,390):
        m=page(width,700,has_touch=True,**({'is_mobile':True} if engine=='chromium' else {}));m.goto(url);md=m.locator('dialog.native-editor[open]')
        expect(md.locator('[data-day-tab]')).to_have_count(3,timeout=20000);expect(md.locator('.staff-column')).to_have_count(1)
        assert md.evaluate('d=>d.scrollWidth<=d.clientWidth+1')
        md.locator('[data-day-tab="1"]').tap();expect(md.locator('.staff-column')).to_have_attribute('data-grid-column','1')
        md.get_by_role('button',name='Add activity',exact=True).tap();mp=md.locator('.schedule-panel');mp.get_by_label('Name').fill(f'Hike {width}');m.wait_for_timeout(200);m.screenshot(path=out/f'phone-{width}.png')
        assert md.locator('.staff-block.selected').evaluate('b=>{const r=b.getBoundingClientRect(),p=b.closest(".schedule-page").getBoundingClientRect();return r.top<p.bottom&&r.bottom>p.top}')
        mp.get_by_text('More details').tap();expect(mp.get_by_label('Where')).to_be_visible();mp.get_by_role('button',name='Done').tap();expect(mp).to_be_hidden()
        expect(md.get_by_role('status').first).to_have_text('Saved',timeout=10000)
        if engine=='chromium':
            # A held touch adds where the finger started.
            c=m.context.new_cdp_session(m);r=md.locator('.schedule-page').bounding_box();x,y=r['x']+r['width']*.6,r['y']+r['height']*.7
            hit=m.evaluate('([x,y])=>document.elementFromPoint(x,y).className',[x,y]);assert 'staff-column' in hit,hit
            before=md.locator('.staff-block').count()
            c.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':x,'y':y}]});m.wait_for_timeout(550)
            c.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':x,'y':y+50}]});c.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]})
            expect(md.locator('.staff-block')).to_have_count(before+1);mp.get_by_role('button',name='Delete activity').tap();expect(md.locator('.staff-block')).to_have_count(before)
        m.context.close()
    assert not errors,errors
main(f,engine)
print(engine,'Library schedule passed',flush=True)
