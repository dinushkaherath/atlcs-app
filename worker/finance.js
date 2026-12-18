import {paymentIntegritySQL} from './payment-integrity.js';
import {RequestError} from './common.js';
import {json,payload} from './http.js';
import {requirePaymentStepUp} from './payment-security.js';
import {requireManagement} from './roles.js';
import {recoveryQueue,checkPendingPayment,subscriptionRecoveryQueue,checkRecurringPayments} from './payment-recovery.js';
import {stripeSandboxEnabled,acceptsNewPayments,stripeSandboxRequest} from './stripe-payments.js';

// Monthly checkout setup is not a receipt. Each settled invoice is its own ledger row.
const ledger=`WITH ledger AS (
 SELECT 'order:'||o.id AS id,o.id AS order_id,o.purpose,r.title AS title,o.reference_id,o.created_at AS happened_at,
 o.status,r.payment_method AS method,o.stripe_payment_intent_id AS intent,o.amount_cents AS nominal,
 CASE WHEN o.status IN ('paid','refunded') AND r.payment_method<>'waiver' THEN o.amount_cents ELSE 0 END AS gross,
 CASE WHEN o.status='refunded' AND r.payment_method<>'waiver' THEN o.amount_cents ELSE COALESCE(x.refunded_cents,0) END AS refunded,
 CASE WHEN x.order_id IS NOT NULL THEN CASE WHEN x.reviewed_at IS NULL THEN 'external refund review' ELSE 'external refund reviewed' END ELSE f.status END AS refund_status FROM payment_orders o JOIN paid_event_registrations r ON r.order_id=o.id
 LEFT JOIN paid_event_refunds f ON f.order_id=o.id LEFT JOIN event_external_refunds x ON x.order_id=o.id
 UNION ALL
 SELECT 'order:'||o.id,o.id,o.purpose,g.fund_title,o.reference_id,o.created_at,o.status,'stripe',o.stripe_payment_intent_id,o.amount_cents,
 CASE WHEN o.status IN ('paid','refunded') THEN o.amount_cents ELSE 0 END,g.refunded_cents,NULL
 FROM payment_orders o JOIN giving_checkouts g ON g.order_id=o.id WHERE g.frequency='once'
 UNION ALL
 SELECT 'invoice:'||i.stripe_invoice_id,o.id,o.purpose,g.fund_title,o.reference_id,i.paid_at,
 CASE WHEN i.refunded_cents=i.amount_cents THEN 'refunded' ELSE 'paid' END,'stripe',i.stripe_payment_intent_id,i.amount_cents,i.amount_cents,i.refunded_cents,NULL
 FROM giving_invoices i JOIN giving_checkouts g ON g.order_id=i.order_id JOIN payment_orders o ON o.id=g.order_id
 UNION ALL
 SELECT 'order:'||o.id,o.id,o.purpose,'Merchandise order',o.reference_id,o.created_at,o.status,'stripe',o.stripe_payment_intent_id,o.amount_cents,
 CASE WHEN o.status IN ('paid','refunded') THEN o.amount_cents ELSE 0 END,s.refunded_cents,f.status
 FROM payment_orders o JOIN shop_orders s ON s.id=o.id LEFT JOIN shop_refunds f ON f.order_id=o.id
 )`;
const idOf=v=>typeof v==='string'?v:v?.id;
const validId=(v,prefix)=>typeof v==='string'&&v.startsWith(prefix)&&/^[A-Za-z0-9_]+$/.test(v);
const balanceValid=(b,source,amount)=>b?.object==='balance_transaction'&&validId(b.id,'txn_')&&idOf(b.source)===source&&b.currency==='usd'&&b.amount===amount&&Number.isSafeInteger(b.fee)&&Number.isSafeInteger(b.net)&&b.net===b.amount-b.fee&&['available','pending'].includes(b.status);
const result=(state,detail,fee=null,net=null,ids=[])=>({state,detail,fee,net,ids});

