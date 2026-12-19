import {initialProfile,reloadAccount,watchAccountExpiry} from '../ui.js';

export function accountEntry(){
  if(initialProfile?.email&&initialProfile.storageId){
    // atlcs.app/signup leads here; signed-in people just get the app.
    if(location.hash==='#signup')history.replaceState(null,'',location.pathname+location.search);
    watchAccountExpiry();
    navigator.serviceWorker?.addEventListener('message',event=>{
      if(event.data?.type==='acs-offline-access'){
        let valid=false;
        try{
          const saved=JSON.parse(localStorage.getItem('atlcs:offline-profile'));
          valid=saved?.profile.storageId===initialProfile.storageId&&saved.expires>Date.now();
        }catch{}
        event.ports[0]?.postMessage(valid);
      }
    });
    navigator.serviceWorker?.ready.then(reg=>{
      reg.active?.postMessage({type:'acs-cache-account-shell'});
      if(initialProfile.staff)reg.active?.postMessage({type:'acs-cache-staff-shell'});
    }).catch(()=>{});
    document.body.removeAttribute('data-account-entry');
    return true;
  }
  const view=document.querySelector('#view');
  // A Library link opens what it shares for visitors who are not signed in, without the rest of the app.
  if(sharedRoute.test(location.hash))return sharedVisitor(view);
  view.innerHTML='<section class="account-entry panel stack"><img class="account-entry-logo" src="/assets/acs-icon.png" alt="ACS logo" width="72" height="72"><h1>Atlanta Christian Students</h1><p>New here? Choose Sign up to tell us about yourself. Making an account is optional.</p><div data-entry-form></div><small><a href="/privacy-policy.html">Privacy Policy</a> · <a href="/terms-of-service.html">Terms of Service</a></small></section>';
  const form=view.querySelector('[data-entry-form]');
  // A shared Library link sends visitors here to sign in, then back to the link.
  const destination=sessionStorage.getItem('acs:after-sign-in')??location.hash;
  sessionStorage.removeItem('acs:after-sign-in');
  // The sign-in forms load only for people who are not signed in.
  async function render(){
    const {profileAccount,renderPasswordReset}=await import('./account.js');
    if(location.hash==='#reset-password'){
      renderPasswordReset(form);
    }else{
      profileAccount(form,{name:''},()=>{
        if(location.hash==='#signup')history.replaceState(null,'',location.pathname+location.search);
        else if(location.hash==='#profile'&&destination&&destination!=='#reset-password'&&destination!=='#signup')history.replaceState(null,'',destination);
        reloadAccount();
      });
      // Shared link: atlcs.app/signup opens the Sign up form directly.
      if(location.hash==='#signup')form.querySelector('[data-mode=register]')?.click();
    }
  }
  render();
  window.addEventListener('hashchange',render);
  return false;
}

// A file link opens over the folder holding it, which for a visitor is often the top of what is shared (#files),
// and the visitor's own views stay in place too; the Worker still decides what each one may see.
const sharedRoute=/^#files(?:\/(?:s\/[A-Za-z0-9_-]{32}|[a-f0-9-]{36}|recent|starred))?$/;
function sharedVisitor(view){
  // Keep the sign-in screen's bare layout: the app's header and tabs need an account.
  document.body.setAttribute('data-account-entry','');
  view.innerHTML=`<section class="shared-visitor stack"><header class="staff-row staff-between">
    <a class="staff-row" href="/" aria-label="Atlanta Christian Students"><img src="/assets/acs-icon.png" alt="" width="36" height="36"><strong>Atlanta Christian Students</strong></a>
    <a class="button outline" href="/#profile" data-sign-in>Sign in</a></header><div data-files></div></section>`;
  const host=view.querySelector('[data-files]');
  // Signing in reloads at the same address, so the link opens with the account's own access.
  view.querySelector('[data-sign-in]').onclick=event=>{
    event.preventDefault();
    sessionStorage.setItem('acs:after-sign-in',location.hash);
    location.hash='#profile';location.reload();
  };
  const draw=()=>{
    if(!sharedRoute.test(location.hash)){location.reload();return;}
    host.firstElementChild?.dispatchEvent(new Event('panelhide'));
    const fresh=document.createElement('div');
    host.replaceChildren(fresh);
    import('./shared-files.js').then(({renderSharedFiles})=>renderSharedFiles(fresh,location.hash.slice('#files/'.length)))
      .catch(()=>{fresh.textContent='This link could not be opened. Check your connection and try again.';});
  };
  window.addEventListener('hashchange',draw);
  draw();
  return false;
}
