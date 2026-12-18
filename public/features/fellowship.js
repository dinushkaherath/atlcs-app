import {api} from '../api.js';
import {groupDialog} from '../groups.js';
import {bindSearchEnter,addFieldClear,confirmAction,esc,icon,iconButton} from '../ui.js';
import {post,errorIn} from './community-common.js';
import {bindForm,protectDialog,protectInput} from './forms.js';

const dates=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});
const timestamp=created=>`<time class="muted" datetime="${new Date(created).toISOString()}">${esc(dates.format(created))}</time>`;
const pollFields=`<label class="field">Question<input name="question" maxlength="160" required></label>
<label class="field">Choices (one per line)<textarea name="options" rows="4" required></textarea></label>
<label class="field">Selection<select name="selection"><option value="single">One choice</option><option value="multiple">Multiple choices</option></select></label>
<label class="field">Voting deadline (optional)<input name="deadline" type="datetime-local"></label>
<label class="field poll-permission"><span><input name="blind" type="checkbox"> Blind poll (hide results until voting ends)</span><small class="muted">Reveal results at the deadline, or when everyone in the group votes if no deadline is set. Blind mode and its deadline cannot be changed after creation.</small></label>
<label class="field poll-permission"><span><input name="membersEdit" type="checkbox"> Allow other group members to edit</span></label>`;
const tools={
  prayer:{label:'Add a prayer request',submit:'Share request',fields:
    '<p class="muted">Visible to members of this group. Share only what you have permission to share.</p><label class="field">Prayer request<textarea name="body" maxlength="800" required></textarea></label>'},
  poll:{label:'Create a poll',submit:'Create poll',fields:
    pollFields}
};

export function prayerActions(prayer){
  const total=prayer.total??0,mine=prayer.mine??0;
  return `${prayer.answeredAt!=null?'<div class="prayer-answered">✓ Answered</div>':''}<div class="prayer-counts"><span>${total===0?'Be the first to pray':total+' '+(total===1?'prayer':'prayers')}</span>${mine?'<span>Yours: '+mine+'</span>':''}</div>
    ${mine&&Number.isFinite(prayer.lastPrayed)?`<div class="prayer-last-time muted">You last prayed: ${timestamp(prayer.lastPrayed)}</div>`:''}
    <div class="prayer-actions"><button type="button" class="prayer-respond" data-prayer-id="${esc(prayer.id)}" data-prayer-action="prayed">${icon('heart')} Prayed</button>
    ${mine?`<button type="button" class="prayer-undo" data-prayer-id="${esc(prayer.id)}" data-prayer-action="undo-prayed" aria-label="Undo my last prayer">Undo</button>`:''}</div>
    ${prayer.canMarkAnswered?`<button type="button" class="prayer-undo" data-prayer-id="${esc(prayer.id)}" data-prayer-action="prayer-answered" data-answered="${prayer.answeredAt==null}">${prayer.answeredAt==null?'Mark answered':'Reopen request'}</button>`:''}`;
}