export async function reconcileStripeRow(env,row){
  if(!validId(row.intent,'pi_')||!row.gross)return result('review','Missing settled payment intent.');
  const intent=await stripeSandboxRequest(env,'payment_intents/'+row.intent+'?expand[]=latest_charge.balance_transaction');
  const charge=intent.latest_charge;
  if(intent.id!==row.intent||intent.livemode!==false||intent.status!=='succeeded'||intent.currency!=='usd'||intent.amount_received!==row.gross||charge?.livemode!==false||idOf(charge.payment_intent)!==row.intent||charge.disputed||charge.amount_refunded!==row.refunded||charge.amount_captured!==row.gross)
    return result('review','Stripe payment or refund does not match ACS, or is disputed.');
  if(!charge.balance_transaction)return result('awaiting','Stripe has not provided the charge balance transaction.');
  if(!balanceValid(charge.balance_transaction,charge.id,row.gross))return result('review','Charge balance transaction does not match.');
  const entries=[charge.balance_transaction];
  if(row.refunded){
    const refunds=await stripeSandboxRequest(env,'refunds?charge='+encodeURIComponent(charge.id)+'&limit=20&expand[]=data.balance_transaction');
    if(refunds.has_more||!Array.isArray(refunds.data))return result('review','Refund list requires manual review.');
    let total=0;
    for(const refund of refunds.data){
      if(refund.status!=='succeeded')return result('awaiting','A refund is not settled.');
      if(refund.currency!=='usd'||idOf(refund.charge)!==charge.id||!Number.isSafeInteger(refund.amount)||refund.amount<=0)return result('review','Refund does not match charge.');
      if(!refund.balance_transaction)return result('awaiting','Refund balance transaction is not yet available.');
      if(!balanceValid(refund.balance_transaction,refund.id,-refund.amount))return result('review','Refund balance transaction does not match.');
      total+=refund.amount;entries.push(refund.balance_transaction);
    }
    if(total!==row.refunded)return result('review','Refund amounts do not match ACS.');
  }
  if(new Set(entries.map(b=>b.id)).size!==entries.length)return result('review','Duplicate balance transactions.');
  return result('verified','Charge and recorded refunds match Stripe.',entries.reduce((s,b)=>s+b.fee,0),entries.reduce((s,b)=>s+b.net,0),entries.map(b=>b.id));
}
// Retrieve current provider status rather than trusting the order of webhook deliveries.
export async function handleFinanceDispute(env,event){
  const db=env.DB,object=event.data?.object;
  if(object?.livemode!==false||!validId(object.id,'du_'))throw new RequestError('Invalid sandbox dispute.',400);
  if(await db.prepare('SELECT 1 FROM payment_webhook_events WHERE id=?').bind(event.id).first())return;
  const checkedAt=Date.now();
  const d=await stripeSandboxRequest(env,'disputes/'+object.id+'?expand[]=charge');
  const charge=d.charge,intent=idOf(d.payment_intent)??idOf(charge?.payment_intent);
  // Unlinked provider disputes may arrive before their checkout settlement. Retain
  // minimal metadata and only display records linked to an ACS ledger row.
  if(!validId(intent,'pi_'))return;
  const statuses=['warning_needs_response','warning_under_review','warning_closed','needs_response','under_review','appeal_needs_response','appeal_under_review','won','lost','prevented'];
  if(d.id!==object.id||d.livemode!==false||charge?.livemode!==false||!validId(charge.id,'ch_')||idOf(charge.payment_intent)!==intent||!Number.isSafeInteger(d.amount)||d.amount<=0||!['usd'].includes(d.currency)||!statuses.includes(d.status)||typeof d.reason!=='string'||!Number.isSafeInteger(d.created))throw new RequestError('Dispute requires reconciliation.',409);
  const due=Number.isSafeInteger(d.evidence_details?.due_by)&&d.evidence_details.due_by>0?d.evidence_details.due_by*1000:null;
  await db.batch([
    db.prepare(`INSERT INTO finance_disputes(stripe_dispute_id,payment_intent_id,charge_id,amount_cents,currency,status,reason,due_at,created_at,checked_at)
      VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(stripe_dispute_id) DO UPDATE SET amount_cents=excluded.amount_cents,status=excluded.status,reason=excluded.reason,due_at=excluded.due_at,checked_at=excluded.checked_at
      WHERE finance_disputes.payment_intent_id=excluded.payment_intent_id AND finance_disputes.charge_id=excluded.charge_id AND finance_disputes.checked_at<=excluded.checked_at`).bind(d.id,intent,charge.id,d.amount,d.currency,d.status,d.reason,due,d.created*1000,checkedAt),
    db.prepare('INSERT OR IGNORE INTO payment_webhook_events(id,received_at) VALUES (?,?)').bind(event.id,Date.now())
  ]);
}
function filters(url){
  const p=url.searchParams,from=p.get('from'),to=p.get('to');
  const date=v=>v&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))?Date.parse(v):null;
  const start=from?date(from):0,end=to?date(to):Date.now()+86400000;
  if(start===null||end===null||end<start)throw new RequestError('Choose valid dates.');
  return [start,end+86400000];
}
export async function financeRoute(request,env,identity,id){
  requireManagement(identity,'finance');
  const enabled=stripeSandboxEnabled(env);
  if(id==='availability'&&request.method==='GET')return json({enabled});
  if(id==='readiness'&&request.method==='GET'){
    const row=await env.DB.prepare(paymentIntegritySQL).first();
    const orders=await env.DB.prepare('SELECT count(*) AS total FROM payment_orders').first();
    return json({recipient:env.ACS_PAYMENT_INTENDED_RECIPIENT??'Not confirmed',intendedScope:(env.ACS_PAYMENT_INTENDED_SCOPE??'').split(',').filter(x=>['event','giving','merchandise'].includes(x)),
      mode:enabled?'sandbox':'disabled',intake:['event','giving','merchandise'].filter(p=>acceptsNewPayments(env,p)),
      orders:orders.total,integrity:row.mismatches===0,mismatches:row.mismatches,
      liveSupported:false,policyApproved:false,security:{stepUpRequired:true,restrictedSandboxKey:enabled&&env.STRIPE_SECRET_KEY?.startsWith('rk_test_'),providerAccountMfaVerified:false,liveRadarVerified:false}});
  }
  if(!enabled)throw new RequestError('Sandbox payments are unavailable.',503);
  await requirePaymentStepUp(env,identity,'finance','finance:'+(id??'transactions'));
  const db=env.DB,url=new URL(request.url);
  if(!id&&request.method==='GET'){
    const [start,end]=filters(url);
    const {results}=await db.prepare(ledger+` SELECT l.*,CASE WHEN l.method<>'stripe' THEN 'not applicable' WHEN l.gross=0 THEN 'not settled' WHEN EXISTS(SELECT 1 FROM finance_disputes d WHERE d.payment_intent_id=l.intent) THEN 'review' WHEN r.ledger_id IS NULL THEN 'unchecked' ELSE r.state END AS reconciliation,
      r.fee_cents,r.net_cents,CASE WHEN EXISTS(SELECT 1 FROM finance_disputes d WHERE d.payment_intent_id=l.intent) THEN 'Dispute-related balance adjustments require review.' ELSE r.detail END AS detail,r.checked_at FROM ledger l LEFT JOIN finance_reconciliation r ON r.ledger_id=l.id AND r.payment_intent_id=l.intent AND r.gross_cents=l.gross AND r.refunded_cents=l.refunded AND NOT EXISTS(SELECT 1 FROM finance_disputes d WHERE d.payment_intent_id=l.intent)
      WHERE happened_at>=? AND happened_at<? ORDER BY happened_at DESC,l.id LIMIT 1001`).bind(start,end).all();
    if(results.length>1000)throw new RequestError('Choose a shorter date range (maximum 1,000 transactions).',409);
    return json({rows:results.map(({intent,...row})=>row)});
  }
  if(id==='integrity'&&request.method==='GET'){
    const row=await db.prepare(paymentIntegritySQL).first();
    return json({mismatches:row.mismatches,verified:row.mismatches===0});
  }
  if(id==='recurring-recovery'&&request.method==='GET')return json(await subscriptionRecoveryQueue(db));
  if(id==='recurring-recovery'&&request.method==='POST'){
    const {id:orderId}=await payload(request);
    if(typeof orderId!=='string'||!/^[a-f0-9-]{36}$/i.test(orderId))throw new RequestError('Choose a valid monthly gift.');
    const {limitPaymentAttempts}=await import('./paid-event-pricing.js');await limitPaymentAttempts(request,db,identity);
    return json(await checkRecurringPayments(env,orderId));
  }
  if(id==='recovery'&&request.method==='GET')return json(await recoveryQueue(db));
  if(id==='recovery'&&request.method==='POST'){
    const {id:orderId}=await payload(request);
    if(typeof orderId!=='string'||!/^[a-f0-9-]{36}$/i.test(orderId))throw new RequestError('Choose a valid order.');
    const {limitPaymentAttempts}=await import('./paid-event-pricing.js');await limitPaymentAttempts(request,db,identity);
    return json(await checkPendingPayment(env,orderId));
  }
  if(id==='activity'&&request.method==='GET'){
    const [start,end]=filters(url),purpose=url.searchParams.get('purpose')??'';
    if(!['','event','giving','merchandise'].includes(purpose))throw new RequestError('Choose a valid payment source.');
    const {results}=await db.prepare(`SELECT a.id,a.order_id,a.invoice_id,a.purpose,a.method,a.kind,a.amount_cents,a.recorded_at,a.date_quality,
      COALESCE(r.title,g.fund_title,'Merchandise order') AS title
      FROM payment_activity a LEFT JOIN paid_event_registrations r ON r.order_id=a.order_id LEFT JOIN giving_checkouts g ON g.order_id=a.order_id
      WHERE a.recorded_at>=? AND a.recorded_at<? AND (?='' OR a.purpose=?) ORDER BY a.recorded_at,a.id LIMIT 5001`).bind(start,end,purpose,purpose).all();
    if(results.length>5000)throw new RequestError('Choose a shorter activity period (maximum 5,000 records).',409);
    return json({activity:results});
  }
  if(id==='disputes'&&request.method==='GET'){
    const {results}=await db.prepare(ledger+` SELECT d.stripe_dispute_id,l.id AS ledger_id,l.title,l.purpose,d.amount_cents,d.status,d.reason,d.due_at,d.created_at,d.checked_at
      FROM finance_disputes d JOIN ledger l ON l.intent=d.payment_intent_id ORDER BY CASE WHEN d.status IN ('needs_response','warning_needs_response','appeal_needs_response') THEN 0 ELSE 1 END,d.due_at,d.created_at DESC LIMIT 101`).all();
    return json({disputes:results.slice(0,100),hasMore:results.length>100});
  }
  if(id==='reconcile'&&request.method==='POST'){
    const {id:key}=await payload(request);
    if(typeof key!=='string'||key.length>150)throw new RequestError('Choose a ledger transaction.');
    const row=await db.prepare(ledger+' SELECT * FROM ledger WHERE id=?').bind(key).first();
    if(!row||row.method!=='stripe'||!row.gross||!row.intent)throw new RequestError('No settled Stripe transaction found.',404);
    const disputed=await db.prepare('SELECT 1 FROM finance_disputes WHERE payment_intent_id=? LIMIT 1').bind(row.intent).first();
    const checked=disputed?result('review','Dispute-related balance adjustments require review.'):await reconcileStripeRow(env,row);
    await db.prepare(`INSERT INTO finance_reconciliation(ledger_id,payment_intent_id,gross_cents,refunded_cents,fee_cents,net_cents,state,detail,checked_at,checked_by,balance_ids)
      VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(ledger_id) DO UPDATE SET payment_intent_id=excluded.payment_intent_id,gross_cents=excluded.gross_cents,refunded_cents=excluded.refunded_cents,fee_cents=excluded.fee_cents,net_cents=excluded.net_cents,state=excluded.state,detail=excluded.detail,checked_at=excluded.checked_at,checked_by=excluded.checked_by,balance_ids=excluded.balance_ids`).bind(row.id,row.intent,row.gross,row.refunded,checked.fee,checked.net,checked.state,checked.detail,Date.now(),identity.userId,JSON.stringify(checked.ids)).run();
    return json({state:checked.state,detail:checked.detail});
  }
  if(id==='payouts'&&request.method==='GET'){
    const list=await stripeSandboxRequest(env,'payouts?limit=20');
    if(!Array.isArray(list.data)||list.data.some(p=>p.livemode!==false))throw new RequestError('Payout list could not be verified.',503);
    return json({payouts:list.data.map(p=>({id:p.id,amount:p.amount,currency:p.currency,status:p.status,arrival_date:p.arrival_date,automatic:p.automatic,reconciliation_status:p.reconciliation_status})),hasMore:list.has_more});
  }
  if(id==='payout-detail'&&request.method==='GET'){
    const payoutId=url.searchParams.get('id');
    if(!validId(payoutId,'po_'))throw new RequestError('Choose a payout.');
    const p=await stripeSandboxRequest(env,'payouts/'+payoutId);
    if(p.livemode!==false||p.id!==payoutId)throw new RequestError('Payout could not be verified.',503);
    if(!p.automatic)return json({supported:false});
    const list=await stripeSandboxRequest(env,'balance_transactions?payout='+payoutId+'&limit=100');
    if(!Array.isArray(list.data))throw new RequestError('Payout transactions unavailable.',503);
    const {results}=await db.prepare(`SELECT r.ledger_id,j.value AS balance_id FROM finance_reconciliation r JOIN json_each(r.balance_ids) j JOIN (${ledger} SELECT * FROM ledger) l ON l.id=r.ledger_id AND l.intent=r.payment_intent_id AND l.gross=r.gross_cents AND l.refunded=r.refunded_cents WHERE r.state='verified' AND NOT EXISTS(SELECT 1 FROM finance_disputes d WHERE d.payment_intent_id=l.intent)`).all();
    const known=new Map(results.map(r=>[r.balance_id,r.ledger_id]));
    return json({supported:true,hasMore:list.has_more,transactions:list.data.map(b=>({id:b.id,ledgerId:known.get(b.id)??null,amount:b.amount,fee:b.fee,net:b.net,currency:b.currency,type:b.type}))});
  }
  throw new RequestError('Finance endpoint not found.',404);
}
