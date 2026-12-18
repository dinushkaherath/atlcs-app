import {api} from '../api.js';
import {esc,heading,linkButton,empty,confirmAction,iconButton,notice} from '../ui.js';
import {bindForm,jsonRequest,protectInput} from './forms.js';
import {csvRows} from '../csv.js';

const money=cents=>new Intl.NumberFormat(undefined,{style:'currency',currency:'USD'}).format(cents/100);
const frequencyName=value=>value==='monthly'?'Monthly':'One-time';
const sandboxNote='<p class="muted">Stripe sandbox only. No real money moves. These records are not charitable contribution acknowledgments or tax documents.</p>';
function openCheckout(reply){const url=new URL(reply.url);if(url.origin!=='https://checkout.stripe.com')throw new Error('Checkout destination is not available.');location.assign(url.href);}
function downloadRecords(records,manage=false){
  const rows=[['Date (UTC)','Fund','Frequency','Status','Gross (USD)','Refunded (USD)','Net (USD)',...(manage?['Name','Email']:[])],...records.map(r=>{
    const gross=['paid','refunded'].includes(r.status)?r.amount_cents:0;
    return [new Date(r.happened_at).toISOString(),r.fund_title,frequencyName(r.frequency),r.status,(gross/100).toFixed(2),(r.refunded_cents/100).toFixed(2),((gross-r.refunded_cents)/100).toFixed(2),...(manage?[r.name,r.email]:[])];
  })];
  const url=URL.createObjectURL(new Blob(['\uFEFF',csvRows(rows)],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='acs-sandbox-giving-records.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
async function showGivingForm(view,info){
  view.innerHTML=heading('Giving')+sandboxNote+'<div class="form-actions">'+linkButton('Giving history','#giving/history','outline','history')+(info.canManage?linkButton('Manage funds and records','#giving/manage','outline','settings'):'')+'</div>'+
    (info.accepting===false?empty('New giving is paused. Existing gifts and monthly giving are available in Giving history.'):!info.funds.length?empty('No giving funds are available.'):('<form class="panel stack"><h2>Choose a giving fund</h2><fieldset class="stack"><legend class="sr-only">Designated fund</legend>'+info.funds.map((f,i)=>'<label class="check-label"><input type="radio" name="fund" value="'+esc(f.id)+'"'+(!i?' checked':'')+' required><span><strong>'+esc(f.title)+'</strong>'+(f.description?'<br><small>'+esc(f.description)+'</small>':'')+'</span></label>').join('')+'</fieldset><fieldset class="stack"><legend>Frequency</legend><label class="check-label"><input type="radio" name="frequency" value="once" checked> One-time</label><label class="check-label"><input type="radio" name="frequency" value="monthly"'+(!info.signedIn?' disabled':'')+'> Monthly</label>'+(!info.signedIn?'<p class="muted">You can give once as a guest. '+linkButton('Sign in for monthly giving','#profile','text-button')+'</p>':'')+'</fieldset><fieldset class="stack"><legend>Amount</legend><div class="form-actions" data-giving-presets>'+[10,25,50,100].map(amount=>'<button class="button outline" type="button" data-amount="'+amount+'">'+money(amount*100)+'</button>').join('')+'</div><label class="field">Amount (USD)<input type="number" name="amount" min="0.50" max="10000" step="0.01" value="25.00" inputmode="decimal" required></label></fieldset><p class="muted">Giving is voluntary. No ACS features or membership depend on it. '+(!info.signedIn?'Guest history is tied to this browser; sign in before giving if you want account history.':'Your giving history is private.')+'</p><button class="button primary" type="submit">Review test gift</button><p role="status"></p></form>'));
  const form=view.querySelector('form');if(!form)return;
  const protection=protectInput(form);
  const amount=form.elements.amount;
  const syncPresets=()=>{for(const button of form.querySelectorAll('[data-amount]'))button.setAttribute('aria-pressed',String(Number(amount.value)===Number(button.dataset.amount)));};
  form.querySelector('[data-giving-presets]').onclick=event=>{const button=event.target.closest('[data-amount]');if(button){amount.value=Number(button.dataset.amount).toFixed(2);amount.dispatchEvent(new Event('input',{bubbles:true}));}};amount.addEventListener('input',syncPresets);syncPresets();
  let pending=null;
  bindForm(form,async data=>{
    const fundId=data.get('fund'),frequency=data.get('frequency'),amountCents=Math.round(Number(data.get('amount'))*100),fund=info.funds.find(f=>f.id===fundId);
    if(!fund||!Number.isSafeInteger(amountCents)||amountCents<50||amountCents>1000000)throw new Error('Choose a valid fund and amount.');
    if(!await confirmAction('Open Stripe sandbox checkout for '+money(amountCents)+(frequency==='monthly'?' every month':' one time')+' to '+fund.title+'? No real money will move.',{label:'Open test checkout'}))return;
    if(!pending||pending.fundId!==fundId||pending.frequency!==frequency||pending.amountCents!==amountCents)pending={id:crypto.randomUUID(),fundId,frequency,amountCents};
    const reply=await api('giving/checkout',jsonRequest('POST',pending));protection.saved();openCheckout(reply);
  },{lockFields:true});
}
async function loadHistory(manage){
  const gifts=[];let subscriptions=[],after='';
  do{const p=await api('giving/'+(manage?'manage':'history')+'?after='+encodeURIComponent(after));gifts.push(...p.gifts);if(!after)subscriptions=p.subscriptions;after=p.next;}while(after);
  gifts.sort((a,b)=>b.happened_at-a.happened_at);return {gifts,subscriptions};
}
async function showHistory(view,info){
  view.innerHTML=heading('Giving history')+sandboxNote+'<div class="form-actions">'+linkButton('Give','#giving','outline','heart')+'<button type="button" class="button outline" data-refresh>Refresh status</button></div><p role="status" data-status>Loading giving history…</p><div data-history class="stack"></div>';
  const status=view.querySelector('[data-status]'),target=view.querySelector('[data-history]');let loading=false;
  async function refresh(){
    if(loading||!view.isConnected||view.hidden)return;loading=true;status.textContent='Loading giving history…';
    try{
      const {gifts,subscriptions}=await loadHistory(false);if(!view.isConnected||view.hidden)return;
      const settled=gifts.filter(r=>['paid','refunded'].includes(r.status)),total=settled.reduce((s,r)=>s+r.amount_cents-r.refunded_cents,0);
      const open=subscriptions.filter(r=>r.state==='pending'||r.frequency==='monthly'&&['active','past_due','review'].includes(r.state));
      target.innerHTML='<section class="panel"><h2>Total test giving</h2><p><strong>'+esc(money(total))+'</strong> net of refunds</p>'+(!info.signedIn?'<p class="muted">Guest records are available in this browser only.</p>':'')+'<button type="button" class="button outline" data-export>Download test records (CSV)</button></section>'+
        '<section class="stack"><h2>Pending and monthly giving</h2>'+ (open.length?open.map(r=>'<article class="panel stack"><h3>'+esc(r.fund_title)+'</h3><p>'+esc(money(r.amount_cents))+' · '+esc(frequencyName(r.frequency))+' · '+esc(r.state)+'</p>'+(r.failed_invoices?'<p class="muted">'+r.failed_invoices+' invoice(s) previously failed and have not been verified paid. Stripe may retry outstanding payments.</p>'+(['active','past_due'].includes(r.state)?'<button type="button" class="button outline" data-giving-action="pay-failed-invoice" data-id="'+esc(r.id)+'">Review outstanding invoice in Stripe</button>':''):'')+(r.period_end?'<p class="muted">'+(r.cancel_at_period_end?'Ends':'Period ends')+' '+esc(new Date(r.period_end).toLocaleDateString())+'</p>':'')+
          (r.state==='pending'?'<div class="form-actions"><button class="button primary" type="button" data-giving-action="resume" data-id="'+esc(r.id)+'">Resume checkout</button><button class="button outline" type="button" data-giving-action="'+(r.subscription_linked?'cancel-now':'cancel')+'" data-id="'+esc(r.id)+'">'+(r.subscription_linked?'Cancel subscription':'Cancel checkout')+'</button></div>':r.frequency==='monthly'&&['active','past_due'].includes(r.state)?(info.portalEnabled?'<p class="muted">Update your card securely in Stripe, then apply the saved card to this monthly gift. Stripe may retry outstanding payments.</p><div class="form-actions"><button type="button" class="button outline" data-giving-action="payment-portal" data-id="'+esc(r.id)+'">Update payment method</button><button type="button" class="button outline" data-giving-action="apply-payment-method" data-id="'+esc(r.id)+'">Apply saved payment method</button></div>':'')+'<div class="form-actions"><button type="button" class="button outline" data-giving-action="'+(r.cancel_at_period_end?'resume-renewal':'cancel-renewal')+'" data-id="'+esc(r.id)+'">'+(r.cancel_at_period_end?'Resume monthly giving':'Stop future renewals')+'</button><button type="button" class="button outline danger" data-giving-action="cancel-now" data-id="'+esc(r.id)+'">Cancel immediately</button></div>':'<p>Contact an administrator if the subscription requires review.</p>')+'</article>').join(''):'<p class="muted">No pending or active monthly gifts.</p>')+'</section>'+
        (subscriptions.some(r=>r.frequency==='monthly'&&r.state==='cancelled')?'<section class="stack"><h2>Previous monthly plans</h2>'+subscriptions.filter(r=>r.frequency==='monthly'&&r.state==='cancelled').map(r=>'<article class="panel"><h3>'+esc(r.fund_title)+'</h3><p>'+esc(money(r.amount_cents))+' monthly · Cancelled</p></article>').join('')+'</section>':'')+'<section class="stack"><h2>Giving records</h2>'+(gifts.length?gifts.map(r=>'<article class="panel stack"><h3>'+esc(r.fund_title)+'</h3><p>'+esc(money(r.amount_cents))+' · '+esc(frequencyName(r.frequency))+' · '+esc(r.status)+'</p><p class="muted">'+esc(new Date(r.happened_at).toLocaleString())+(r.refunded_cents?' · Refunded '+esc(money(r.refunded_cents)):'')+'</p>'+(['paid','refunded'].includes(r.status)?'<button type="button" class="button outline" data-receipt="'+esc(r.id)+'">Show Stripe receipt</button>':'')+'</article>').join(''):'<p class="muted">No giving records yet.</p>')+'</section>';
      target.querySelector('[data-export]').onclick=()=>downloadRecords(gifts);
      target.querySelectorAll('[data-giving-action]').forEach(button=>button.onclick=async()=>{
        const action=button.dataset.givingAction,id=button.dataset.id;
        const copy={'apply-payment-method':'Apply the current default card saved in Stripe to this monthly gift? Stripe may retry outstanding invoices. No new gift amount is created.',cancel:'Cancel this pending checkout?', 'cancel-renewal':'Stop automatic monthly renewal at the end of the current period? Prior gifts are not refunded.', 'resume-renewal':'Resume automatic monthly giving?', 'cancel-now':'End this monthly subscription immediately? Prior gifts are not refunded.'};
        if(copy[action]&&!await confirmAction(copy[action],{label:button.textContent,danger:action==='cancel-now'}))return;
        button.disabled=true;try{const reply=await api('giving/'+id+'/'+action,{method:'POST'});if(action==='resume'){openCheckout(reply);return;}if(action==='payment-portal'||action==='pay-failed-invoice'){const url=new URL(reply.url);if(url.origin!==(action==='payment-portal'?'https://billing.stripe.com':'https://invoice.stripe.com'))throw new Error('Payment portal is unavailable.');location.assign(url.href);return;}await refresh();if(action==='apply-payment-method')status.textContent='Saved payment method applied. Any retry is confirmed separately by Stripe.';}catch(error){status.textContent=error.message;}finally{button.disabled=false;}
      });
      target.querySelectorAll('[data-receipt]').forEach(button=>button.onclick=async()=>{button.disabled=true;try{const {url}=await api('giving/'+button.dataset.receipt+'/receipt');const address=new URL(url);if(address.origin!=='https://pay.stripe.com')throw new Error('Receipt is not available.');const link=document.createElement('a');link.href=address.href;link.textContent='Open secure Stripe receipt';link.className='button outline';link.target='_blank';link.rel='noopener noreferrer';button.replaceWith(link);}catch(error){status.textContent=error.message;button.disabled=false;}});
      status.textContent='Payment status is confirmed by Stripe, not by the return page.';
    }catch(error){status.textContent=error.message;}finally{loading=false;}
  }
  view.querySelector('[data-refresh]').onclick=refresh;await refresh();
}
async function showManagement(view){
  view.innerHTML=heading('Giving management')+sandboxNote+linkButton('Back to Giving','#giving','outline')+'<section class="panel stack" data-failures><h2>Recurring payment review</h2><p role="status">Loading failed payments…</p></section><section class="stack" data-funds><h2>Designated funds</h2><p role="status">Loading funds…</p></section><section class="stack" data-records><h2>Giving records</h2><p role="status">Loading records…</p></section>';
  const fundsArea=view.querySelector('[data-funds]'),records=view.querySelector('[data-records]');
  let editorGuard=null,editorBusy=false;
  async function editFunds(){try{const {funds}=await api('giving/funds');if(!view.isConnected)return;
    fundsArea.innerHTML='<h2>Designated funds</h2><p class="muted">Turn off a fund to prevent new gifts. Existing records and monthly plans remain unchanged.</p><div class="stack">'+funds.map(f=>'<article class="panel"><h3>'+esc(f.title)+'</h3><p>'+esc(f.description)+'</p><p class="muted">'+(f.enabled?'Available':'Hidden')+'</p><button type="button" class="button outline" data-edit-fund="'+esc(f.id)+'">Edit fund</button></article>').join('')+'</div><button type="button" class="button outline" data-add-fund>Add fund</button><div data-fund-editor></div>';
    const editor=fundsArea.querySelector('[data-fund-editor]');
    const open=async fund=>{if(editorBusy)return;if(editorGuard&&!await editorGuard.discard())return;
      const f=fund??{title:'',description:'',enabled:true};editor.innerHTML='<form class="panel stack"><h3>'+esc(fund?'Edit '+f.title:'Add fund')+'</h3><label class="field">Fund name<input name="title" required maxlength="80" value="'+esc(f.title)+'"></label><label class="field">Description<textarea name="description" maxlength="400">'+esc(f.description)+'</textarea></label><label class="check-label"><input type="checkbox" name="enabled"'+(f.enabled?' checked':'')+'> Available for giving</label><div class="form-actions"><button class="button primary" type="submit">'+(fund?'Save fund':'Add fund')+'</button><button class="button outline" type="button" data-cancel-fund>Cancel</button></div><p role="status"></p></form>';
      const form=editor.querySelector('form');editorGuard=protectInput(form);
      form.querySelector('[data-cancel-fund]').onclick=async()=>{if(!editorBusy&&await editorGuard.discard()){editor.replaceChildren();editorGuard=null;}};
      bindForm(form,async data=>{editorBusy=true;try{await api('giving/funds'+(fund?'/'+fund.id:''),jsonRequest(fund?'PUT':'POST',{title:data.get('title'),description:data.get('description'),enabled:data.has('enabled'),revision:fund?.revision}));editorGuard.saved();editorGuard=null;notice('Giving fund saved.');await editFunds();}finally{editorBusy=false;}},{lockFields:true});
      form.elements.title.focus();
    };
    fundsArea.querySelector('[data-add-fund]').onclick=()=>open(null);fundsArea.querySelectorAll('[data-edit-fund]').forEach(button=>button.onclick=()=>open(funds.find(f=>f.id===button.dataset.editFund)));
  }catch(error){const status=fundsArea.querySelector('[role=status]');if(status)status.textContent=error.message;else notice(error.message);}}
  const failures=view.querySelector('[data-failures]');
  const loadFailures=async()=>{try{const {failures:items,hasMore}=await api('giving/failures');if(!failures?.isConnected)return;failures.innerHTML='<h2>Recurring payment review</h2><p class="muted">Previously failed invoices not yet verified paid. A cancelled plan may still have an unresolved invoice; verify in Stripe before taking action.</p>'+(hasMore?'<p>Showing latest 100 records.</p>':'')+(items.length?items.map(f=>'<article class="panel"><h3>'+esc(f.fund_title)+'</h3><p>'+esc(money(f.amount_cents))+' monthly · '+esc(f.state)+' · '+f.attempt_count+' attempt(s)</p><p>Last failure '+esc(new Date(f.last_failed_at).toLocaleString())+'</p><small>Order '+esc(f.order_id)+'</small></article>').join(''):'<p>No unresolved failed invoices recorded.</p>');}catch(error){if(failures)failures.querySelector('[role=status]').textContent=error.message;}};
  await Promise.all([loadFailures(),editFunds(),(async()=>{try{const {gifts}=await loadHistory(true);if(!view.isConnected)return;const net=gifts.filter(r=>['paid','refunded'].includes(r.status)).reduce((sum,r)=>sum+r.amount_cents-r.refunded_cents,0);records.innerHTML='<h2>Giving records</h2><p>Net test giving: <strong>'+esc(money(net))+'</strong></p><button type="button" class="button outline" data-export>Export giving records CSV</button>'+gifts.map(r=>'<article class="panel"><h3>'+esc(r.name||r.email||'Guest or deleted account')+'</h3><p>'+esc(r.fund_title)+' · '+esc(frequencyName(r.frequency))+'</p><p>'+esc(money(r.amount_cents))+' · '+esc(r.status)+(r.refunded_cents?' · Refunded '+esc(money(r.refunded_cents)):'')+'</p><p class="muted">'+esc(new Date(r.happened_at).toLocaleString())+'</p></article>').join('');records.querySelector('[data-export]').onclick=()=>downloadRecords(gifts,true);}catch(error){records.querySelector('[role=status]').textContent=error.message;}})()]);
}
export async function renderGiving(view,part){
  view.innerHTML=heading('Giving')+'<p role="status">Loading giving options…</p>';
  try{const info=await api('giving');if(!view.isConnected||view.hidden)return;if(!info.enabled){view.innerHTML=heading('Giving')+empty('Giving is currently unavailable.');return;}
    if(part==='manage'){if(!info.canManage){view.innerHTML=heading('Giving')+empty('Finance management access is required.');return;}return showManagement(view);}
    if(part==='history')return showHistory(view,info);
    return showGivingForm(view,info);
  }catch(error){if(view.isConnected)view.innerHTML=heading('Giving')+empty(error.message);}
}