// Each bar represents its share of all selections (including multi-choice ballots).
function pollShare(count,total){return total>0?100*count/total:0;}
const savedPollChoices=poll=>poll.votes.filter(v=>v.mine).map(v=>v.choice);
export const pollClosed=poll=>poll.revealedAt!=null||poll.deadline!=null&&poll.deadline<=Date.now();
export function pollChoices(poll){
  const hidden=poll.resultsHidden===true;
  const total=hidden?0:poll.votes.reduce((sum,v)=>sum+(v.count??0),0);
  const closed=pollClosed(poll);
  const instructions=closed?'Voting closed':poll.multiple?'Select all that apply':'Select one choice';
  const deadline=poll.deadline==null?(poll.blind?(closed?' · Everyone voted':' · Reveals when everyone votes'):''):` · ${closed?'Ended':'Closes'} ${esc(dates.format(poll.deadline))}`;
  return `<div class="poll-meta" data-poll-deadline="${poll.deadline??''}">${instructions}${deadline}${hidden?' · Blind poll · Results hidden':poll.blind?' · Blind poll':''}</div>`+
    poll.options.map((option,choice)=>{
      const vote=poll.votes.find(v=>v.choice===choice);
      const count=vote?.count??0;
      return `<button class="poll-choice" type="button" data-poll-id="${esc(poll.id)}" data-vote="${choice}" aria-pressed="${Boolean(vote?.mine)}"${hidden?'':` style="--poll-share:${pollShare(count,total)}%"`}${closed?' disabled':''}>
        <span class="poll-choice-mark ${poll.multiple?'multiple':''}" aria-hidden="true">${vote?.mine?'✓':''}</span>
        <span class="poll-choice-text">${esc(option)}</span>${hidden?'':`<span class="poll-choice-count" aria-label="${count} ${count===1?'vote':'votes'}">${count}</span>`}</button>`;
    }).join('')+(stagedPoll(poll)&&!closed?`<button type="button" class="button outline" data-poll-id="${esc(poll.id)}" data-submit-vote disabled>Submit choices</button>`:'')+(poll.canEdit&&!(poll.blind&&closed)?iconButton('edit','Edit poll',{attributes:`data-edit-poll="${esc(poll.id)}" aria-haspopup="dialog"`}):'');
}
// In a no-deadline blind multi-choice poll, the last voter must be able
// to select their entire ballot before the group-wide reveal occurs.
function stagedPoll(poll){return poll.blind&&poll.deadline==null&&poll.multiple;}
export function pollSelectionAction(container,poll,button){
  const selected=[...container.querySelectorAll('[data-vote][aria-pressed="true"]')].map(node=>Number(node.dataset.vote));
  const submit=button.hasAttribute('data-submit-vote');
  const choice=Number(button.dataset.vote);
  const choices=submit?selected:selected.includes(choice)?selected.filter(c=>c!==choice):poll.multiple?[...selected,choice]:[choice];
  if(submit||!stagedPoll(poll))return {kind:'vote',id:poll.id,revision:poll.revision??1,choices};
  previewPollVote(container,poll,choices);
  const saved=savedPollChoices(poll);
  container.querySelector('[data-submit-vote]').disabled=choices.length===saved.length&&choices.every(c=>saved.includes(c));
  return null;
}

