import {effectiveEventFee,validatedPaymentOptions,normalizeDiscountCode,paymentQuoteCTE,quotePaidEvent,paidMethods,limitPaymentAttempts} from './paid-event-pricing.js';
import {RequestError} from './common.js';
import {json,payload,groupId} from './http.js';
import {requirePaymentStepUp,recheckPaymentAuthorization} from './payment-security.js';
import {requireManagement,canManage} from './roles.js';
import {stripeSandboxEnabled,requireNewPayments,createStripeCheckout,retrieveEventCheckout,expireEventCheckout,issueEventRefund,applyEventRefund,eventPaymentReceipt} from './stripe-payments.js';

export const eventPaymentColumns=`(SELECT ${effectiveEventFee()} FROM paid_event_settings s WHERE event_id=e.id) AS paymentAmountCents,
  (SELECT capacity FROM paid_event_settings WHERE event_id=e.id) AS paymentCapacity,
  (SELECT MAX(0,s.capacity-(SELECT COUNT(*) FROM payment_orders o WHERE o.purpose='event' AND o.reference_id=e.id AND o.status IN ('pending','paid','review'))) FROM paid_event_settings s WHERE s.event_id=e.id) AS paymentRemaining,
  (SELECT amount_cents FROM paid_event_settings WHERE event_id=e.id) AS paymentRegularCents,
  (SELECT early_until FROM paid_event_settings WHERE event_id=e.id AND early_amount_cents IS NOT NULL) AS paymentEarlyUntil,
  (SELECT allow_cash_check FROM paid_event_settings WHERE event_id=e.id) AS paymentAllowCashCheck,
  (SELECT allow_waiver FROM paid_event_settings WHERE event_id=e.id) AS paymentAllowWaiver,
  (SELECT refund_policy FROM paid_event_settings WHERE event_id=e.id) AS paymentRefundPolicy`;
export async function eventPaymentSettings(request,env,identity,id) {
  requireManagement(identity,'events');
  if(!stripeSandboxEnabled(env)) throw new RequestError('Sandbox payment settings are unavailable.',503);
  await requirePaymentStepUp(env,identity,'events','events:payment-settings',id);
  const db=env.DB;
  if(request.method==='GET'){
    const row=await db.prepare(`SELECT e.id,e.published,e.archived_at,e.revision,s.amount_cents,s.capacity,s.early_amount_cents,s.early_until,s.discount_codes,s.allow_cash_check,s.allow_waiver,s.refund_policy,
      EXISTS(SELECT 1 FROM hub_event_rsvps WHERE event_id=e.id) AS hasRsvps,
      EXISTS(SELECT 1 FROM payment_orders WHERE purpose='event' AND reference_id=e.id) AS hasOrders
      FROM hub_events e LEFT JOIN paid_event_settings s ON s.event_id=e.id WHERE e.id=?`).bind(id).first();
    if(!row)throw new RequestError('Event not found.',404);
    return json({amountCents:row.amount_cents,capacity:row.capacity,earlyAmountCents:row.early_amount_cents,earlyUntil:row.early_until,discountCodes:JSON.parse(row.discount_codes??'[]'),allowCashCheck:Boolean(row.allow_cash_check),allowWaiver:Boolean(row.allow_waiver),refundPolicy:row.refund_policy??'',revision:row.revision,editable:!row.published&&row.archived_at===null&&!row.hasRsvps&&!row.hasOrders});
  }
  if(request.method!=='PUT')throw new RequestError('Use PUT to save payment settings.',405);
  const body=await payload(request);
  const {amountCents,capacity,revision}=body;
  if(!Number.isSafeInteger(revision)||revision<1||!(amountCents===null||Number.isSafeInteger(amountCents)&&amountCents>=50&&amountCents<=1000000&&Number.isSafeInteger(capacity)&&capacity>=1&&capacity<=10000))throw new RequestError('Choose a valid fee and capacity.');
  const editable=`SELECT id FROM hub_events WHERE id=? AND revision=? AND published=0 AND archived_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM hub_event_rsvps WHERE event_id=hub_events.id)
    AND NOT EXISTS(SELECT 1 FROM payment_orders WHERE purpose='event' AND reference_id=hub_events.id)`;
  const current=await db.prepare('SELECT starts FROM hub_events WHERE id=?').bind(id).first();
  if(!current)throw new RequestError('Event not found.',404);
  const options=amountCents===null?null:validatedPaymentOptions(body,amountCents,current.starts);
  const statement=amountCents===null?db.prepare('DELETE FROM paid_event_settings WHERE event_id=? AND changes()>0').bind(id):
    db.prepare(`INSERT INTO paid_event_settings(event_id,amount_cents,capacity,early_amount_cents,early_until,discount_codes,allow_cash_check,allow_waiver,refund_policy)
      SELECT id,?,?,?,?,?,?,?,? FROM hub_events WHERE id=? AND revision=? AND changes()>0 ON CONFLICT(event_id) DO UPDATE SET amount_cents=excluded.amount_cents,capacity=excluded.capacity,
      early_amount_cents=excluded.early_amount_cents,early_until=excluded.early_until,discount_codes=excluded.discount_codes,allow_cash_check=excluded.allow_cash_check,allow_waiver=excluded.allow_waiver,refund_policy=excluded.refund_policy`)
      .bind(amountCents,capacity,options.earlyAmountCents,options.earlyUntil,JSON.stringify(options.discountCodes),Number(options.allowCashCheck),Number(options.allowWaiver),options.refundPolicy,id,revision+1);
  const [result]=await db.batch([db.prepare(`UPDATE hub_events SET revision=revision+1 WHERE id IN (${editable})`).bind(id,revision),statement]);
  if(!result.meta.changes)throw new RequestError('Payment settings cannot be changed after publication, RSVP, checkout, or another edit.',409);
  return json({ok:true});
}

