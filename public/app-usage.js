import {usagePage,usagePages} from './usage-pages.js';

const prefix='acs-usage-event:';
let flushing=false,timer,backoff=0;
function schedule(delay){
  if(!timer)timer=setTimeout(()=>{timer=null;void flush();},delay);
}
function queuedKeys(){
  return Object.keys(localStorage).filter(key=>key.startsWith(prefix)).sort();
}
async function flush(){
  if(flushing||navigator.onLine===false)return;
  flushing=true;
  try{
    const keys=queuedKeys().slice(0,40);
    if(!keys.length)return;
    let device=localStorage.getItem('acs-usage-device');
    if(!device){device=crypto.randomUUID();localStorage.setItem('acs-usage-device',device);}
    const events=keys.map(key=>JSON.parse(localStorage.getItem(key))).filter(Boolean);
    if(!events.length)return;
    const res=await fetch('/api/app-usage',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({device,events}),keepalive:true});
    if(!res.ok)throw new Error();
    keys.forEach(key=>localStorage.removeItem(key));
    backoff=0;
    if(queuedKeys().length)schedule(100);
  }catch{backoff=Math.min(300000,Math.max(10000,2*backoff));schedule(backoff);}
  finally{flushing=false;}
}
export function trackUsage(page,action='visit'){
  if(!usagePages.has(page)||typeof window==='undefined')return;
  try{
    const id=crypto.randomUUID(),time=Date.now();
    const keys=queuedKeys();
    if(keys.length>=1500)localStorage.removeItem(keys[0]);
    localStorage.setItem(prefix+time+'-'+id,JSON.stringify({id,time,page,action}));
    schedule(backoff||1200);
  }catch{/* Storage can be disabled by the browser. */}
}

// Time from opening the app to its first page, sent with the usage queue (no page, browser or account).
// Launches that started in the background are left out: their time measures nothing.
let launchHidden=typeof document!=='undefined'&&document.visibilityState!=='visible',launchRecorded=false;
if(typeof document!=='undefined')document.addEventListener('visibilitychange',()=>{if(document.hidden)launchHidden=true;},{once:true});
export function recordLaunch(){
  if(launchRecorded||launchHidden||typeof performance==='undefined')return;
  launchRecorded=true;
  const launch=Math.round(performance.now());
  if(launch>120000)return;
  try{
    const id=crypto.randomUUID(),time=Date.now();
    const kind=navigator.serviceWorker?.controller?'cached':'first';
    localStorage.setItem(prefix+time+'-'+id,JSON.stringify({id,time,launch,kind}));
    schedule(backoff||1200);
  }catch{/* Storage can be disabled by the browser. */}
}

let resetLinks=()=>{};
let pendingPage;
export function trackPage(page,part){
  pendingPage=usagePage(page,part);
  resetLinks();
  if(!document.hidden){trackUsage(pendingPage);pendingPage=null;}
}
export function startUsage(){
  addEventListener('online',()=>schedule(0));
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden&&pendingPage){trackUsage(pendingPage);pendingPage=null;}
    schedule(0);
  });
  schedule(1000);
  if(!window.IntersectionObserver)return;
  let seen=new Set();
  const target=link=>{
    const [page,...parts]=(link.getAttribute('href')??'').slice(1).split('/');
    return usagePage(page,parts.join('/'));
  };
  const visible=new Set();
  const recordVisible=()=>{
    if(document.hidden)return;
    for(const link of visible){
      if(!link.isConnected||link.closest('[hidden],[inert]'))continue;
      const page=target(link);
      if(page&&!seen.has(page)){seen.add(page);trackUsage(page,'shown');}
    }
  };
  const observer=new IntersectionObserver(entries=>{
    for(const e of entries){
      if(e.isIntersecting&&e.intersectionRatio>=0.5)visible.add(e.target);
      else visible.delete(e.target);
    }
    recordVisible();
  },{threshold:0.5});
  resetLinks=()=>{seen=new Set();requestAnimationFrame(recordVisible);};
  document.addEventListener('visibilitychange',recordVisible);
  const selector='a[href^="#"]';
  function observe(node,add){
    if(node.nodeType!==1)return;
    const update=link=>{
      if(add)observer.observe(link);
      else{observer.unobserve(link);visible.delete(link);}
    };
    if(node.matches(selector))update(node);
    node.querySelectorAll(selector).forEach(update);
  }
  observe(document.body,true);
  new MutationObserver(records=>{
    for(const record of records){
      record.removedNodes.forEach(node=>observe(node,false));
      record.addedNodes.forEach(node=>observe(node,true));
      if(record.type==='attributes'&&record.target.matches(selector)){
        observer.observe(record.target);
        if(visible.has(record.target))recordVisible();
      }
    }
  }).observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['href']});
  document.addEventListener('click',event=>{
    const link=event.target.closest?.(selector);
    if(link)trackUsage(target(link),'opened');
  },true);
}
