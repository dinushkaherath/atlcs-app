import {RequestError} from './common.js';
import {json,payload,groupId,short} from './http.js';
import {requirePaymentStepUp} from './payment-security.js';
import {requireManagement,canManage} from './roles.js';
import {stripeSandboxEnabled,acceptsNewPayments,requireNewPayments,createStripeCheckout,stripeSandboxRequest,retrieveEventCheckout,expireEventCheckout,eventPaymentReceipt} from './stripe-payments.js';
import {limitPaymentAttempts} from './paid-event-pricing.js';

const activeCheckout=`(g.state='pending' OR (g.frequency='monthly' AND g.state IN ('active','past_due','review')))`;
const donorOrder=`SELECT o.*,g.fund_id,g.fund_title,g.frequency,g.state,g.stripe_subscription_id,g.stripe_customer_id,g.cancel_at_period_end,g.period_end FROM giving_checkouts g JOIN payment_orders o ON o.id=g.order_id`;
const providerId=(value,prefix)=>typeof value==='string'&&value.startsWith(prefix)&&/^[A-Za-z0-9_]+$/.test(value)&&value.length<=200;
const ownOrder=(db,identity,id)=>db.prepare(`${donorOrder} WHERE g.order_id=? AND g.owner_id=?`).bind(id,identity.userId).first();
function sandbox(env){if(!stripeSandboxEnabled(env))throw new RequestError('Giving is not available yet.',503);}
function checkMethod(request,method){if(request.method!==method)throw new RequestError('Use '+method+' for this action.',405);}
function testAmount(amount){if(!Number.isSafeInteger(amount)||amount<50||amount>1000000)throw new RequestError('Choose an amount between $0.50 and $10,000.');}

