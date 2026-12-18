import {api} from '../api.js';
import {confirmAction,esc,icon,iconButton} from '../ui.js';
import {jsonRequest} from './forms.js';
import {fullTime,shortTime} from './library-files.js';

const mention=/@\[([^\]\n]{1,80})\]\(([a-f0-9-]{36})\)/g;
// Comment text is plain. Mentions show as names, and line breaks are kept.
export function commentHtml(body){
  let html='',last=0;
  for(const match of String(body).matchAll(mention)){
    html+=esc(body.slice(last,match.index))+'<b class="comment-mention">@'+esc(match[1])+'</b>';
    last=match.index+match[0].length;
  }
  return (html+esc(String(body).slice(last))).replace(/\n/g,'<br>');
}
const columnName=n=>{let name='';n++;while(n>0){const r=(n-1)%26;name=String.fromCharCode(65+r)+name;n=Math.floor((n-1)/26);}return name;};
export const cellName=(offset,width=26)=>columnName(offset%width)+(Math.floor(offset/width)+1);

// The selected text inside an element: '' for a caret there, null when the selection is elsewhere.
function selectedText(within){
  const selection=getSelection();
  if(!selection?.rangeCount)return null;
  const range=selection.getRangeAt(0);
  if(!within?.contains(range.commonAncestorContainer))return null;
  return selection.isCollapsed?'':selection.toString().replace(/\s+/g,' ').trim().slice(0,500);
}
// Find a quote in an element's text and select it, so the editor scrolls to it and can replace it.
export function selectQuote(within,quote){
  if(!within||!quote)return null;
  const walker=document.createTreeWalker(within,NodeFilter.SHOW_TEXT);
  const nodes=[];let text='';
  for(let node=walker.nextNode();node;node=walker.nextNode()){nodes.push([node,text.length]);text+=node.data;}
  // Match across spacing differences, as the quote was taken with spaces collapsed.
  const pattern=new RegExp(quote.trim().split(/\s+/).map(word=>word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('\\s+'));
  const found=pattern.exec(text);
  if(!found)return null;
  const locate=offset=>{
    let index=nodes.findIndex(([,start],i)=>offset>=start&&(i===nodes.length-1||offset<nodes[i+1][1]));
    if(index<0)index=nodes.length-1;
    return [nodes[index][0],offset-nodes[index][1]];
  };
  const range=document.createRange();
  range.setStart(...locate(found.index));range.setEnd(...locate(found.index+found[0].length));
  const selection=getSelection();
  selection.removeAllRanges();selection.addRange(range);
  range.startContainer.parentElement?.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
  return range;
}

// A side panel of comment threads for one open file.
// `place()` says what is selected: {quote, cell, slide, question}; `text()` is the element that holds the file's words.
export function mountComments(dialog,{path,signal,place,text,canEdit,say}){
  const panel=document.createElement('aside');
  panel.className='studio-comments-panel';
  panel.hidden=true;
  panel.setAttribute('aria-label','Comments');
  panel.innerHTML=`<header class="staff-row staff-between"><h3>Comments</h3><div class="staff-row">
      <label class="staff-check" title="Show resolved comments"><input type="checkbox" data-show-resolved> Resolved</label>
      ${iconButton('x','Close comments',{attributes:'data-close-comments'})}</div></header>
    <form class="comment-new stack" data-new hidden>
      <div class="comment-quote" data-quote hidden></div>
      <label class="field"><span class="sr-only">New comment</span><textarea name="body" rows="3" maxlength="4000" placeholder="Add a comment. Type @ to mention someone." required></textarea></label>
      <div class="comment-people" data-people hidden role="listbox" aria-label="People to mention"></div>
      <label class="staff-check" data-suggest-toggle hidden><input type="checkbox" name="suggest"> Suggest a replacement for the selected text</label>
      <label class="field" data-suggest-field hidden>Replace with<textarea name="suggestion" rows="2" maxlength="4000"></textarea></label>
      <div class="staff-row staff-between"><button type="button" class="button outline" data-follow aria-pressed="false">${icon('bell')}<span>Notify me of changes</span></button>
      <button type="submit" class="button primary">Comment</button></div></form>
    <p role="status" class="muted"></p><ol class="comment-threads" data-threads></ol>`;
  dialog.append(panel);
  const find=s=>panel.querySelector(s),status=find('[role=status]'),form=find('[data-new]'),field=form.elements.body;
  let state={threads:[],role:'viewer',people:[],following:false,me:null},anchor=null,loaded=false,busy=false,quote='';
  const names=new Map();
  const listeners=new Set();
  const notify=()=>{for(const listener of listeners)listener(state.threads.filter(t=>!t.outcome).length);};
  const open=()=>!panel.hidden;
  const can=role=>({viewer:1,commenter:2,editor:3,owner:4})[state.role]>=({viewer:1,commenter:2,editor:3,owner:4})[role];
  async function load(){
    try{
      state=await api(path+'?comments=1',{signal});loaded=true;
      for(const person of state.people)names.set(person.name,person.user_id);
      draw();notify();
    }catch(error){status.textContent=error.message;}
  }
  async function send(method,data,message){
    if(busy)return false;
    busy=true;panel.setAttribute('aria-busy','true');
    try{
      const result=await api(path+'?comments=1',{...jsonRequest(method,data),signal});
      if(result.threads)state.threads=result.threads;
      if(result.following!==undefined)state.following=result.following;
      status.textContent=message+(result.skipped?' · '+result.skipped+' mentioned '+(result.skipped===1?'person cannot':'people cannot')+' open this file, so they were not notified.':'');
      draw();notify();return true;
    }catch(error){status.textContent=error.message;return false;}
    finally{busy=false;panel.removeAttribute('aria-busy');}
  }
  // Mentions are typed as @Name and sent as @[Name](id), taking the longest known name.
  function encodeMentions(value){
    let out='',i=0;
    while(i<value.length){
      if(value[i]==='@'){
        const rest=value.slice(i+1);
        const match=[...names.keys()].filter(name=>rest.startsWith(name)).sort((a,b)=>b.length-a.length)[0];
        if(match){out+='@['+match+']('+names.get(match)+')';i+=1+match.length;continue;}
      }
      out+=value[i++];
    }
    return out;
  }
  function anchorLabel(a){
    if(!a)return '';
    const parts=[a.cell&&'Cell '+a.cell,Number.isInteger(a.slide)&&'Slide '+(a.slide+1),Number.isInteger(a.question)&&'Question '+(a.question+1)].filter(Boolean);
    return (a.quote?'<q>'+esc(a.quote)+'</q>':'')+(parts.length?'<small>'+esc(parts.join(' · '))+'</small>':'');
  }
  function comment(c,top){
    const mine=c.author_id===state.me;
    return `<article class="comment" data-comment="${c.id}"><header><strong>${esc(c.author)}</strong>
      <time title="${esc(fullTime(c.created_at))}">${esc(shortTime(c.created_at))}${c.edited_at?' · edited':''}</time>
      ${mine||can('editor')?`<span class="comment-tools">${mine?iconButton('edit','Edit comment',{attributes:'data-edit'}):''}${iconButton('trash','Delete comment',{danger:true,attributes:'data-delete'})}</span>`:''}</header>
      <div class="comment-body">${commentHtml(c.body)}</div>
      ${top&&c.suggestion!==null?`<div class="comment-suggestion"><span>Replace with</span><ins>${esc(c.suggestion)}</ins></div>`:''}</article>`;
  }
  function draw(){
    form.hidden=!can('commenter');
    const follow=find('[data-follow]');
    follow.hidden=!state.me;
    follow.setAttribute('aria-pressed',String(state.following));
    follow.lastElementChild.textContent=state.following?'Notifying you of changes':'Notify me of changes';
    const showResolved=find('[data-show-resolved]').checked;
    const shown=state.threads.filter(t=>showResolved||!t.outcome);
    find('[data-threads]').innerHTML=shown.map(t=>`<li class="comment-thread${t.outcome?' resolved':''}" data-thread="${t.id}">
      ${t.anchor?`<button type="button" class="comment-anchor" data-jump>${anchorLabel(t.anchor)}</button>`:''}
      ${comment(t,true)}${t.replies.map(r=>comment(r,false)).join('')}
      ${t.outcome?`<p class="muted comment-outcome">${esc({resolved:'Resolved',accepted:'Suggestion accepted',rejected:'Suggestion rejected'}[t.outcome])}${t.resolved_by?' by '+esc(t.resolved_by):''}</p>`:''}
      <div class="staff-row comment-actions">
        ${can('commenter')?`<button type="button" class="button outline" data-reply>${icon('reply')} Reply</button>`:''}
        ${can('commenter')?(t.outcome?`<button type="button" class="button outline" data-reopen>Reopen</button>`:
          t.suggestion!==null&&can('editor')?`<button type="button" class="button primary" data-accept>${icon('check')} Accept</button><button type="button" class="button outline" data-reject>Reject</button>`:
          `<button type="button" class="button outline" data-resolve>${icon('check')} Resolve</button>`):''}
      </div></li>`).join('')||`<li class="muted">${loaded?(state.threads.length?'No open comments.':'No comments yet.'+(can('commenter')?' Select something in the file, then write a comment.':'')):'Loading comments…'}</li>`;
  }
  function refreshAnchor(){
    const where=place?.()??{};
    anchor={...where,...(quote?{quote}:{})};
    if(!Object.keys(anchor).length)anchor=null;
    const box=find('[data-quote]');
    box.hidden=!anchor;
    box.innerHTML=anchor?anchorLabel(anchor):'';
    find('[data-suggest-toggle]').hidden=!anchor?.quote||!canEdit?.text;
    if(find('[data-suggest-toggle]').hidden){form.elements.suggest.checked=false;find('[data-suggest-field]').hidden=true;}
  }
  // People to mention appear while typing @ and a name.
  function suggestPeople(){
    const box=find('[data-people]'),value=field.value.slice(0,field.selectionStart),at=value.lastIndexOf('@');
    const typed=at>=0&&!/\s{2}|\n/.test(value.slice(at))?value.slice(at+1):null;
    const matches=typed===null?[]:state.people.filter(person=>person.name.toLowerCase().includes(typed.toLowerCase())&&person.user_id!==state.me).slice(0,6);
    box.hidden=!matches.length;
    box.innerHTML=matches.map(person=>`<button type="button" role="option" data-mention="${esc(person.name)}">${esc(person.name)}</button>`).join('');
    box.onclick=event=>{
      const pick=event.target.closest('[data-mention]');
      if(!pick)return;
      const start=field.value.lastIndexOf('@',field.selectionStart-1);
      field.setRangeText('@'+pick.dataset.mention+' ',start,field.selectionStart,'end');
      box.hidden=true;field.focus();
    };
  }
  field.addEventListener('input',suggestPeople);
  form.elements.suggest.addEventListener('change',()=>{find('[data-suggest-field]').hidden=!form.elements.suggest.checked;});
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    const suggestion=form.elements.suggest.checked?form.elements.suggestion.value:null;
    if(await send('POST',{body:encodeMentions(field.value.trim()),anchor,suggestion},suggestion!==null?'Suggestion added':'Comment added')){
      form.reset();quote='';refreshAnchor();find('[data-suggest-field]').hidden=true;
    }
  });
  find('[data-show-resolved]').onchange=draw;
  find('[data-close-comments]').onclick=()=>toggle(false);
  panel.addEventListener('click',async event=>{
    const button=event.target.closest('button');
    const thread=button?.closest('[data-thread]'),id=thread?.dataset.thread;
    if(!button)return;
    if(button.matches('[data-follow]'))return send('PUT',{action:state.following?'unfollow':'follow'},state.following?'You will not be notified of changes':'You will be notified of changes, at most once an hour');
    if(!thread)return;
    const target=state.threads.find(t=>t.id===id);
    if(button.matches('[data-jump]')){
      if(!selectQuote(text?.(),target?.anchor?.quote)&&target?.anchor?.quote)status.textContent='That text is no longer in the file.';
      canEdit?.go?.(target.anchor);
      return;
    }
    if(button.matches('[data-resolve]'))return send('PUT',{id,action:'resolve'},'Resolved');
    if(button.matches('[data-reopen]'))return send('PUT',{id,action:'reopen'},'Reopened');
    if(button.matches('[data-reject]'))return send('PUT',{id,action:'reject'},'Suggestion rejected');
    if(button.matches('[data-accept]')){
      // Change the text first, so accepting never marks a change that did not happen.
      const applied=canEdit?.text&&canEdit.replace?.(target.anchor.quote,target.suggestion);
      if(!applied){status.textContent='That text is no longer in the file, so the suggestion cannot be applied. Reject it, or change the text yourself.';return;}
      return send('PUT',{id,action:'accept'},'Suggestion accepted');
    }
    if(button.matches('[data-reply]')){
      if(thread.querySelector('.comment-reply'))return thread.querySelector('.comment-reply textarea').focus();
      const reply=document.createElement('form');
      reply.className='comment-reply stack';
      reply.innerHTML=`<label class="field"><span class="sr-only">Reply</span><textarea rows="2" maxlength="4000" required placeholder="Reply"></textarea></label>
        <div class="staff-row"><button type="submit" class="button primary">Reply</button><button type="button" class="button outline" data-cancel-reply>Cancel</button></div>`;
      thread.querySelector('.comment-actions').before(reply);
      const box=reply.querySelector('textarea');box.focus();
      reply.querySelector('[data-cancel-reply]').onclick=()=>reply.remove();
      reply.onsubmit=async submit=>{submit.preventDefault();await send('POST',{thread:id,body:encodeMentions(box.value.trim())},'Reply added');};
      return;
    }
    const item=button.closest('[data-comment]');
    if(button.matches('[data-delete]')&&await confirmAction(item.dataset.comment===id?'Delete this comment and its replies?':'Delete this reply?',{label:'Delete',danger:true}))
      return send('PUT',{id:item.dataset.comment,action:'delete'},'Deleted');
    if(button.matches('[data-edit]')){
      const original=[target,...target.replies].find(c=>c.id===item.dataset.comment);
      const body=item.querySelector('.comment-body');
      body.innerHTML=`<form class="stack"><textarea rows="3" maxlength="4000" required>${esc(original.body.replace(mention,'@$1'))}</textarea>
        <div class="staff-row"><button type="submit" class="button primary">Save</button><button type="button" class="button outline">Cancel</button></div></form>`;
      const edit=body.querySelector('form');
      edit.querySelector('textarea').focus();
      edit.querySelector('[type=button]').onclick=draw;
      edit.onsubmit=submit=>{submit.preventDefault();send('PUT',{id:original.id,action:'edit',body:encodeMentions(edit.querySelector('textarea').value.trim())},'Comment updated');};
    }
  });
  function toggle(show=panel.hidden){
    panel.hidden=!show;
    dialog.classList.toggle('comments-open',show);
    if(show){refreshAnchor();if(!loaded)void load();else draw();if(can('commenter'))field.focus({preventScroll:true});}
    notify();
    return show;
  }
  // The last text selected in the file becomes the quote, even after moving into the panel to write.
  document.addEventListener('selectionchange',()=>{
    const picked=selectedText(text?.());
    if(picked===null)return;
    quote=picked;
    if(open())refreshAnchor();
  },{signal});
  void load();
  return {toggle,open,refresh:()=>load(),onCount:listener=>{listeners.add(listener);listener(state.threads.filter(t=>!t.outcome).length);},say};
}