export async function eventRegistrationStatus(db,identity,id) {
  if(!identity.email)return null;
  const row=await db.prepare(`SELECT o.status,o.amount_cents,r.answers,r.payment_method,r.base_amount_cents,r.discount_code,r.manual_resolution,CASE WHEN x.order_id IS NOT NULL THEN 'external refund recorded' ELSE f.status END AS refundStatus,x.refunded_cents AS externalRefunded FROM payment_orders o JOIN paid_event_registrations r ON r.order_id=o.id
    LEFT JOIN paid_event_refunds f ON f.order_id=o.id LEFT JOIN event_external_refunds x ON x.order_id=o.id WHERE o.reference_id=? AND o.purpose='event' AND o.owner_id=? ORDER BY (o.status IN ('pending','paid','review')) DESC,o.created_at DESC,o.id DESC LIMIT 1`).bind(id,identity.userId).first();
  return row?{status:row.status,amountCents:row.amount_cents,answers:JSON.parse(row.answers),refundStatus:row.refundStatus,externalRefunded:row.externalRefunded??0,method:row.payment_method,baseAmountCents:row.base_amount_cents??row.amount_cents,discountCode:row.discount_code,manualResolution:row.manual_resolution}:null;
}

export async function startPaidRegistration(request,env,identity,id,formVersion,answers,expectedAmount,{method='stripe',code=''}={}) {
  if(!stripeSandboxEnabled(env))throw new RequestError('Paid registration is unavailable.',503);
  if(!identity.email)throw new RequestError('Sign in to register.',401);
  if(!paidMethods.includes(method))throw new RequestError('Choose a valid payment method.');
  code=normalizeDiscountCode(code);
  await limitPaymentAttempts(request,env.DB,identity);
  const db=env.DB,now=Date.now(),newId=crypto.randomUUID();
  const active=()=>db.prepare(`SELECT o.*,r.title,r.answers,r.payment_method,r.discount_code,e.starts FROM payment_orders o JOIN paid_event_registrations r ON r.order_id=o.id JOIN hub_events e ON e.id=r.event_id WHERE o.reference_id=? AND o.owner_id=? AND o.purpose='event' AND o.status IN ('pending','paid','review')`).bind(id,identity.userId).first();
  let order=await active();
  if(!order){
    requireNewPayments(env,'event');
    const quote=await quotePaidEvent(db,id,{method,code,now});
    if(quote.amountCents!==expectedAmount)throw new RequestError('Registration pricing changed. Review the current fee.',409);
    // Repeat the quote inside the reservation transaction so the last discount
    // redemption and last seat cannot be allocated by competing checkouts.
    await db.batch([
      db.prepare(`${paymentQuoteCTE} INSERT OR IGNORE INTO payment_orders(id,owner_id,purpose,reference_id,amount_cents,currency,created_at,updated_at)
        SELECT ?,?,'event',id,amount_due,'usd',now,now FROM quoted WHERE published=1 AND archived_at IS NULL AND starts>now+CASE WHEN method='stripe' THEN 1860000 ELSE 0 END
        AND (rsvp_deadline IS NULL OR rsvp_deadline>now) AND rsvp_questions=? AND amount_due=? AND base_amount=? AND code_available=1 AND method_available=1 AND reserved<capacity`)
        .bind(now,id,code,method,newId,identity.userId,formVersion,expectedAmount,quote.baseAmountCents),
      db.prepare(`INSERT INTO paid_event_registrations(order_id,event_id,title,answers,base_amount_cents,discount_code,payment_method)
        SELECT o.id,e.id,e.title,?,?,?,? FROM payment_orders o JOIN hub_events e ON e.id=o.reference_id WHERE o.id=?`)
        .bind(JSON.stringify(answers),quote.baseAmountCents,code||null,method,newId)
    ]);
    order=await active();
    if(!order){await quotePaidEvent(db,id,{method,code});throw new RequestError('Registration details changed. Review the event and try again.',409);}
  }
  if(order.status==='paid')return json({paid:true});
  if(order.status!=='pending'||order.amount_cents!==expectedAmount||order.payment_method!==method||(order.discount_code??'')!==code)throw new RequestError('You already have a pending registration. Resume or cancel it before changing payment details.',409);
  if(order.payment_method!=='stripe')return json({manualPending:true});
  if(!order.stripe_session_id&&now-order.created_at>1800000)throw new RequestError('Registration requires review. Contact an event manager.',409);
  // Immutable submitted answers and title, and stable Stripe idempotency key.
  const origin=new URL(request.url).origin;
  const expiresAt=Math.floor(Math.min(order.created_at+3600000,order.starts)/1000);
  if(!order.stripe_session_id&&expiresAt-Math.floor(now/1000)<1800)throw new RequestError('Registration requires review. Contact an event manager.',409);
  const session=order.stripe_session_id?await retrieveEventCheckout(env,order):await createStripeCheckout(env,order,{title:'ACS TEST — '+order.title,successUrl:origin+'/#events/'+id,cancelUrl:origin+'/#events/'+id,expiresAt});
  if(session.status&&session.status!=='open')throw new RequestError('Checkout has changed. Refresh the registration status.',409);
  if(typeof session.url!=='string'||!session.url.startsWith('https://checkout.stripe.com/'))throw new RequestError('Checkout is unavailable.',409);
  const result=await db.prepare(`UPDATE payment_orders SET stripe_session_id=?,updated_at=? WHERE id=? AND status='pending' AND (stripe_session_id IS NULL OR stripe_session_id=?)`).bind(session.id,Date.now(),order.id,session.id).run();
  if(!result.meta.changes)throw new RequestError('Registration changed. Refresh to see the current status.',409);
  return json({url:session.url});
}

