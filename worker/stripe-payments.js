import {RequestError} from './common.js';
import {json} from './http.js';

// Sandbox only: no live key can be used until the payment rollout is reviewed.
export function stripeSandboxEnabled(env) {
  return env.ACS_PAYMENT_MODE==='test' && /^(sk|rk)_test_/.test(env.STRIPE_SECRET_KEY??'') && /^whsec_/.test(env.STRIPE_WEBHOOK_SECRET??'');
}
// Pausing intake must not stop verified settlement, refunds, receipts or
// existing subscription service. The mode gate remains sandbox-only.
export function acceptsNewPayments(env,purpose){
  if(!stripeSandboxEnabled(env))return false;
  const config=env.ACS_PAYMENT_NEW_CHECKOUTS??'all';
  if(config==='all')return true;
  const allowed=config.split(',').map(v=>v.trim());
  if(!allowed.every(v=>['event','giving','merchandise','pilot','none'].includes(v))||allowed.includes('none'))return false;
  return allowed.includes(purpose);
}
export function requireNewPayments(env,purpose){
  if(!acceptsNewPayments(env,purpose))throw new RequestError('New payments are paused. Existing payments can still be managed.',503);
}
function requireSandbox(env) {
  if(!stripeSandboxEnabled(env)) throw new RequestError('Payments are not available yet.',503);
}
const encoder=new TextEncoder();
export async function verifiedStripeEvent(raw,header,secret,now=Date.now()) {
  const pairs=(header??'').split(',').map(part=>part.split('='));
  const times=pairs.filter(([name])=>name==='t').map(([,value])=>value);
  const signatures=pairs.filter(([name])=>name==='v1').map(([,value])=>value);
  if(times.length!==1||!/^\d{1,12}$/.test(times[0])||Math.abs(now/1000-Number(times[0]))>300) throw new RequestError('Invalid webhook signature.',400);
  const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  const input=encoder.encode(times[0]+'.'+raw);
  let valid=false;
  for(const signature of signatures) {
    if(!/^[a-f0-9]{64}$/.test(signature??'')) continue;
    const bytes=Uint8Array.from(signature.match(/../g),hex=>parseInt(hex,16));
    if(await crypto.subtle.verify('HMAC',key,bytes,input)) valid=true;
  }
  if(!valid) throw new RequestError('Invalid webhook signature.',400);
  let event;
  try {event=JSON.parse(raw);} catch {throw new RequestError('Invalid webhook event.',400);}
  if(event?.livemode!==false||typeof event.id!=='string'||typeof event.type!=='string') throw new RequestError('Invalid sandbox event.',400);
  return event;
}
export async function createStripeCheckout(env,order,{title,successUrl,cancelUrl,expiresAt,frequency,giving=false,lineItems,shop=false}) {
  requireSandbox(env);
  if(!Number.isSafeInteger(order.amount_cents)||order.amount_cents<50||order.amount_cents>1000000||order.currency!=='usd') throw new RequestError('Invalid checkout amount.');
  const data=new URLSearchParams({mode:frequency==='monthly'?'subscription':'payment','allowed_payment_method_types[0]':'card','adaptive_pricing[enabled]':'false','automatic_tax[enabled]':'false',
    'line_items[0][quantity]':'1','line_items[0][price_data][currency]':'usd',
    'line_items[0][price_data][unit_amount]':String(order.amount_cents),
    'line_items[0][price_data][product_data][name]':title,
    client_reference_id:order.id,'metadata[acs_order_id]':order.id,success_url:successUrl,cancel_url:cancelUrl});
  if(lineItems){
    if(frequency==='monthly'||!Array.isArray(lineItems)||!lineItems.length||lineItems.length>20||lineItems.some(l=>!Number.isSafeInteger(l.unitCents)||l.unitCents<50||!Number.isSafeInteger(l.quantity)||l.quantity<1||l.quantity>20||typeof l.title!=='string'||l.title.length>240)||lineItems.reduce((sum,l)=>sum+l.unitCents*l.quantity,0)!==order.amount_cents)throw new RequestError('Invalid checkout items.');
    for(const name of [...data.keys()])if(name.startsWith('line_items['))data.delete(name);
    lineItems.forEach((line,i)=>{const key='line_items['+i+']';data.set(key+'[quantity]',String(line.quantity));data.set(key+'[price_data][currency]','usd');data.set(key+'[price_data][unit_amount]',String(line.unitCents));data.set(key+'[price_data][product_data][name]',line.title);});
  }
  if(frequency==='monthly'){data.set('line_items[0][price_data][recurring][interval]','month');data.set('subscription_data[metadata][acs_giving_order_id]',order.id);}
  else if(giving)data.set('payment_intent_data[metadata][acs_giving_order_id]',order.id);
  else if(shop)data.set('payment_intent_data[metadata][acs_shop_order_id]',order.id);
  else if(order.purpose==='event')data.set('payment_intent_data[metadata][acs_event_order_id]',order.id);
  if(expiresAt)data.set('expires_at',String(expiresAt));
  const session=await stripeSandboxRequest(env,'checkout/sessions',{method:'POST',data,idempotencyKey:'acs-order-'+order.id});
  if(session.livemode!==false||typeof session.id!=='string'||!session.id.startsWith('cs_test_')||typeof session.url!=='string'||!session.url.startsWith('https://checkout.stripe.com/')) throw new RequestError('Checkout could not be verified.',503);
  return session;
}
export async function stripeWebhook(request,env) {
  requireSandbox(env);
  if(request.method!=='POST') throw new RequestError('Use POST for payment notifications.',405);
  const reader=request.body?.getReader();let length=0;const chunks=[];
  if(reader)try {while(true){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;if(length>1024*1024){await reader.cancel();throw new RequestError('Webhook is too large.',413);}chunks.push(value);}}finally{reader.releaseLock();}
  const raw=await new Blob(chunks).text();
  const event=await verifiedStripeEvent(raw,request.headers.get('Stripe-Signature'),env.STRIPE_WEBHOOK_SECRET);
  return processStripeEvent(env,event);
}

