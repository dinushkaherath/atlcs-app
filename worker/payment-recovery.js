import {RequestError} from './common.js';
import {stripeSandboxEnabled,stripeSandboxRequest,retrieveEventCheckout,processStripeEvent} from './stripe-payments.js';
const eligible=`o.reference_id<>'sandbox' AND (o.status='pending' OR (o.status='expired' AND (s.fulfillment='pending' OR g.state='pending')))
  AND (r.payment_method='stripe' OR s.id IS NOT NULL OR g.order_id IS NOT NULL)
  AND (g.frequency IS NULL OR g.frequency='once' OR g.state='pending')`;
const scope=`FROM payment_orders o LEFT JOIN paid_event_registrations r ON r.order_id=o.id LEFT JOIN shop_orders s ON s.id=o.id LEFT JOIN giving_checkouts g ON g.order_id=o.id LEFT JOIN payment_recovery_checks c ON c.order_id=o.id`;
const validSession=(session,order)=>session?.livemode===false&&typeof session.id==='string'&&/^cs_test_[A-Za-z0-9_]+$/.test(session.id)&&session.metadata?.acs_order_id===order.id&&session.client_reference_id===order.id&&session.amount_total===order.amount_cents&&session.currency===order.currency&&session.mode===(order.frequency==='monthly'?'subscription':'payment');
const queueSelect=`SELECT o.id,o.purpose,o.created_at,o.status,o.amount_cents,o.currency,o.stripe_session_id,g.frequency,c.state AS recovery_state,c.detail,c.checked_at ${scope}`;
export async function recoveryQueue(db){
  const {results}=await db.prepare(queueSelect+` WHERE ${eligible} AND o.created_at<? ORDER BY o.created_at LIMIT 101`).bind(Date.now()-3600000).all();
  return {orders:results.slice(0,100).map(({stripe_session_id,...r})=>({...r,linked:Boolean(stripe_session_id)})),hasMore:results.length>100};
}
async function findSession(env,order){
  // A network failure between Stripe creation and D1 binding can orphan the
  // session identifier. Search only its immutable creation window; do not infer
  // no payment from an incomplete search or absence.
  let after='',matches=[];
  for(let page=0;page<3;page++){
    const q=new URLSearchParams({'created[gte]':String(Math.max(0,Math.floor(order.created_at/1000)-60)),'created[lte]':String(Math.floor(order.created_at/1000)+3600),limit:'100'});
    if(after)q.set('starting_after',after);
    const list=await stripeSandboxRequest(env,'checkout/sessions?'+q);
    if(!Array.isArray(list.data))throw new RequestError('Stripe checkout search unavailable.',503);
    matches.push(...list.data.filter(s=>s.metadata?.acs_order_id===order.id||s.client_reference_id===order.id));
    if(!list.has_more)return matches.length===1&&validSession(matches[0],order)?matches[0]:null;
    after=list.data.at(-1)?.id;if(!after)break;
  }
  return null;
}
async function save(db,id,state,detail){
  const at=Date.now();
  await db.prepare(`INSERT INTO payment_recovery_checks(order_id,checked_at,state,detail) VALUES (?,?,?,?)
    ON CONFLICT(order_id) DO UPDATE SET checked_at=excluded.checked_at,state=excluded.state,detail=excluded.detail`).bind(id,at,state,detail).run();
  return {state,detail};
}
export async function checkPendingPayment(env,id){
  if(!stripeSandboxEnabled(env))throw new RequestError('Sandbox payments are unavailable.',503);
  const db=env.DB,order=await db.prepare(queueSelect+` WHERE ${eligible} AND o.id=? AND o.created_at<?`).bind(id,Date.now()-3600000).first();
  if(!order)throw new RequestError('No older pending checkout requires recovery.',404);
  try{
    let session;
    if(order.stripe_session_id){
      session=await retrieveEventCheckout(env,order);
    }else{
      session=await findSession(env,order);
      if(!session)return save(db,id,'unlinked','No unique checkout was verified. Reservation retained; review in Stripe.');
      // Only bind the recovered provider ID, never change order pricing or ownership.
      const updated=await db.prepare("UPDATE payment_orders SET stripe_session_id=? WHERE id=? AND stripe_session_id IS NULL AND status='pending'").bind(session.id,id).run();
      if(!updated.meta.changes)return save(db,id,'review','Checkout changed during recovery. Refresh and review.');
      order.stripe_session_id=session.id;
    }
    if(!validSession(session,order))return save(db,id,'review','Provider checkout does not match the ACS order.');
    const paid=session.status==='complete'&&session.payment_status==='paid',expired=session.status==='expired'&&session.payment_status==='unpaid';
    if(!paid&&!expired)return save(db,id,session.status==='open'?'open':'review','No authoritative paid or expired checkout status. Reservation retained.');
    if(order.status==='expired'&&paid)return save(db,id,'review','Paid checkout conflicts with a released local reservation. Manual review required.');
    await processStripeEvent(env,{id:'acs-recovery:'+session.id+':'+session.status,type:paid?'checkout.session.completed':'checkout.session.expired',livemode:false,created:Math.floor(Date.now()/1000),data:{object:session}});
    return save(db,id,paid?'settled':'expired',paid?'Verified completed checkout; settlement replayed.':'Verified expired checkout; reservation released.');
  }catch(error){return save(db,id,error?.status===409?'review':'unavailable','Could not verify checkout safely. Reservation retained; retry or review in Stripe.');}
}
export async function runPaymentRecovery(env,now=Date.now()){
  if(!stripeSandboxEnabled(env))return;
  // Bounded and fair: do not starve older unresolved records or repeatedly
  // query the same provider object every five minutes.
  const {results}=await env.DB.prepare(`SELECT o.id ${scope} WHERE ${eligible} AND o.created_at<? AND (c.checked_at IS NULL OR c.checked_at<?)
    ORDER BY COALESCE(c.checked_at,0),o.created_at LIMIT 5`).bind(now-3600000,now-3600000).all();
  for(const row of results)await checkPendingPayment(env,row.id).catch(()=>{});
}

