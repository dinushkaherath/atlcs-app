(() => {
  const startup=document.querySelector('[data-startup-status]');
  const status=startup.querySelector('[role=status]');
  const retry=startup.querySelector('button');
  const repair=startup.querySelector('[data-startup-repair]');
  function show(message){
    status.textContent=message;
    retry.hidden=false;
    if(repair)repair.hidden=false;
  }
  // Some installed apps open the document but lose its launch fragment.
  const entry=new URL(location.href);
  if(entry.searchParams.has('acs-notification')){
    const route=entry.searchParams.get('acs-notification');
    entry.searchParams.delete('acs-notification');
    if(route.startsWith('#'))entry.hash=route;
    history.replaceState(history.state,'',entry);
  }
  const recoveryParam='acs-recovered';
  function reopen(){
    const launch=new URL(location.href);
    launch.searchParams.set(recoveryParam,'1');
    if(launch.href===location.href)location.reload();
    else location.replace(launch);
  }
  let repairing=false;
  async function retryStartup(manual){
    if(repairing)return;
    const workers=navigator.serviceWorker;
    const controller=workers?.controller;
    if(navigator.onLine===false){
      if(manual)location.reload();
      return;
    }
    repairing=true;
    retry.disabled=true;
    if(!controller){
      show('Reopening ACS…');
      reopen();
      return;
    }
    show('Checking app files…');
    const abort=new AbortController();
    const timeout=setTimeout(()=>abort.abort(),25000);
    try{
      const response=await fetch('./version.json',{cache:'no-store',signal:abort.signal});
      if(!response.ok)throw new Error('App version unavailable');
      const {version}=await response.json();
      if(typeof version!=='string'||!version)throw new Error('Invalid app version');
      const script=new URL('./sw.js',location.href);
      script.searchParams.set('v',version);
      // Always install into a fresh cache: an interrupted repair must not reuse a damaged shell.
      script.searchParams.set('repair',Date.now().toString(36));
      await new Promise((resolve,reject)=>{
        function check(){
          const worker=workers.controller;
          if(worker?.scriptURL!==script.href)return;
          if(worker.state==='activated')resolve();
          else worker.addEventListener('statechange',check,{signal:abort.signal});
        }
        abort.signal.addEventListener('abort',()=>reject(abort.signal.reason),{once:true});
        workers.addEventListener('controllerchange',check,{signal:abort.signal});
        workers.register(script.href,{updateViaCache:'none'}).then(check,reject);
      });
      if(startup.isConnected)reopen();
    }catch{
      if(manual&&startup.isConnected)location.reload();
      else show('ACS could not open. Check your connection and try again.');
    }finally{
      clearTimeout(timeout);
      abort.abort();
      repairing=false;
      retry.disabled=false;
    }
  }
  retry.onclick=()=>void retryStartup(true);
  function repairAfterFailure(){
    if(new URL(location.href).searchParams.get(recoveryParam)==='1')return;
    // The app is reopening for an account change, which cuts its own imports short.
    try{if(sessionStorage.getItem('atlcs:profile-wait')==='1')return;}catch{}
    void retryStartup(false);
  }
  const timer=setTimeout(()=>show('ACS is taking longer to open.'),5000);
  const recovering=new URL(location.href).searchParams.has(recoveryParam);
  // A fresh module URL prevents WebKit from reusing the failed app import after navigation.
  const app=import('./features/account-entry.js').then(({accountEntry})=>{
    if(accountEntry())return recovering?import('./app.js?acs-recovered='+Date.now()):import('./app.js');
  });
  app.then(()=>{
    startup.remove();
    const launch=new URL(location.href);
    if(launch.searchParams.has(recoveryParam)){
      launch.searchParams.delete(recoveryParam);
      history.replaceState(history.state,'',launch);
    }
    const fonts=document.createElement('link');
    fonts.rel='stylesheet';
    fonts.href='https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=Manrope:wght@400;500;600;700;800&display=swap';
    document.head.append(fonts);
  }).catch(error=>{
    show('ACS could not open.');
    console.error(error);
    const detail=startup.querySelector('[data-startup-error]');
    if(detail){
      // Keep the visible diagnostic free of messages, account data, and URLs.
      const kind=['SyntaxError','TypeError','ReferenceError','RangeError','AbortError','SecurityError','QuotaExceededError'].includes(error?.name)?error.name:'Error';
      const frame=String(error?.stack||'').match(/\/(?:features\/)?[a-z-]+\.js(?::[0-9]+){1,2}/i)?.[0];
      detail.textContent='Startup error: '+kind+(frame?' · '+frame:'');
      detail.hidden=false;
    }
    window.addEventListener('online',repairAfterFailure);
    repairAfterFailure();
  }).finally(()=>clearTimeout(timer));
})();