export async function eventPaymentReview(request,env,identity,id) {
  await requirePaymentStepUp(env,identity,canManage(identity,'finance')?'finance':'events','events:payment-review',id);
  if(request.method!=='GET')throw new RequestError('Use GET to view payment status.',405);
  const after=new URL(request.url).searchParams.get('after')??'';
  if(after&&!groupId.test(after))throw new RequestError('Invalid payment review page.');
  const {results}=await env.DB.prepare(`SELECT o.id,p.name,a.email,o.status,o.amount_cents,o.created_at,f.status AS refundStatus,x.refunded_cents AS externalRefunded,x.reviewed_at AS externalReviewed,r.payment_method AS method,r.base_amount_cents,r.discount_code,r.manual_actor,r.manual_resolved_at,r.manual_resolution,(o.owner_id=?) AS isOwn,CASE WHEN o.status IN ('paid','refunded') THEN CASE WHEN r.payment_method='waiver' THEN 0 ELSE o.amount_cents END ELSE 0 END AS received_cents FROM payment_orders o JOIN paid_event_registrations r ON r.order_id=o.id
    LEFT JOIN profiles p ON p.user_id=o.owner_id LEFT JOIN accounts a ON a.user_id=o.owner_id LEFT JOIN paid_event_refunds f ON f.order_id=o.id LEFT JOIN event_external_refunds x ON x.order_id=o.id
    WHERE o.purpose='event' AND o.reference_id=? AND o.id>? ORDER BY o.id LIMIT 101`).bind(identity.userId,id,after).all();
  const hasMore=results.length>100;if(hasMore)results.pop();
  return json({registrations:results,canRefund:Boolean(canManage(identity,'finance')&&stripeSandboxEnabled(env)),canManual:Boolean(stripeSandboxEnabled(env)),next:hasMore?results.at(-1).id:null});
}

