import {chatLinkPreview} from '../item-links.js';
import {api} from '../api.js';
import {bindSearchEnter,addFieldClear,esc,icon} from '../ui.js';
import {errorIn} from './community-common.js';

export const chatSearchField=`<label class="dm-search">${icon('search')}<input type="search" placeholder="Search conversations and messages" aria-label="Search conversations and messages" maxlength="120" data-chat-query></label>`;
export const chatSearchResults='<section aria-label="Chat search results" data-chat-results hidden><p role="status"></p><div class="messages-list" data-chat-matches hidden></div><button class="button outline" type="button" data-more-chat-matches hidden>More results</button></section>';

export function bindChatSearch(input,results,onSearch){
  addFieldClear(input);
  const list=results.querySelector('[data-chat-matches]');
  const status=results.querySelector('[role=status]');
  const more=results.querySelector('[data-more-chat-matches]');
  let query='',offset=null,timer,pending;

  function chatRow({kind,id,title,preview,messageId,sender,created}){
    const group=kind==='group';
    const href=(group?'#messages/':'#direct-message/')+encodeURIComponent(id)+(messageId?'/'+encodeURIComponent(messageId):'');
    return `<a class="messages-item" href="${href}">
      <span class="messages-item-icon" aria-hidden="true">${icon(group?'users':'message')}</span>
      <span class="messages-item-label"><strong>${esc(title)}</strong><span>${group?'Group chat':'Direct message'}${sender?' · '+esc(sender)+' · '+esc(new Date(created).toLocaleString()):''}</span>${preview?'<span>'+esc(chatLinkPreview(preview,location.origin))+'</span>':''}</span>
    </a>`;
  }
  async function load(next){
    const controller=new AbortController();
    pending=controller;
    more.disabled=true;
    if(next===0)status.textContent='Searching chats…';
    const params=new URLSearchParams({q:query,offset:String(next)});
    try{
      const {chats,nextOffset}=await api('chat-search?'+params,{signal:controller.signal});
      if(controller.signal.aborted||!results.isConnected)return;
      list.insertAdjacentHTML('beforeend',chats.map(chatRow).join(''));
      list.hidden=!list.childElementCount;
      offset=nextOffset;
      more.hidden=offset===null;
      status.textContent=list.hidden?'No matching chats.':'';
    }catch(error){
      if(!controller.signal.aborted&&results.isConnected)errorIn(status,error);
    }finally{
      if(pending===controller){pending=null;more.disabled=false;}
    }
  }
  function update(){
    const term=input.value.trim();
    if(term===query)return;
    query=term;
    clearTimeout(timer);
    pending?.abort();
    list.replaceChildren();
    list.hidden=more.hidden=true;
    offset=null;
    results.hidden=!query;
    onSearch(Boolean(query));
    status.textContent=query?'Searching chats…':'';
    if(query)timer=setTimeout(()=>{if(results.isConnected)void load(0);},220);
  }
  input.addEventListener('input',update);
  input.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&input.value){event.preventDefault();clear();}
  });
  bindSearchEnter(input,()=>list.querySelector('a.messages-item'),async()=>{
    if(list.childElementCount)return;
    clearTimeout(timer);
    pending?.abort();
    await load(0);
  });
  more.onclick=()=>{if(offset!==null&&!pending)void load(offset);};
  function clear(){input.value='';input.dispatchEvent(new Event('input',{bubbles:true}));}
  return {clear};
}
