import {staffDeviceAccount} from '../api.js';
import {empty,linkButton,initialProfile} from '../ui.js';

const uuid=/^[a-f0-9-]{36}$/;
// #files lists what is shared with someone outside staff, and opens links to Library items.
// Staff keep using the Team Library, so their shared addresses continue there.
export async function renderSharedFiles(host,part=''){
  const staff=Boolean(initialProfile?.staff),user=staffDeviceAccount();
  if(staff&&!part.startsWith('s/')){
    location.replace('#team/coord/library'+(uuid.test(part)?'/'+part:part==='recent'?'/recent':'/shared'));
    return;
  }
  const life=new AbortController(),listen={signal:life.signal};
  host.addEventListener('panelhide',()=>life.abort(),{once:true});
  host.classList.add('staff-portal','shared-files');
  const content=document.createElement('div'),dialogs=document.createElement('div');
  content.className='staff-content stack';
  host.replaceChildren(content,dialogs);
  const active=()=>host.isConnected&&!host.hidden&&!life.signal.aborted&&staffDeviceAccount()===user;
  const title=()=>`<header class="section-head"><h1>${user?'Shared files':'Shared with you'}</h1></header>`;
  try{
    const {renderLibrary}=await import('./staff-library.js');
    await renderLibrary(content,dialogs,{detail:part||null,title,active,listen,me:{user},base:'#files',shared:true});
  }catch(error){
    if(!active())return;
    const signIn=error.status===401;
    content.innerHTML=title()+empty(signIn?'Sign in to open this.':error.message||'This could not be opened.',
      signIn?linkButton('Sign in','#profile','primary'):linkButton('Go home','#home'));
  }
}
