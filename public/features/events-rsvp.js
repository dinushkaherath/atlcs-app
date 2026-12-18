import {csvRows as eventCsvRows} from '../csv.js';
export {eventCsvRows};
import {api} from '../api.js';
import {showDialog,confirmAction,esc,icon,linkButton,localDateKey,iconButton} from '../ui.js';
import {bindForm,jsonRequest,protectInput} from './forms.js';
import {hasCustomChoices,rsvpChoices,rsvpFieldTypes,rsvpOtherLimit} from '../event-rsvp-fields.js';

export function bindQuestionEditor(form) {
  const list=form.querySelector('[data-rsvp-questions]');
  const add=form.querySelector('[data-add-question]');
  function append({id=crypto.randomUUID(),label='',type='text',required=false,options=[],allowOther=false}={}) {
    list.insertAdjacentHTML('beforeend',`<fieldset class="event-question" data-question="${esc(id)}">
      <label class="field">Question<input data-question-label maxlength="160" required value="${esc(label)}"></label>
      <label class="field">Answer type<select data-question-type>
        ${Object.entries(rsvpFieldTypes).map(([key,name])=>'<option value="'+key+'"'+(type===key?' selected':'')+'>'+name+'</option>').join('')}
      </select></label>
      <label class="field" data-question-options${hasCustomChoices(type)?'':' hidden'}>Options (one per line)
        <textarea rows="3" maxlength="1500"${hasCustomChoices(type)?' required':' disabled'}>${esc(options.join('\n'))}</textarea>
      </label>
      <label class="check-label" data-question-other${type==='multiple_choice'?'':' hidden'}>
        <input type="checkbox"${allowOther?' checked':''}${type==='multiple_choice'?'':' disabled'}> Allow an “Other” write-in answer
      </label>
      <label class="check-label"><input type="checkbox" data-question-required${required?' checked':''}> Required</label>
      ${iconButton('trash','Remove question',{danger:true,attributes:'data-remove-question'})}
    </fieldset>`);
    add.disabled=list.children.length>=10;
  }
  add.addEventListener('click',()=>{
    append();
    list.lastElementChild.querySelector('[data-question-label]').focus();
  });
  list.addEventListener('change',event=>{
    const type=event.target.closest('[data-question-type]');
    if (!type) return;
    const field=type.closest('[data-question]');
    const options=field.querySelector('[data-question-options]');
    const textarea=options.querySelector('textarea');
    textarea.disabled=options.hidden=!hasCustomChoices(type.value);
    textarea.required=!options.hidden;
    const other=field.querySelector('[data-question-other]');
    other.querySelector('input').disabled=other.hidden=type.value!=='multiple_choice';
  });
  list.addEventListener('click',async event=>{
    const remove=event.target.closest('[data-remove-question]');
    if (!remove||!await confirmAction('Remove this RSVP question? Submitted answers will stay in the RSVP review.',{label:'Remove question',danger:true})||!remove.isConnected) return;
    remove.closest('[data-question]').remove();
    add.disabled=false;
    add.focus();
  });
  return {
    set(questions=[]){
      list.replaceChildren();
      add.disabled=false;
      questions.forEach(append);
    },
    read(){
      return [...list.children].map(field=>{
        const type=field.querySelector('[data-question-type]').value;
        return {id:field.dataset.question,label:field.querySelector('[data-question-label]').value,type,
          required:field.querySelector('[data-question-required]').checked,
          ...(type==='multiple_choice'&&field.querySelector('[data-question-other] input').checked?{allowOther:true}:{}),
          ...(hasCustomChoices(type)?{options:field.querySelector('[data-question-options] textarea').value.split('\n').map(line=>line.trim()).filter(Boolean)}:{})};
      });
    }
  };
}