export function updatePollChoices(container,poll,previous,choices){
  // Retain button nodes for vote totals so the bars can transition and focus stays put.
  if(!previous||poll.id!==previous.id||poll.revision!==previous.revision||
      poll.resultsHidden!==previous.resultsHidden||poll.revealedAt!==previous.revealedAt){
    container.innerHTML=pollChoices(poll);
    if(!choices)return;
  }
  previewPollVote(container,poll,choices??savedPollChoices(poll));
  const submit=container.querySelector('[data-submit-vote]');
  if(submit)submit.disabled=true;
  refreshPollDeadlines(container);
}
// Paint the reader's selection immediately, without inventing other voters' counts.
export function previewPollVote(container,poll,choices){
  const counts=poll.resultsHidden?[]:poll.options.map((_,choice)=>{
    const vote=poll.votes.find(v=>v.choice===choice);
    return (vote?.count??0)+Number(choices.includes(choice))-Number(!!vote?.mine);
  });
  const total=counts.reduce((sum,count)=>sum+count,0);
  for(const button of container.querySelectorAll('[data-vote]')){
    const choice=Number(button.dataset.vote);
    const selected=choices.includes(choice);
    button.setAttribute('aria-pressed',String(selected));
    button.querySelector('.poll-choice-mark').textContent=selected?'✓':'';
    const count=button.querySelector('.poll-choice-count');
    if(count){
      const current=counts[choice];
      count.textContent=current;
      count.setAttribute('aria-label',current+' '+(current===1?'vote':'votes'));
      button.style.setProperty('--poll-share',pollShare(current,total)+'%');
    }
  }
}
export function refreshPollDeadlines(container){
  for(const meta of container.querySelectorAll('[data-poll-deadline]')){
    const deadline=Number(meta.dataset.pollDeadline);
    if(deadline&&deadline<=Date.now()){
      if(!meta.textContent.startsWith('Voting closed'))meta.textContent='Voting closed · Ended '+dates.format(deadline)+(meta.textContent.includes('Results hidden')?' · Awaiting results':'');
      for(const button of meta.parentElement.querySelectorAll('[data-vote]'))button.disabled=true;
    }
  }
}
function pollFormData(data,membersEdit,blind=data.has('blind')){
  const options=data.get('options').split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  if(options.length<2||options.length>6||options.some(option=>option.length>80)||new Set(options.map(x=>x.toLowerCase())).size!==options.length)
    throw new Error('Enter 2–6 distinct choices of up to 80 characters each.');
  const deadline=data.get('deadline')?new Date(data.get('deadline')).getTime():null;
  if(deadline!==null&&!Number.isFinite(deadline))throw new Error('Enter a valid deadline.');
  return {blind,question:data.get('question').trim(),options,multiple:data.get('selection')==='multiple',deadline,membersEdit:membersEdit??data.has('membersEdit')};
}
export function openPollEditor(container,id,poll,onPost){
  const dialog=groupDialog(container,'Edit poll');
  const content=dialog.querySelector('[data-group-dialog-content]');
  content.innerHTML=`<form class="v2-form">${pollFields}
    <p class="muted">Changing the choices or selection mode clears existing votes. Other edits keep them.</p>
    <button class="button primary" type="submit">Save changes</button><p role="status"></p></form>`;
  const form=content.querySelector('form');
  form.elements.question.value=poll.question;
  form.elements.options.value=poll.options.join('\n');
  form.elements.selection.value=poll.multiple?'multiple':'single';
  if(poll.deadline!=null){const date=new Date(poll.deadline);form.elements.deadline.value=new Date(poll.deadline-date.getTimezoneOffset()*60000).toISOString().slice(0,16);}
  form.elements.blind.checked=!!poll.blind;
  form.elements.blind.disabled=true;
  form.elements.deadline.readOnly=!!poll.blind;
  form.elements.membersEdit.checked=poll.membersEdit;
  form.elements.membersEdit.disabled=!poll.mine;
  if(!poll.mine)form.elements.membersEdit.closest('label').hidden=true;
  const changes=protectInput(form);
  protectDialog(dialog,changes,{closeButton:dialog.querySelector('.dm-action-header button')});
  bindForm(form,async data=>{
    const settings=pollFormData(data,poll.mine?undefined:poll.membersEdit,!!poll.blind);
    if(form.elements.deadline.value&&poll.deadline!=null&&Math.floor(poll.deadline/60000)===Math.floor(settings.deadline/60000))settings.deadline=poll.deadline;
    const resetVotes=JSON.stringify(settings.options)!==JSON.stringify(poll.options)||settings.multiple!==poll.multiple;
    if(resetVotes&&!await confirmAction('Changing the choices or selection mode clears existing votes. Save anyway?',{label:'Save and clear votes',danger:true}))return;
    await api('groups/'+encodeURIComponent(id)+'/fellowship',post({kind:'edit-poll',id:poll.id,revision:poll.revision,resetVotes,...settings}));
    if(dialog.open){changes.saved();dialog.close();onPost(false);}
  },{lockFields:true});
}

function historyCard(kind,item){
  const jump=item.messageId?'<button type="button" class="button text-button" data-view-fellowship-message="'+esc(item.messageId)+'">View in chat</button>':'';
  const header=`<div class="fellowship-card-meta"><strong>${esc(item.author)}</strong>${timestamp(item.created)}</div>`;
  const body=kind==='prayer'?
    `<p class="fellowship-card-body">${esc(item.body)}</p><div class="prayer-card-actions">${prayerActions({id:item.id,answeredAt:item.answeredAt,canMarkAnswered:!!item.mine,...item.response})}</div>`:
    `<h3 class="fellowship-card-body">${esc(item.question)}</h3><div class="poll-choices">${pollChoices(item)}</div>`;
  const remove=kind==='prayer'&&item.mine?iconButton('trash','Remove prayer request',{danger:true,attributes:'data-remove="'+esc(item.id)+'"'}):'';
  return `<article tabindex="-1" class="panel fellowship-history-card" data-history-item="${esc(item.id)}">${header}${body}
    ${jump||remove?'<div class="fellowship-card-footer">'+jump+remove+'</div>':''}</article>`;
}

