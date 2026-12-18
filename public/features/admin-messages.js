import {api} from '../api.js';
import {esc,heading,linkButton} from '../ui.js';
import {bindForm,jsonRequest,protectInput} from './forms.js';

const date=value=>new Date(value).toLocaleString();
const cursor=next=>next?'?before='+next:'';

async function conversation(root,path,{management=false}={}){
  root.innerHTML='<div class="section-head"><h2 data-title>Conversation</h2><button type="button" class="button outline" data-refresh>Refresh</button></div>'+
    '<p class="muted">'+(management?'All administrators can see this conversation and who sent each reply.':'This conversation is private to you and ACS administrators. Any administrator may respond.')+'</p>'+
    '<p role="status" data-load-status></p><button type="button" class="button outline" data-older hidden>Load older messages</button><div class="stack" data-thread></div>'+
    '<form class="panel v2-form" data-compose-admin hidden><label class="field">Message<textarea name="body" rows="4" maxlength="4000" required></textarea></label>'+
    (management?'<label class="check-label"><input type="checkbox" name="reveal"> Reveal my display name in this reply</label><small class="muted">Otherwise the user sees ACS Admin.</small>':'')+
    '<button class="button primary" type="submit">Send message</button><p role="status"></p></form>';
  const form=root.querySelector('form'),thread=root.querySelector('[data-thread]'),status=root.querySelector('[data-load-status]'),older=root.querySelector('[data-older]'),refresh=root.querySelector('[data-refresh]');
  const guard=protectInput(form);
  let next=null,busy=false;
  async function load(previous=false){
    if(busy)return;
    busy=true;refresh.disabled=true;older.disabled=true;
    status.textContent='Loading messages…';
    try{
      const data=await api(path+cursor(previous?next:null));
      if(!thread.isConnected)return;
      if(management)root.querySelector('[data-title]').textContent=data.name;
      const rows=data.messages.map(m=>'<article class="panel"><div class="section-head"><strong>'+
        esc(m.from_admin?(m.revealed_name||'ACS Admin'):management?data.name:'You')+'</strong><small class="muted">'+esc(date(m.created))+'</small></div>'+
        (management&&m.from_admin?'<small class="muted">Sent by '+esc(m.internal_name)+(m.revealed_name?' · Name revealed':' · Anonymous to user')+'</small>':'')+
        '<p style="white-space:pre-wrap;overflow-wrap:anywhere">'+esc(m.body)+'</p></article>').join('');
      if(previous)thread.insertAdjacentHTML('afterbegin',rows);
      else thread.innerHTML=rows||'<p class="muted">No messages yet. Send a message to start the conversation.</p>';
      next=data.next;older.hidden=!next;form.hidden=false;status.textContent='';
    }catch(error){status.textContent=error.message;}
    finally{busy=false;refresh.disabled=false;older.disabled=false;}
  }
  refresh.onclick=()=>load();older.onclick=()=>load(true);
  bindForm(form,async data=>{
    await api(path,jsonRequest('POST',{body:data.get('body'),...(management?{reveal:data.has('reveal')}:{})}));
    form.reset();guard.saved();form.querySelector('[role=status]').textContent='Message sent.';
    await load();
  },{lockFields:true});
  await load();
}

export function renderAdminContact(view){
  view.innerHTML='<div class="back">'+linkButton('Profile','#profile','text-button','back')+'</div>'+heading('Message admins')+
    '<div data-admin-contact><p role="status">Checking account…</p></div>';
  const root=view.querySelector('[data-admin-contact]');
  return api('auth/status').then(data=>{
    if(!root.isConnected)return;
    if(!data.signedIn){root.innerHTML='<p>Sign in or create an account to contact administrators. Community approval is not required.</p>'+linkButton('Sign in','#profile','primary');return;}
    return conversation(root,'admin-messages');
  }).catch(error=>{root.textContent=error.message;});
}

export async function renderAdminInbox(root,id){
  root.innerHTML=heading('Messages to admins')+'<p class="muted">Private conversations shared by all administrators.</p>'+
    (id?'<div class="back">'+linkButton('All conversations','#admin/messages','text-button','back')+'</div>':'')+'<div data-inbox-content></div>';
  const content=root.querySelector('[data-inbox-content]');
  if(id)return conversation(content,'admin/messages/'+encodeURIComponent(id),{management:true});
  content.innerHTML='<button class="button outline" type="button" data-refresh>Refresh</button><p role="status"></p><div class="stack" data-list></div><button class="button outline" type="button" data-more hidden>Load more</button>';
  const list=content.querySelector('[data-list]'),status=content.querySelector('[role=status]'),more=content.querySelector('[data-more]'),refresh=content.querySelector('[data-refresh]');
  let next=null,busy=false;
  async function load(append=false){
    if(busy)return;busy=true;more.disabled=true;refresh.disabled=true;status.textContent='Loading conversations…';
    try{
      const data=await api('admin/messages'+cursor(append?next:null));
      if(!list.isConnected)return;
      const rows=data.threads.map(t=>'<a class="list-row" href="#admin/messages/'+esc(t.id)+'"><div><strong>'+esc(t.name)+'</strong><p class="muted">'+esc(t.email)+' · '+esc(date(t.created))+'</p><p style="overflow-wrap:anywhere">'+esc((t.from_admin?'Admin: ':'')+t.body.slice(0,180))+'</p></div></a>').join('');
      if(append)list.insertAdjacentHTML('beforeend',rows);else list.innerHTML=rows||'<p class="muted">No conversations yet.</p>';
      next=data.next;more.hidden=!next;status.textContent='';
    }catch(error){status.textContent=error.message;}finally{busy=false;more.disabled=false;refresh.disabled=false;}
  }
  more.onclick=()=>load(true);refresh.onclick=()=>load();await load();
}