export function eventDialog(root,title) {
  const id='event-dialog-'+crypto.randomUUID();
  const dialog=document.createElement('dialog');
  const panel=root.closest('#view > div')??root;
  dialog.className='event-response-dialog';
  dialog.setAttribute('aria-labelledby',id);
  dialog.innerHTML=`<div class="dialog-head"><h2 id="${id}">${esc(title)}</h2>
    <button type="button" class="icon-button" aria-label="Close">${icon('x')}</button></div>
    <div class="dialog-content stack" data-event-dialog-body aria-live="polite">Loading…</div>`;
  const saving=()=>dialog.querySelector('[type=submit]')?.disabled;
  let isRsvpForm=false,confirming=false;
  const confirmDismissal=()=>confirmAction('Cancel this RSVP form? Your unsaved answers will be discarded.',{label:'Discard answers',danger:true});
  const dismiss=async()=>{
    if (saving()||confirming) return;
    confirming=true;
    try {
      if (!isRsvpForm||await confirmDismissal()) dialog.close();
    } finally {confirming=false;}
  };
  dialog.querySelector('button').onclick=dismiss;
  dialog.addEventListener('cancel',event=>{event.preventDefault();void dismiss();});
  const beforeHide=event=>{
    if (saving()||confirming) event.preventDefault();
    else if (isRsvpForm) event.detail.requireConfirmation(confirmDismissal);
  };
  const hide=()=>dialog.close();
  panel.addEventListener('panelbeforehide',beforeHide);
  panel.addEventListener('panelhide',hide,{once:true});
  dialog.addEventListener('close',()=>{
    panel.removeEventListener('panelbeforehide',beforeHide);
    panel.removeEventListener('panelhide',hide);
    dialog.remove();
  },{once:true});
  root.append(dialog);
  showDialog(dialog);
  return {dialog,body:dialog.querySelector('[data-event-dialog-body]'),dismiss,markRsvpForm:()=>{isRsvpForm=true;}};
}

const otherAnswer=answer=>typeof answer?.other==='string'?answer.other:'';
function showAnswer(answer) {
  const other=otherAnswer(answer);
  return other?'Other: '+other:typeof answer==='string'?answer:'';
}

function answerField(question,previous) {
  const {id,label,type,required}=question;
  const name=' name="'+esc(id)+'"';
  const title=esc(label)+(required?' (required)':'');
  const choices=rsvpChoices(question);
  if (choices) {
    const multiple=type==='multiple_select';
    const selected=multiple?(Array.isArray(previous)?previous:[]):[choices.includes(previous)?previous:''];
    const writeIn=question.allowOther?otherAnswer(previous):'';
    const other=question.allowOther?
      '<label class="check-label"><input type="radio"'+name+' value="" data-rsvp-other-choice'+(writeIn?' checked':'')+
      (required?' required':'')+'> Other</label>'+
      '<label class="field"'+(writeIn?'':' hidden')+'>Specify other<input type="text" name="other-'+esc(id)+
      '" data-rsvp-other maxlength="'+rsvpOtherLimit+'" value="'+esc(writeIn)+'"'+(writeIn?' required':' disabled')+'></label>':'';
    return '<fieldset class="event-answer-choices"'+(multiple&&required?' data-required-selections':'')+'><legend>'+title+'</legend>'+
      [...(!multiple&&!required?['']:[]),...choices].map(choice=>'<label class="check-label"><input type="'+(multiple?'checkbox':'radio')+'"'+
        name+' value="'+esc(choice)+'"'+(!writeIn&&selected.includes(choice)?' checked':'')+(!multiple&&required?' required':'')+
        '> '+esc(choice||'No answer')+'</label>').join('')+other+'</fieldset>';
  }
  const attributes=name+(required?' required':'');
  const value=esc(typeof previous==='string'?previous:'');
  const inputType={phone:'tel',email:'email',date:'date'}[type]??'text';
  const numeric=type==='number'?' inputmode="numeric" pattern="[0-9]+"':'';
  return '<label class="field">'+title+(type==='paragraph'?'<textarea'+attributes+' rows="3" maxlength="1000">'+value+'</textarea>':
    '<input type="'+inputType+'"'+attributes+numeric+' maxlength="250" value="'+value+'">')+'</label>';
}

function bindAnswerChoices(form) {
  for (const group of form.querySelectorAll('[data-required-selections]')) {
    const validate=()=>group.querySelector('input').setCustomValidity(group.querySelector('input:checked')?'':'Select at least one option.');
    group.addEventListener('change',validate);
    validate();
  }
  for (const input of form.querySelectorAll('[data-rsvp-other]')) {
    const group=input.closest('fieldset');
    const other=group.querySelector('[data-rsvp-other-choice]');
    const validate=()=>input.setCustomValidity(other.checked&&!input.value.trim()?'Enter your Other answer.':'');
    const update=()=>{
      input.parentElement.hidden=input.disabled=!other.checked;
      input.required=other.checked;
      validate();
    };
    group.addEventListener('change',update);
    input.addEventListener('input',validate);
    update();
  }
}

function readAnswers(questions,data) {
  return Object.fromEntries(questions.map(({id,type,allowOther})=>{
    const other=data.get('other-'+id);
    if (allowOther&&other!==null) return [id,{other}];
    return [id,type==='multiple_select'?data.getAll(id):data.get(id)??''];
  }));
}