// Internal recovery uses this same settlement path only after retrieving and
// validating authoritative Stripe objects. External callers must pass HMAC verification.
export async function processStripeEvent(env,event){
  requireSandbox(env);
  if(event?.livemode!==false)throw new RequestError('Invalid sandbox event.',400);
  if(['charge.dispute.created','charge.dispute.updated','charge.dispute.closed','charge.dispute.funds_withdrawn','charge.dispute.funds_reinstated'].includes(event.type)){
    const {handleFinanceDispute}=await import('./finance.js');await handleFinanceDispute(env,event);return json({received:true});
  }
  if(['checkout.session.completed','checkout.session.expired','refund.created','refund.updated','refund.failed','charge.refunded'].includes(event.type)){
    const {handleShopEvent}=await import('./shop.js');
    if(await handleShopEvent(env,event))return json({received:true});
  }
  if(['checkout.session.completed','checkout.session.expired','customer.subscription.created','customer.subscription.updated','customer.subscription.deleted','invoice.paid','invoice.payment_succeeded','invoice.payment_failed','charge.refunded'].includes(event.type)){
    const {handleGivingEvent}=await import('./giving.js');
    if(await handleGivingEvent(env,event))return json({received:true});
  }
  if(event.type==='charge.refunded'){
    const charge=event.data?.object,db=env.DB;
    if(typeof charge?.payment_intent!=='string')return json({received:true});
    const order=await db.prepare("SELECT o.*,f.status AS refund_status FROM payment_orders o JOIN paid_event_registrations r ON r.order_id=o.id LEFT JOIN paid_event_refunds f ON f.order_id=o.id WHERE o.stripe_payment_intent_id=? AND o.purpose='event' AND r.payment_method='stripe'").bind(charge.payment_intent).first();
    if(!order)return json({received:true});
    if(charge.livemode!==false||charge.currency!==order.currency||charge.amount!==order.amount_cents||!Number.isSafeInteger(charge.amount_refunded)||charge.amount_refunded<0||charge.amount_refunded>order.amount_cents)throw new RequestError('Event refund requires reconciliation.',409);
    if(order.status!=='paid'||!charge.amount_refunded||order.refund_status==='succeeded')return json({received:true});
    if(order.refund_status==='pending'&&charge.amount_refunded===order.amount_cents){
      // The charge event can arrive before the individual refund event. Only
      // treat it as our own refund if Stripe confirms the exact tagged refund.
      if(typeof charge.id!=='string'||!/^ch_[A-Za-z0-9_]+$/.test(charge.id))throw new RequestError('Event refund requires reconciliation.',409);
      const list=await stripeSandboxRequest(env,'refunds?charge='+charge.id+'&limit=20');
      if(!Array.isArray(list.data)||list.has_more)throw new RequestError('Event refund requires reconciliation.',409);
      const own=list.data.find(r=>r.metadata?.acs_event_order_id===order.id&&r.status==='succeeded'&&r.amount===order.amount_cents);
      if(own){await applyEventRefund(db,order,own,event.id);return json({received:true});}
    }
    const now=Date.now();
    await db.batch([
      db.prepare(`INSERT INTO event_external_refunds(order_id,refunded_cents,updated_at) SELECT ?,?,? WHERE NOT EXISTS(SELECT 1 FROM payment_webhook_events WHERE id=?)
        AND EXISTS(SELECT 1 FROM payment_orders WHERE id=? AND status='paid')
        ON CONFLICT(order_id) DO UPDATE SET refunded_cents=excluded.refunded_cents,updated_at=excluded.updated_at,reviewed_at=NULL,reviewed_by=NULL WHERE excluded.refunded_cents>event_external_refunds.refunded_cents`).bind(order.id,charge.amount_refunded,now,event.id,order.id),
      db.prepare('INSERT OR IGNORE INTO payment_webhook_events(id,received_at) VALUES (?,?)').bind(event.id,now)
    ]);
    return json({received:true});
  }
  if(['refund.created','refund.updated','refund.failed'].includes(event.type)){
    const refund=event.data?.object;
    if(typeof refund?.metadata?.acs_event_order_id!=='string')return json({received:true});
    const order=await env.DB.prepare("SELECT * FROM payment_orders WHERE id=? AND purpose='event'").bind(refund.metadata.acs_event_order_id).first();
    if(order)await applyEventRefund(env.DB,order,refund,event.id);
    return json({received:true});
  }
  const session=event.data?.object;
  const status=event.type==='checkout.session.completed'&&session?.payment_status==='paid'?'paid':event.type==='checkout.session.expired'?'expired':null;
  if(!status||session?.mode!=='payment'||session.livemode!==false||typeof session.metadata?.acs_order_id!=='string') return json({received:true});
  const db=env.DB;
  const order=await db.prepare('SELECT * FROM payment_orders WHERE id=?').bind(session.metadata.acs_order_id).first();
  if(!order) return json({received:true});
  if(order.stripe_session_id!==session.id||session.client_reference_id!==order.id||session.amount_total!==order.amount_cents||session.currency!==order.currency|| (status==='paid'&&typeof session.payment_intent!=='string')) throw new RequestError('Payment requires reconciliation.',409);
  // Atomic durable deduplication. Expiry never overwrites a successful payment.
  await db.batch([
    db.prepare('UPDATE payment_orders SET status=?,stripe_payment_intent_id=COALESCE(?,stripe_payment_intent_id),updated_at=? WHERE id=? AND status=\'pending\' AND NOT EXISTS(SELECT 1 FROM payment_webhook_events WHERE id=?)').bind(status,status==='paid'?session.payment_intent:null,Date.now(),order.id,event.id),
    ...(order.purpose==='event'&&status==='paid'?[db.prepare(`INSERT INTO hub_event_rsvps(event_id,user_id,response,answers,updated_at)
      SELECT r.event_id,o.owner_id,'going',r.answers,? FROM paid_event_registrations r JOIN payment_orders o ON o.id=r.order_id
      WHERE o.id=? AND o.status='paid' AND EXISTS(SELECT 1 FROM accounts WHERE user_id=o.owner_id) AND NOT EXISTS(SELECT 1 FROM payment_webhook_events WHERE id=?)
      ON CONFLICT(event_id,user_id) DO UPDATE SET response='going',answers=excluded.answers,updated_at=excluded.updated_at`).bind(Date.now(),order.id,event.id)]:[]),
    db.prepare('INSERT OR IGNORE INTO payment_webhook_events(id,received_at) VALUES (?,?)').bind(event.id,Date.now())
  ]);
  return json({received:true});
}

