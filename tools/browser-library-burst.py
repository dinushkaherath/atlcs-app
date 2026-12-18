"""While someone imports many files, other open Libraries load the list at most every 3 seconds, yet still show every new item;
a single change afterwards still appears at once. Optional arguments: an engine and a screenshot folder."""
import sys,tempfile,time
from pathlib import Path
engines=sys.argv[1:2] or ['chromium','webkit'];OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
src=(Path(__file__).parent/'browser-library-drive.py').read_text().split('\nfrom playwright.sync_api import expect\ndef f(')[0]
argv,sys.argv=sys.argv,sys.argv[:1];exec(src);sys.argv=argv
from playwright.sync_api import expect
OUT=Path(argv[2]) if len(argv)>2 else OUT
def f(page,base,ids,out):
    L=base+'/#team/coord/library'
    watch=page(1200);watch.goto(L);row=lambda t:watch.locator('.library-item').filter(has_text=t)
    row('Retreat budget').wait_for(timeout=20000);time.sleep(1.5)
    loads=[]
    watch.on('request',lambda r:loads.append(time.time()) if r.method=='GET' and r.url.split('?')[0].endswith('/api/staff/library') and 'google=' not in r.url else None)
    other=page(1200,t=1);other.goto(base+'/version.json')
    start=time.time()
    # Seventy-two new folders, six at a time, as an import makes them.
    other.evaluate("""async()=>{let n=0;const one=async()=>{while(n<72){const i=++n;
      const r=await fetch('/api/staff/library',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'Imported '+String(i).padStart(2,'0'),parent:null})});
      if(!r.ok)throw new Error(await r.text());await new Promise(s=>setTimeout(s,400));}};
      await Promise.all(Array.from({length:6},one));}""")
    burst=time.time()-start
    for i in (1,36,72):expect(row('Imported %02d'%i)).to_be_visible(timeout=10000)
    during=[t for t in loads if t<=start+burst+3.2]
    print('burst %.1fs, list loads %d'%(burst,len(during)),flush=True)
    assert len(during)<=burst/3+3,(burst,len(during))
    # A single change after things are quiet appears without the wait.
    time.sleep(4)
    other.evaluate("fetch('/api/staff/library',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'Single change',parent:null})})")
    t=time.time();expect(row('Single change')).to_be_visible(timeout=5000)
    assert time.time()-t<2,time.time()-t
    watch.screenshot(path=out/'library-burst.png')
    assert not errors,errors
for engine in engines:
    main(f,engine);print(engine,'Library burst refresh passed',flush=True)
