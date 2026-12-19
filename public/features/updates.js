import {hasUnsavedInput} from './forms.js';
import {uploadsRunning} from './uploads.js';
import {requestJSON,workRunning} from '../api.js';
const readVersion=()=>requestJSON('version.json',{cache:'no-store'},10000).then(({version})=>{
  if (typeof version!=='string'||!version) throw new Error('Invalid app version');
  return version;
});
const workerScript=version=>new URL('./sw.js?v='+encodeURIComponent(version),location.href).href;
const updateDeferred=()=>hasUnsavedInput()||uploadsRunning()||workRunning()||Boolean(document.querySelector('.morning-revival[open], [data-sign-in-push-prompt][open]'));
let runningVersion,pending,reloading=false;

function installedVersion() {
  const script=navigator.serviceWorker?.controller?.scriptURL;
  return script?new URL(script).searchParams.get('v'):null;
}
async function activateWorker(workers,script) {
  await workers.register(script);
  if(!workers.controller)return;
  await new Promise((resolve,reject)=>{
    const listener=new AbortController();
    const timeout=setTimeout(()=>{
      listener.abort();
      reject(new Error('The new service worker did not activate.'));
    },25000);
    function check() {
      const worker=workers.controller;
      if(worker?.scriptURL!==script)return;
      if(worker.state!=='activated'){
        worker.addEventListener('statechange',check,{signal:listener.signal});
        return;
      }
      clearTimeout(timeout);
      listener.abort();
      resolve();
    }
    workers.addEventListener('controllerchange',check,{signal:listener.signal});
    check();
  });
}
function reloadIfUpdated() {
  if (reloading) return Promise.resolve(true);
  pending??=(async()=>{
    const loaded=runningVersion??installedVersion();
    const available=await readVersion();
    if (!loaded||loaded===available) {
      runningVersion=available;
      return false;
    }
    if (updateDeferred()) return null;
    if (navigator.serviceWorker) await activateWorker(navigator.serviceWorker,workerScript(available));
    if (updateDeferred()) return null;
    reloading=true;
    const launch=new URL(location.href);
    launch.searchParams.set('acs-recovered','update');
    location.replace(launch);
    return true;
  })().finally(()=>{pending=null;});
  return pending;
}
export async function checkForUpdateWithStatus(report) {
  report('Checking for updates…');
  try {
    const updated=await reloadIfUpdated();
    report(updated===null?'Update available. Save your changes and let downloads and uploads finish, then check again.':updated?'Update found. Reloading…':'You’re up to date.');
  } catch {
    report('Could not check for updates. Try again in a moment.');
  }
}
export async function checkForUpdate(event,view) {
  const button=event.currentTarget;
  const status=view.querySelector('[data-update-status]');
  button.disabled=true;
  try {await checkForUpdateWithStatus(message=>{status.textContent=message;});}
  finally {button.disabled=false;}
}
export function startAppUpdates() {
  let setup;
  const check=()=>reloadIfUpdated().then(updated=>{
    const workers=navigator.serviceWorker;
    if (updated===false&&workers) {
      setup??=(async()=>{
        const registration=installedVersion()===runningVersion?await workers.getRegistration():await workers.register(workerScript(runningVersion));
        if(!registration)throw new Error('Service worker registration unavailable.');
        const {syncPushSubscription}=await import('./notifications.js');
        return syncPushSubscription(registration);
      })().catch(()=>{setup=null;});
      return setup;
    }
  }).catch(()=>{});
  void check();
  const checkWhenVisible=()=>{if (!document.hidden) check();};
  document.addEventListener('visibilitychange',checkWhenVisible);
  window.addEventListener('focus',checkWhenVisible);
  window.addEventListener('online',checkWhenVisible);
  // A deferred update installs once the last download or upload holding it ends.
  window.addEventListener('acs-work-idle',checkWhenVisible);
  window.addEventListener('pageshow',event=>{if (event.persisted) checkWhenVisible();});
}