export function openFellowshipHistory(container,id,initialKind='prayer',{onPost=()=>{},onReveal}={}){
  const path='groups/'+encodeURIComponent(id)+'/fellowship';
  const dialog=groupDialog(container,'Prayer & polls');
  dialog.classList.add('fellowship-history-dialog');
  const content=dialog.querySelector('[data-group-dialog-content]');
  content.innerHTML=`<div class="fellowship-history-tabs" role="group" aria-label="History type">
    <button type="button" data-history-kind="prayer">Prayer requests</button>
    <button type="button" data-history-kind="poll">Polls</button></div>
    <label class="field fellowship-history-search"><input type="search" aria-label="Search history" placeholder="Search history" maxlength="120"></label>
    <div class="fellowship-history-scroll"><div class="stack" data-history-items></div>
    <button type="button" class="button outline" data-history-more hidden>Load older</button></div>
    <p role="status" data-history-status></p>`;
  const search=content.querySelector('input'),list=content.querySelector('[data-history-items]'),more=content.querySelector('[data-history-more]'),scroll=content.querySelector('.fellowship-history-scroll'),status=content.querySelector('[data-history-status]');
  addFieldClear(search);
  let kind=initialKind,query='',nextCursor=null,generation=0,timer,pending;
  const records=new Map();
  function url(extra={}){
    return path+'?'+new URLSearchParams({history:kind,...(query?{q:query}:{}),...extra});
  }
  function emptyStatus(){
    status.textContent=records.size?'':query?'No matching '+(kind==='prayer'?'prayer requests.':'polls.'):kind==='prayer'?'No prayer requests yet.':'No polls yet.';
  }
  async function load(cursor=null){
    const current=generation,controller=new AbortController();
    pending=controller;more.disabled=true;
    status.textContent=cursor?'Loading older items…':'Loading history…';
    try{
      const data=await api(url(cursor?{before:String(cursor.created),beforeId:cursor.id}:{}),{signal:controller.signal});
      if(current!==generation||!dialog.open||!dialog.isConnected||controller.signal.aborted)return;
      if(!Array.isArray(data.items))throw new Error('History is unavailable. Please update ACS and try again.');
      for(const item of data.items){if(records.has(item.id))continue;records.set(item.id,item);list.insertAdjacentHTML('beforeend',historyCard(kind,item));}
      nextCursor=data.nextCursor;
      more.hidden=!nextCursor;
      emptyStatus();
    }catch(error){
      if(current===generation&&dialog.open&&!controller.signal.aborted){
        errorIn(status,error);
        more.hidden=false;more.textContent=cursor?'Retry loading older':'Retry';
      }
    }finally{
      if(pending===controller){pending=null;more.disabled=false;}
    }
  }
  function restart(delay=0){
    generation++;clearTimeout(timer);pending?.abort();pending=null;
    records.clear();list.replaceChildren();scroll.scrollTop=0;nextCursor=null;
    more.hidden=true;more.textContent='Load older';
    for(const button of content.querySelectorAll('[data-history-kind]'))button.setAttribute('aria-pressed',String(button.dataset.historyKind===kind));
    status.textContent='Loading history…';
    if(delay)timer=setTimeout(()=>{if(dialog.open)void load();},delay);else void load();
  }
  async function refreshItem(itemId,current){
    if(current!==generation||!dialog.open||!dialog.isConnected)return;
    const data=await api(url({item:itemId}));
    if(current!==generation||!dialog.open||!dialog.isConnected)return;
    const node=[...list.children].find(el=>el.dataset.historyItem===itemId),item=data.items?.[0];
    if(!node)return;
    if(item){
      if(JSON.stringify(item)===JSON.stringify(records.get(itemId)))return;
      records.set(itemId,item);node.outerHTML=historyCard(kind,item);
    }
    else{records.delete(itemId);node.remove();}
    emptyStatus();
  }
  content.querySelector('.fellowship-history-tabs').onclick=event=>{
    const button=event.target.closest('[data-history-kind]');
    if(!button||button.dataset.historyKind===kind)return;
    kind=button.dataset.historyKind;search.value='';query='';search.dispatchEvent(new Event('input',{bubbles:true}));restart();
  };
  search.addEventListener('input',()=>{const term=search.value.trim();if(term!==query){query=term;restart(250);}});
  bindSearchEnter(search,()=>list.firstElementChild,async()=>{
    if(list.firstElementChild)return;
    clearTimeout(timer);pending?.abort();await load();
  },card=>{
    const jump=card.querySelector('[data-view-fellowship-message]');
    if(jump)jump.focus();else card.focus();
  });
  more.onclick=()=>{if(!pending){more.textContent='Load older';void load(nextCursor);}};
  list.onclick=async event=>{
    const button=event.target.closest('button');
    const card=button?.closest('[data-history-item]');
    if(!card||card.inert||button.disabled)return;
    const item=records.get(card.dataset.historyItem);
    if(!item)return;
    if(button.dataset.viewFellowshipMessage){dialog.close();onReveal?.(Number(button.dataset.viewFellowshipMessage));return;}
    const current=generation;
    if(button.dataset.editPoll){
      openPollEditor(container,id,item,()=>{onPost(false);void refreshItem(item.id,current).catch(error=>errorIn(status,error));});
      return;
    }
    const remove=button.dataset.remove;
    if(remove&&!await confirmAction('Remove this prayer request?',{label:'Remove',danger:true}))return;
    const data=remove?{kind:'remove-prayer',id:remove}:button.dataset.prayerId?{kind:button.dataset.prayerAction,id:button.dataset.prayerId,...(button.dataset.prayerAction==='prayer-answered'?{answered:button.dataset.answered==='true'}:{})}:button.dataset.pollId?pollSelectionAction(card,item,button):null;
    if(!data)return;
    if(data.kind==='vote')previewPollVote(card,item,data.choices);
    card.inert=true;status.textContent='';
    try{
      const reply=await api(path,post(data));onPost(false);
      if(data.kind==='vote'&&reply.poll&&current===generation&&dialog.open){
        const updated={...item,...reply.poll};records.set(item.id,updated);
        card.querySelector('.fellowship-card-body').textContent=updated.question;
        updatePollChoices(card.querySelector('.poll-choices'),updated,item);
      }else await refreshItem(item.id,current);
    }
    catch(error){if(current===generation&&dialog.open){if(data.kind==='vote')updatePollChoices(card.querySelector('.poll-choices'),item,item);errorIn(status,error);}}
    finally{card.inert=false;}
  };
  const revealing=new Set();
  let revealTicks=0;
  const deadlineTimer=setInterval(()=>{
    if(!dialog.open||!dialog.isConnected){clearInterval(deadlineTimer);return;}
    refreshPollDeadlines(list);
    revealTicks++;
    if(kind!=='poll'||navigator.onLine===false)return;
    for(const item of records.values()){
      if(!item.resultsHidden||(item.deadline==null?revealTicks%5!==0:item.deadline>Date.now())||revealing.has(item.id))continue;
      const card=[...list.children].find(el=>el.dataset.historyItem===item.id);
      if(card?.inert)continue;
      revealing.add(item.id);
      void refreshItem(item.id,generation).catch(()=>{}).finally(()=>revealing.delete(item.id));
    }
  },1000);
  dialog.addEventListener('close',()=>{generation++;clearTimeout(timer);clearInterval(deadlineTimer);pending?.abort();},{once:true});
  restart();
  content.querySelector('[data-history-kind][aria-pressed="true"]').focus({preventScroll:true});
}

