import {mentionQuery,hashtagRanges} from '../chat-mentions.js';
import {api} from '../api.js';
import {esc,showAvatar} from '../ui.js';
import {bindLiveMemberLookup,jsonRequest,memberLookupQuery} from './forms.js';

export const tagFields=`<fieldset class="v2-form"><legend>Tag members</legend>
  <label class="field">Display name, email, or phone<input type="search" data-tag-query maxlength="254" autocomplete="off"></label>
  <p role="status" class="member-lookup-status" data-tag-status></p><div class="member-lookup-matches" data-tag-matches></div>
  <button class="button outline" type="button" data-find-tags>Find</button><div data-tagged></div></fieldset>`;

export function bindGlimmerTags(form,initial=[],changed=()=>{}){
  const input=form.querySelector('[data-tag-query]');
  const find=form.querySelector('[data-find-tags]');
  const matches=form.querySelector('[data-tag-matches]');
  const tagged=form.querySelector('[data-tagged]');
  const status=form.querySelector('[data-tag-status]');
  const selected=new Map(initial.filter(member=>member.memberCode).map(member=>[member.memberCode,member]));
  const caption=form.elements.caption;
  const inline=new Set(initial.filter(member=>member.memberCode&&containsMember(caption.value,member)).map(member=>member.memberCode));
  function render(){
    tagged.innerHTML=[...selected.values()].map(member=>
      '<button class="button text-button" type="button" data-remove-tag="'+esc(member.memberCode)+'" aria-label="Remove tag for '+esc(member.name)+'">'+esc(member.name)+' ×</button>'
    ).join('');
  }
  tagged.onclick=event=>{
    const button=event.target.closest('[data-remove-tag]');
    if(button){
      const id=button.dataset.removeTag,member=selected.get(id);
      if(inline.delete(id)&&member){
        caption.value=caption.value.replace(memberPattern(member.name),'').trim();
        caption.dispatchEvent(new Event('input',{bubbles:true}));
      }
      selected.delete(id);render();changed();find.focus();
    }
  };
  const lookup=bindLiveMemberLookup(input,find,{
    clear:()=>{matches.replaceChildren();status.textContent='';},
    start:()=>{status.textContent='Finding members…';},
    lookup:(value,signal)=>api('direct-messages/lookup',{...jsonRequest('POST',{...memberLookupQuery(value),selectMember:true}),signal}),
    firstResult:()=>matches.querySelector('button'),
    error:error=>{status.textContent=error.message;},
    results:data=>{
      status.textContent=!data.matches.length?'No matching members.':data.more?'Showing the first matches. Type more to narrow the search.':'Choose a member to tag.';
      for(const member of data.matches){
        const button=document.createElement('button');
        button.className='messages-item';
        button.type='button';
        button.innerHTML='<span class="messages-item-icon direct-avatar" aria-hidden="true"></span><span class="messages-item-label"><strong>'+
          esc(member.name)+'</strong><span>'+esc([member.email,member.phone].filter(Boolean).join(' · '))+'</span></span>';
        showAvatar(button.firstElementChild,member);
        button.onclick=()=>{
          if(selected.size>=10&&!selected.has(member.memberCode)){status.textContent='Choose up to 10 members.';return;}
          inline.delete(member.memberCode);
          selected.set(member.memberCode,member);
          input.value='';lookup.reset();render();changed();input.focus({preventScroll:true});
        };
        matches.append(button);
      }
    }
  });
  caption.addEventListener('input',()=>{
    for(const id of inline){if(!containsMember(caption.value,selected.get(id))){inline.delete(id);selected.delete(id);render();changed();}}
  });
  const inlinePicker=bindInlineMemberPicker(caption,member=>{
    if(selected.size>=10&&!selected.has(member.memberCode)){status.textContent='Choose up to 10 members.';return false;}
    inline.add(member.memberCode);selected.set(member.memberCode,member);render();changed();return true;
  });
  render();
  return {members:()=>[...selected.values()],ids:()=>[...selected.keys()],reset:()=>{selected.clear();inline.clear();input.value='';lookup.reset();inlinePicker.hide();render();changed();}};
}

