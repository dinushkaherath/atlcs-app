import {api} from '../api.js';
import {esc} from '../ui.js';
const money=cents=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);
export async function mountPaymentSandbox(view,links){
  try {
    const available=await api('payments/availability');
    if(!available.enabled||!links.isConnected||view.hidden)return;
    const area=document.createElement('section');area.className='panel stack';
    area.innerHTML='<h2>Payment sandbox</h2><p class="muted">Administrator test mode only. Use Stripe test cards, never real payment details. No real payments or registrations are created.</p><form class="stack"><label class="field">Test amount (USD)<input name="amount" type="number" min="0.50" max="1000" step="0.01" value="10.00" required></label><button type="submit" class="button primary">Open test checkout</button><p role="status" class="muted"></p></form><h3>Recent test payments</h3><div data-test-orders></div>';
    links.after(area);
    const form=area.querySelector('form'),status=area.querySelector('[role=status]'),list=area.querySelector('[data-test-orders]');
    let pending=null;
    const refresh=async()=>{
      const {orders}=await api('payments');
      list.innerHTML=orders.length?orders.map(order=>'<p>'+esc(money(order.amount_cents))+' · '+esc(order.status)+' · '+esc(new Date(order.created_at).toLocaleString())+(order.status==='pending'&&Date.now()-order.created_at<3600000?' <button type="button" class="button outline" data-resume-order="'+esc(order.id)+'" data-amount="'+esc(String(order.amount_cents))+'">Resume test checkout</button>':'')+'</p>').join(''):'<p class="muted">No test payments yet.</p>';
    };
    const refreshButton=document.createElement('button');refreshButton.type='button';refreshButton.className='button outline';refreshButton.textContent='Refresh payment status';area.append(refreshButton);
    refreshButton.onclick=()=>refresh().catch(()=>{status.textContent='Payment status could not be refreshed.';});
    let busy=false;
    const open=async order=>{
      if(busy)return;busy=true;const buttons=[...area.querySelectorAll('button')];buttons.forEach(button=>button.disabled=true);status.textContent='Opening secure test checkout…';
      try{
        const result=await api('payments/checkout',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(order)});
        const url=new URL(result.url);if(url.origin!=='https://checkout.stripe.com')throw new Error('Invalid checkout destination.');
        if(area.isConnected&&!view.hidden)location.assign(url.href);
      }catch(error){status.textContent=error.message||'Checkout could not open.';}
      finally{busy=false;buttons.forEach(button=>button.disabled=false);}
    };
    form.addEventListener('submit',event=>{
      event.preventDefault();const amountCents=Math.round(Number(form.elements.amount.value)*100);
      if(!pending||pending.amountCents!==amountCents)pending={id:crypto.randomUUID(),amountCents};
      open(pending);
    });
    list.addEventListener('click',event=>{
      const button=event.target.closest('[data-resume-order]');
      if(button)open({id:button.dataset.resumeOrder,amountCents:Number(button.dataset.amount)});
    });
    await refresh();
  }catch{/* A disabled or offline sandbox must not affect regular More resources. */}
}
