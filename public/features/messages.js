import {api,readCachedConversation} from '../api.js';
import {showDialog,esc,icon,heading,linkButton,empty,showChatAvatar} from '../ui.js';
import {errorIn} from './community-common.js';
import {directory,renderGroupInvitation} from '../groups.js';
import {renderConversation,renderDirectInbox,pollMessages} from './direct-messages.js';
import {bindChatSearch,chatSearchField,chatSearchResults} from './chat-search.js';

let inboxTab='all';

export function renderMessages(view,part='',{openChatDraft=false}={}) {
  const [id,anchorMessage]=part.split('/');
  if(id){
    const title=`<a class="chat-icon" href="#messages" aria-label="All messages">${icon('back')}</a><h1>Messages</h1>`;
    view.innerHTML=`<div class="messages-page"><div class="messages-header chat-header">${title}</div>
      <div data-messages><p class="muted" role="status">Loading conversation…</p></div></div>`;
    const loading=view.querySelector('[data-messages]');
    const path='groups/'+encodeURIComponent(id);
    // From the inbox, fetch the first page alongside group details. Both
    // endpoints still enforce membership; invitations never display the page.
    const initialReply=view.hasAttribute('data-chat-enter-pending')?
      api(path+'/messages').then(value=>({value}),error=>({error})):null;
    return api(path).then(group=>{
      if(!loading.isConnected)return;
      if(!group.joined){
        renderGroupInvitation(view,group,()=>renderMessages(view,part,{openChatDraft}));
        return;
      }
      return renderConversation(view,id,{groupTitle:group.title,groupPicture:group.picture,notificationsMuted:group.notificationsMuted,
        canAddMembers:group.canAddMembers,canEditSettings:group.canEditSettings,readingPlanId:group.readingPlanId,anchorMessage,openChatDraft,initialReply});
    }).catch(error=>errorIn(loading,error));
  }
  view.innerHTML=`<div class="messages-page messages-inbox"><div class="messages-inbox-content"><div class="messages-header">${heading('Messages')}<div class="messages-header-actions"><a class="button outline message-admin-link" href="#admin-messages" title="Message admins">Message admins</a><a class="chat-icon" href="#chat-attachments" aria-label="All attachments" title="All attachments">${icon('folder')}</a></div></div>
    <div data-messages><p class="muted" role="status">Loading conversations…</p></div>
    <p role="status" data-group-status hidden></p>${chatSearchResults}</div><div class="dm-inbox-toolbar messages-search-float">${chatSearchField}</div></div>`;
  const target=view.querySelector('[data-messages]');
  const direct=document.createElement('div');
  direct.dataset.inbox='direct';target.dataset.inbox='groups';target.hidden=true;
  const tabs=document.createElement('div');tabs.className='message-tabs';
  tabs.innerHTML='<button type="button" aria-pressed="true" data-tab="all">All</button><button type="button" aria-pressed="false" data-tab="direct">Direct</button><button type="button" aria-pressed="false" data-tab="groups">Groups</button>';
  target.before(tabs,direct);
  direct.hidden=inboxTab==='groups';target.hidden=inboxTab!=='groups';
  const toolbar=view.querySelector('.messages-search-float');
  const wakeDirect=renderDirectInbox(direct,{composeSlot:toolbar});
  const compose=toolbar.querySelector('[data-compose]');
  const create=document.createElement('a');
  create.className='chat-icon';create.href='#new-group/chat';create.setAttribute('aria-label','Create group');create.title='Create group';create.innerHTML=icon('plus');toolbar.append(create);
  const add=document.createElement('button');
  add.type='button';add.className='chat-icon';add.dataset.newConversation='';add.setAttribute('aria-label','New conversation');add.setAttribute('aria-haspopup','dialog');add.title='New conversation';add.innerHTML=icon('plus');toolbar.append(add);
  add.onclick=()=>{
    const dialog=document.createElement('dialog');
    dialog.className='action-dialog';
    dialog.setAttribute('aria-label','New conversation');
    dialog.innerHTML=`<form method="dialog" class="stack">
      <strong>New conversation</strong>
      <button class="button outline" value="direct">New direct</button>
      <button class="button outline" value="group">New group</button>
      <button class="button outline" value="cancel">Cancel</button>
    </form>`;
    dialog.addEventListener('close',()=>{
      const choice=dialog.returnValue;
      dialog.remove();
      if(!add.isConnected)return;
      if(choice==='direct'){
        if(compose.getAttribute('aria-expanded')!=='true')compose.click();
        else direct.querySelector('input[name="recipient"]').focus({preventScroll:true});
      }else if(choice==='group')location.hash=create.hash;
    },{once:true});
    document.body.append(dialog);
    showDialog(dialog);
  };
  const content=view.querySelector('.messages-inbox-content');
  const groupStatus=view.querySelector('[data-group-status]');
  let searching=false,inboxScroll=0,groupRows=[];
  const search=bindChatSearch(toolbar.querySelector('[data-chat-query]'),view.querySelector('[data-chat-results]'),active=>{
    if(active&&!searching)inboxScroll=content.scrollTop;
    searching=active;
    showTab(inboxTab);
    content.scrollTop=active?0:inboxScroll;
  });
  function showTab(tab){
    inboxTab=tab;
    direct.hidden=searching||tab==='groups';
    target.hidden=searching||tab!=='groups';
    wakeDirect.setGroups(groupRows,tab==='all');
    groupStatus.hidden=searching||tab==='direct'||!groupStatus.textContent;
    compose.hidden=searching||tab!=='direct';
    create.hidden=searching||tab!=='groups';
    add.hidden=searching||tab!=='all';
    tabs.querySelectorAll('button').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.tab===tab)));
  }
  showTab(inboxTab);
  tabs.onclick=event=>{
    const button=event.target.closest('[data-tab]');
    if(!button)return;
    search.clear();
    showTab(button.dataset.tab);
    if(!direct.hidden)wakeDirect();
  };
  function paintGroups({groups}){
      if (!target.isConnected||target.closest('.chat-inbox-underlay')) return;
      const joined=groups.filter(group=>group.joined);
      groupRows=joined.map(group=>({activity:group.chatActivity??0,markup:`<a class="messages-item group-message-item" href="#messages/${encodeURIComponent(group.id)}">
          <span class="messages-item-icon">${group.picture?'<img class="group-picture" src="'+esc(group.picture)+'" alt="" loading="lazy">':icon('users')}</span>
          <span class="messages-item-label"><strong>${esc(group.title)}</strong>${group.kind?'<span>'+esc(group.kind)+'</span>':''}
            ${group.unread?'<span class="messages-unread">'+esc(group.unread)+' unread</span>':''}</span>
          ${group.avatars.length?`<span class="group-message-avatars" role="img" aria-label="Other group members: ${esc(group.avatars.map(member=>member.name||'ACS member').join(', '))}">
            ${group.avatars.map((member,index)=>`<span class="group-message-avatar" style="z-index:${group.avatars.length-index}" title="${esc(member.name||'ACS member')}"></span>`).join('')}
          </span>`:''}
          ${group.notificationsMuted?'<span class="messages-next" role="img" aria-label="Notifications muted" title="Notifications muted">'+icon('bellOff')+'</span>':''}
          <span class="messages-next">${icon('next')}</span>
        </a>`,hydrate:row=>{
            row.querySelectorAll('.group-message-avatar').forEach((avatar,j)=>{
              showChatAvatar(avatar,group.avatars[j]);
            });
          }}));
      const markup=(joined.length?`<ul class="messages-list">${groupRows.map(row=>'<li>'+row.markup+'</li>').join('')}</ul>`:
        empty('Join or create a small group to start a group conversation.',linkButton('Browse groups','#groups','primary','users')));
      const changed=target.dataset.markup!==markup;
      if(changed){
        const focused=target.contains(document.activeElement)?document.activeElement.getAttribute('href'):null;
        target.innerHTML=markup;target.dataset.markup=markup;
        if(focused)[...target.querySelectorAll('.group-message-item')].find(item=>item.getAttribute('href')===focused)?.focus({preventScroll:true});
      }
      target.querySelectorAll('.group-message-item').forEach((row,i)=>{
        groupRows[i].hydrate(row);
      });
      const changedAll=wakeDirect.setGroups(groupRows,inboxTab==='all');
      groupStatus.textContent='';groupStatus.hidden=true;
      return changed||changedAll?'changed':'idle';
  }
  let groupsLoaded=false;
  async function loadGroups(){
    try{
      const live=directory(undefined,{chat:true}).then(value=>({value}),error=>({error}));
      if(!groupsLoaded){
        const cached=await readCachedConversation('groups?chat=1');
        if(cached)paintGroups(cached);
      }
      const result=await live;
      if(result.error)throw result.error;
      groupsLoaded=true;
      return paintGroups(result.value);
    }catch(error){
      if(!target.isConnected)return 'idle';
      if([401,403].includes(error.status)){groupRows=[];target.replaceChildren();delete target.dataset.markup;wakeDirect.setGroups(groupRows,inboxTab==='all');}
      groupStatus.textContent='Groups: '+error.message;
      groupStatus.hidden=searching||inboxTab==='direct';
      return 'error';
    }
  }
  pollMessages(content,loadGroups,{fast:10000,idle:45000,reads:true});
}