// Search only when the user begins an @ mention; the existing approved-member
// lookup and tag-set write remain the authority for recipient eligibility.
export function bindInlineMemberPicker(input,onChoose){
  const list=document.createElement('div');
  list.className='chat-mention-options';
  list.hidden=true;
  list.setAttribute('aria-label','Member suggestions');
  list.setAttribute('role','group');
  input.insertAdjacentElement('afterend',list);
  let generation=0,timer,query,active=0,controller;
  const hide=()=>{generation++;clearTimeout(timer);controller?.abort();controller=undefined;list.hidden=true;list.replaceChildren();input.removeAttribute('data-live-member-search');};
  const reveal=()=>{
    input.setAttribute('data-live-member-search','');
    globalThis.ACSViewport?.revealMemberSearch?.(input);
  };
  function message(text){
    const status=document.createElement('small');
    status.setAttribute('role','status');status.textContent=text;
    list.replaceChildren(status);list.hidden=false;reveal();
  }
  function choose(member){
    const current=mentionQuery(input.value,input.selectionStart);
    if(!current||current.start!==query?.start||current.query!==query.query)return;
    const token='@'+member.name.replace(/[@\s]+/gu,' ').trim()+' ';
    if(input.value.length-current.end+current.start+token.length>input.maxLength)return;
    if(onChoose(member)===false)return;
    input.setRangeText(token,current.start,current.end,'end');
    input.focus({preventScroll:true});
    input.dispatchEvent(new Event('input',{bubbles:true}));
    hide();
  }
  function update(){
    hide();
    query=mentionQuery(input.value,input.selectionStart);
    if(!query||query.query.trim().length<1||input.selectionStart!==input.selectionEnd)return;
    const request=generation;
    message('Finding members…');
    timer=setTimeout(async()=>{
      try{
        const signal=(controller=new AbortController()).signal;
        const {matches}=await api('direct-messages/lookup',{...jsonRequest('POST',{name:query.query.trim(),selectMember:true,live:true}),signal});
        if(request!==generation||!input.isConnected||document.activeElement!==input)return;
        active=0;list.replaceChildren();
        if(!matches.length){message('No matching members.');return;}
        for(const member of matches){
          const button=document.createElement('button');
          button.type='button';button.tabIndex=-1;
          button.textContent='@'+member.name+(member.email?' · '+member.email:'');
          button.addEventListener('mousedown',e=>e.preventDefault());
          button.onclick=()=>choose(member);
          list.append(button);
        }
        list.hidden=!list.children.length;
        list.firstElementChild?.setAttribute('aria-selected','true');
        reveal();
      }catch(error){if(request===generation)message(error.message);}
    },200);
  }
  input.addEventListener('input',e=>{if(!e.isComposing)update();});
  input.addEventListener('compositionend',update);
  input.addEventListener('blur',hide);
  input.addEventListener('keydown',e=>{
    if(list.hidden||e.isComposing)return;
    if(e.key==='Escape'){e.preventDefault();hide();return;}
    if(!list.querySelector('button'))return;
    if(e.key==='ArrowUp'||e.key==='ArrowDown'){
      e.preventDefault();active=(active+(e.key==='ArrowDown'?1:-1)+list.children.length)%list.children.length;
      [...list.children].forEach((button,i)=>button.setAttribute('aria-selected',String(i===active)));
      const option=list.children[active];
      const top=option.getBoundingClientRect().top-list.getBoundingClientRect().top+list.scrollTop;
      if(top<list.scrollTop)list.scrollTop=top;
      else if(top+option.offsetHeight>list.scrollTop+list.clientHeight)list.scrollTop=top+option.offsetHeight-list.clientHeight;
    }
    if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();list.children[active]?.click();}
  });
  return {hide};
}

function memberPattern(name){
    const token='@'+name.replace(/[@\s]+/gu,' ').trim();
    if(token==='@')return /(?!) /gu;
    return new RegExp('(?<![\\p{L}\\p{N}\\p{M}_@])'+token.replace(/[.*+?^\${}()|[\]\\]/g,'\\$&')+'(?![\\p{L}\\p{N}\\p{M}_@-])','giu');
}
function containsMember(text,member){return !!member&&memberPattern(member.name).test(text);}

export function glimmerTagText(text,tags=[]){
  const ranges=hashtagRanges(text);
  for(const {name} of tags){
    const pattern=memberPattern(name);
    for(const match of text.matchAll(pattern))ranges.push({start:match.index,end:match.index+match[0].length});
  }
  let start=0,html='';
  for(const range of ranges.sort((a,b)=>a.start-b.start||b.end-a.end)){
    if(range.start<start)continue;
    html+=esc(text.slice(start,range.start))+'<span class="'+(range.hashtag?'chat-hashtag':'chat-mention')+'">'+esc(text.slice(range.start,range.end))+'</span>';
    start=range.end;
  }
  return html+esc(text.slice(start));
}
