import {restoreAdminFilters} from './admin-workspace.js';
import {api} from '../api.js';
import {showDialog,deviceAccountId,bindSearchEnter,addFieldClear,confirmAction,esc,icon,iconButton} from '../ui.js';
import {jsonRequest} from './forms.js';

const accessLabels={approved:'Community access approved',pending:'Request pending',not_requested:'Access not requested'};

function localTime(timestamp) {
  const date=new Date(timestamp);
  return '<time datetime="'+date.toISOString()+'">'+esc(date.toLocaleString())+'</time>';
}

function accountDates(account) {
  const registered=account.registeredAt==null?'Registration date unknown':'Registered '+localTime(account.registeredAt);
  const dates=[registered];
  if (account.approvedAt!=null) dates.push('Approved '+localTime(account.approvedAt));
  else if (account.access==='approved') dates.push('Approval date unavailable');
  return dates.map(date=>'<small>'+date+'</small>').join('');
}

export function bindUserDirectory(section,roleLabels,{admin=true,assignableRoles=[],roleDescriptions={},beginWork}) {
  section.innerHTML=`<div class="section-head"><h2>People</h2>
      <div class="people-actions">${admin?'<button type="button" class="button outline" data-export-people aria-label="Export all people as CSV">Export CSV</button>':''}
      ${iconButton('refresh','Refresh people',{attributes:'data-user-refresh'})}</div></div>
    <form class="people-filters" role="search" aria-label="Search people">
      <label class="field">Name or email<input name="query" type="search" maxlength="254" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      <label class="field">Community access<select name="access">
        <option value="all">Any access status</option><option value="approved">Approved</option>
        <option value="pending">Pending requests</option><option value="not_requested">No request</option>
      </select></label>
      <label class="field">Role<select name="role"><option value="all">Any role</option><option value="none">No management roles</option>
        ${Object.entries(roleLabels).map(([role,label])=>'<option value="'+esc(role)+'">'+esc(label)+'</option>').join('')}
      </select></label>
    </form>
    <p class="muted" role="status"></p>
    <div class="admin-table-heading" aria-hidden="true"><span>Person</span><span>Access / roles</span></div><div class="stack" data-users-list></div>
    <button class="button outline" type="button" data-users-more hidden>Load more people</button>
    <dialog class="admin-account-dialog" aria-labelledby="admin-account-title">
      <div class="dialog-head"><h2 id="admin-account-title">Manage account</h2>
        ${iconButton('x','Close account',{attributes:'data-close-account autofocus'})}</div>
      <div class="dialog-content">
        <div data-account-details></div>
        <p role="status" data-account-status></p>
      </div>
    </dialog>`;
  const form=section.querySelector('form');
  const {query,access,role}=form.elements;
  restoreAdminFilters(form,'people',['[name=access]','[name=role]']);
  const refresh=section.querySelector('[data-user-refresh]');
  const status=section.querySelector('[role=status]');
  const list=section.querySelector('[data-users-list]');
  const more=section.querySelector('[data-users-more]');
  const dialog=section.querySelector('dialog');
  const title=dialog.querySelector('h2');
  const close=dialog.querySelector('[data-close-account]');
  const details=dialog.querySelector('[data-account-details]');
  const actionStatus=dialog.querySelector('[data-account-status]');
  section.querySelector('[data-export-people]')?.addEventListener('click',async event=>{
    const button=event.currentTarget;if(button.disabled)return;button.disabled=true;
    try{
      await api('payment-security/authorize-directory');
      const response=await fetch('/api/admin/users?export=csv',{cache:'no-store',headers:deviceAccountId?{'X-ACS-Device-Account':deviceAccountId}:{}});
      if(!response.ok||!response.headers.get('content-type')?.startsWith('text/csv'))throw new Error('People export could not be authorized. Try again.');
      const url=URL.createObjectURL(await response.blob()),a=document.createElement('a');a.href=url;a.download='acs-people-'+new Date().toISOString().slice(0,10)+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }catch(error){status.textContent=error.message;}finally{button.disabled=false;}
  });
  addFieldClear(query);
  let next,timer,request,accountRequest,selected,account,busy;

  async function load(reset=true,preserve=false) {
    clearTimeout(timer);
    const depth=preserve?list.childElementCount:0;
    if (reset) {
      request?.abort();
      if (!preserve) {
        next=null;
        list.replaceChildren();
        more.hidden=true;
      }
    } else if (request||!next) return;
    const pending=request=new AbortController();
    refresh.disabled=more.disabled=true;
    if (!preserve) status.textContent='Loading people…';
    try {
      const params=new URLSearchParams({q:query.value.trim(),access:access.value,role:role.value,after:reset?'':next??''});
      const users=[];
      let total,cursor;
      do {
        const page=await api('admin/users?'+params,{signal:pending.signal});
        if (pending.signal.aborted||!section.isConnected) return;
        users.push(...page.users);
        total=page.total;
        cursor=page.next;
        params.set('after',cursor??'');
      } while (preserve&&cursor&&users.length<depth);
      const rows=users.map(user=>{
        const roles=user.roles.map(role=>roleLabels[role]??role.replaceAll('_',' ')).join(', ')||'No management roles';
        return '<button class="list-row admin-user-row" type="button" data-manage-user="'+esc(user.id)+'" aria-haspopup="dialog" aria-label="Manage '+esc(user.email)+'">'+
          '<span class="people-identity"><strong>'+esc(user.name||user.email)+'</strong>'+
          (user.name?'<small>'+esc(user.email)+'</small>':'')+accountDates(user)+'</span>'+
          '<span class="people-access"><span class="admin-status-badge" data-state="'+esc(user.access)+'">'+esc(accessLabels[user.access])+'</span><small>'+esc(roles)+'</small></span>'+icon('chevron')+'</button>';
      });
      if (preserve) {
        // Reconcile the loaded pages without removing unchanged rows or collapsing the list.
        const existing=new Map(Array.from(list.children,row=>[row.dataset.manageUser,row]));
        const template=document.createElement('template');
        for (const [index,user] of users.entries()) {
          template.innerHTML=rows[index];
          const fresh=template.content.firstElementChild;
          const row=existing.get(user.id)??fresh;
          existing.delete(user.id);
          if (row!==fresh) {
            if (row.innerHTML!==fresh.innerHTML) row.innerHTML=fresh.innerHTML;
            row.setAttribute('aria-label',fresh.getAttribute('aria-label'));
          }
          if (list.children[index]!==row) list.insertBefore(row,list.children[index]??null);
        }
        for (const row of existing.values()) row.remove();
      } else list.insertAdjacentHTML('beforeend',rows.join(''));
      next=cursor;
      const shown=list.childElementCount;
      status.textContent=shown?'Showing '+shown+' of '+Math.max(total,shown)+' people.':'No matching accounts.';
    } catch(error) {
      if (!pending.signal.aborted) status.textContent=error.message;
    } finally {
      if (request===pending) {
        request=null;
        more.hidden=!next;
        refresh.disabled=more.disabled=false;
      }
    }
  }

  function renderAccount() {
    const targetAdmin=account.roles.includes('administrator');
    const approved=account.access==='approved';
    const staff=account.roles.some(role=>['staff','staff_coach','intern'].includes(role));
    const roleRows=Object.entries(roleLabels).filter(([role])=>admin||
      (account.id!==deviceAccountId&&assignableRoles.includes(role)&&!account.roles.includes(role)));
    title.textContent=account.name||account.email;
    details.innerHTML=(account.name?'<p class="muted">'+esc(account.email)+'</p>':'')+
      '<div class="people-identity muted">'+accountDates(account)+'</div>'+
      '<section class="stack"><h3>Community access</h3><p>'+
      (targetAdmin?'Automatic for administrators':esc(accessLabels[account.access]))+'</p>'+
      (account.access==='pending'&&account.requestedAt?'<p class="muted">Requested '+esc(new Date(account.requestedAt).toLocaleString())+'</p>':'')+
      (targetAdmin?'':!admin&&account.id===deviceAccountId?'<p class="muted">Another reviewer must change your community access.</p>':(approved?'':'<p class="muted">Confirm this person’s identity before approving access.</p>')+
        '<div><button type="button" class="button '+(approved?'outline danger':'primary')+'" data-change-access>'+
        (approved?'Revoke access':'Approve access')+'</button></div>')+'</section>'+(roleRows.length?
      '<section class="stack"><h3>Management roles</h3>'+
      (account.roles.length?'':'<p class="muted">No management roles.</p>')+
      '<ul class="stack admin-account-roles">'+roleRows.map(([role,label])=>{
        const assigned=account.roles.includes(role);
        const coachOnly=role==='finance_manager'||role==='shop_manager';
        const inherited=role.endsWith('_manager')&&(coachOnly?account.roles.includes('staff_coach'):staff);
        const action=assigned?'Revoke':'Assign';
        return '<li class="list-row admin-account-role"><div><strong>'+esc(label)+'</strong><p class="muted">'+
          (assigned?(inherited?'Assigned directly and included with staff access':'Assigned'):(inherited?'Included with staff access':'Available'))+'</p><p class="muted">'+esc(roleDescriptions[role]??'')+'</p></div>'+
          (admin&&role==='administrator'&&account.id===deviceAccountId?'<small>Only another administrator can revoke your administrator role.</small>':
          '<button type="button" class="button outline'+(assigned?' danger':'')+'" data-change-role="'+esc(role)+'" aria-label="'+
          esc(action+' '+label)+'">'+action+'</button>')+'</li>';
      }).join('')+'</ul></section>':'')+(admin?'<section class="stack"><h3>Management history</h3><div data-audit-history role="status">Loading history…</div></section>':'');
  }

  async function loadAccount(preserve=false) {
    accountRequest?.abort();
    const pending=accountRequest=new AbortController();
    if (!preserve) {
      account=null;
      details.innerHTML='<p class="muted" role="status">Loading account…</p>';
    }
    try {
      const updated=await api('admin/users?id='+encodeURIComponent(selected),{signal:pending.signal});
      if (pending.signal.aborted||!dialog.open||!section.isConnected) return;
      account=updated;
      const scroll=dialog.scrollTop;
      const content=details.parentElement;
      const contentScroll=content.scrollTop;
      renderAccount();
      if(admin){
        const history=details.querySelector('[data-audit-history]');
        try {
          const {entries}=await api('admin/audit?target='+encodeURIComponent(selected),{signal:pending.signal});
          if(!pending.signal.aborted)history.innerHTML=entries.length?'<ul class="stack">'+entries.map(entry=>'<li>'+esc(entry.action.replaceAll('_',' ')+' · '+(roleLabels[entry.detail]??entry.detail))+'<p class="muted">'+esc(entry.actor+' · '+new Date(entry.created).toLocaleString())+'</p></li>').join('')+'</ul>':'No recorded changes yet.';
        } catch(error){if(!pending.signal.aborted)history.textContent=error.message;}
      }
      dialog.scrollTop=scroll;
      content.scrollTop=contentScroll;
    } catch(error) {
      if (pending.signal.aborted||!dialog.open||!section.isConnected) return;
      account=null;
      details.innerHTML='<p role="status">'+esc(preserve?'Change saved, but account details could not be refreshed. '+error.message:error.message)+'</p>'+
        '<button class="button outline" type="button" data-retry-account>Retry</button>';
    }
  }

  function openAccount(id) {
    if (busy||dialog.open&&selected===id) return;
    selected=id;
    title.textContent='Manage account';
    actionStatus.textContent='';
    if (!dialog.open) showDialog(dialog);
    void loadAccount();
  }

  dialog.addEventListener('cancel',event=>{if (busy) event.preventDefault();});
  close.onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>{
    if (dialog.open) return;
    accountRequest?.abort();
    if (!section.getClientRects().length) return;
    const opener=list.querySelector('[data-manage-user="'+CSS.escape(selected)+'"]');
    (opener??query).focus({preventScroll:true});
  });
  list.addEventListener('click',event=>{
    const button=event.target.closest('[data-manage-user]');
    if (button) openAccount(button.dataset.manageUser);
  });
  details.addEventListener('click',async event=>{
    if (event.target.closest('[data-retry-account]')) {void loadAccount();return;}
    const button=event.target.closest('[data-change-access],[data-change-role]');
    if (!button||!account||busy) return;
    const changeRole=button.dataset.changeRole;
    const assign=changeRole?!account.roles.includes(changeRole):account.access!=='approved';
    const name=account.name||account.email;
    const selector=changeRole?'[data-change-role="'+changeRole+'"]':'[data-change-access]';
    const endWork=beginWork();
    busy=close.disabled=true;
    for (const control of details.querySelectorAll('button')) control.disabled=true;
    try {
      if (!assign&&changeRole==='administrator'&&!await confirmAction('Revoke Administrator from '+name+'?',{label:'Revoke Administrator',danger:true})) return;
      if (!assign&&!changeRole&&!await confirmAction('Revoke community access for '+name+'?',{label:'Revoke access',danger:true})) return;
      actionStatus.textContent='Saving…';
      if (changeRole) {
        await api('admin/roles',jsonRequest('PUT',{email:account.email,role:changeRole,assign}));
        actionStatus.textContent=roleLabels[changeRole]+(assign?' assigned.':' revoked.');
      } else {
        await api('admin/community-membership',jsonRequest('PUT',{code:account.id,approved:assign}));
        actionStatus.textContent=assign?'Community access approved.':'Community access revoked.';
      }
      void load(true,true);
      await loadAccount(true);
    } catch(error) {actionStatus.textContent=error.message;}
    finally {
      busy=close.disabled=false;
      endWork();
      for (const control of details.querySelectorAll('button')) control.disabled=false;
      if (dialog.open) (details.querySelector(selector)??details.querySelector('[data-retry-account]')??close).focus({preventScroll:true});
    }
  });

  query.addEventListener('input',()=>{
    clearTimeout(timer);
    request?.abort();
    more.hidden=true;
    timer=setTimeout(()=>void load(),220);
  });
  access.addEventListener('change',()=>void load());
  role.addEventListener('change',()=>void load());
  bindSearchEnter(query,()=>list.querySelector('[data-manage-user]'),()=>load());
  form.addEventListener('submit',event=>{event.preventDefault();void load();});
  refresh.onclick=()=>void load();
  more.onclick=()=>void load(false);
  return target=>{
    if (target?.pending||target?.administrators) {
      form.reset();
      access.value=target.pending?'pending':'all';
      role.value=target.administrators?'administrator':'all';
    }
    void load();
    if (target?.id) openAccount(target.id);
  };
}