// Only administrators may use the isolated pilot. It deliberately cannot fulfill
// real event registrations, merchandise, or charitable giving.
export async function paymentSandboxRoute(request,env,identity,id) {
  if(id==='availability'&&request.method==='GET') return json({enabled:Boolean(identity.admin&&identity.email&&stripeSandboxEnabled(env))});
  requireSandbox(env);
  if(!identity.email||!identity.admin) throw new RequestError('Payment testing is restricted to administrators.',403);
  const db=env.DB;
  if(!id&&request.method==='GET') {
    const {results}=await db.prepare("SELECT id,purpose,amount_cents,currency,status,created_at FROM payment_orders WHERE owner_id=? AND reference_id='sandbox' ORDER BY created_at DESC LIMIT 50").bind(identity.userId).all();
    return json({orders:results});
  }
  if(id==='checkout'&&request.method==='POST') {
    requireNewPayments(env,'pilot');
    const {payload,groupId}=await import('./http.js');
    const body=await payload(request);
    if(typeof body.id!=='string'||!groupId.test(body.id)||!Number.isSafeInteger(body.amountCents)||body.amountCents<50||body.amountCents>100000) throw new RequestError('Choose a test amount from $0.50 to $1,000.');
    const now=Date.now();
    await db.prepare("INSERT OR IGNORE INTO payment_orders(id,owner_id,purpose,reference_id,amount_cents,currency,created_at,updated_at) VALUES (?,?,'giving','sandbox',?,'usd',?,?)").bind(body.id,identity.userId,body.amountCents,now,now).run();
    const order=await db.prepare('SELECT * FROM payment_orders WHERE id=? AND owner_id=?').bind(body.id,identity.userId).first();
    if(!order||order.reference_id!=='sandbox'||order.amount_cents!==body.amountCents||order.status!=='pending'||now-order.created_at>3600000) throw new RequestError('This checkout cannot be resumed. Review your payment history.',409);
    // Keep the Stripe idempotency parameters identical for every retry.
    const origin=new URL(request.url).origin;
    const session=await createStripeCheckout(env,order,{title:'ACS sandbox test — not a donation',successUrl:origin+'/#more',cancelUrl:origin+'/#more'});
    const result=await db.prepare("UPDATE payment_orders SET stripe_session_id=?,updated_at=? WHERE id=? AND status='pending' AND (stripe_session_id IS NULL OR stripe_session_id=?)").bind(session.id,Date.now(),order.id,session.id).run();
    if(!result.meta.changes) throw new RequestError('This checkout has already changed. Review your payment history.',409);
    return json({url:session.url});
  }
  throw new RequestError('Payment endpoint not found.',404);
}