export function openGroupComposer(container,id,picker,onPost){
  const dialog=groupDialog(container,'Add to chat');
  const content=dialog.querySelector('[data-group-dialog-content]');
  content.className='stack';
  content.innerHTML='<button class="button outline" type="button" data-attach>Attach file</button>'+
    Object.entries(tools).map(([kind,tool])=>`<button class="button outline" type="button" data-tool="${kind}">${tool.label}</button>`).join('');
  content.querySelector('[data-attach]').disabled=picker.disabled;
  content.onclick=event=>{
    const button=event.target.closest('button');
    if(!button)return;
    dialog.close();
    if(button.hasAttribute('data-attach'))picker.click();
    else openTool(container,id,button.dataset.tool,onPost);
  };
}

function openTool(container,id,kind,onPost){
  const tool=tools[kind],path='groups/'+encodeURIComponent(id)+'/fellowship';
  const dialog=groupDialog(container,tool.label);
  const content=dialog.querySelector('[data-group-dialog-content]');
  content.innerHTML=`<form class="v2-form">${tool.fields}<button class="button primary" type="submit">${tool.submit}</button><p role="status"></p></form>`;
  const form=content.querySelector('form');
  const changes=protectInput(form);
  protectDialog(dialog,changes,{closeButton:dialog.querySelector('.dm-action-header button')});
  bindForm(form,async data=>{
    let payload;
    if(kind==='prayer')payload={body:data.get('body')};
    else payload=pollFormData(data);
    await api(path,post({kind,...payload}));
    if(!dialog.open)return;
    changes.saved();
    dialog.close();
    onPost(true);
  },{lockFields:true});
  form.querySelector('input,textarea').focus({preventScroll:true});
}
