import {api} from '../api.js';
import {esc,icon,iconButton,openShareLink,showDialog} from '../ui.js';
import {jsonRequest} from './forms.js';
import {modal} from './staff-ui.js';

const roleNames={viewer:'Viewer',commenter:'Commenter',editor:'Editor'};
const roleWords={commenter:'comment',editor:'edit'};
const roleNotes={viewer:'Can open and download',commenter:'Can also comment',editor:'Can also change, move and share'};
const staffNames={editor:'Staff can edit',commenter:'Staff can comment',viewer:'Staff can view',none:'Restricted · only people added'};
const linkNames={'':'Off',accounts:'Signed-in ACS accounts with the link',public:'Anyone with the link'};
const roleOptions=(value,{remove=false,exclude=[]}={})=>Object.entries(roleNames).filter(([key])=>!exclude.includes(key))
  .map(([key,label])=>`<option value="${key}" ${key===value?'selected':''}>${label}</option>`).join('')+(remove?'<option value="">Remove access</option>':'');
// The address a link opens. It works for visitors who are not signed in when the link is for anyone.
export const publicLink=token=>location.origin+'/#files/s/'+token;
export const appRoute=id=>'#files/'+id;

// Who can open an item, and the controls to change it. Each change saves at once, as in other shared drives.
export function openShareDialog(host,row,{changed,signal}={}){
  const path='staff/library/'+row.id;
  const dialog=modal(host,'Share “'+row.name+'”',`<div class="stack library-share">
    <section class="stack" data-add hidden><h3>Add people</h3>
      <div class="library-share-find"><label class="field">Name or email address<input type="search" name="person" autocomplete="off" placeholder="Start typing a name, or enter an email address" maxlength="120"></label>
      <ul class="library-share-results" role="listbox" aria-label="Matching people" hidden></ul></div>
      <div class="library-share-chosen" hidden></div></section>
    <section class="stack"><h3>People with access</h3><ul class="library-share-people" data-people></ul></section>
    <section class="stack" data-general><h3>General access</h3><div data-staff></div><div data-link></div></section>
    <p role="status" class="muted"></p></div>`);
  const find=s=>dialog.querySelector(s),status=find('[role=status]');
  let info=null,busy=false,chosen=null,searchTimer,searchId=0;
  dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
  async function send(change,message){
    if(busy)return;
    busy=true;dialog.setAttribute('aria-busy','true');status.textContent='Saving…';
    try{
      info=await api(path,{...jsonRequest('PUT',{action:'share',...change}),signal});
      draw();status.textContent=message||'Saved';changed?.();
    }catch(error){status.textContent=error.message;draw();}
    finally{busy=false;dialog.removeAttribute('aria-busy');}
  }
  function drawPeople(){
    const list=find('[data-people]');
    list.innerHTML=info.people.map(person=>`<li data-person="${person.user_id}">
      <span class="library-share-avatar" aria-hidden="true">${esc((person.name||'?').trim()[0]?.toUpperCase()??'?')}</span>
      <span class="library-share-who"><strong>${esc(person.name)}</strong><small>${[person.email,person.staff?'Staff':'Not on staff',person.inherited?'From “'+person.from+'”':''].filter(Boolean).map(esc).join(' · ')}</small></span>
      ${info.can_share&&!person.inherited?`<select aria-label="Access for ${esc(person.name)}" data-role>${roleOptions(person.role,{remove:true})}</select>`:`<span class="muted">${roleNames[person.role]}</span>`}</li>`).join('')||
      '<li class="muted">No one has been added by name. '+(info.staff_access==='none'?'Only the owner and administrators can open it.':'Staff access below applies.')+'</li>';
  }
  function drawGeneral(){
    const staffSlot=find('[data-staff]'),linkSlot=find('[data-link]');
    const inherited=staffNames[info.inherited_staff]+' (from the folder above)';
    staffSlot.innerHTML=`<label class="field">Staff<select data-staff-access ${info.can_restrict?'':'disabled'}>
      <option value="inherit" ${info.staff_access==null?'selected':''}>${esc(inherited)}</option>
      ${Object.entries(staffNames).map(([key,label])=>`<option value="${key}" ${info.staff_access===key?'selected':''}>${label}</option>`).join('')}</select></label>
      ${info.can_restrict?'':'<small class="muted">Only the owner or an administrator can change staff access.</small>'}`;
    const link=info.link,on=Boolean(link.access);
    linkSlot.innerHTML=`<label class="field">Link<select data-link-access ${info.can_share?'':'disabled'}>
      ${Object.entries(linkNames).map(([key,label])=>`<option value="${key}" ${(link.access??'')===key?'selected':''}>${label}</option>`).join('')}</select></label>
      ${on?`<label class="field">People with the link can<select data-link-role ${info.can_share?'':'disabled'}>${roleOptions(link.role)}</select></label>
      ${link.access==='public'?'<small class="muted">Visitors who are not signed in can only view'+(link.role==='viewer'?'.':'; they sign in to '+roleWords[link.role]+'.')+'</small>':''}
      ${link.token?`<div class="staff-row"><button type="button" class="button primary" data-copy-link>${icon('copy')} Copy link</button>
        <button type="button" class="button outline" data-reset-link>${icon('refresh')} Reset link</button></div>`:''}`:''}
      <div class="staff-row"><button type="button" class="button outline" data-app-link>${icon('message')} Send in a chat</button></div>`;
  }
  function draw(){
    if(!info)return;
    find('[data-add]').hidden=!info.can_share;
    drawPeople();drawGeneral();
  }
  function drawChosen(){
    const box=find('.library-share-chosen');
    box.hidden=!chosen;
    if(!chosen)return;
    box.innerHTML=`<div class="staff-row staff-between"><span><strong>${esc(chosen.name||chosen.email)}</strong> <small class="muted">${chosen.staff?'Staff':'Not on staff'}</small></span>${iconButton('x','Choose someone else',{attributes:'data-unchoose'})}</div>
      <label class="field">Access<select name="role">${roleOptions(chosen.staff?'editor':'viewer')}</select></label>
      <small class="muted" data-role-note></small>
      <label class="staff-check"><input type="checkbox" name="notify" checked> Notify them</label>
      <label class="field">Message (optional)<textarea name="message" rows="2" maxlength="300"></textarea></label>
      <div class="staff-row"><button type="button" class="button primary" data-share>Share</button></div>`;
    const role=box.querySelector('[name=role]'),note=box.querySelector('[data-role-note]');
    const explain=()=>{note.textContent=roleNotes[role.value];};
    role.onchange=explain;explain();
  }
  async function search(text){
    const id=++searchId,results=find('.library-share-results');
    if(!text.trim()){results.hidden=true;results.innerHTML='';return;}
    try{
      const {people}=await api('staff/library?people='+encodeURIComponent(text.trim()),{signal});
      if(id!==searchId)return;
      const known=new Set(info.people.filter(person=>!person.inherited).map(person=>person.user_id));
      results.innerHTML=people.map((person,i)=>`<li><button type="button" role="option" data-pick="${i}" ${known.has(person.user_id)?'disabled':''}>
        <strong>${esc(person.name||person.email)}</strong><small>${[person.email,person.staff?'Staff':'Not on staff',known.has(person.user_id)?'Already added':''].filter(Boolean).map(esc).join(' · ')}</small></button></li>`).join('')||
        `<li class="muted">${/@/.test(text)?'No account uses that email address.':'No one by that name. Try their email address.'}</li>`;
      results.hidden=false;
      results.onclick=event=>{
        const pick=event.target.closest('[data-pick]');
        if(!pick)return;
        chosen=people[pick.dataset.pick];
        results.hidden=true;find('[name=person]').value='';
        drawChosen();find('.library-share-chosen select')?.focus();
      };
    }catch(error){if(id===searchId)status.textContent=error.message;}
  }
  dialog.addEventListener('input',event=>{
    if(event.target.name!=='person')return;
    clearTimeout(searchTimer);
    searchTimer=setTimeout(()=>search(event.target.value),200);
  });
  dialog.addEventListener('keydown',event=>{
    if(event.target.name==='person'&&event.key==='Enter'){event.preventDefault();clearTimeout(searchTimer);search(event.target.value);}
  });
  dialog.addEventListener('change',event=>{
    const target=event.target;
    if(target.matches('[data-role]')){
      const user=target.closest('[data-person]').dataset.person;
      return send({people:[{user_id:user,role:target.value||null}]},target.value?'Access changed':'Access removed');
    }
    if(target.matches('[data-staff-access]'))return send({staff_access:target.value},'Staff access changed');
    if(target.matches('[data-link-access]'))return send({link:{access:target.value||null,role:info.link.role}},
      target.value?'Link turned on':'Link turned off');
    if(target.matches('[data-link-role]'))return send({link:{access:info.link.access,role:target.value}},'Link access changed');
  });
  dialog.addEventListener('click',event=>{
    const target=event.target.closest('button');
    if(!target)return;
    if(target.matches('[data-unchoose]')){chosen=null;drawChosen();find('[name=person]').focus();return;}
    if(target.matches('[data-share]')){
      const box=find('.library-share-chosen');
      const role=box.querySelector('[name=role]').value,notify=box.querySelector('[name=notify]').checked,message=box.querySelector('[name=message]').value;
      const person=chosen;
      chosen=null;drawChosen();
      return send({people:[{user_id:person.user_id,role}],notify,message},'Shared with '+(person.name||person.email));
    }
    if(target.matches('[data-copy-link]'))return navigator.clipboard.writeText(publicLink(info.link.token))
      .then(()=>{status.textContent='Link copied';},()=>{status.textContent='Could not copy. Select the address in Send in a chat instead.';});
    if(target.matches('[data-reset-link]'))return send({link:{access:info.link.access,role:info.link.role,reset:true}},'Link reset. The old link no longer works.');
    if(target.matches('[data-app-link]'))return openShareLink(appRoute(row.id),row.name,target);
  });
  showDialog(dialog);
  api(path+'?sharing=1',{signal}).then(result=>{info=result;draw();if(info.can_share)find('[name=person]').focus();})
    .catch(error=>{status.textContent=error.message;});
  return dialog;
}