import {trackUsage} from '../app-usage.js';
export async function updateEventRsvp(root,event,choice) {
  const path='events/'+event.id;
  if(event.paymentAmountCents){return openPaidRegistration(root,event);}
  if (event.rsvpDeadline!=null&&event.rsvpDeadline<=Date.now()) throw new Error('The RSVP deadline has passed.');
  if (choice==='none'&&!await confirmAction('Remove your RSVP and any submitted answers?',{label:'Remove RSVP',danger:true})) return false;
  if (!event.hasRsvpForm||choice!=='going') {
    await api(path,jsonRequest('POST',{response:choice}));
  } else {
    const {dialog,body,dismiss,markRsvpForm}=eventDialog(root,'RSVP');
    let saved=false;
    const closed=new Promise(resolve=>dialog.addEventListener('close',()=>resolve(saved),{once:true}));
    try {
      const {signedIn,questions,answers,formVersion,rsvpDeadline}=await api(path+'/rsvp');
      if (!dialog.open||!root.isConnected) return false;
      if (rsvpDeadline!=null&&rsvpDeadline<=Date.now()) {
        body.textContent='The RSVP deadline has passed.';
      } else if (questions.length&&!signedIn) {
        body.innerHTML='<p>Sign in to complete this RSVP form.</p>'+linkButton('Open Profile','#profile','primary','profile');
        body.querySelector('a').onclick=()=>dialog.close();
      } else {
        markRsvpForm();
        trackUsage('rsvp');
        body.innerHTML='<form class="stack"><p><strong>'+esc(event.title)+'</strong></p>'+
          (questions.length?'<p class="muted">Event managers can see your answers.</p>':'')+
          questions.map(question=>answerField(question,answers.find(answer=>answer.id===question.id&&answer.label===question.label)?.answer)).join('')+
          '<div class="form-actions">'+iconButton('x','Cancel RSVP form',{attributes:'data-cancel-rsvp'})+
          '<button class="button primary" type="submit">Save RSVP</button></div><p role="status"></p></form>';
        const form=body.querySelector('form');
        const changes=protectInput(form,{preserveOnNavigation:true});
        form.querySelector('[data-cancel-rsvp]').onclick=dismiss;
        bindAnswerChoices(form);
        bindForm(form,async data=>{
          const submitted=readAnswers(questions,data);
          await api(path,jsonRequest('POST',{response:choice,answers:submitted,formVersion}));
          trackUsage('rsvp','completed');
          saved=true;
          changes.saved();
          if (dialog.open) dialog.close();
        });
      }
    } catch(error) {
      body.textContent=error.message;
    }
    if (!await closed) return false;
  }
  event.response=choice==='none'?'':choice;
  return true;
}

const getRsvps=(eventId,after='',signal)=>api('events/'+eventId+'/rsvps?after='+encodeURIComponent(after),{signal});
const questionKey=({id,label})=>JSON.stringify([id,label]);

export function downloadEventCsv(event,kind,csv) {
  const download=document.createElement('a');
  const title=event.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'-').replace(/^-|-$/g,'').slice(0,60)||'event';
  const url=URL.createObjectURL(new Blob(['\uFEFF',csv],{type:'text/csv;charset=utf-8'}));
  download.href=url;
  download.download=title+'-'+localDateKey(new Date(event.starts))+'-'+kind+'.csv';
  download.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export function eventRsvpsCsv(respondents,questions=[]) {
  const headers=['Name','Email','RSVP','Updated at (UTC)','Previously requested a ride'];
  const titles=new Set(headers);
  const columns=new Map();
  function addQuestion(question) {
    const key=questionKey(question);
    if (columns.has(key)) return;
    const {label}=question;
    let title=label;
    for (let suffix=2;titles.has(title);suffix++) title=label+' ('+suffix+')';
    columns.set(key,title);
    titles.add(title);
  }
  questions.forEach(addQuestion);
  for (const {answers} of respondents) answers.forEach(addQuestion);
  const keys=[...columns.keys()];
  const rows=[[...headers,...columns.values()]];
  for (const {name,email,response,updated_at,requestedRide,answers} of respondents) {
    const values=new Map(answers.map(answer=>[questionKey(answer),answer.answer]));
    rows.push([name||(!email?'Guest':''),email,response==='not_going'?'Not going':'Going',
      updated_at?new Date(updated_at).toISOString():'',requestedRide?'Yes':'',
      ...keys.map(key=>{
        const answer=values.get(key);
        return Array.isArray(answer)?answer.join('\n'):showAnswer(answer);
      })]);
  }
  return eventCsvRows(rows);
}

