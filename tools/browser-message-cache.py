"""Verify cached chat photos are reused online in an isolated, disposable preview."""
import base64, hashlib, os, re, sqlite3, time
from urllib.parse import urlsplit
from uuid import uuid4
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
base=os.environ['ATLCS_TEST_URL'].rstrip('/')
assert urlsplit(base).hostname in {'127.0.0.1','localhost'}
dbpath=os.environ['ATLCS_PREVIEW_DB']
db=sqlite3.connect(dbpath)
now=int(time.time()*1000)
def member(name):
    user=str(uuid4())
    db.execute('INSERT INTO accounts VALUES (?,?,?,?)',(user,user+'@example.test','fixture','fixture'))
    db.execute('INSERT INTO profiles(user_id,name) VALUES (?,?)',(user,name))
    db.execute('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)',(user,now))
    token=base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip('=')
    digest=base64.urlsafe_b64encode(hashlib.sha256(token.encode()).digest()).decode().rstrip('=')
    db.execute('INSERT INTO account_sessions VALUES (?,?,?)',(digest,user,now+3600000))
    return user,token
user, token=member('Cache reader')
peer,_=member('Cache peer')
thread=str(uuid4())
db.execute('INSERT INTO direct_conversations(id,first_user,second_user) VALUES (?,?,?)',(thread,*sorted([user,peer])))
key=str(uuid4())+'.png'
photo=Path('public/assets/acs-icon.png').read_bytes()
Path(dbpath+'.reels',key).write_bytes(photo)
db.execute('INSERT INTO direct_messages(conversation_id,sender_id,body,created,attachment_key,attachment_mime,attachment_size) VALUES (?,?,?,?,?,?,?)',(thread,peer,'Photo',now,key,'image/png',len(photo)))
db.commit()
with sync_playwright() as p:
    for engine in ['chromium','webkit']:
        b=getattr(p,engine).launch()
        c=b.new_context(viewport={'width':390,'height':844})
        c.add_cookies([{'name':'acs_account','value':token,'url':base}])
        c.add_init_script(f"""localStorage.setItem('atlcs:welcome-guide-seen','1');localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:account:{user}:chat-attachment-storage',JSON.stringify('all'));""")
        page=c.new_page()
        requests=[]
        page.on('request',lambda req:requests.append(req.url) if '/attachment?message=' in req.url else None)
        page.goto(base+'/#direct-message/'+thread)
        img=page.locator('img.dm-image')
        expect(img).to_have_attribute('src',re.compile('^blob:'))
        page.wait_for_function('document.querySelector("img.dm-image").naturalWidth>0')
        assert len(requests)==1,requests
        page.goto(base+'/#messages')
        expect(page.get_by_role('link',name='Message admins')).to_be_visible()
        incoming='New message '+engine
        db.execute('INSERT INTO direct_messages(conversation_id,sender_id,body,created) VALUES (?,?,?,?)',(thread,peer,incoming,int(time.time()*1000)))
        db.commit()
        page.goto(base+'/#direct-message/'+thread)
        expect(page.get_by_text(incoming,exact=True)).to_be_visible()
        expect(img).to_have_attribute('src',re.compile('^blob:'))
        page.wait_for_function('document.querySelector("img.dm-image").naturalWidth>0')
        assert len(requests)==1,requests
        page.goto(base+'/#messages')
        expect(page.get_by_role('link',name='Message admins')).to_be_visible()
        page.goto(base+'/#direct-message/'+thread)
        expect(img).to_have_attribute('src',re.compile('^blob:'))
        page.wait_for_function('document.querySelector("img.dm-image").naturalWidth>0')
        assert len(requests)==1,requests
        print(engine,'attachment fetched once and reused on unchanged and updated reopens')
        b.close()