export async function stripeSandboxRequest(env,path,{method='GET',data,idempotencyKey}={}){
  requireSandbox(env);
  // Explicit outbound route/method scope: application runtime never creates
  // payouts, changes bank settings, submits evidence or modifies API keys.
  const routes={
    GET:/^(?:checkout\/sessions(?:\/cs_test_[A-Za-z0-9_-]+)?|subscriptions\/sub_[A-Za-z0-9_-]+|customers\/cus_[A-Za-z0-9_-]+|payment_methods\/pm_[A-Za-z0-9_-]+|billing_portal\/configurations\/bpc_[A-Za-z0-9_-]+|invoices(?:\/in_[A-Za-z0-9_-]+)?|invoice_payments|payment_intents\/pi_[A-Za-z0-9_-]+|refunds|disputes\/du_[A-Za-z0-9_-]+|payouts(?:\/po_[A-Za-z0-9_-]+)?|balance_transactions)$/,
    POST:/^(?:checkout\/sessions(?:\/cs_test_[A-Za-z0-9_-]+\/expire)?|subscriptions\/sub_[A-Za-z0-9_-]+|refunds|billing_portal\/sessions)$/,
    DELETE:/^subscriptions\/sub_[A-Za-z0-9_-]+$/
  };
  const pathname=typeof path==='string'?path.split('?')[0]:'';
  if(path?.length>3000||!routes[method]?.test(pathname))throw new RequestError('Payment provider action is not permitted.',403);
  const headers={Authorization:'Bearer '+env.STRIPE_SECRET_KEY,'Stripe-Version':'2026-09-30.endive'};
  if(data)headers['Content-Type']='application/x-www-form-urlencoded';
  if(idempotencyKey)headers['Idempotency-Key']=idempotencyKey;
  try{
    const response=await fetch('https://api.stripe.com/v1/'+path,{method,headers,body:data,redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw new Error('Provider unavailable');
    return await response.json();
  }catch{throw new RequestError('Stripe could not complete this action. Refresh the payment status or contact an administrator.',503);}
}
export async function retrieveEventCheckout(env,order){
  const session=await stripeSandboxRequest(env,'checkout/sessions/'+encodeURIComponent(order.stripe_session_id));
  if(session.livemode!==false||session.id!==order.stripe_session_id||session.client_reference_id!==order.id||session.amount_total!==order.amount_cents||session.currency!==order.currency)throw new RequestError('Payment requires reconciliation.',409);
  return session;
}
export async function expireEventCheckout(env,order){
  let session=await retrieveEventCheckout(env,order);
  if(session.status==='open')session=await stripeSandboxRequest(env,'checkout/sessions/'+encodeURIComponent(order.stripe_session_id)+'/expire',{method:'POST',idempotencyKey:'acs-expire-'+order.id});
  if(session.livemode!==false||session.id!==order.stripe_session_id||session.client_reference_id!==order.id||session.amount_total!==order.amount_cents||session.currency!==order.currency||session.status!=='expired'||session.payment_status!=='unpaid')throw new RequestError('The payment is no longer cancellable. Refresh its status.',409);
  await env.DB.prepare("UPDATE payment_orders SET status='expired',updated_at=? WHERE id=? AND status='pending'").bind(Date.now(),order.id).run();
}
export async function issueEventRefund(env,order){
  return stripeSandboxRequest(env,'refunds',{method:'POST',idempotencyKey:'acs-refund-'+order.id,data:new URLSearchParams({payment_intent:order.stripe_payment_intent_id,amount:String(order.amount_cents),'metadata[acs_event_order_id]':order.id})});
}
export async function applyEventRefund(db,order,refund,eventId=null){
  if(typeof refund?.id!=='string'||!refund.id.startsWith('re_')||refund.metadata?.acs_event_order_id!==order.id||refund.amount!==order.amount_cents||refund.currency!==order.currency||refund.payment_intent!==order.stripe_payment_intent_id)throw new RequestError('Refund requires reconciliation.',409);
  const status=refund.status==='succeeded'?'succeeded':['failed','canceled'].includes(refund.status)?'failed':'pending';
  const now=Date.now();
  const duplicate=eventId?' AND NOT EXISTS(SELECT 1 FROM payment_webhook_events WHERE id=?)':'';
  const guard=eventId?[eventId]:[];
  await db.batch([
    db.prepare(`UPDATE paid_event_refunds SET status=?,stripe_refund_id=?,updated_at=? WHERE order_id=? AND status='pending' AND (stripe_refund_id IS NULL OR stripe_refund_id=?)${duplicate}`).bind(status,refund.id,now,order.id,refund.id,...guard),
    db.prepare(`UPDATE payment_orders SET status='refunded',updated_at=? WHERE id=? AND status='paid' AND EXISTS(SELECT 1 FROM paid_event_refunds WHERE order_id=? AND status='succeeded' AND stripe_refund_id=?)${duplicate}`).bind(now,order.id,order.id,refund.id,...guard),
    db.prepare(`DELETE FROM hub_event_rsvps WHERE event_id=? AND user_id=? AND EXISTS(SELECT 1 FROM payment_orders WHERE id=? AND status='refunded') AND NOT EXISTS(SELECT 1 FROM payment_orders WHERE purpose='event' AND reference_id=? AND owner_id=? AND status='paid')${duplicate}`).bind(order.reference_id,order.owner_id,order.id,order.reference_id,order.owner_id,...guard),
    ...(eventId?[db.prepare('INSERT OR IGNORE INTO payment_webhook_events(id,received_at) VALUES (?,?)').bind(eventId,now)]:[])
  ]);
}

export async function eventPaymentReceipt(env,order){
  const intent=await stripeSandboxRequest(env,'payment_intents/'+encodeURIComponent(order.stripe_payment_intent_id)+'?expand%5B%5D=latest_charge');
  const charge=intent.latest_charge;
  if(intent.livemode!==false||intent.id!==order.stripe_payment_intent_id||intent.amount_received!==order.amount_cents||intent.currency!==order.currency||charge?.livemode!==false||charge.payment_intent!==intent.id||typeof charge.receipt_url!=='string')throw new RequestError('Payment receipt is not available.',409);
  let url;try{url=new URL(charge.receipt_url);}catch{throw new RequestError('Payment receipt is not available.',409);}
  if(url.origin!=='https://pay.stripe.com')throw new RequestError('Payment receipt is not available.',409);
  return url.href;
}