function bindRsvpExport(dialog,button,status,event) {
  const lifetime=new AbortController();
  dialog.addEventListener('close',()=>lifetime.abort(),{once:true});
  button.onclick=async()=>{
    if (button.disabled) return;
    button.disabled=true;
    status.textContent='Preparing CSV…';
    try {
      const respondents=[];
      let after='';
      do {
        const page=await getRsvps(event.id,after,lifetime.signal);
        respondents.push(...page.respondents);
        after=page.next;
      } while (after&&dialog.open);
      if (!dialog.open) return;
      downloadEventCsv(event,'rsvps',eventRsvpsCsv(respondents,event.rsvpQuestions));
      status.textContent='CSV prepared for '+respondents.length+' '+(respondents.length===1?'RSVP':'RSVPs')+'.';
    } catch(error) {
      if (dialog.open) status.textContent='Could not export RSVPs. '+error.message;
    } finally {button.disabled=false;}
  };
}

export function reviewEventRsvps(root,event) {
  const {dialog,body}=eventDialog(root,'RSVPs for '+event.title);
  body.innerHTML='<div class="form-actions"><button type="button" class="button outline" data-export-rsvps>Export RSVPs as CSV</button>'+
    '<p class="muted" data-export-status role="status"></p></div>'+
    '<div class="stack" data-respondents></div><p data-review-status role="status">Loading RSVPs…</p>'+
    '<button data-more-rsvps type="button" class="button outline" hidden>Load more RSVPs</button>';
  const results=body.querySelector('[data-respondents]');
  const status=body.querySelector('[data-review-status]');
  const more=body.querySelector('[data-more-rsvps]');
  bindRsvpExport(dialog,body.querySelector('[data-export-rsvps]'),body.querySelector('[data-export-status]'),event);
  let next='';
  async function load() {
    more.disabled=true;
    status.textContent='Loading RSVPs…';
    try {
      const {respondents,next:cursor}=await getRsvps(event.id,next);
      if (!dialog.open) return;
      results.insertAdjacentHTML('beforeend',respondents.map(({name,email,response,answers,updated_at,requestedRide})=>
        '<article class="panel"><h3>'+esc(name||email||'Guest')+'</h3>'+
        (name&&email?'<p class="muted">'+esc(email)+'</p>':'')+'<p>'+(response==='not_going'?'Not going':'Going')+
        (updated_at?' · '+esc(new Date(updated_at).toLocaleString()):'')+'</p>'+
        (requestedRide?'<p class="muted">Previously requested a ride</p>':'')+
        (answers.length?'<dl class="event-rsvp-answers">'+answers.map(({label,answer})=>
          '<dt>'+esc(label)+'</dt><dd>'+(Array.isArray(answer)&&answer.length?
            '<ul>'+answer.map(option=>'<li>'+esc(option)+'</li>').join('')+'</ul>':
            esc(showAnswer(answer)||'No answer'))+'</dd>').join('')+'</dl>':'')+'</article>'
      ).join(''));
      next=cursor;
      status.textContent=results.children.length?'':'No RSVPs yet.';
      more.textContent='Load more RSVPs';
      more.hidden=!next;
    } catch(error) {
      status.textContent=error.message;
      more.hidden=false;
      more.textContent='Retry';
    } finally {
      more.disabled=false;
    }
  }
  more.onclick=load;
  void load();
}