export async function eventPaymentAction(request,env,identity,id,action){
  if(!stripeSandboxEnabled(env))throw new RequestError('Sandbox payments are unavailable.',503);
  if(request.method!=='POST')throw new RequestError('Use POST for this action.',405);
  if(!identity.email)throw new RequestError('Sign in to manage your registration.',401);
  const db=env.DB,now=Date.now();
  if(action==='cancel-registration'){
    const order=await db.prepare("SELECT o.*,r.payment_method FROM payment_orders o JOIN paid_event_registrations r ON r.order_id=o.id WHERE o.purpose='event' AND o.reference_id=? AND o.owner_id=? AND o.status='pending'").bind(id,identity.userId).first();
    if(order&&order.payment_method!=='stripe'){await resolveManualRegistration(db,order,identity.userId,'cancelled');return json({ok:true});}
    if(!order?.stripe_session_id)throw new RequestError('No open checkout can be cancelled. Contact an event manager if payment is pending.',409);
    await expireEventCheckout(env,order);return json({ok:true});
  }
  if(action==='request-refund'){
    const result=await db.prepare(`INSERT OR IGNORE INTO paid_event_refunds(order_id,status,requested_at,updated_at)
      SELECT id,'requested',?,? FROM payment_orders WHERE purpose='event' AND reference_id=? AND owner_id=? AND status='paid' AND NOT EXISTS(SELECT 1 FROM event_external_refunds WHERE order_id=payment_orders.id)`).bind(now,now,id,identity.userId).run();
    if(!result.meta.changes)throw new RequestError('No new refund request is available.',409);
    return json({ok:true});
  }
  if(['confirm-manual','decline-manual'].includes(action)){
    await requirePaymentStepUp(env,identity,canManage(identity,'finance')?'finance':'events','events:'+action,id);
    const {orderId}=await payload(request);
    const order=await db.prepare("SELECT o.*,r.payment_method FROM payment_orders o JOIN paid_event_registrations r ON r.order_id=o.id WHERE o.id=? AND o.reference_id=? AND o.purpose='event' AND o.status='pending' AND r.payment_method<>'stripe'").bind(orderId,id).first();
    if(!order)throw new RequestError('This manual registration is no longer pending.',409);
    if(order.payment_method==='waiver')await requirePaymentStepUp(env,identity,'finance','events:waiver',id);
    if(action==='confirm-manual'&&order.owner_id===identity.userId)throw new RequestError('Another authorized manager must confirm your own manual registration.',403);
    await resolveManualRegistration(db,order,identity.userId,action==='confirm-manual'?'confirmed':'declined');return json({ok:true});
  }
  if(action==='review-external-refund'){
    await requirePaymentStepUp(env,identity,'finance','events:external-refund',id);const {orderId,refundedCents}=await payload(request);
    const current=await db.prepare(`SELECT o.*,x.refunded_cents,x.reviewed_at FROM payment_orders o JOIN event_external_refunds x ON x.order_id=o.id WHERE o.id=? AND o.reference_id=? AND o.purpose='event' AND o.status='paid'`).bind(orderId,id).first();
    if(current?.owner_id===identity.userId)throw new RequestError('Another Finance Manager must review your own refund.',403);
    if(!current||current.reviewed_at||current.refunded_cents!==refundedCents)throw new RequestError('Refund review changed. Refresh and review again.',409);
    const [reviewed]=await db.batch([
      db.prepare('UPDATE event_external_refunds SET reviewed_at=?,reviewed_by=? WHERE order_id=? AND refunded_cents=? AND reviewed_at IS NULL').bind(now,identity.userId,current.id,refundedCents),
      db.prepare(`UPDATE payment_orders SET status='refunded',updated_at=? WHERE id=? AND status='paid' AND amount_cents=? AND EXISTS(SELECT 1 FROM event_external_refunds WHERE order_id=? AND reviewed_at=? AND reviewed_by=?)`).bind(now,current.id,refundedCents,current.id,now,identity.userId),
      db.prepare(`DELETE FROM hub_event_rsvps WHERE event_id=? AND user_id=? AND EXISTS(SELECT 1 FROM payment_orders WHERE id=? AND status='refunded') AND NOT EXISTS(SELECT 1 FROM payment_orders WHERE purpose='event' AND reference_id=? AND owner_id=? AND status='paid')`).bind(id,current.owner_id,current.id,id,current.owner_id)
    ]);
    if(!reviewed.meta.changes)throw new RequestError('Refund review changed.',409);
    return json({ok:true});
  }
  await requirePaymentStepUp(env,identity,'finance','events:refund',id); // event managers cannot initiate refunds
  const {orderId}=await payload(request);
  const order=await db.prepare(`SELECT o.*,f.status AS refundStatus,f.initiated_at,r.payment_method FROM payment_orders o JOIN paid_event_refunds f ON f.order_id=o.id JOIN paid_event_registrations r ON r.order_id=o.id
    WHERE o.id=? AND o.reference_id=? AND o.purpose='event' AND o.status='paid'`).bind(orderId,id).first();
  if(order?.owner_id===identity.userId)throw new RequestError('Another Finance Manager must approve your own refund.',403);
  if(order&&order.payment_method!=='stripe'){if(order.owner_id===identity.userId)throw new RequestError('Another administrator must record your own manual refund.',403);if(order.refundStatus!=='requested')throw new RequestError('This manual return is no longer requested.',409);await resolveManualRefund(db,order,identity.userId);return json({ok:true});}
  if(!order?.stripe_payment_intent_id||!['requested','pending'].includes(order.refundStatus)||(order.initiated_at&&now-order.initiated_at>3600000))throw new RequestError('Refund requires manual reconciliation.',409);
  if(await db.prepare('SELECT 1 FROM event_external_refunds WHERE order_id=? LIMIT 1').bind(order.id).first())throw new RequestError('An external refund is recorded. Review it in Finance before further action.',409);
  if(await db.prepare('SELECT 1 FROM finance_disputes WHERE payment_intent_id=? LIMIT 1').bind(order.stripe_payment_intent_id).first())throw new RequestError('This payment has a dispute. Review it in Stripe before issuing a refund.',409);
  const started=await db.prepare("UPDATE paid_event_refunds SET status='pending',initiated_at=COALESCE(initiated_at,?),initiated_by=COALESCE(initiated_by,?),updated_at=? WHERE order_id=? AND status IN ('requested','pending')").bind(now,identity.userId,now,order.id).run();
  if(!started.meta.changes)throw new RequestError('Refund status changed. Refresh the payment review.',409);
  await recheckPaymentAuthorization(env,identity,'finance');
  const refund=await issueEventRefund(env,order);
  await applyEventRefund(db,order,refund);
  return json({ok:true});
}

