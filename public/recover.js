// Independent of the app module graph and intentionally outside its offline shell.
// Never unregister the worker or clear account storage, recordings, or offline data.
(function () {
  const button=document.getElementById('repair');
  const status=document.getElementById('repair-status');
  button.addEventListener('click',async function () {
    button.disabled=true;
    status.textContent='Checking connection…';
    const abort=new AbortController();
    const timeout=setTimeout(()=>abort.abort(),90000);
    try {
      const response=await fetch('/version.json',{cache:'no-store',signal:abort.signal});
      const manifest=await response.json();
      if(!response.ok||typeof manifest.version!=='string'||!manifest.version)throw new Error('Unavailable');
      status.textContent='Refreshing app files. This may take a minute…';
      const workers=navigator.serviceWorker;
      if(workers) {
        const script=new URL('/sw.js',location.href);
        script.searchParams.set('v',manifest.version);
        script.searchParams.set('repair',Date.now().toString(36));
        await new Promise((resolve,reject)=>{
          const check=()=>{
            const worker=workers.controller;
            if(worker?.scriptURL===script.href&&worker.state==='activated')resolve();
            else if(worker?.scriptURL===script.href)worker.addEventListener('statechange',check,{signal:abort.signal});
          };
          abort.signal.addEventListener('abort',()=>reject(new Error('Repair timed out')),{once:true});
          workers.addEventListener('controllerchange',check,{signal:abort.signal});
          workers.register(script.href,{updateViaCache:'none'}).then(registration=>{
            const installing=registration.installing;
            if(installing)installing.addEventListener('statechange',()=>{
              if(installing.state==='redundant')reject(new Error('Repair was not installed'));
            },{signal:abort.signal});
            check();
          },reject);
        });
      }
      status.textContent='Opening ACS…';
      const target=new URL('/',location.href);
      target.searchParams.set('acs-recovered','repair');
      target.hash='#profile';
      location.replace(target.href);
    } catch(error) {
      status.textContent='Repair could not finish. Check your connection and try again.';
      button.disabled=false;
    } finally {
      clearTimeout(timeout);
      abort.abort();
    }
  });
})();
