import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile,readdir} from 'node:fs/promises';
import {createHash,createHmac,randomBytes,randomUUID} from 'node:crypto';
import worker from '../worker/index.js';
const secret='whsec_giving_fixture';
async function fixture(t){
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');
  for(const name of (await readdir('drizzle')).filter(x=>x.endsWith('.sql')).sort())db.exec(await readFile('drizzle/'+name,'utf8'));
  const prepare=(sql,args=[])=>{const execute=()=>({meta:db.prepare(sql).run(...args)});return {bind:(...values)=>prepare(sql,values),execute,run:async()=>execute(),first:async()=>db.prepare(sql).get(...args)??null,all:async()=>({results:db.prepare(sql).all(...args)})};};
  const env={ACS_SESSION_SECRET:'fixture-only',ACS_PAYMENT_MODE:'test',STRIPE_SECRET_KEY:'sk_test_fixture',STRIPE_WEBHOOK_SECRET:secret,DB:{prepare,batch:async statements=>{db.exec('BEGIN');try{const results=statements.map(s=>s.execute());db.exec('COMMIT');return results;}catch(error){db.exec('ROLLBACK');throw error;}}}};
  function user(admin=false){const id=randomUUID(),token=randomBytes(32).toString('base64url');db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,id+'@example.test','salt','hash');db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('base64url'),id,Date.now()+3600000);if(admin)db.prepare('INSERT INTO media_admins VALUES (?)').run(id);return {id,cookie:'acs_account='+token};}
  const route=(who,path,method='GET',body)=>{if(who?.cookie&&env.TEST_AUTO_UNLOCK!==false){const hash=createHash('sha256').update(who.cookie.split('=')[1]).digest('base64url');db.prepare('INSERT OR REPLACE INTO payment_step_up(token_hash,user_id,expires) SELECT token_hash,user_id,? FROM account_sessions WHERE token_hash=?').run(Date.now()+600000,hash);}return worker.fetch(new Request('https://example.test/api/'+path,{method,headers:{...(who?.cookie?{cookie:who.cookie}:{}),...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined}),env,{waitUntil(){}});};
  const webhook=async(type,object,id='evt_'+randomUUID())=>{const now=Math.floor(Date.now()/1000),raw=JSON.stringify({id,type,created:now,livemode:false,data:{object}}),signature=createHmac('sha256',secret).update(now+'.'+raw).digest('hex');return worker.fetch(new Request('https://example.test/api/payments/webhook',{method:'POST',headers:{'Stripe-Signature':`t=${now},v1=${signature}`},body:raw}),env,{waitUntil(){}});};
  const expectStatus=async(response,status)=>{const r=await response;assert.equal(r.status,status,await r.clone().text());return r.json();};
  return {db,env,user,route,webhook,expectStatus};
}
test('giving keeps account gifts private, verifies funds and orders, and reconciles partial refunds',async t=>{
  const {db,env,user,route,webhook,expectStatus}=await fixture(t),admin=user(true),other=user();
  await expectStatus(route(null,'giving'),401);
  const donor=user(),data=await expectStatus(route(donor,'giving'),200);
  assert.equal(data.signedIn,true);assert.equal(data.funds.length,3);const fundId=data.funds[0].id;
  await expectStatus(route(null,'giving/checkout','POST',{id:randomUUID(),fundId,amountCents:2500,frequency:'monthly'}),401);
  await expectStatus(route(other,'giving/funds'),403);await expectStatus(route(other,'giving/manage'),403);
  const {id:extra}=await expectStatus(route(admin,'giving/funds','POST',{title:'Test fund',description:'test',enabled:true}),200);
  const all=await expectStatus(route(admin,'giving/funds'),200),extraFund=all.funds.find(f=>f.id===extra);
  await expectStatus(route(admin,'giving/funds/'+extra,'PUT',{title:'Hidden',description:'test',enabled:false,revision:extraFund.revision}),200);
  await expectStatus(route(donor,'giving/checkout','POST',{id:randomUUID(),fundId:extra,amountCents:2500,frequency:'once'}),409);
  const sessions=new Map();let created=0;
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    if(url.endsWith('/checkout/sessions')){created++;const id=init.body.get('client_reference_id');assert.equal(init.body.get('payment_intent_data[metadata][acs_giving_order_id]'),id);const s={id:'cs_test_'+id,livemode:false,mode:'payment',client_reference_id:id,metadata:{acs_order_id:id},amount_total:2500,currency:'usd',status:'open',payment_status:'unpaid',url:'https://checkout.stripe.com/test'};sessions.set(s.id,s);return Response.json(s);}
    if(url.includes('/checkout/sessions/'))return Response.json(sessions.get(url.split('/').at(-1)));
    if(url.includes('/payment_intents/'))return Response.json({id:'pi_once',livemode:false,amount_received:2500,currency:'usd',latest_charge:{livemode:false,payment_intent:'pi_once',receipt_url:'https://pay.stripe.com/receipts/test'}});
    throw new Error('Unexpected Stripe request');
  });
  const orderId=randomUUID(),body={id:orderId,fundId,amountCents:2500,frequency:'once'};
  await expectStatus(route(donor,'giving/checkout','POST',body),200);await expectStatus(route(donor,'giving/checkout','POST',{...body,id:randomUUID()}),200);assert.equal(created,1);
  await expectStatus(route(other,'giving/'+orderId+'/resume','POST'),404);
  const session=sessions.get('cs_test_'+orderId);session.payment_status='paid';session.status='complete';session.payment_intent='pi_once';
  await expectStatus(webhook('checkout.session.completed',session,'evt_once'),200);await expectStatus(webhook('checkout.session.completed',session,'evt_once'),200);
  let history=await expectStatus(route(donor,'giving/history'),200);assert.equal(history.gifts.length,1);assert.equal(history.gifts[0].status,'paid');
  assert.equal((await expectStatus(route(other,'giving/history'),200)).gifts.length,0);
  await expectStatus(route(other,'giving/'+orderId+'/receipt'),404);assert.equal((await expectStatus(route(donor,'giving/'+orderId+'/receipt'),200)).url,'https://pay.stripe.com/receipts/test');
  const charge={payment_intent:'pi_once',livemode:false,currency:'usd',amount:2500,amount_refunded:500};
  await expectStatus(webhook('charge.refunded',charge),200);await expectStatus(webhook('charge.refunded',{...charge,amount_refunded:250}),200);
  history=await expectStatus(route(donor,'giving/history'),200);assert.equal(history.gifts[0].refunded_cents,500);
  await expectStatus(webhook('charge.refunded',{...charge,amount_refunded:2500}),200);assert.equal((await expectStatus(route(donor,'giving/history'),200)).gifts[0].status,'refunded');
  assert.equal((await expectStatus(route(admin,'giving/manage'),200)).gifts.length,1);
  env.ACS_PAYMENT_NEW_CHECKOUTS='none';
  assert.equal((await expectStatus(route(other,'giving'),200)).accepting,false);
  await expectStatus(route(other,'giving/checkout','POST',{id:randomUUID(),fundId,amountCents:2500,frequency:'once'}),503);
  await expectStatus(route(donor,'giving/history'),200);
  await expectStatus(webhook('charge.refunded',charge),200);
  env.ACS_PAYMENT_NEW_CHECKOUTS='event';assert.equal((await expectStatus(route(other,'giving'),200)).accepting,false);
  env.ACS_PAYMENT_MODE='live';assert.deepEqual(await expectStatus(route(other,'giving'),200),{enabled:false});await expectStatus(route(other,'giving/history'),503);
});
test('monthly gifts only count settled invoice payments once, support cancellation and protect account deletion',async t=>{
  const {db,user,route,webhook,expectStatus}=await fixture(t),donor=user(),other=user(),admin=user(true);
  const fundId=(await expectStatus(route(donor,'giving'),200)).funds[0].id,orderId=randomUUID();
  const subscription={id:'sub_fixture',livemode:false,customer:'cus_fixture',status:'active',metadata:{acs_giving_order_id:orderId},cancel_at_period_end:false,items:{has_more:false,data:[{quantity:1,current_period_end:Math.floor(Date.now()/1000)+2592000,price:{currency:'usd',unit_amount:1000,recurring:{interval:'month',interval_count:1}}}]}};
  const session={id:'cs_test_'+orderId,livemode:false,mode:'subscription',client_reference_id:orderId,metadata:{acs_order_id:orderId},amount_total:1000,currency:'usd',status:'open',payment_status:'unpaid',url:'https://checkout.stripe.com/test'};
  const invoices=new Map();let creates=0;
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    if(url.endsWith('/checkout/sessions')){creates++;assert.equal(init.body.get('mode'),'subscription');assert.equal(init.body.get('line_items[0][price_data][recurring][interval]'),'month');assert.equal(init.body.get('subscription_data[metadata][acs_giving_order_id]'),orderId);return Response.json(session);}
    if(url.includes('/checkout/sessions/'))return Response.json(session);
    if(url.endsWith('/subscriptions/sub_fixture')){if(init.method==='POST')subscription.cancel_at_period_end=init.body.get('cancel_at_period_end')==='true';if(init.method==='DELETE')subscription.status='canceled';return Response.json(subscription);}
    if(url.includes('/invoices?'))return Response.json({has_more:false,data:[invoice('in_recovery')]});
    if(url.includes('/invoice_payments?')){const id=new URL(url).searchParams.get('invoice');return Response.json({has_more:false,data:[{id:'inpay_'+id,livemode:false,status:'paid',invoice:id,amount_paid:1000,currency:'usd',payment:{type:'payment_intent',payment_intent:'pi_'+id},status_transitions:{paid_at:Math.floor(Date.now()/1000)}}]});}
    if(url.includes('/payment_intents/')){const id=decodeURIComponent(url.split('/').at(-1).split('?')[0]);return Response.json({id,livemode:false,currency:'usd',amount_received:1000,latest_charge:{livemode:false,payment_intent:id,amount:1000,amount_refunded:0,receipt_url:'https://pay.stripe.com/receipts/test'}});}
    throw new Error('Unexpected Stripe request');
  });
  const body={id:orderId,fundId,amountCents:1000,frequency:'monthly'};
  await expectStatus(route(donor,'giving/checkout','POST',body),200);await expectStatus(route(donor,'giving/checkout','POST',{...body,id:randomUUID()}),200);assert.equal(creates,1);
  assert.throws(()=>db.prepare('DELETE FROM accounts WHERE user_id=?').run(donor.id),/Cancel monthly giving/);
  const invoice=id=>({id,livemode:false,customer:'cus_fixture',currency:'usd',status:'paid',amount_paid:1000,billing_reason:id==='in_initial'?'subscription_create':'subscription_cycle',parent:{subscription_details:{subscription:'sub_fixture',metadata:{acs_giving_order_id:orderId}}}});
  // An invoice can arrive before Checkout completion. It is still unique and verified.
  await expectStatus(webhook('invoice.payment_succeeded',invoice('in_initial'),'evt_first'),200);
  await expectStatus(webhook('invoice.paid',invoice('in_initial'),'evt_duplicate_type'),200);
  session.status='complete';session.payment_status='paid';session.subscription='sub_fixture';session.customer='cus_fixture';await expectStatus(webhook('checkout.session.completed',session),200);
  let history=await expectStatus(route(donor,'giving/history'),200);assert.equal(history.gifts.length,1);assert.equal(history.subscriptions[0].state,'active');
  await expectStatus(route(donor,'giving/checkout','POST',{...body,id:randomUUID()}),409);
  await expectStatus(webhook('invoice.payment_succeeded',invoice('in_second')),200);
  subscription.status='past_due';await expectStatus(webhook('invoice.payment_failed',{...invoice('in_failed'),status:'open',amount_paid:0}),200);
  history=await expectStatus(route(donor,'giving/history'),200);assert.equal(history.gifts.length,2);assert.equal(history.subscriptions[0].state,'past_due');assert.equal(history.subscriptions[0].failed_invoices,1);
  await expectStatus(route(other,'giving/failures'),403);
  await expectStatus(webhook('invoice.payment_failed',{...invoice('in_failed'),status:'open',amount_paid:0,attempt_count:3}),200);
  assert.equal((await expectStatus(route(admin,'giving/failures'),200)).failures[0].attempt_count,3);
  subscription.status='active';await expectStatus(webhook('invoice.paid',invoice('in_failed')),200);
  await expectStatus(webhook('invoice.payment_failed',{...invoice('in_failed'),status:'open',amount_paid:0,attempt_count:4}),200);
  assert.equal((await expectStatus(route(admin,'giving/failures'),200)).failures.length,0);
  assert.equal(db.prepare("SELECT count(*) n FROM payment_activity WHERE order_id=? AND kind='receipt'").get(orderId).n,3);
  assert.equal(db.prepare("SELECT count(*) n FROM notification_inbox WHERE user_id=? AND id LIKE 'payment:invoice:%'").get(donor.id).n,3);
  assert.equal(db.prepare("SELECT count(*) n FROM notification_inbox WHERE user_id=? AND id LIKE 'payment:invoice-failed:%'").get(donor.id).n,1);
  assert.equal(db.prepare("SELECT count(*) n FROM notification_inbox WHERE user_id=? AND id LIKE 'finance:invoice-failed:%'").get(admin.id).n,1);
  await expectStatus(route(other,'finance/recurring-recovery'),403);
  assert.equal((await expectStatus(route(admin,'finance/recurring-recovery','POST',{id:orderId}),200)).state,'checked');
  assert.equal(db.prepare('SELECT count(*) n FROM giving_invoices WHERE order_id=?').get(orderId).n,4);
  assert.equal((await expectStatus(route(admin,'finance/integrity'),200)).verified,true);
  assert.equal((await expectStatus(route(admin,'finance/recurring-recovery','POST',{id:orderId}),200)).state,'checked');
  assert.equal(db.prepare('SELECT count(*) n FROM giving_invoices WHERE order_id=?').get(orderId).n,4);
  assert.equal((await expectStatus(route(admin,'finance/integrity'),200)).verified,true);


  assert.equal((await expectStatus(route(other,'giving/history'),200)).gifts.length,0);
  await expectStatus(route(other,'giving/'+orderId+'/cancel-renewal','POST'),404);
  await expectStatus(route(donor,'giving/'+orderId+'/cancel-renewal','POST'),200);assert.equal((await expectStatus(route(donor,'giving/history'),200)).subscriptions[0].cancel_at_period_end,1);
  await expectStatus(route(donor,'giving/'+orderId+'/resume-renewal','POST'),200);assert.equal((await expectStatus(route(donor,'giving/history'),200)).subscriptions[0].cancel_at_period_end,0);
  await expectStatus(route(donor,'giving/'+orderId+'/cancel-now','POST'),200);assert.equal((await expectStatus(route(donor,'giving/history'),200)).subscriptions[0].state,'cancelled');
  await expectStatus(webhook('customer.subscription.updated',subscription),200);
  assert.equal((await expectStatus(route(admin,'giving/manage'),200)).gifts.length,4);
  db.prepare('DELETE FROM accounts WHERE user_id=?').run(donor.id);assert.equal(db.prepare('SELECT COUNT(*) n FROM giving_invoices').get().n,4);
});