async function funds(db,manage=false){const {results}=await db.prepare(`SELECT id,title,description,enabled,revision FROM giving_funds ${manage?'':'WHERE enabled=1'} ORDER BY position,title,id`).all();return results.map(f=>({...f,enabled:Boolean(f.enabled)}));}
async function startGiving(request,env,identity){
  checkMethod(request,'POST');sandbox(env);requireNewPayments(env,'giving');
  const {id,fundId,amountCents,frequency}=await payload(request);
  if(!groupId.test(id??'')||!groupId.test(fundId??'')||!['once','monthly'].includes(frequency))throw new RequestError('Choose a valid fund and giving frequency.');
  if(frequency==='monthly'&&!identity.email)throw new RequestError('Sign in to start monthly giving.',401);
  testAmount(amountCents);await limitPaymentAttempts(request,env.DB,identity);
  const db=env.DB,now=Date.now();
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO payment_orders(id,owner_id,purpose,reference_id,amount_cents,currency,created_at,updated_at)
      SELECT ?,?,'giving',f.id,?,'usd',?,? FROM giving_funds f WHERE f.id=? AND f.enabled=1
      AND (?=0 OR EXISTS(SELECT 1 FROM account_sessions a WHERE a.user_id=? AND a.token_hash=? AND a.expires>?))
      AND NOT EXISTS(SELECT 1 FROM giving_checkouts g WHERE g.owner_id=? AND g.fund_id=f.id AND g.frequency=? AND ${activeCheckout})`)
      .bind(id,identity.userId,amountCents,now,now,fundId,Number(Boolean(identity.email)),identity.userId,identity.tokenHash??'',now,identity.userId,frequency),
    db.prepare(`INSERT OR IGNORE INTO giving_checkouts(order_id,owner_id,fund_id,fund_title,frequency,updated_at)
      SELECT o.id,o.owner_id,f.id,f.title,?,? FROM payment_orders o JOIN giving_funds f ON f.id=o.reference_id WHERE o.id=? AND o.owner_id=? AND o.purpose='giving' AND o.reference_id=? AND changes()>0`)
      .bind(frequency,now,id,identity.userId,fundId)
  ]);
  const order=await db.prepare(`${donorOrder} WHERE g.owner_id=? AND g.fund_id=? AND g.frequency=? AND ${activeCheckout}`).bind(identity.userId,fundId,frequency).first();
  if(!order)throw new RequestError('Giving fund or checkout changed. Refresh and try again.',409);
  if(order.state!=='pending'||(order.stripe_subscription_id&&!order.stripe_session_id))throw new RequestError('You already have monthly giving for this fund. Manage it in Giving history.',409);
  if(order.amount_cents!==amountCents)throw new RequestError('You have a pending gift for a different amount. Resume or cancel it from Giving history.',409);
  return openGivingCheckout(request,env,order);
}
async function openGivingCheckout(request,env,order){
  if(order.state!=='pending'||order.status!=='pending'||(order.stripe_subscription_id&&!order.stripe_session_id))throw new RequestError('This checkout is no longer open. Refresh Giving history.',409);
  if(!order.stripe_session_id&&Date.now()-order.created_at>1800000)throw new RequestError('This checkout needs review. Please contact an administrator.',409);
  const origin=new URL(request.url).origin;
  const session=order.stripe_session_id?await retrieveEventCheckout(env,order):await createStripeCheckout(env,order,{title:'ACS TEST giving — '+order.fund_title,successUrl:origin+'/#giving/history',cancelUrl:origin+'/#giving/history',expiresAt:Math.floor(order.created_at/1000)+3600,frequency:order.frequency,giving:true});
  if(session.mode!==(order.frequency==='monthly'?'subscription':'payment')||session.status!=='open'||typeof session.url!=='string'||!session.url.startsWith('https://checkout.stripe.com/'))throw new RequestError('This checkout is no longer open. Refresh Giving history.',409);
  const updated=await env.DB.prepare("UPDATE payment_orders SET stripe_session_id=?,updated_at=? WHERE id=? AND status='pending' AND (stripe_session_id IS NULL OR stripe_session_id=?)").bind(session.id,Date.now(),order.id,session.id).run();
  if(!updated.meta.changes)throw new RequestError('Checkout changed. Refresh Giving history.',409);
  return json({url:session.url});
}
async function cancelCheckout(env,order){
  if(order.state!=='pending'||order.status!=='pending'||!order.stripe_session_id||order.stripe_subscription_id)throw new RequestError('This checkout cannot be cancelled here. Refresh Giving history.',409);
  await expireEventCheckout(env,order);
  await env.DB.prepare("UPDATE giving_checkouts SET state='expired',updated_at=? WHERE order_id=? AND state='pending' AND stripe_subscription_id IS NULL AND EXISTS(SELECT 1 FROM payment_orders WHERE id=? AND status='expired')").bind(Date.now(),order.id,order.id).run();
  return json({ok:true});
}

// Only monthly donations use Stripe subscriptions, one item, a fixed USD price,
// and no trials, add-ons, discounts, or taxes. Reject unexpected changes.
function validateSubscription(order,subscription,observedAt=Date.now()){
  const items=subscription?.items?.data,item=items?.[0],price=item?.price;
  if(subscription?.livemode!==false||!providerId(subscription.id,'sub_')||subscription.metadata?.acs_giving_order_id!==order.id||!providerId(subscription.customer,'cus_')||
    order.frequency!=='monthly'||(order.stripe_subscription_id&&order.stripe_subscription_id!==subscription.id)||(order.stripe_customer_id&&order.stripe_customer_id!==subscription.customer)||
    !Array.isArray(items)||items.length!==1||subscription.items.has_more||item.quantity!==1||price?.currency!=='usd'||price.unit_amount!==order.amount_cents||price.recurring?.interval!=='month'||price.recurring.interval_count!==1)throw new RequestError('Subscription requires financial reconciliation.',409);
  let state;
  switch(subscription.status){case 'active':state='active';break;case 'past_due':case 'unpaid':state='past_due';break;case 'canceled':case 'incomplete_expired':state='cancelled';break;case 'incomplete':state='pending';break;default:state='review';}
  return {id:subscription.id,customer:subscription.customer,state,observedAt,cancelAtPeriodEnd:Number(Boolean(subscription.cancel_at_period_end)),periodEnd:Number.isSafeInteger(item.current_period_end)?item.current_period_end*1000:null};
}
async function currentSubscription(env,order,id){if(!providerId(id,'sub_'))throw new RequestError('Subscription requires reconciliation.',409);const observedAt=Date.now();return validateSubscription(order,await stripeSandboxRequest(env,'subscriptions/'+encodeURIComponent(id)),observedAt);}
function subscriptionUpdate(db,order,state){return db.prepare(`UPDATE giving_checkouts SET stripe_subscription_id=?,stripe_customer_id=?,state=?,cancel_at_period_end=?,period_end=?,updated_at=? WHERE order_id=? AND frequency='monthly' AND (stripe_subscription_id IS NULL OR stripe_subscription_id=?) AND (stripe_customer_id IS NULL OR stripe_customer_id=?) AND state NOT IN ('cancelled','expired') AND updated_at<=?`).bind(state.id,state.customer,state.state,state.cancelAtPeriodEnd,state.periodEnd,state.observedAt,order.id,state.id,state.customer,state.observedAt);}
// Used by bounded recovery to refresh cancellation and past-due state even
// when every paid invoice already has a retained receipt.
export async function refreshGivingSubscription(env,id){
  const order=await env.DB.prepare(`${donorOrder} WHERE g.order_id=?`).bind(id).first();
  if(!order?.stripe_subscription_id||order.frequency!=='monthly')throw new RequestError('No linked subscription.',404);
  const current=await currentSubscription(env,order,order.stripe_subscription_id);
  await subscriptionUpdate(env.DB,order,current).run();
  return current.state;
}
async function manageRenewal(request,env,identity,order,cancel,immediate=false){
  checkMethod(request,'POST');if(!identity.email)throw new RequestError('Sign in to manage monthly giving.',401);
  if(order.frequency!=='monthly'||!order.stripe_subscription_id||!['active','past_due',...(immediate?['pending']:[])].includes(order.state))throw new RequestError('This monthly gift cannot be changed. Refresh Giving history.',409);
  const current=await currentSubscription(env,order,order.stripe_subscription_id);
  if(!['active','past_due',...(immediate?['pending']:[])].includes(current.state))throw new RequestError('This monthly gift is no longer active.',409);
  const observedAt=Date.now();
  const response=await stripeSandboxRequest(env,'subscriptions/'+encodeURIComponent(current.id),immediate?{method:'DELETE',data:new URLSearchParams({invoice_now:'false',prorate:'false'})}:{method:'POST',data:new URLSearchParams({cancel_at_period_end:cancel?'true':'false'}),idempotencyKey:'acs-giving-renewal-'+order.id+'-'+crypto.randomUUID()});
  const updated=validateSubscription(order,response,observedAt);await subscriptionUpdate(env.DB,order,updated).run();
  return json({ok:true,cancelAtPeriodEnd:Boolean(updated.cancelAtPeriodEnd)});
}

// The customer is derived exclusively from the signed-in owner's verified subscription.
const portalConfigured=env=>providerId(env.STRIPE_GIVING_PORTAL_CONFIGURATION,'bpc_');
async function verifiedMonthly(env,identity,order){
  if(!identity.email)throw new RequestError('Sign in to manage monthly giving.',401);
  if(order.frequency!=='monthly'||!['active','past_due'].includes(order.state)||!providerId(order.stripe_subscription_id,'sub_')||!providerId(order.stripe_customer_id,'cus_'))throw new RequestError('This monthly gift cannot be changed.',409);
  const remote=await stripeSandboxRequest(env,'subscriptions/'+order.stripe_subscription_id);
  const current=validateSubscription(order,remote);
  if(!['active','past_due'].includes(current.state))throw new RequestError('This monthly gift is no longer active.',409);
  const shared=await env.DB.prepare('SELECT 1 FROM giving_checkouts WHERE stripe_customer_id=? AND owner_id<>? LIMIT 1').bind(current.customer,identity.userId).first();
  if(shared)throw new RequestError('Billing customer requires financial reconciliation.',409);
  return {current,remote};
}
async function openPaymentPortal(request,env,identity,order){
  checkMethod(request,'POST');
  if(!portalConfigured(env))throw new RequestError('Payment method management is not configured.',503);
  await limitPaymentAttempts(request,env.DB,identity);
  const {current}=await verifiedMonthly(env,identity,order);
  const config=await stripeSandboxRequest(env,'billing_portal/configurations/'+env.STRIPE_GIVING_PORTAL_CONFIGURATION);
  if(config.id!==env.STRIPE_GIVING_PORTAL_CONFIGURATION||config.livemode!==false||!config.active||!config.features?.payment_method_update?.enabled||Object.entries(config.features).some(([name,feature])=>name!=='payment_method_update'&&feature?.enabled)||config.login_page?.enabled)
    throw new RequestError('Payment method portal configuration requires review.',503);
  const returnUrl=new URL(request.url).origin+'/#giving/history';
  const session=await stripeSandboxRequest(env,'billing_portal/sessions',{method:'POST',data:new URLSearchParams({customer:current.customer,configuration:config.id,return_url:returnUrl,'flow_data[type]':'payment_method_update','flow_data[after_completion][type]':'redirect','flow_data[after_completion][redirect][return_url]':returnUrl})});
  let url;try{url=new URL(session.url);}catch{}
  if(session.livemode!==false||session.customer!==current.customer||session.configuration!==config.id||session.flow?.type!=='payment_method_update'||url?.origin!=='https://billing.stripe.com'||url.username||url.password)throw new RequestError('Payment method portal could not be verified.',503);
  return json({url:url.href});
}
// Stripe portal sets the customer default, not a subscription-specific override.
// Explicit donor confirmation applies that verified payment method to this one plan.
async function applyPaymentMethod(request,env,identity,order){
  checkMethod(request,'POST');
  if(!portalConfigured(env))throw new RequestError('Payment method management is not configured.',503);
  await limitPaymentAttempts(request,env.DB,identity);
  const {current,remote}=await verifiedMonthly(env,identity,order);
  const customer=await stripeSandboxRequest(env,'customers/'+current.customer);
  const method=customer.invoice_settings?.default_payment_method;
  if(customer.id!==current.customer||customer.livemode!==false||customer.deleted||!providerId(method,'pm_'))throw new RequestError('Save a payment method in Stripe first.',409);
  const pm=await stripeSandboxRequest(env,'payment_methods/'+method);
  if(pm.id!==method||pm.livemode!==false||pm.customer!==current.customer||pm.type!=='card')throw new RequestError('Payment method requires review.',409);
  if(remote.default_payment_method!==method){
    const updated=await stripeSandboxRequest(env,'subscriptions/'+current.id,{method:'POST',data:new URLSearchParams({default_payment_method:method}),idempotencyKey:'acs-giving-method-'+order.id+'-'+crypto.randomUUID()});
    if(updated.default_payment_method!==method)throw new RequestError('Payment method update requires review.',409);
    await subscriptionUpdate(env.DB,order,validateSubscription(order,updated)).run();
  }
  return json({ok:true});
}
async function openFailedInvoice(request,env,identity,order){
  checkMethod(request,'POST');await limitPaymentAttempts(request,env.DB,identity);
  const {current,remote}=await verifiedMonthly(env,identity,order);
  const failed=await env.DB.prepare('SELECT stripe_invoice_id FROM giving_payment_failures WHERE order_id=? AND resolved_at IS NULL ORDER BY first_failed_at,stripe_invoice_id LIMIT 1').bind(order.id).first();
  if(!failed||!providerId(failed.stripe_invoice_id,'in_'))throw new RequestError('No failed invoice is available.',404);
  const invoice=await stripeSandboxRequest(env,'invoices/'+failed.stripe_invoice_id);
  const methods=invoice.payment_settings?.payment_method_types??remote.payment_settings?.payment_method_types;
  if(invoice.id!==failed.stripe_invoice_id||invoice.livemode!==false||invoice.customer!==current.customer||invoice.parent?.subscription_details?.subscription!==current.id||invoice.currency!==order.currency||
    invoice.status!=='open'||invoice.collection_method!=='charge_automatically'||invoice.amount_due!==order.amount_cents||invoice.amount_remaining!==order.amount_cents||invoice.amount_paid!==0||!['subscription_create','subscription_cycle'].includes(invoice.billing_reason)||
    !Array.isArray(methods)||methods.length!==1||methods[0]!=='card')throw new RequestError('This invoice cannot be paid here. Refresh Giving history or contact Finance.',409);
  let url;try{url=new URL(invoice.hosted_invoice_url);}catch{}
  if(url?.origin!=='https://invoice.stripe.com'||url.username||url.password)throw new RequestError('Secure invoice payment is unavailable.',409);
  return json({url:url.href});
}
async function failedPayments(request,env,identity){
  requireManagement(identity,'finance');checkMethod(request,'GET');await requirePaymentStepUp(env,identity,'finance','giving:failed-invoices');
  const {results}=await env.DB.prepare(`SELECT f.order_id,g.fund_title,g.state,o.amount_cents,f.first_failed_at,f.last_failed_at,f.attempt_count,f.resolved_at
    FROM giving_payment_failures f JOIN giving_checkouts g ON g.order_id=f.order_id JOIN payment_orders o ON o.id=g.order_id
    WHERE f.resolved_at IS NULL ORDER BY f.last_failed_at DESC LIMIT 101`).all();
  return json({failures:results.slice(0,100),hasMore:results.length>100});
}
const historySQL=`WITH gifts AS (
  SELECT o.id,g.owner_id,g.fund_title,'once' AS frequency,o.amount_cents,g.refunded_cents,o.currency,o.status AS status,COALESCE(g.paid_at,o.created_at) AS happened_at
    FROM giving_checkouts g JOIN payment_orders o ON o.id=g.order_id WHERE g.frequency='once'
  UNION ALL SELECT i.stripe_invoice_id,g.owner_id,g.fund_title,'monthly',i.amount_cents,i.refunded_cents,i.currency,CASE WHEN i.refunded_cents=i.amount_cents THEN 'refunded' ELSE 'paid' END,i.paid_at
    FROM giving_invoices i JOIN giving_checkouts g ON g.order_id=i.order_id
)`;
async function givingHistory(request,env,identity,manage=false){
  checkMethod(request,'GET');const db=env.DB;
  const after=new URL(request.url).searchParams.get('after')??'';
  if(after&&!groupId.test(after)&&!providerId(after,'in_'))throw new RequestError('Invalid giving history page.');
  const filter=manage?'':'AND owner_id=?',args=manage?[]:[identity.userId];
  const {results}=await db.prepare(`${historySQL} SELECT g.id,g.fund_title,g.frequency,g.amount_cents,g.refunded_cents,g.currency,g.status,g.happened_at${manage?',a.email,p.name':''} FROM gifts g ${manage?'LEFT JOIN accounts a ON a.user_id=g.owner_id LEFT JOIN profiles p ON p.user_id=g.owner_id':''} WHERE g.id>? ${filter} ORDER BY g.id LIMIT 101`).bind(after,...args).all();
  const more=results.length>100;if(more)results.pop();
  const {results:subscriptions}=after||manage?{results:[]}:await db.prepare(`SELECT g.order_id AS id,g.fund_title,g.state,g.frequency,o.amount_cents,g.cancel_at_period_end,g.period_end,(g.stripe_subscription_id IS NOT NULL) AS subscription_linked,(SELECT count(*) FROM giving_payment_failures f WHERE f.order_id=g.order_id AND f.resolved_at IS NULL) AS failed_invoices,o.created_at FROM giving_checkouts g JOIN payment_orders o ON o.id=g.order_id WHERE (g.frequency='monthly' OR g.state='pending') ${manage?'':'AND g.owner_id=?'} ORDER BY o.created_at DESC LIMIT 100`).bind(...args).all();
  return json({gifts:results,subscriptions:manage?[]:subscriptions,next:more?results.at(-1).id:null});
}
async function givingReceipt(request,env,identity,id){
  checkMethod(request,'GET');
  let order,invoice;
  if(groupId.test(id??''))order=await env.DB.prepare(`${donorOrder} WHERE g.order_id=? AND g.owner_id=? AND g.frequency='once' AND o.status IN ('paid','refunded')`).bind(id,identity.userId).first();
  else if(providerId(id,'in_')){invoice=await env.DB.prepare(`SELECT i.*,g.owner_id FROM giving_invoices i JOIN giving_checkouts g ON g.order_id=i.order_id WHERE i.stripe_invoice_id=? AND g.owner_id=?`).bind(id,identity.userId).first();if(invoice)order=invoice;}
  if(!order?.stripe_payment_intent_id)throw new RequestError('Giving receipt is not available.',404);
  return json({url:await eventPaymentReceipt(env,order)});
}
async function manageFunds(request,env,identity,id){
  await requirePaymentStepUp(env,identity,'finance','giving:funds',id??'');
  const db=env.DB;
  if(request.method==='GET'&&!id)return json({funds:await funds(db,true)});
  if(request.method!=='POST'&&request.method!=='PUT')throw new RequestError('Choose a valid fund action.',405);
  const data=await payload(request),title=short(data.title,80),description=short(data.description,400);
  if(!title||typeof data.enabled!=='boolean')throw new RequestError('Enter a fund name and availability.');
  if(request.method==='POST'&&!id){const newId=crypto.randomUUID();await db.prepare(`INSERT INTO giving_funds(id,title,description,enabled,position,created_at) VALUES(?,?,?,?,(SELECT COALESCE(MAX(position),0)+1 FROM giving_funds),?)`).bind(newId,title,description,Number(data.enabled),Date.now()).run();return json({id:newId});}
  if(request.method!=='PUT'||!groupId.test(id??'')||!Number.isSafeInteger(data.revision))throw new RequestError('Open current fund settings.');
  const result=await db.prepare('UPDATE giving_funds SET title=?,description=?,enabled=?,revision=revision+1 WHERE id=? AND revision=?').bind(title,description,Number(data.enabled),id,data.revision).run();
  if(!result.meta.changes)throw new RequestError('The fund changed. Refresh and review before saving.',409);
  return json({ok:true});
}
export async function givingRoute(request,env,identity,id,action){
  if(!id&&request.method==='GET'){if(!stripeSandboxEnabled(env))return json({enabled:false});return json({enabled:true,signedIn:Boolean(identity.email),canManage:canManage(identity,'finance'),portalEnabled:portalConfigured(env),accepting:acceptsNewPayments(env,'giving'),funds:await funds(env.DB)});}
  sandbox(env);
  if(id==='checkout'&&!action)return startGiving(request,env,identity);
  if(id==='history'&&!action)return givingHistory(request,env,identity);
  if(id==='manage'&&!action){await requirePaymentStepUp(env,identity,'finance','giving:records');return givingHistory(request,env,identity,true);}
  if(id==='failures'&&!action)return failedPayments(request,env,identity);
  if(id==='funds')return manageFunds(request,env,identity,action);
  if(action==='receipt')return givingReceipt(request,env,identity,id);
  if(!groupId.test(id??''))throw new RequestError('Giving endpoint not found.',404);
  const order=await ownOrder(env.DB,identity,id);if(!order)throw new RequestError('Giving record not found.',404);
  if(action==='pay-failed-invoice')return openFailedInvoice(request,env,identity,order);
  if(action==='payment-portal')return openPaymentPortal(request,env,identity,order);
  if(action==='apply-payment-method')return applyPaymentMethod(request,env,identity,order);
  if(action==='resume'){checkMethod(request,'POST');return openGivingCheckout(request,env,order);}
  if(action==='cancel'){checkMethod(request,'POST');return cancelCheckout(env,order);}
  if(['cancel-renewal','resume-renewal','cancel-now'].includes(action))return manageRenewal(request,env,identity,order,action!=='resume-renewal',action==='cancel-now');
  throw new RequestError('Giving endpoint not found.',404);
}

// These handlers are reached only after the shared raw-body signature and
// sandbox-mode checks. Provider identifiers are never accepted from a donor.
const byId=(db,id)=>db.prepare(`${donorOrder} WHERE g.order_id=?`).bind(id).first();
const eventRecorded=(db,id)=>db.prepare('SELECT 1 FROM payment_webhook_events WHERE id=?').bind(id).first();
const recordEvent=(db,id)=>db.prepare('INSERT OR IGNORE INTO payment_webhook_events(id,received_at) VALUES (?,?)').bind(id,Date.now());
export async function handleGivingEvent(env,event){
  const db=env.DB,object=event.data?.object;
  if(!object)return false;
  if(['checkout.session.completed','checkout.session.expired'].includes(event.type)){
    const id=object.metadata?.acs_order_id;
    if(!groupId.test(id??''))return false;
    const base=await db.prepare('SELECT purpose,reference_id FROM payment_orders WHERE id=?').bind(id).first();
    if(base?.purpose!=='giving'||base.reference_id==='sandbox')return false;
    const order=await byId(db,id);if(!order)throw new RequestError('Giving order requires reconciliation.',409);
    if(await eventRecorded(db,event.id))return true;
    if(object.livemode!==false||object.id!==order.stripe_session_id||object.client_reference_id!==order.id||object.amount_total!==order.amount_cents||object.currency!==order.currency||object.mode!==(order.frequency==='monthly'?'subscription':'payment'))throw new RequestError('Giving checkout requires reconciliation.',409);
    if(event.type==='checkout.session.expired'){
      await db.batch([
        db.prepare("UPDATE payment_orders SET status='expired',updated_at=? WHERE id=? AND status='pending' AND EXISTS(SELECT 1 FROM giving_checkouts WHERE order_id=? AND state='pending' AND stripe_subscription_id IS NULL)").bind(Date.now(),id,id),
        db.prepare("UPDATE giving_checkouts SET state='expired',updated_at=? WHERE order_id=? AND state='pending' AND stripe_subscription_id IS NULL AND EXISTS(SELECT 1 FROM payment_orders WHERE id=? AND status='expired')").bind(Date.now(),id,id),recordEvent(db,event.id)
      ]);return true;
    }
    if(object.payment_status!=='paid')throw new RequestError('Giving payment requires reconciliation.',409);
    if(order.frequency==='monthly'){
      const subscription=await currentSubscription(env,order,object.subscription);
      if(subscription.customer!==object.customer)throw new RequestError('Subscription ownership requires reconciliation.',409);
      await db.batch([subscriptionUpdate(db,order,subscription),recordEvent(db,event.id)]);
    }else{
      if(!providerId(object.payment_intent,'pi_'))throw new RequestError('Gift requires reconciliation.',409);
      await db.batch([
        db.prepare(`UPDATE payment_orders SET status=CASE WHEN EXISTS(SELECT 1 FROM giving_checkouts g WHERE g.order_id=? AND g.refunded_cents=payment_orders.amount_cents) THEN 'refunded' ELSE 'paid' END,stripe_payment_intent_id=?,updated_at=? WHERE id=? AND status='pending'`).bind(id,object.payment_intent,Date.now(),id),
        db.prepare(`UPDATE giving_checkouts SET state='complete',paid_at=COALESCE(paid_at,?),updated_at=? WHERE order_id=? AND EXISTS(SELECT 1 FROM payment_orders WHERE id=? AND status IN ('paid','refunded') AND stripe_payment_intent_id=?)`).bind(event.created*1000||Date.now(),Date.now(),id,id,object.payment_intent),recordEvent(db,event.id)
      ]);
    }
    return true;
  }
  if(['customer.subscription.created','customer.subscription.updated','customer.subscription.deleted'].includes(event.type)){
    const id=object.metadata?.acs_giving_order_id;if(!groupId.test(id??''))return false;
    const order=await byId(db,id);if(!order)return false;
    if(await eventRecorded(db,event.id))return true;
    const subscription=await currentSubscription(env,order,object.id);
    await db.batch([subscriptionUpdate(db,order,subscription),recordEvent(db,event.id)]);return true;
  }
  if(['invoice.paid','invoice.payment_succeeded','invoice.payment_failed'].includes(event.type)){
    const details=object.parent?.subscription_details,subId=details?.subscription;
    if(!providerId(subId,'sub_'))return false;
    const id=details.metadata?.acs_giving_order_id;
    const order=groupId.test(id??'')?await byId(db,id):await db.prepare(`${donorOrder} WHERE g.stripe_subscription_id=?`).bind(subId).first();
    if(!order)return false;
    if(await eventRecorded(db,event.id))return true;
    const subscription=await currentSubscription(env,order,subId);
    if(object.livemode!==false||object.customer!==subscription.customer||object.currency!==order.currency||!providerId(object.id,'in_'))throw new RequestError('Giving invoice requires reconciliation.',409);
    if(event.type==='invoice.payment_failed'){
      const at=Number.isSafeInteger(event.created)&&event.created>0?event.created*1000:Date.now();
      const attempts=Number.isSafeInteger(object.attempt_count)&&object.attempt_count>0?object.attempt_count:1;
      await db.batch([subscriptionUpdate(db,order,subscription),
        db.prepare(`INSERT INTO giving_payment_failures(stripe_invoice_id,order_id,first_failed_at,last_failed_at,attempt_count)
          SELECT ?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM giving_invoices WHERE stripe_invoice_id=?)
          ON CONFLICT(stripe_invoice_id) DO UPDATE SET first_failed_at=MIN(first_failed_at,excluded.first_failed_at),last_failed_at=MAX(last_failed_at,excluded.last_failed_at),attempt_count=MAX(attempt_count,excluded.attempt_count) WHERE order_id=excluded.order_id AND resolved_at IS NULL`).bind(object.id,order.id,at,at,attempts,object.id),recordEvent(db,event.id)]);return true;
    }
    if(object.status!=='paid'||object.amount_paid!==order.amount_cents||!['subscription_create','subscription_cycle'].includes(object.billing_reason))throw new RequestError('Giving invoice requires reconciliation.',409);
    // Paid out of band invoices, split payments, credits or changing a monthly
    // amount in the Stripe dashboard are not automatically recorded as gifts.
    const listed=await stripeSandboxRequest(env,'invoice_payments?invoice='+encodeURIComponent(object.id)+'&status=paid&limit=100');
    const payments=listed.data,paid=payments?.[0];
    if(!Array.isArray(payments)||payments.length!==1||listed.has_more||paid.livemode!==false||paid.status!=='paid'||paid.invoice!==object.id||paid.amount_paid!==order.amount_cents||paid.currency!==order.currency||paid.payment?.type!=='payment_intent'||!providerId(paid.payment.payment_intent,'pi_'))throw new RequestError('Giving invoice needs payment reconciliation.',409);
    const intent=await stripeSandboxRequest(env,'payment_intents/'+encodeURIComponent(paid.payment.payment_intent)+'?expand%5B%5D=latest_charge');
    const charge=intent.latest_charge;
    if(intent.livemode!==false||intent.id!==paid.payment.payment_intent||intent.amount_received!==order.amount_cents||intent.currency!==order.currency||charge?.livemode!==false||charge.payment_intent!==intent.id||charge.amount!==order.amount_cents||!Number.isSafeInteger(charge.amount_refunded)||charge.amount_refunded<0||charge.amount_refunded>order.amount_cents)throw new RequestError('Giving invoice needs payment reconciliation.',409);
    const at=paid.status_transitions?.paid_at;
    if(!Number.isSafeInteger(at)||at<=0)throw new RequestError('Giving invoice needs payment reconciliation.',409);
    await db.batch([
      subscriptionUpdate(db,order,subscription),
      db.prepare(`INSERT INTO giving_invoices(stripe_invoice_id,order_id,stripe_payment_intent_id,amount_cents,refunded_cents,currency,paid_at) VALUES(?,?,?,?,?,'usd',?)
        ON CONFLICT(stripe_invoice_id) DO UPDATE SET refunded_cents=MAX(giving_invoices.refunded_cents,excluded.refunded_cents) WHERE giving_invoices.order_id=excluded.order_id AND giving_invoices.stripe_payment_intent_id=excluded.stripe_payment_intent_id AND giving_invoices.amount_cents=excluded.amount_cents`).bind(object.id,order.id,intent.id,order.amount_cents,charge.amount_refunded,at*1000),
      db.prepare('UPDATE giving_payment_failures SET resolved_at=COALESCE(resolved_at,?) WHERE stripe_invoice_id=? AND order_id=? AND EXISTS(SELECT 1 FROM giving_invoices WHERE stripe_invoice_id=? AND order_id=?)').bind(at*1000,object.id,order.id,object.id,order.id),
      db.prepare("UPDATE payment_orders SET status='paid',updated_at=? WHERE id=? AND status='pending'").bind(Date.now(),order.id),recordEvent(db,event.id)
    ]);return true;
  }
  if(event.type==='charge.refunded'){
    const pi=object.payment_intent;
    if(!providerId(pi,'pi_'))return false;
    const byMetadata=object.metadata?.acs_giving_order_id;
    const order=groupId.test(byMetadata??'')?await byId(db,byMetadata):await db.prepare(`${donorOrder} WHERE o.stripe_payment_intent_id=? AND g.frequency='once'`).bind(pi).first();
    const invoice=order?null:await db.prepare('SELECT * FROM giving_invoices WHERE stripe_payment_intent_id=?').bind(pi).first();
    if(!order&&!invoice)return false;
    if(await eventRecorded(db,event.id))return true;
    const payment=order??invoice;
    if(object.livemode!==false||object.currency!==payment.currency||object.amount!==payment.amount_cents||!Number.isSafeInteger(object.amount_refunded)||object.amount_refunded<0||object.amount_refunded>object.amount||(order&&(order.frequency!=='once'||order.stripe_payment_intent_id&&order.stripe_payment_intent_id!==pi)))throw new RequestError('Gift refund requires reconciliation.',409);
    if(invoice)await db.batch([db.prepare('UPDATE giving_invoices SET refunded_cents=MAX(refunded_cents,?) WHERE stripe_payment_intent_id=?').bind(object.amount_refunded,pi),recordEvent(db,event.id)]);
    else await db.batch([
      db.prepare('UPDATE giving_checkouts SET refunded_cents=MAX(refunded_cents,?),updated_at=? WHERE order_id=?').bind(object.amount_refunded,Date.now(),order.id),
      db.prepare("UPDATE payment_orders SET status='refunded',updated_at=? WHERE id=? AND status='paid' AND EXISTS(SELECT 1 FROM giving_checkouts WHERE order_id=? AND refunded_cents=payment_orders.amount_cents)").bind(Date.now(),order.id,order.id),recordEvent(db,event.id)
    ]);
    return true;
  }
  return false;
}