const paymentMoney=cents=>new Intl.NumberFormat(undefined,{style:'currency',currency:'USD'}).format(cents/100);
const methodName=method=>({stripe:'Stripe card',cash:'Cash',check:'Check',waiver:'Scholarship / fee waiver'})[method]??'Stripe card';
const localPaymentTime=timestamp=>timestamp==null?'':new Date(timestamp-new Date(timestamp).getTimezoneOffset()*60000).toISOString().slice(0,16);
const cents=value=>Math.round(Number(value)*100);
async function openPaidRegistration(root,event){
  const path='events/'+event.id;
  const {dialog,body,markRsvpForm}=eventDialog(root,'Paid registration');
  let changed=false;
  const closed=new Promise(resolve=>dialog.addEventListener('close',()=>resolve(changed),{once:true}));
  const cancelPending=async(button,status)=>{
    if(!await confirmAction('Cancel this pending registration and release your place?',{label:'Cancel registration'}))return;
    button.disabled=true;try{await api(path+'/cancel-registration',{method:'POST'});changed=true;event.response='';dialog.close();}catch(error){status.textContent=error.message;button.disabled=false;}
  };
  try{
    const {signedIn,questions,formVersion,rsvpDeadline,paymentAmountCents,paymentRegularCents,paymentEarlyUntil,paymentRemaining,paymentAllowCashCheck,paymentAllowWaiver,paymentRefundPolicy,paymentSandbox,paymentAccepting,registration}=await api(path+'/rsvp');
    if(!dialog.open)return false;
    const policy=paymentRefundPolicy?'<p class="muted"><strong>Refund policy</strong><br>'+esc(paymentRefundPolicy)+'</p>':'';
    if(!signedIn){body.innerHTML='<p>Sign in to register for this event.</p>'+linkButton('Open Profile','#profile','primary','profile');body.querySelector('a').onclick=()=>dialog.close();}
    else if(registration?.status==='paid'){
      event.response='going';changed=true;
      const method=registration.method??'stripe',isStripe=method==='stripe';
      body.innerHTML='<p><strong>Registration confirmed</strong></p><p>'+esc(method==='waiver'?'Fee waived — no payment received':paymentMoney(registration.amountCents)+' · '+methodName(method))+' (sandbox only)</p>'+policy+
        (isStripe?'<button type="button" class="button outline" data-payment-receipt>Show Stripe receipt</button>':'')+
        (registration.refundStatus?'<p class="muted">Cancellation / refund: '+esc(registration.refundStatus)+(registration.externalRefunded?' · '+esc(paymentMoney(registration.externalRefunded)):'')+'</p>':'<button class="button outline" type="button" data-request-refund>'+(method==='waiver'?'Request cancellation':'Request test refund')+'</button>');
      const receipt=body.querySelector('[data-payment-receipt]');if(receipt)receipt.onclick=async()=>{receipt.disabled=true;try{const {url}=await api(path+'/payment-receipt');const address=new URL(url);if(address.origin!=='https://pay.stripe.com')throw new Error('Receipt is unavailable.');const link=document.createElement('a');link.className='button outline';link.textContent='Open secure Stripe receipt';link.href=address.href;link.target='_blank';link.rel='noopener noreferrer';receipt.replaceWith(link);}catch(error){receipt.disabled=false;receipt.after(document.createTextNode(error.message));}};
      const refund=body.querySelector('[data-request-refund]');if(refund)refund.onclick=async()=>{if(!await confirmAction(method==='waiver'?'Request cancellation of your waived registration?':'Request a full test refund? An administrator must process it.',{label:method==='waiver'?'Request cancellation':'Request refund'}))return;refund.disabled=true;try{await api(path+'/request-refund',{method:'POST'});refund.replaceWith(document.createTextNode('Request submitted.'));}catch(error){refund.disabled=false;refund.after(document.createTextNode(error.message));}};
    }else if(!paymentSandbox||!paymentAmountCents){body.textContent='Paid registration is unavailable.';}
    else if(registration?.status==='review'){body.textContent='Your payment needs review. Contact an event manager.';}
    else if(registration?.status==='pending'&&registration.method&&registration.method!=='stripe'){
      body.innerHTML='<p><strong>'+esc(methodName(registration.method))+' request pending</strong></p><p>'+esc(registration.method==='waiver'?'Your scholarship request must be approved by an administrator.':paymentMoney(registration.amountCents)+' due. An event manager must confirm receipt.')+'</p><p>Your place is held while the request is pending.</p>'+policy+'<button type="button" class="button outline" data-cancel-manual>Cancel request</button><p role="status"></p>';
      body.querySelector('[data-cancel-manual]').onclick=event=>cancelPending(event.currentTarget,body.querySelector('[role=status]'));
    }else if(registration?.status!=='pending'&&paymentAccepting===false){body.textContent='New paid registrations are paused. Existing registrations can still be managed.';}else if(registration?.status!=='pending'&&paymentRemaining===0){body.textContent='This event is sold out. All places are registered or held in checkout.';}
    else if(registration?.status!=='pending'&&rsvpDeadline!=null&&rsvpDeadline<=Date.now()){body.textContent='The registration deadline has passed.';}
    else{
      const pending=registration?.status==='pending',displayAmount=pending?registration.amountCents:paymentAmountCents;
      markRsvpForm();
      body.innerHTML='<form class="stack"><p><strong>'+esc(event.title)+'</strong></p><p><strong>'+esc(paymentMoney(displayAmount))+'</strong> · Sandbox only</p>'+
        (!pending&&paymentRegularCents>paymentAmountCents?'<p class="muted">Early-bird price until '+esc(new Date(paymentEarlyUntil).toLocaleString())+'. Regular fee '+esc(paymentMoney(paymentRegularCents))+'.</p>':'')+
        (registration?.status==='refunded'?'<p class="muted">Your previous registration was cancelled or refunded. You may register again if places remain.</p>':registration?.manualResolution==='declined'?'<p class="muted">Your previous manual payment request was declined. You may choose another payment method if places remain.</p>':'')+
        (pending?'<p class="muted">Payment pending. Your saved answers and reserved place will remain until payment or checkout expiration.</p>':'<p class="muted">Review the amount and payment method before submitting. A place is confirmed only after payment or approval.</p>')+policy+
        questions.map(question=>answerField(question,registration?.answers.find(answer=>answer.id===question.id&&answer.label===question.label)?.answer)).join('')+
        (!pending?'<label class="field">Discount code (optional)<input name="discountCode" maxlength="32" autocomplete="off" autocapitalize="characters"></label><label class="field">Payment method<select name="paymentMethod"><option value="stripe">Card / Stripe</option>'+(paymentAllowCashCheck?'<option value="cash">Cash</option><option value="check">Check</option>':'')+(paymentAllowWaiver?'<option value="waiver">Request scholarship / fee waiver</option>':'')+'</select></label>':'')+
        (pending?'<button class="button outline" type="button" data-cancel-checkout>Cancel pending checkout</button>':'')+'<button class="button primary" type="submit">'+(pending?'Resume test checkout':'Review registration')+'</button><p role="status"></p></form>';
      const form=body.querySelector('form'),changes=protectInput(form,{preserveOnNavigation:true});
      if(pending){for(const field of form.querySelectorAll('input,textarea')){field.readOnly=true;if(['radio','checkbox'].includes(field.type))field.disabled=true;}const cancel=form.querySelector('[data-cancel-checkout]');cancel.onclick=()=>cancelPending(cancel,form.querySelector('[role=status]'));}
      if(!pending)bindAnswerChoices(form);
      if(!pending){const method=form.elements.paymentMethod,code=form.elements.discountCode;method.onchange=()=>{code.disabled=method.value==='waiver';};}
      bindForm(form,async data=>{
        const answers=pending?Object.fromEntries(registration.answers.map(a=>[a.id,a.answer])):readAnswers(questions,data);
        const method=pending?'stripe':data.get('paymentMethod'),code=pending?(registration.discountCode??''):(data.get('discountCode')??'');
        const quote=pending?{amountCents:registration.amountCents,method,code}:await api(path+'/payment-quote',jsonRequest('POST',{method,code}));
        if(!pending){const details=method==='waiver'?'Request a scholarship for the '+paymentMoney(quote.amountCents)+' fee? An administrator must approve it.':method==='stripe'?'Continue to Stripe for '+paymentMoney(quote.amountCents)+'?':'Reserve a place and request '+methodName(method).toLowerCase()+' payment of '+paymentMoney(quote.amountCents)+'? A manager must confirm receipt.';
          const discount=quote.discountCents?' Discount: '+paymentMoney(quote.discountCents)+'.':'';
          if(!await confirmAction(details+discount,{label:method==='stripe'?'Open test checkout':'Submit request'}))return;}
        const reply=await api(path+'/paid-registration',jsonRequest('POST',{formVersion,answers,amountCents:quote.amountCents,method,code:quote.code}));
        changes.saved();
        if(reply.paid){changed=true;event.response='going';dialog.close();return;}
        if(reply.manualPending){changed=true;body.innerHTML='<p role="status"><strong>Request submitted</strong></p><p>Your place is held until the request is approved, declined or cancelled.</p><button type="button" class="button primary">Done</button>';body.querySelector('button').onclick=()=>dialog.close();return;}
        const url=new URL(reply.url);if(url.origin!=='https://checkout.stripe.com')throw new Error('Invalid checkout destination.');
        location.assign(url.href);
      },{lockFields:true});
    }
  }catch(error){body.textContent=error.message;}
  return closed;
}