test('finance ledger excludes subscription setup and unrelated pilot orders, verifies actual fees and isolates roles',async t=>{
 const {db,env,user,route,expectStatus}=await fixture(t),finance=user(),shop=user(),other=user();
 db.prepare('INSERT INTO account_roles VALUES (?,?)').run(finance.id,'finance_manager');
 db.prepare('INSERT INTO account_roles VALUES (?,?)').run(shop.id,'shop_manager');
 const fund=db.prepare('SELECT id,title FROM giving_funds LIMIT 1').get(),now=Date.now();
 function order(purpose,reference,status,intent,amount=1000){
   const id=randomUUID();db.prepare('INSERT INTO payment_orders(id,owner_id,purpose,reference_id,amount_cents,currency,status,stripe_payment_intent_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(id,other.id,purpose,reference,amount,'usd',status,intent,now,now);return id;
 }
 const monthly=order('giving',fund.id,'paid',null);
 db.prepare('INSERT INTO giving_checkouts(order_id,owner_id,fund_id,fund_title,frequency,state,updated_at) VALUES (?,?,?,?,?,?,?)').run(monthly,other.id,fund.id,fund.title,'monthly','active',now);
 db.prepare('INSERT INTO giving_invoices(stripe_invoice_id,order_id,stripe_payment_intent_id,amount_cents,currency,paid_at) VALUES (?,?,?,?,?,?)').run('in_fixture',monthly,'pi_monthly',1000,'usd',now);
 order('giving','sandbox','paid','pi_pilot');
 const merch=order('merchandise','shop','refunded','pi_shop',3000);
 db.prepare("INSERT INTO shop_orders(id,owner_id,fulfillment,refunded_cents,created_at,updated_at) VALUES (?,?,'cancelled',3000,?,?)").run(merch,other.id,now,now);
 await expectStatus(route(null,'finance'),401);await expectStatus(route(other,'finance'),403);await expectStatus(route(shop,'finance'),403);
 await expectStatus(route(finance,'shop/products'),403);await expectStatus(route(shop,'shop/products'),200);
 await expectStatus(route(shop,'giving/manage'),403);await expectStatus(route(finance,'giving/manage'),200);
 await expectStatus(route(shop,'shop/manage'),200);await expectStatus(route(finance,'shop/manage'),200);
 const before=await expectStatus(route(finance,'finance'),200);assert.equal(before.rows.length,2);assert.equal(before.rows.reduce((n,r)=>n+r.gross,0),4000);assert.ok(before.rows.every(r=>r.fee_cents===null));
 const balance=(id,source,amount,fee)=>({id,object:'balance_transaction',source,amount,fee,net:amount-fee,currency:'usd',status:'available'});
 let mismatch=false;
 t.mock.method(globalThis,'fetch',async(url)=>{
   const path=new URL(url).pathname;
   if(path.endsWith('/payment_intents/pi_shop'))return Response.json({id:'pi_shop',livemode:false,status:'succeeded',currency:'usd',amount_received:3000,latest_charge:{id:'ch_shop',livemode:false,payment_intent:'pi_shop',amount_captured:3000,amount_refunded:mismatch?1000:3000,balance_transaction:balance('txn_shop','ch_shop',3000,117)}});
   if(path.endsWith('/refunds'))return Response.json({has_more:false,data:[{id:'re_shop',status:'succeeded',currency:'usd',charge:'ch_shop',amount:3000,balance_transaction:balance('txn_refund','re_shop',-3000,0)}]});
   if(path.endsWith('/payouts/po_fixture'))return Response.json({id:'po_fixture',livemode:false,automatic:true});
   if(path.endsWith('/balance_transactions'))return Response.json({has_more:false,data:[balance('txn_shop','ch_shop',3000,117),balance('txn_other','ch_other',1500,73)]});
   throw new Error('Unexpected Stripe request');
 });
 const key='order:'+merch;
 await expectStatus(route(shop,'finance/reconcile','POST',{id:key}),403);
 assert.equal((await expectStatus(route(finance,'finance/reconcile','POST',{id:key}),200)).state,'verified');
 const verified=(await expectStatus(route(finance,'finance'),200)).rows.find(r=>r.id===key);
 assert.equal(verified.fee_cents,117);assert.equal(verified.net_cents,-117);
 const payout=await expectStatus(route(finance,'finance/payout-detail?id=po_fixture'),200);
 assert.deepEqual(payout.transactions.map(r=>r.ledgerId),[key,null]);
 mismatch=true;
 assert.equal((await expectStatus(route(finance,'finance/reconcile','POST',{id:key}),200)).state,'review');
 const review=(await expectStatus(route(finance,'finance'),200)).rows.find(r=>r.id===key);
 assert.equal(review.fee_cents,null);assert.equal(review.net_cents,null);
 env.ACS_PAYMENT_MODE='disabled';await expectStatus(route(finance,'finance'),503);
 const readiness=await expectStatus(route(finance,'finance/readiness'),200);
 assert.equal(readiness.mode,'disabled');assert.equal(readiness.liveSupported,false);assert.deepEqual(readiness.intake,[]);
 await expectStatus(route(shop,'finance/readiness'),403);

});


test('payment portal is restricted to a verified monthly owner and safe configuration; applying a saved card is explicit',async t=>{
 const {db,env,user,route,expectStatus}=await fixture(t),donor=user(),other=user(),admin=user(true);
 const id=randomUUID(),fund=db.prepare('SELECT id,title FROM giving_funds LIMIT 1').get(),now=Date.now();
 env.STRIPE_GIVING_PORTAL_CONFIGURATION='bpc_fixture';
 db.prepare("INSERT INTO payment_orders(id,owner_id,purpose,reference_id,amount_cents,currency,status,created_at,updated_at) VALUES (?,?,'giving',?,1000,'usd','paid',?,?)").run(id,donor.id,fund.id,now,now);
 db.prepare("INSERT INTO giving_checkouts(order_id,owner_id,fund_id,fund_title,frequency,state,stripe_subscription_id,stripe_customer_id,updated_at) VALUES (?,?,?,?,'monthly','active','sub_fixture','cus_fixture',?)").run(id,donor.id,fund.id,fund.title,now);
 const sub={id:'sub_fixture',livemode:false,customer:'cus_fixture',status:'active',metadata:{acs_giving_order_id:id},default_payment_method:'pm_old',items:{has_more:false,data:[{quantity:1,price:{currency:'usd',unit_amount:1000,recurring:{interval:'month',interval_count:1}}}]}};
 const config={id:'bpc_fixture',livemode:false,active:true,features:{payment_method_update:{enabled:true},subscription_update:{enabled:false}},login_page:{enabled:false}};
 let sessions=0,updates=0;
 t.mock.method(globalThis,'fetch',async(url,init)=>{
  const path=new URL(url).pathname;
  if(path.endsWith('/subscriptions/sub_fixture')){if(init.method==='POST'){assert.equal(init.body.get('default_payment_method'),'pm_new');assert.equal([...init.body.keys()].length,1);sub.default_payment_method='pm_new';updates++;}return Response.json(sub);}
  if(path.endsWith('/billing_portal/configurations/bpc_fixture'))return Response.json(config);
  if(path.endsWith('/billing_portal/sessions')){sessions++;assert.equal(init.body.get('customer'),'cus_fixture');assert.equal(init.body.get('configuration'),'bpc_fixture');assert.equal(init.body.get('flow_data[type]'),'payment_method_update');assert.equal(init.body.get('return_url'),'https://example.test/#giving/history');return Response.json({livemode:false,customer:'cus_fixture',configuration:'bpc_fixture',flow:{type:'payment_method_update'},url:'https://billing.stripe.com/p/session?secret=test_fixture'});}
  if(path.endsWith('/invoices/in_fixture_failed'))return Response.json({id:'in_fixture_failed',livemode:false,customer:'cus_fixture',parent:{subscription_details:{subscription:'sub_fixture'}},currency:'usd',status:'open',collection_method:'charge_automatically',amount_due:1000,amount_remaining:1000,amount_paid:0,billing_reason:'subscription_cycle',payment_settings:{payment_method_types:['card']},hosted_invoice_url:'https://invoice.stripe.com/i/test_fixture'});
  if(path.endsWith('/customers/cus_fixture'))return Response.json({id:'cus_fixture',livemode:false,invoice_settings:{default_payment_method:'pm_new'}});
  if(path.endsWith('/payment_methods/pm_new'))return Response.json({id:'pm_new',livemode:false,customer:'cus_fixture',type:'card'});
  throw new Error('Unexpected Stripe request');
 });
 const base='giving/'+id+'/';
 await expectStatus(route(other,base+'payment-portal','POST'),404);await expectStatus(route(admin,base+'payment-portal','POST'),404);
 await expectStatus(route(donor,base+'payment-portal'),405);
 config.features.subscription_update.enabled=true;await expectStatus(route(donor,base+'payment-portal','POST'),503);assert.equal(sessions,0);
 config.features.subscription_update.enabled=false;await expectStatus(route(donor,base+'payment-portal','POST'),200);assert.equal(sessions,1);assert.equal(updates,0);
 db.prepare('INSERT INTO giving_payment_failures(stripe_invoice_id,order_id,first_failed_at,last_failed_at) VALUES (?,?,?,?)').run('in_fixture_failed',id,now,now);
 await expectStatus(route(other,base+'pay-failed-invoice','POST'),404);
 assert.equal((await expectStatus(route(donor,base+'pay-failed-invoice','POST'),200)).url,'https://invoice.stripe.com/i/test_fixture');
 await expectStatus(route(other,base+'apply-payment-method','POST'),404);
 await expectStatus(route(donor,base+'apply-payment-method','POST'),200);assert.equal(updates,1);
 await expectStatus(route(donor,base+'apply-payment-method','POST'),200);assert.equal(updates,1);
 env.ACS_PAYMENT_MODE='disabled';await expectStatus(route(donor,base+'payment-portal','POST'),503);
});

test('dispute alerts are signed, current, linked to ACS only and invalidate verified fee amounts',async t=>{
 const {db,user,route,webhook,expectStatus}=await fixture(t);
 const finance=user(),shop=user(),donor=user();db.prepare('INSERT INTO account_roles VALUES (?,?)').run(finance.id,'finance_manager');db.prepare('INSERT INTO account_roles VALUES (?,?)').run(shop.id,'shop_manager');
 const fund=db.prepare('SELECT id,title FROM giving_funds LIMIT 1').get(),id=randomUUID(),now=Date.now();
 db.prepare("INSERT INTO payment_orders(id,owner_id,purpose,reference_id,amount_cents,currency,status,stripe_payment_intent_id,created_at,updated_at) VALUES (?,?,'giving',?,1000,'usd','paid','pi_disputed',?,?)").run(id,donor.id,fund.id,now,now);
 db.prepare("INSERT INTO giving_checkouts(order_id,owner_id,fund_id,fund_title,frequency,state,updated_at) VALUES (?,?,?,?,'once','complete',?)").run(id,donor.id,fund.id,fund.title,now);
 db.prepare("INSERT INTO finance_reconciliation(ledger_id,payment_intent_id,gross_cents,refunded_cents,fee_cents,net_cents,state,detail,checked_at,checked_by) VALUES (?,'pi_disputed',1000,0,59,941,'verified','checked',?,?)").run('order:'+id,now,finance.id);
 let status='needs_response',retrieved=0;
 t.mock.method(globalThis,'fetch',async url=>{
  retrieved++;const did=new URL(url).pathname.split('/').at(-1),intent=did==='du_acs'?'pi_disputed':'pi_unrelated';
  return Response.json({id:did,livemode:false,amount:1000,currency:'usd',status,reason:'general',created:Math.floor(now/1000),evidence_details:{due_by:Math.floor(now/1000)+86400},payment_intent:intent,charge:{id:'ch_'+did,livemode:false,payment_intent:intent}});
 });
 const evt={id:'du_acs',livemode:false};
 await expectStatus(webhook('charge.dispute.created',evt,'evt_dispute'),200);
 await expectStatus(webhook('charge.dispute.created',evt,'evt_dispute'),200);assert.equal(retrieved,1);
 await expectStatus(webhook('charge.dispute.created',{id:'du_unrelated',livemode:false}),200);
 await expectStatus(route(shop,'finance/disputes'),403);
 const {disputes}=await expectStatus(route(finance,'finance/disputes'),200);assert.equal(disputes.length,1);assert.equal(disputes[0].ledger_id,'order:'+id);assert.equal(disputes[0].status,'needs_response');
 const row=(await expectStatus(route(finance,'finance'),200)).rows[0];assert.equal(row.reconciliation,'review');assert.equal(row.fee_cents,null);assert.equal(row.net_cents,null);
 assert.equal((await expectStatus(route(finance,'finance/reconcile','POST',{id:'order:'+id}),200)).state,'review');
 status='won';await expectStatus(webhook('charge.dispute.closed',evt),200);
 await expectStatus(webhook('charge.dispute.created',evt),200);
 assert.equal((await expectStatus(route(finance,'finance/disputes'),200)).disputes[0].status,'won');
 assert.equal(db.prepare('SELECT status FROM payment_orders WHERE id=?').get(id).status,'paid');
});

test('financial step-up is session-bound, expires, respects role changes and audits authorized requests',async t=>{
 const {db,env,user,route,expectStatus}=await fixture(t);
 env.TEST_AUTO_UNLOCK=false;env.ACS_PAYMENT_STEP_UP='required';
 const finance=user(),other=user(),admin=user(true),shop=user();
 for(const [who,role] of [[finance,'finance_manager'],[shop,'shop_manager']])db.prepare('INSERT INTO account_roles VALUES (?,?)').run(who.id,role);
 const {passwordHash}=await import('../worker/accounts.js'),password='Fixture-only-strong-password';
 for(const who of [finance,admin,shop])db.prepare('UPDATE accounts SET password_hash=? WHERE user_id=?').run(await passwordHash(password,'salt'),who.id);
 await expectStatus(route(finance,'finance'),428);
 await expectStatus(route(shop,'finance'),403);
 for(let i=0;i<3;i++)await expectStatus(route(shop,'payment-security/unlock','POST',{password:'wrong'}),401);
 assert.equal(db.prepare("SELECT count(*) n FROM notification_inbox WHERE user_id=? AND id LIKE 'finance:unlock-warning:%'").get(admin.id).n,1);
 await expectStatus(route(other,'payment-security/unlock','POST',{password}),403);
 await expectStatus(route(finance,'payment-security/unlock','POST',{password:'incorrect'}),401);
 await expectStatus(route(finance,'payment-security/unlock','POST',{password}),200);
 await expectStatus(route(finance,'finance'),200);
 await expectStatus(route(finance,'payment-security/audit'),200);
 const token=randomBytes(32).toString('base64url');db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('base64url'),finance.id,Date.now()+3600000);
 await expectStatus(route({cookie:'acs_account='+token},'finance'),428);
 db.prepare('UPDATE payment_step_up SET expires=? WHERE user_id=?').run(Date.now()-1,finance.id);
 await expectStatus(route(finance,'finance'),428);
 await expectStatus(route(finance,'payment-security/unlock','POST',{password}),200);
 await expectStatus(route(finance,'payment-security/lock','POST'),200);
 await expectStatus(route(finance,'finance'),428);
 await expectStatus(route(finance,'payment-security/unlock','POST',{password}),200);
 db.prepare('DELETE FROM account_roles WHERE user_id=?').run(finance.id);
 await expectStatus(route(finance,'finance'),403);
 db.prepare("INSERT INTO account_roles VALUES (?,'finance_manager')").run(finance.id);
 await expectStatus(route(finance,'finance'),428);
 await expectStatus(route(admin,'admin/roles','PUT',{email:other.id+'@example.test',role:'finance_manager',assign:true}),428);
 await expectStatus(route(admin,'payment-security/unlock','POST',{password}),200);
 await expectStatus(route(admin,'admin/roles','PUT',{email:other.id+'@example.test',role:'finance_manager',assign:true}),200);
 assert.equal(db.prepare("SELECT count(*) n FROM payment_security_audit WHERE actor_id=? AND action='unlock' AND outcome='failed'").get(finance.id).n,1);
 assert.equal(db.prepare("SELECT count(*) n FROM payment_security_audit WHERE action='roles:finance_manager' AND outcome='authorized'").get().n,1);
});
