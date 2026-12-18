import {applyAccountPreference,preferenceForSync,syncEnabled,setSyncEnabled,syncStatus} from '../preference-sync.js';
import {addPasswordToggle,initialProfile,confirmAction,promptAction,signalAccountChange,preferenceKeys,esc, heading, linkButton, empty, icon, notice, put, clearDeviceData, forgetDeviceAccount, legacyPreferences, importLegacyPreferences} from '../ui.js';
import {api} from '../api.js';
import {bindCommunityAccess} from './community-common.js';
import {requestGuestReadingImport} from './reading-storage.js';
import {requestSignInPushPrompt} from './notifications.js';
import {renderSignup} from './signup.js';

import {jsonRequest,bindForm,clearInputProtection,hasUnsavedInput,protectInput} from './forms.js';

export function profileAccount(target,profile,onChange) {
  if (profile.email) {
    target.innerHTML='<form class="account-out"><div class="section-head"><h2>Account</h2>'+
      '<button class="button outline" type="submit">Sign out</button></div>'+
      '<p class="account-email">'+esc(profile.email)+'</p><p role="status"></p></form>';
    bindForm(target.querySelector('form'),async()=>{
      if (hasUnsavedInput()&&!await confirmAction('Sign out and discard unsaved changes?',{label:'Sign out',danger:true})) return;
      await api('auth/sign-out',jsonRequest('POST'));
      await forgetDeviceAccount();
      clearInputProtection();
      signalAccountChange();
      onChange();
    });
    const access=document.createElement('section');access.className='panel v2-form';
    access.innerHTML='<h3>Community access</h3><p data-access-state role="status">Checking access…</p><button class="button primary" type="button" data-access-request hidden>Request community access</button><button class="button outline" data-access-refresh type="button" hidden>Check status</button>';
    target.append(access);
    void bindCommunityAccess(access,{requestMessage:'Request access to Small Groups, Messages, and Glimmers.',approved:profile.admin||profile.communityApproved});
    const sync=document.createElement('section');sync.className='panel v2-form';sync.innerHTML='<h3>Personal settings across devices</h3><p>Compare device and account settings before copying. Each category is protected against simultaneous account changes.</p><button class="button outline" data-compare>Compare settings</button><div data-comparison></div><p role="status"></p>';const syncDetails=document.createElement('details');syncDetails.className='profile-disclosure';syncDetails.innerHTML='<summary>Device sync and preferences</summary>';target.append(syncDetails);syncDetails.append(sync);
    const auto=document.createElement('div');auto.innerHTML='<label class="check-label"><input type="checkbox"> Automatically sync personal settings on this device</label><p class="muted">Changes upload automatically; account updates apply on reload. Conflicts require review.</p><p data-auto-status role="status"></p><button class="button outline" type="button">Reload and sync</button>';sync.before(auto);const toggle=auto.querySelector('input');toggle.checked=syncEnabled();toggle.onchange=()=>{if(!setSyncEnabled(toggle.checked))toggle.checked=syncEnabled();};auto.querySelector('button').onclick=()=>location.reload();const refreshStatus=()=>{if(auto.isConnected)auto.querySelector('[data-auto-status]').textContent=syncEnabled()?syncStatus():'Automatic sync is off.';else window.removeEventListener('acs-sync-status',refreshStatus);};window.addEventListener('acs-sync-status',refreshStatus);toggle.addEventListener('change',refreshStatus);refreshStatus();
    const keys=preferenceKeys;
    const labels={theme:'Appearance',bible:'Bible position','bible-size':'Bible text size','bible-positions':'Chapter positions','read-chapters':'Completed chapters','verse-tools':'Verse notes and highlights','song-favorites':'Favorite songs','song-chords':'Show chords','media-favorites':'Favorite recordings','media-bookmarks':'Media bookmarks',playback:'Playback progress','playback-rate':'Playback speed'};
    const status=sync.querySelector('[role=status]'), comparison=sync.querySelector('[data-comparison]');
    let snapshot;
    async function compare(){snapshot=await api('personal-preferences');comparison.replaceChildren();keys.forEach(k=>{const local=preferenceForSync(k), remote=Object.hasOwn(snapshot.preferences,k)?snapshot.preferences[k]:null;if(JSON.stringify(local)===JSON.stringify(remote))return;const row=document.createElement('div');row.className='panel';row.innerHTML='<h3>'+esc(labels[k]||k)+'</h3><p class="muted">'+(local===null?'No device copy':'Device copy available')+' · '+(remote===null?'No account copy':'Account copy available')+'</p><details><summary>Inspect both copies</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere">'+esc('Device: '+JSON.stringify(local,null,2)+'\nAccount: '+JSON.stringify(remote,null,2))+'</pre></details><div class="type-actions">'+(local!==null?'<button class="button outline" data-key="'+k+'" data-direction="save">Use device copy</button>':'')+(remote!==null?'<button class="button outline" data-key="'+k+'" data-direction="load">Use account copy</button>':'')+'</div>';comparison.append(row);});if(!comparison.childElementCount)comparison.textContent='All settings match.';}
    sync.onclick=async e=>{const b=e.target.closest('button');if(!b)return;const buttons=[...sync.querySelectorAll('button')];buttons.forEach(x=>x.disabled=true);status.textContent='';try{if(b.hasAttribute('data-compare')){await compare();return;}const k=b.dataset.key;if(!snapshot||!keys.includes(k))return;if(b.dataset.direction==='save'){if(!await confirmAction('Replace the account copy of this category with the device copy?'))return;const body={value:preferenceForSync(k),revision:snapshot.revisions[k]??0};if(new TextEncoder().encode(JSON.stringify(body)).length>7000)throw new Error('This category exceeds the sync limit.');await api('personal-preferences/'+k,jsonRequest('POST',body));status.textContent='Category saved.';await compare();}else{if(!await confirmAction('Replace this device category with the account copy?'))return;const fresh=await api('personal-preferences');if(fresh.revisions[k]!==snapshot.revisions[k]){await compare();throw new Error('Account copy changed. Review it again.');}if(!applyAccountPreference(k,fresh.preferences[k],true))throw new Error('Local storage is full.');put('sync-base:'+k,{value:fresh.preferences[k],revision:fresh.revisions[k]});location.reload();}}catch(error){status.textContent=error.message;}finally{buttons.forEach(x=>x.disabled=false);}};
    if(Object.keys(legacyPreferences()).length){const legacy=document.createElement('section');legacy.className='panel v2-form';legacy.innerHTML='<h3>Recover settings from an older version</h3><p>Older device settings are not linked to an account. Import only if these are yours. Existing account-specific categories will not be replaced.</p><button class="button outline">Import older device settings</button>';legacy.querySelector('button').onclick=async()=>{if(await confirmAction('Are these older device settings yours?')){const n=importLegacyPreferences();notice(n+' categories imported. Reload to apply.');}};target.append(legacy);}
    const security=document.createElement('form');security.className='account-form';security.innerHTML='<h3>Account security</h3><label class="field">Current password<input name="password" type="password" required autocomplete="current-password"></label><label class="field">New password (12–128 characters, for password changes)<input name="newPassword" type="password" autocomplete="new-password" maxlength="128"></label><div class="type-actions"><button type="submit" class="button outline" data-action="change-password">Change password</button><button type="submit" class="button outline" data-action="sign-out-all">Sign out everywhere</button><button type="submit" class="button outline" data-action="export">Export account records</button><button type="submit" class="button outline danger" data-action="delete-account">Delete account</button></div><p role="status"></p>';const securityDetails=document.createElement('details');securityDetails.className='profile-disclosure';securityDetails.innerHTML='<summary>Account security and data</summary>';securityDetails.append(security);target.append(securityDetails);
    const devices=document.createElement('details');devices.className='profile-disclosure';devices.innerHTML='<summary>Signed-in devices and activity</summary><section class="panel stack"><p class="muted">See active account sessions and sign out a device you no longer use. Device descriptions are approximate; no location is stored. Remote sign-out blocks new account access, but an offline device may retain previously saved content until its offline access expires.</p><button type="button" class="button outline" data-refresh-devices>Refresh devices</button><div data-device-list role="status"></div><h3>Recent account activity</h3><div data-security-events></div></section>';target.append(devices);
    const deviceList=devices.querySelector('[data-device-list]'),events=devices.querySelector('[data-security-events]');let deviceBusy=false;
    const dateLabel=value=>value?new Date(value).toLocaleString():'Not recorded';
    const refreshDevices=async()=>{if(deviceBusy)return;deviceBusy=true;deviceList.textContent='Loading devices…';try{
      const data=await api('auth/devices');if(!devices.isConnected)return;
      deviceList.innerHTML=(data.hasMore?'<p>Showing the first 100 active sessions.</p>':'')+(data.devices.length?data.devices.map(d=>'<article class="panel stack"><strong>'+esc(d.label)+(d.current?' · This session':'')+'</strong><small>Signed in: '+esc(dateLabel(d.created_at))+'<br>Last active: '+esc(dateLabel(d.last_seen))+'<br>Expires: '+esc(dateLabel(d.expires))+'</small>'+(d.current?'':'<button type="button" class="button outline" data-revoke-device="'+esc(d.id)+'">Sign out this device</button>')+'</article>').join(''):'<p>No active sessions found.</p>');
      events.innerHTML=data.history.length?data.history.map(e=>'<p>'+esc(e.action==='sign_in'?'Signed in':'Device signed out')+' · '+esc(e.device_label)+'<br><small>'+esc(dateLabel(e.created_at))+'</small></p>').join(''):'<p class="muted">No recent activity recorded.</p>';
      deviceList.querySelectorAll('[data-revoke-device]').forEach(button=>button.onclick=async()=>{if(deviceBusy)return;let password=await promptAction('Confirm your password to sign out this other device.',{label:'Sign out device',inputLabel:'Current password',inputType:'password',maxLength:128});if(password===null)return;button.disabled=true;try{await api('auth/revoke-device',jsonRequest('POST',{password,deviceId:button.dataset.revokeDevice}));await refreshDevices();}catch(error){button.after(document.createTextNode(error.message));button.disabled=false;}finally{password=null;}});
    }catch(error){deviceList.textContent=error.message;}finally{deviceBusy=false;}};
    devices.ontoggle=()=>{if(devices.open)void refreshDevices();};devices.querySelector('[data-refresh-devices]').onclick=refreshDevices;
    const mfa=document.createElement('details');mfa.className='profile-disclosure';mfa.innerHTML='<summary>Two-factor authentication</summary><section class="panel stack"><p class="muted">Use an authenticator app when signing in on another device. Everyday reading, playback and community use stay the same.</p><div data-mfa-content role="status"></div></section>';target.append(mfa);
    const mfaContent=mfa.querySelector('[data-mfa-content]');let mfaBusy=false,recoveryPending=false;
    const passwordPrompt=()=>promptAction('Confirm your ACS password to change account security.',{label:'Continue',inputLabel:'Current password',inputType:'password',maxLength:128});
    const codePrompt=()=>promptAction('Enter your current authenticator code or one unused recovery code.',{label:'Continue',inputLabel:'Authenticator or recovery code',maxLength:23});
    function showRecovery(codes){recoveryPending=true;mfaContent.innerHTML='<h3>Save your recovery codes</h3><p>Store these securely, separately from your device. Each code can be used only once. They are displayed only now.</p><ul>'+codes.map(code=>'<li><code>'+esc(code)+'</code></li>').join('')+'</ul><button type="button" class="button primary" data-saved-codes>I have saved the codes</button>';mfaContent.querySelector('[data-saved-codes]').onclick=()=>{recoveryPending=false;void refreshMfa();};}
    async function refreshMfa(){if(mfaBusy)return;mfaBusy=true;mfaContent.textContent='Checking security…';try{
      const state=await api('account-mfa/status');if(!mfa.isConnected)return;
      mfaContent.innerHTML=state.enabled?'<p><strong>Enabled</strong> · '+state.recoveryRemaining+' unused recovery codes.</p><div class="form-actions"><button class="button outline" type="button" data-mfa-regenerate>Replace recovery codes</button>'+(state.required?'':'<button class="button outline danger" type="button" data-mfa-disable>Turn off two-factor authentication</button>')+'</div>':(!state.available?'<p>Authenticator setup is currently unavailable.</p>':'<p>'+ (state.required?'Management access requires two-factor authentication.':'Two-factor authentication is optional.')+'</p><button type="button" class="button outline" data-mfa-setup>Set up authenticator</button>');
      const setup=mfaContent.querySelector('[data-mfa-setup]');if(setup)setup.onclick=async()=>{let password=await passwordPrompt();if(password===null)return;setup.disabled=true;try{const {secret}=await api('account-mfa/setup',jsonRequest('POST',{password}));mfaContent.innerHTML='<h3>Add ACS to your authenticator</h3><p>In your authenticator app, add a time-based account named ACS using this setup key. Keep the key private.</p><p><code style="overflow-wrap:anywhere">'+esc(secret)+'</code></p><form class="stack"><label class="field">Six-digit code<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required></label><button type="submit" class="button primary">Enable two-factor authentication</button><p role="status"></p></form><button type="button" class="button outline" data-mfa-cancel>Cancel setup</button>';const form=mfaContent.querySelector('form');bindForm(form,async data=>{const result=await api('account-mfa/confirm',jsonRequest('POST',{code:data.get('code')}));showRecovery(result.recoveryCodes);},{lockFields:true});mfaContent.querySelector('[data-mfa-cancel]').onclick=refreshMfa;}catch(error){setup.after(document.createTextNode(error.message));setup.disabled=false;}finally{password=null;}};
      for(const action of ['disable','regenerate']){const button=mfaContent.querySelector('[data-mfa-'+action+']');if(button)button.onclick=async()=>{let password=await passwordPrompt();if(password===null)return;let code=await codePrompt();if(code===null){password=null;return;}button.disabled=true;try{const result=await api('account-mfa/'+action,jsonRequest('POST',{password,code}));if(action==='regenerate')showRecovery(result.recoveryCodes);else await refreshMfa();}catch(error){button.after(document.createTextNode(error.message));button.disabled=false;}finally{password=null;code=null;}};}
    }catch(error){mfaContent.textContent=error.message;}finally{mfaBusy=false;}}
    mfa.ontoggle=()=>{if(recoveryPending){if(!mfa.open)mfa.open=true;return;}if(mfa.open)void refreshMfa();else mfaContent.replaceChildren();};
    addPasswordToggle(security.elements.password,'current password');
    addPasswordToggle(security.elements.newPassword,'new password');
    security.onsubmit=async e=>{e.preventDefault();const action=e.submitter.dataset.action,status=security.querySelector('[role=status]');try{const body=Object.fromEntries(new FormData(security));if(action==='delete-account'){if(await promptAction('Permanently delete your account and contributions? Download your data first.',{inputLabel:'Type DELETE to confirm',expected:'DELETE',label:'Delete account',danger:true,restore:e.submitter})!=='DELETE')return;body.confirmation='DELETE';}const result=await api('auth/'+action,jsonRequest('POST',body));if(action==='delete-account'){await forgetDeviceAccount();clearDeviceData();clearInputProtection();signalAccountChange();location.reload();return;}if(action==='export'){const url=URL.createObjectURL(new Blob([JSON.stringify(result,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='acs-account.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);security.reset();status.textContent=result.communityExportRequiresApproval?'Account records exported. Community records require membership approval.':'Account records exported.';}else{signalAccountChange();onChange();}}catch(error){status.textContent=error.message;}};
    return;
  }
  target.innerHTML='<div class="type-actions account-tabs" role="group" aria-label="Account action">'+
    '<button class="button outline" data-mode="sign-in" aria-pressed="true">Sign in</button>'+
    '<button class="button outline" data-mode="register" aria-pressed="false">Sign up</button></div>'+
    '<div data-signup-host hidden></div>'+
    '<form class="account-form">'+
    '<label class="field"><span>Email address</span><input name="email" type="email" required maxlength="254" autocomplete="email"></label>'+
    '<label class="field"><span>Password</span><input name="password" type="password" required maxlength="128" autocomplete="current-password"></label>'+
    '<button type="submit" class="button primary">Sign in</button><p role="status"></p></form>';
  const form=target.querySelector('form');
  const hidePassword=addPasswordToggle(form.elements.password,'password');
  const buttons=target.querySelectorAll('[data-mode]');
  const status=form.querySelector('[role=status]');
  let mode='sign-in';
  let submitting=false;
  protectInput(form,{changed:()=>submitting,preserveOnNavigation:true});
  const signupHost=target.querySelector('[data-signup-host]');
  // Sign-up is an interest form; it creates an account only after email verification.
  const accountCreated=email=>{
    requestGuestReadingImport(email);
    requestSignInPushPrompt(email);
    signalAccountChange();
    onChange();
  };
  const choose=(next,email)=>{
    if(mode!==next)hidePassword();
    mode=next;
    const signup=mode==='register';
    buttons.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===mode)));
    form.hidden=signup;signupHost.hidden=!signup;
    forgot.hidden=signup;
    if(signup&&!signupHost.childElementCount)renderSignup(signupHost,{name:profile.name??'',onSignIn:address=>{signupHost.replaceChildren();choose('sign-in',address);},onAccountCreated:accountCreated});
    if(email){form.elements.email.value=email;form.elements.password.focus();}
    status.textContent='';
  };
  buttons.forEach(button=>button.addEventListener('click',()=>choose(button.dataset.mode)));
  bindForm(form,async data=>{
    const action=mode;
    const signingIn=action==='sign-in';
    if(hasUnsavedInput()&&!await confirmAction('Continue and discard unsaved profile changes?',{
      label:signingIn?'Discard and sign in':'Discard and create account',danger:true
    }))return;
    const fields=Object.fromEntries(data);
    submitting=true;
    status.textContent=signingIn?'Signing in…':'Creating your account…';
    try{
      await api('auth/'+action,jsonRequest('POST',fields));
    }catch(error){
      // The session may already be active if a previous sign-in could not reload the page.
      if(signingIn&&error.status===428){
        let code=await promptAction('Enter your authenticator code or an unused recovery code to finish signing in.',{label:'Verify and sign in',inputLabel:'Authenticator or recovery code',maxLength:23});
        if(code===null)throw new Error('Sign-in cancelled.');
        try{await api('auth/sign-in',jsonRequest('POST',{...fields,mfaCode:code}));}finally{code=null;}
      }else{
        if(!signingIn||error.status!==409)throw error;
        const profile=await api('profile');
        if(profile.email!==fields.email.trim().toLowerCase())throw error;
      }
    }finally{submitting=false;}
    requestGuestReadingImport(fields.email);
    requestSignInPushPrompt(fields.email);
    signalAccountChange();
    form.reset();
    if (!form.isConnected) return;
    status.textContent='Opening your account…';
    onChange();
  },{lockFields:true});
  target.insertAdjacentHTML('beforeend',linkButton('Forgot password?','#reset-password','text-button'));
  const forgot=target.lastElementChild;
}

export function renderPasswordReset(target) {
  const signIn=linkButton('Back to sign in','#profile','outline');
  target.innerHTML=heading('Reset password')+'<form class="panel account-form">'+
    '<label class="field">Email address<input type="email" name="email" required maxlength="254" autocomplete="email"></label>'+
    '<div class="account-form" data-code-fields hidden>'+
    '<label class="field">Eight-digit code<input name="code" type="text" inputmode="numeric" pattern="[0-9]{8}" maxlength="8" autocomplete="one-time-code" required disabled></label>'+
    '<label class="field">New password (12–128 characters)<input name="newPassword" type="password" required minlength="12" maxlength="128" autocomplete="new-password" disabled></label></div>'+
    '<div class="form-actions"><button type="submit" class="button primary" data-send-code>Send reset code</button>'+
    '<button type="button" class="button outline" data-have-code>I have a code</button>'+
    '<button type="submit" class="button primary" data-reset-password hidden>Reset password</button>'+signIn+'</div>'+
    '<p role="status"></p></form>';
  const form=target.querySelector('form');
  const {email,code,newPassword}=form.elements;
  addPasswordToggle(newPassword,'new password');
  const fields=form.querySelector('[data-code-fields]');
  const send=form.querySelector('[data-send-code]');
  const confirm=form.querySelector('[data-reset-password]');
  const haveCode=form.querySelector('[data-have-code]');
  const status=form.querySelector('[role=status]');
  if(initialProfile?.emailAvailable===false){
    status.textContent='Reset email is temporarily unavailable. If you already received a code, choose “I have a code”.';
  }
  let busy=false;

  function showCodeFields() {
    status.textContent='';
    fields.hidden=false;
    haveCode.hidden=true;
    code.disabled=newPassword.disabled=confirm.hidden=false;
    send.type='button';
    send.textContent='Resend code';
    send.className='button outline';
    (email.validity.valid?code:email).focus();
  }
  async function submit(action,data,success) {
    if (busy) return;
    busy=true;
    send.disabled=confirm.disabled=haveCode.disabled=true;
    email.readOnly=code.readOnly=newPassword.readOnly=true;
    status.textContent=action==='request-password-reset'?'Requesting a code…':'Resetting password…';
    let completed=false;
    try {
      await api('auth/'+action,jsonRequest('POST',data));
      completed=true;
    } catch(error) {
      status.textContent=error.message;
    } finally {
      email.readOnly=code.readOnly=newPassword.readOnly=false;
      send.disabled=confirm.disabled=haveCode.disabled=busy=false;
    }
    if (completed&&form.isConnected) success();
  }
  function requestCode() {
    if (!email.reportValidity()) return;
    return submit('request-password-reset',{email:email.value},()=>{
      showCodeFields();
      status.textContent='Request received. Check your inbox and spam folder for “Reset your ACS password”. If the email arrives, enter the eight-digit code within 30 minutes.';
    });
  }
  haveCode.addEventListener('click',showCodeFields);
  send.addEventListener('click',()=>{if (!fields.hidden) requestCode();});
  form.addEventListener('submit',event=>{
    event.preventDefault();
    if (fields.hidden) {requestCode();return;}
    submit('reset-password',{email:email.value,code:code.value,newPassword:newPassword.value},()=>{
      signalAccountChange();
      target.innerHTML=heading('Reset password')+empty('Password reset. Sign in with your new password.',signIn);
    });
  });
}