export async function openPaymentSettings(root,event,onSaved){
  const {dialog,body,markRsvpForm}=eventDialog(root,'Registration payment settings');
  try{
    const settings=await api('events/'+event.id+'/payment-settings');if(!dialog.open)return;
    if(!settings.editable){body.textContent='Payment settings are locked after publication, RSVP or checkout.';return;}
    markRsvpForm();
    const amount=value=>value==null?'':String(value/100);
    body.innerHTML='<form class="stack"><p>Sandbox only. Configure paid registration while this occurrence is a draft. Leave the fee blank for a free event.</p><label class="field">Regular registration fee (USD)<input type="number" name="amount" min="0.50" max="10000" step="0.01" value="'+esc(amount(settings.amountCents))+'"></label><label class="field">Capacity<input type="number" name="capacity" min="1" max="10000" step="1" value="'+esc(String(settings.capacity??50))+'"></label>'+
      '<fieldset class="stack"><legend>Early-bird pricing (optional)</legend><label class="field">Early-bird fee (USD)<input type="number" name="earlyAmount" min="0.50" max="10000" step="0.01" value="'+esc(amount(settings.earlyAmountCents))+'"></label><label class="field">Early-bird deadline<input type="datetime-local" name="earlyUntil" value="'+esc(localPaymentTime(settings.earlyUntil))+'"></label></fieldset>'+
      '<label class="field">Discount codes (one per line)<textarea name="discountCodes" rows="4" placeholder="STUDENT5, 5.00, 20">'+esc(settings.discountCodes.map(c=>c.code+', '+(c.amountOffCents/100).toFixed(2)+', '+c.maxUses).join('\n'))+'</textarea><span class="muted">Code, dollars off, maximum active redemptions. Up to 20 codes.</span></label>'+
      '<label class="check-label"><input type="checkbox" name="allowCashCheck"'+(settings.allowCashCheck?' checked':'')+'> Allow cash or check (manager confirms receipt)</label><label class="check-label"><input type="checkbox" name="allowWaiver"'+(settings.allowWaiver?' checked':'')+'> Accept scholarship requests (administrator approval)</label><label class="field">Refund policy (optional)<textarea name="refundPolicy" maxlength="1000" rows="3">'+esc(settings.refundPolicy)+'</textarea></label><button type="submit" class="button primary">Save payment settings</button><p role="status"></p></form>';
    const form=body.querySelector('form'),changes=protectInput(form,{preserveOnNavigation:true});
    bindForm(form,async data=>{
      const amountCents=data.get('amount')===''?null:cents(data.get('amount'));
      const discountCodes=String(data.get('discountCodes')??'').split('\n').map(x=>x.trim()).filter(Boolean).map(line=>{
        const parts=line.split(',').map(x=>x.trim());if(parts.length!==3||!/^\d+(?:\.\d{1,2})?$/.test(parts[1])||!/^\d+$/.test(parts[2]))throw new Error('Use code, dollars off, maximum redemptions on each line.');return {code:parts[0],amountOffCents:cents(parts[1]),maxUses:Number(parts[2])};
      });
      await api('events/'+event.id+'/payment-settings',jsonRequest('PUT',{amountCents,capacity:Number(data.get('capacity')),revision:settings.revision,earlyAmountCents:data.get('earlyAmount')===''?null:cents(data.get('earlyAmount')),earlyUntil:data.get('earlyUntil')?new Date(data.get('earlyUntil')).getTime():null,discountCodes,allowCashCheck:data.has('allowCashCheck'),allowWaiver:data.has('allowWaiver'),refundPolicy:data.get('refundPolicy')}));
      changes.saved();dialog.close();await onSaved();
    });
  }catch(error){body.textContent=error.message;}
}
export async function openPaymentReview(root,event){
  const {dialog,body}=eventDialog(root,'Payment status · '+event.title);
  try{
    const registrations=[];let after='',canRefund=false,canManual=false;
    do{const page=await api('events/'+event.id+'/payment-review?after='+encodeURIComponent(after));if(!dialog.open)return;registrations.push(...page.registrations);after=page.next;canRefund=page.canRefund;canManual=page.canManual;}while(after);
    registrations.sort((a,b)=>b.created_at-a.created_at);
    const paid=registrations.filter(r=>r.status==='paid'),received=paid.reduce((sum,r)=>sum+r.received_cents-(r.externalRefunded??0),0);
    body.innerHTML='<p class="muted">Sandbox only. Confirm cash or check only to record simulated funds received. Scholarship approval records $0 received.</p><p><strong>'+paid.length+'</strong> confirmed · <strong>'+esc(paymentMoney(received))+'</strong> received (excluding refunded payments)</p><button class="button outline" type="button" data-registration-export>Export payment status CSV</button><div class="stack">'+(registrations.length?registrations.map(r=>{
      const manual=r.method!=='stripe',mayResolve=canManual&&manual&&r.status==='pending'&&(r.method!=='waiver'||canRefund);
      return '<article class="panel"><h3>'+esc(r.name||r.email||'Deleted account')+'</h3><p>'+esc(r.status)+' · '+esc(methodName(r.method))+'</p><p>Fee '+esc(paymentMoney(r.amount_cents))+' · Received '+esc(paymentMoney(r.received_cents))+(r.status==='refunded'?' (returned / cancelled)':'')+'</p>'+
        (r.discount_code?'<p class="muted">Discount code: '+esc(r.discount_code)+'</p>':'')+(r.manual_resolution?'<p class="muted">Manual resolution: '+esc(r.manual_resolution)+'</p>':'')+(r.refundStatus?'<p>Cancellation / refund: '+esc(r.refundStatus)+'</p>':'')+
        (mayResolve?'<div class="form-actions">'+(!r.isOwn?'<button type="button" class="button primary" data-manual-action="confirm-manual" data-order="'+esc(r.id)+'">'+(r.method==='waiver'?'Approve scholarship':'Confirm receipt')+'</button>':'<p class="muted">Another manager must confirm your own request.</p>')+'<button type="button" class="button outline" data-manual-action="decline-manual" data-order="'+esc(r.id)+'">Decline request</button></div>':'')+
        (r.externalRefunded?'<p>External refund: '+esc(paymentMoney(r.externalRefunded))+' · '+(r.externalReviewed?'Reviewed':'Needs review')+'</p>':'')+(canRefund&&!r.isOwn&&r.externalRefunded&&!r.externalReviewed&&r.status==='paid'?'<button type="button" class="button outline" data-external-review="'+esc(r.id)+'">'+(r.externalRefunded===r.amount_cents?'Confirm full refund and release place':'Acknowledge partial refund')+'</button>':'')+(canRefund&&!r.externalRefunded&&!r.isOwn&&r.status==='paid'&&['requested','pending'].includes(r.refundStatus)?'<button type="button" class="button outline" data-refund-order="'+esc(r.id)+'">'+(r.method==='waiver'?'Confirm waiver cancellation':manual?'Record manual return':r.refundStatus==='pending'?'Retry test refund':'Issue full test refund')+'</button>':'')+'</article>';
    }).join(''):'<p>No registrations yet.</p>')+'</div>';
    const refresh=async()=>{dialog.close();await openPaymentReview(root,event);};
    body.querySelectorAll('[data-manual-action]').forEach(button=>button.onclick=async()=>{const action=button.dataset.manualAction,r=registrations.find(r=>r.id===button.dataset.order);const text=action==='decline-manual'?'Decline this request and release its place?':r.method==='waiver'?'Approve this scholarship and confirm registration with $0 received?':'Record that '+paymentMoney(r.amount_cents)+' was received by '+methodName(r.method).toLowerCase()+'? This is a sandbox record only.';if(!await confirmAction(text,{label:button.textContent}))return;button.disabled=true;try{await api('events/'+event.id+'/'+action,jsonRequest('POST',{orderId:r.id}));await refresh();}catch(error){button.disabled=false;button.after(document.createTextNode(error.message));}});
    body.querySelectorAll('[data-external-review]').forEach(button=>button.onclick=async()=>{const r=registrations.find(r=>r.id===button.dataset.externalReview);if(!await confirmAction(r.externalRefunded===r.amount_cents?'Confirm the recorded full external refund and release this registration? No new refund is issued.':'Acknowledge the recorded partial external refund? The registration remains confirmed; no new refund is issued.',{label:button.textContent,danger:r.externalRefunded===r.amount_cents}))return;button.disabled=true;try{await api('events/'+event.id+'/review-external-refund',jsonRequest('POST',{orderId:r.id,refundedCents:r.externalRefunded}));await refresh();}catch(error){button.disabled=false;button.after(document.createTextNode(error.message));}});
    body.querySelectorAll('[data-refund-order]').forEach(button=>button.onclick=async()=>{const r=registrations.find(r=>r.id===button.dataset.refundOrder);const text=r.method==='waiver'?'Cancel the waived registration?':r.method==='stripe'?'Issue this full sandbox refund? Registration is cancelled when Stripe confirms.':'Confirm this simulated manual payment has been returned outside Stripe?';if(!await confirmAction(text,{label:button.textContent,danger:true}))return;button.disabled=true;try{await api('events/'+event.id+'/issue-refund',jsonRequest('POST',{orderId:r.id}));await refresh();}catch(error){button.disabled=false;button.after(document.createTextNode(error.message));}});
    body.querySelector('[data-registration-export]').onclick=()=>downloadEventCsv(event,'payments',eventCsvRows([['Name','Email','Status','Method','Refund','Base fee (USD)','Fee due (USD)','Received (USD)','Net received (USD)','Discount code','Manual resolution','Recorded by account ID','Recorded (UTC)','Created (UTC)'],...registrations.map(r=>[r.name,r.email,r.status,methodName(r.method),r.refundStatus,((r.base_amount_cents??r.amount_cents)/100).toFixed(2),(r.amount_cents/100).toFixed(2),(r.received_cents/100).toFixed(2),(r.status==='paid'?(r.received_cents-(r.externalRefunded??0))/100:0).toFixed(2),r.discount_code,r.manual_resolution,r.manual_actor,r.manual_resolved_at?new Date(r.manual_resolved_at).toISOString():'',new Date(r.created_at).toISOString()])]));
  }catch(error){body.textContent=error.message;}
}