export async function paidRegistrationReceipt(request,env,identity,id){
  if(!stripeSandboxEnabled(env))throw new RequestError('Sandbox payments are unavailable.',503);
  if(request.method!=='GET')throw new RequestError('Use GET to open a receipt.',405);
  if(!identity.email)throw new RequestError('Sign in to view your receipt.',401);
  const order=await env.DB.prepare("SELECT * FROM payment_orders WHERE purpose='event' AND reference_id=? AND owner_id=? AND status IN ('paid','refunded') ORDER BY created_at DESC LIMIT 1").bind(id,identity.userId).first();
  if(!order?.stripe_payment_intent_id)throw new RequestError('Payment receipt is not available.',404);
  return json({url:await eventPaymentReceipt(env,order)});
}

async function resolveManualRegistration(db,order,actor,resolution){
  const now=Date.now(),confirmed=resolution==='confirmed';
  const [result]=await db.batch([
    db.prepare(`UPDATE payment_orders SET status=?,updated_at=? WHERE id=? AND status='pending' AND EXISTS(SELECT 1 FROM paid_event_registrations WHERE order_id=? AND payment_method<>'stripe' AND manual_resolution IS NULL)
      AND (?=0 OR EXISTS(SELECT 1 FROM accounts WHERE user_id=payment_orders.owner_id))`).bind(confirmed?'paid':'expired',now,order.id,order.id,Number(confirmed)),
    db.prepare(`UPDATE paid_event_registrations SET manual_actor=?,manual_resolved_at=?,manual_resolution=? WHERE order_id=? AND changes()>0`).bind(actor,now,resolution,order.id),
    ...(confirmed?[db.prepare(`INSERT INTO hub_event_rsvps(event_id,user_id,response,answers,updated_at)
      SELECT r.event_id,o.owner_id,'going',r.answers,? FROM paid_event_registrations r JOIN payment_orders o ON o.id=r.order_id WHERE o.id=? AND o.status='paid' AND changes()>0
      ON CONFLICT(event_id,user_id) DO UPDATE SET response='going',answers=excluded.answers,updated_at=excluded.updated_at`).bind(now,order.id)]:[])
  ]);
  if(!result.meta.changes)throw new RequestError('Registration changed or the account no longer exists. Refresh the payment review.',409);
}
async function resolveManualRefund(db,order,actor){
  const now=Date.now();
  const [result]=await db.batch([
    db.prepare(`UPDATE paid_event_refunds SET status='succeeded',initiated_by=?,initiated_at=?,updated_at=? WHERE order_id=? AND status='requested'
      AND EXISTS(SELECT 1 FROM payment_orders o JOIN paid_event_registrations r ON r.order_id=o.id WHERE o.id=? AND o.status='paid' AND r.payment_method<>'stripe')`).bind(actor,now,now,order.id,order.id),
    db.prepare("UPDATE payment_orders SET status='refunded',updated_at=? WHERE id=? AND status='paid' AND changes()>0").bind(now,order.id),
    db.prepare('DELETE FROM hub_event_rsvps WHERE event_id=? AND user_id=? AND changes()>0').bind(order.reference_id,order.owner_id)
  ]);
  if(!result.meta.changes)throw new RequestError('Refund status changed. Refresh the payment review.',409);
}