// A missing invoice webhook must never cause lost recurring giving receipts.
// Scan a bounded page at a time, using the same invoice verification path.
const subscriptionScope=`FROM giving_checkouts g JOIN payment_orders o ON o.id=g.order_id LEFT JOIN giving_recovery_checks c ON c.order_id=g.order_id
 WHERE g.frequency='monthly' AND g.stripe_subscription_id IS NOT NULL AND (g.state IN ('active','past_due','review','pending') OR (g.state='cancelled' AND g.updated_at>?))`;
export async function subscriptionRecoveryQueue(db){
 const {results}=await db.prepare(`SELECT g.order_id AS id,g.fund_title,g.state,o.amount_cents,c.checked_at,c.state AS recovery_state,c.detail ${subscriptionScope}
 ORDER BY COALESCE(c.checked_at,0),g.order_id LIMIT 101`).bind(Date.now()-30*86400000).all();
 return {subscriptions:results.slice(0,100),hasMore:results.length>100};
}
export async function checkRecurringPayments(env,id){
 if(!stripeSandboxEnabled(env))throw new RequestError('Sandbox payments are unavailable.',503);
 const db=env.DB,order=await db.prepare(`SELECT g.order_id AS id,g.stripe_subscription_id,g.stripe_customer_id,g.updated_at,c.cursor ${subscriptionScope} AND g.order_id=?`).bind(Date.now()-30*86400000,id).first();
 if(!order||!/^sub_[A-Za-z0-9_]+$/.test(order.stripe_subscription_id)||!/^cus_[A-Za-z0-9_]+$/.test(order.stripe_customer_id??''))throw new RequestError('No linked monthly gift requires review.',404);
 const saveResult=async(state,detail,cursor=null)=>{
   await db.prepare(`INSERT INTO giving_recovery_checks(order_id,checked_at,cursor,state,detail) VALUES (?,?,?,?,?) ON CONFLICT(order_id) DO UPDATE SET checked_at=excluded.checked_at,cursor=excluded.cursor,state=excluded.state,detail=excluded.detail`).bind(id,Date.now(),cursor,state,detail).run();
   return {state,detail};
 };
 try{
   const {refreshGivingSubscription}=await import('./giving.js');await refreshGivingSubscription(env,id);
   const params=new URLSearchParams({subscription:order.stripe_subscription_id,status:'paid',limit:'3'});
   if(order.cursor)params.set('starting_after',order.cursor);
   const list=await stripeSandboxRequest(env,'invoices?'+params);
   if(!Array.isArray(list.data))throw new RequestError('Invoice list unavailable.',503);
   let added=0,review=0;
   for(const invoice of list.data){
     if(invoice.livemode!==false||invoice.customer!==order.stripe_customer_id||invoice.parent?.subscription_details?.subscription!==order.stripe_subscription_id||!/^in_[A-Za-z0-9_]+$/.test(invoice.id??'')||invoice.status!=='paid'){review++;continue;}
     const existing=await db.prepare('SELECT 1 FROM giving_invoices WHERE stripe_invoice_id=? AND order_id=?').bind(invoice.id,id).first();
     if(existing)continue;
     try{
       await processStripeEvent(env,{id:'acs-recovery:invoice:'+invoice.id,type:'invoice.paid',livemode:false,created:invoice.created,data:{object:invoice}});
       if(await db.prepare('SELECT 1 FROM giving_invoices WHERE stripe_invoice_id=? AND order_id=?').bind(invoice.id,id).first())added++;else review++;
     }catch{review++;}
   }
   if(review)return saveResult('review',added+' missing receipts verified; '+review+' invoices need independent Stripe review.',order.cursor??null);
   const cursor=list.has_more?list.data.at(-1)?.id:null;
   return saveResult(cursor?'more':'checked',added+' missing receipts verified. '+(cursor?'More invoice history remains.':'Reached the end of paid invoice history.'),cursor);
 }catch{return saveResult('unavailable','Invoice history unavailable. No unverified receipts were added.',order.cursor??null);}
}
export async function runRecurringRecovery(env,now){
 if(!stripeSandboxEnabled(env))return;
 const row=await env.DB.prepare(`SELECT g.order_id AS id ${subscriptionScope} AND (c.checked_at IS NULL OR (c.state='more' AND c.checked_at<?) OR c.checked_at<?) ORDER BY COALESCE(c.checked_at,0),g.order_id LIMIT 1`).bind(now-30*86400000,now-300000,now-86400000).first();
 if(row)await checkRecurringPayments(env,row.id).catch(()=>{});
}
