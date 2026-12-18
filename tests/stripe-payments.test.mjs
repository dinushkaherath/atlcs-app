import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {stripeSandboxEnabled,verifiedStripeEvent,createStripeCheckout,stripeSandboxRequest} from '../worker/stripe-payments.js';
const secret='whsec_test_fixture';
const now=1796120000000;
const raw=JSON.stringify({id:'evt_fixture',type:'checkout.session.completed',livemode:false});
const sign=(body,t=now/1000)=>`t=${t},v1=${createHmac('sha256',secret).update(t+'.'+body).digest('hex')}`;
test('payment sandbox fails closed without explicit test settings or with live credentials',async()=>{
  assert.equal(stripeSandboxEnabled({}),false);
  assert.equal(stripeSandboxEnabled({ACS_PAYMENT_MODE:'test',STRIPE_SECRET_KEY:'sk_live_fixture',STRIPE_WEBHOOK_SECRET:secret}),false);
  assert.equal(stripeSandboxEnabled({ACS_PAYMENT_MODE:'test',STRIPE_SECRET_KEY:'sk_test_fixture',STRIPE_WEBHOOK_SECRET:secret}),true);
  await assert.rejects(createStripeCheckout({}, {}, {}),/not available/);
});
test('signed test-mode notifications are accepted; stale, malformed and live notifications are rejected',async()=>{
  assert.equal((await verifiedStripeEvent(raw,sign(raw),secret,now)).id,'evt_fixture');
  await assert.rejects(verifiedStripeEvent(raw,sign(raw,now/1000-301),secret,now),/Invalid webhook/);
  await assert.rejects(verifiedStripeEvent(raw,'',secret,now),/Invalid webhook/);
  const live=JSON.stringify({id:'evt_fixture',type:'checkout.session.completed',livemode:true});
  await assert.rejects(verifiedStripeEvent(live,sign(live),secret,now),/Invalid sandbox/);
});

test('provider client restricts operations to approved payment-service endpoints',async t=>{
  const env={ACS_PAYMENT_MODE:'test',STRIPE_SECRET_KEY:'sk_test_fixture',STRIPE_WEBHOOK_SECRET:secret};
  let calls=0;t.mock.method(globalThis,'fetch',async()=>{calls++;return Response.json({ok:true});});
  await assert.rejects(stripeSandboxRequest(env,'payouts',{method:'POST'}),/not permitted/);
  await assert.rejects(stripeSandboxRequest(env,'billing_portal/configurations',{method:'POST'}),/not permitted/);
  await assert.rejects(stripeSandboxRequest(env,'accounts/acct_fixture',{method:'POST'}),/not permitted/);
  assert.equal(calls,0);
  await stripeSandboxRequest(env,'payouts?limit=20');assert.equal(calls,1);
});

import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {paymentSandboxRoute,stripeWebhook} from '../worker/stripe-payments.js';

test('sandbox order creation, ownership, idempotent checkout and webhook settlement',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(await readFile('drizzle/0097_payment_foundation.sql','utf8'));
  const prepare=(sql,args=[])=>{
    const execute=()=>({meta:db.prepare(sql).run(...args)});
    return {bind:(...values)=>prepare(sql,values),execute,run:async()=>execute(),first:async()=>db.prepare(sql).get(...args)??null,all:async()=>({results:db.prepare(sql).all(...args)})};
  };
  const env={ACS_PAYMENT_MODE:'test',STRIPE_SECRET_KEY:'sk_test_fixture',STRIPE_WEBHOOK_SECRET:secret,DB:{prepare,batch:async statements=>{
    db.exec('BEGIN');try{const result=statements.map(s=>s.execute());db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}
  }}};
  const orderId=crypto.randomUUID(),identity={admin:true,email:'admin@example.test',userId:'owner'},other={...identity,userId:'other'};
  const request=(who,id,body)=>paymentSandboxRoute(new Request('https://example.test/api/payments/'+(id??''),body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{}),env,who,id);
  assert.deepEqual(await (await request({admin:false},'availability')).json(),{enabled:false});
  await assert.rejects(request({admin:false},'checkout',{id:orderId,amountCents:1000}),/restricted/);
  let calls=0;
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    calls++;assert.equal(url,'https://api.stripe.com/v1/checkout/sessions');assert.equal(init.headers['Idempotency-Key'],'acs-order-'+orderId);assert.equal(init.body.get('line_items[0][price_data][unit_amount]'),'1000');assert.equal(init.body.get('allowed_payment_method_types[0]'),'card');assert.equal(init.headers['Stripe-Version'],'2026-09-30.endive');
    return Response.json({livemode:false,id:'cs_test_fixture',url:'https://checkout.stripe.com/test'});
  });
  const body={id:orderId,amountCents:1000};
  await request(identity,'checkout',body);await request(identity,'checkout',body);
  assert.equal(calls,2);assert.equal(db.prepare('SELECT COUNT(*) n FROM payment_orders').get().n,1);
  await assert.rejects(request(other,'checkout',body),/cannot be resumed/);
  await assert.rejects(request(identity,'checkout',{...body,amountCents:2000}),/cannot be resumed/);
  assert.deepEqual(await (await request(other)).json(),{orders:[]});
  const settle=async(type,id)=>{
    const event=JSON.stringify({id,type,livemode:false,data:{object:{id:'cs_test_fixture',metadata:{acs_order_id:orderId},livemode:false,mode:'payment',client_reference_id:orderId,amount_total:1000,currency:'usd',payment_status:'paid',payment_intent:'pi_test_fixture'}}});
    return stripeWebhook(new Request('https://example.test/api/payments/webhook',{method:'POST',headers:{'Stripe-Signature':sign(event,Math.floor(Date.now()/1000))},body:event}),env);
  };
  await settle('checkout.session.completed','evt_paid');await settle('checkout.session.completed','evt_paid');await settle('checkout.session.expired','evt_expired');
  assert.equal((await (await request(identity)).json()).orders[0].status,'paid');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM payment_webhook_events').get().n,2);
  await assert.rejects(request(identity,'checkout',body),/cannot be resumed/);
});

import {readdir} from 'node:fs/promises';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import worker from '../worker/index.js';
test('paid events reserve capacity, reject ordinary RSVP, confirm via signed webhook, and refund atomically',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');
  for(const name of (await readdir('drizzle')).filter(x=>x.endsWith('.sql')).sort())db.exec(await readFile('drizzle/'+name,'utf8'));
  const prepare=(sql,args=[])=>{const execute=()=>({meta:db.prepare(sql).run(...args)});return {bind:(...values)=>prepare(sql,values),execute,run:async()=>execute(),first:async()=>db.prepare(sql).get(...args)??null,all:async()=>({results:db.prepare(sql).all(...args)})};};
  const env={ACS_SESSION_SECRET:'fixture',ACS_PAYMENT_MODE:'test',STRIPE_SECRET_KEY:'sk_test_fixture',STRIPE_WEBHOOK_SECRET:secret,DB:{prepare,batch:async statements=>{db.exec('BEGIN');try{const result=statements.map(s=>s.execute());db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}}}};
  function user(role){const id=randomUUID(),token=randomBytes(32).toString('base64url');db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,id+'@example.test','salt','hash');db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('base64url'),id,Date.now()+3600000);if(role==='admin')db.prepare('INSERT INTO media_admins VALUES (?)').run(id);else if(role)db.prepare('INSERT INTO account_roles VALUES (?,?)').run(id,role);return {id,token};}
  const admin=user('admin'),manager=user('events_manager'),a=user(),b=user();
  const request=(who,path,method='GET',body)=>{if(who?.token){const hash=createHash('sha256').update(who.token).digest('base64url');db.prepare('INSERT OR REPLACE INTO payment_step_up(token_hash,user_id,expires) SELECT token_hash,user_id,? FROM account_sessions WHERE token_hash=?').run(Date.now()+600000,hash);}return worker.fetch(new Request('https://example.test/api/'+path,{method,headers:{...(who?{cookie:'acs_account='+who.token}:{}),...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined}),env,{waitUntil(){}});};
  async function expectStatus(response,status){const r=await response;assert.equal(r.status,status,await r.clone().text());return r.json();}
  const q=randomUUID();const {id}=await expectStatus(request(manager,'events','POST',{title:'Paid conference',starts:Date.now()+86400000,published:false,rsvpQuestions:[{id:q,label:'Meal preference',type:'multiple_choice',options:['Standard','Vegan'],allowOther:true,required:true}]}),200);const path='events/'+id;
  const settings=await expectStatus(request(manager,path+'/payment-settings'),200);assert.equal(settings.editable,true);
  await expectStatus(request(a,path+'/payment-settings','PUT',{amountCents:2500,capacity:1,revision:settings.revision}),403);
  await expectStatus(request(manager,path+'/payment-settings','PUT',{amountCents:2500,capacity:1,revision:settings.revision}),200);
  await expectStatus(request(manager,path+'/payment-settings','PUT',{amountCents:2600,capacity:2,revision:settings.revision}),409);
  await expectStatus(request(manager,path+'/publish','POST'),200);
  const detail=await expectStatus(request(a,path),200);assert.equal(detail.event.paymentAmountCents,2500);
  await expectStatus(request(a,path,'POST',{response:'going'}),409);
  const form=await expectStatus(request(a,path+'/rsvp'),200);const data={formVersion:form.formVersion,answers:{[q]:{other:'Vegetarian'}},amountCents:2500};
  await expectStatus(request(null,path+'/paid-registration','POST',data),401);
  await expectStatus(request(a,path+'/paid-registration','POST',{...data,amountCents:2000}),409);
  let created=0;const sessions=new Map();
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    if(url.endsWith('/checkout/sessions')){created++;const id=init.body.get('client_reference_id'),session={livemode:false,id:'cs_test_'+id.replaceAll('-',''),client_reference_id:id,amount_total:Number(init.body.get('line_items[0][price_data][unit_amount]')),currency:'usd',status:'open',payment_status:'unpaid',mode:'payment',metadata:{acs_order_id:id},url:'https://checkout.stripe.com/test'};sessions.set(session.id,session);return Response.json(session);}
    if(url.endsWith('/expire')){const id=url.split('/').at(-2);const session=sessions.get(id);session.status='expired';return Response.json(session);}
    if(url.includes('/checkout/sessions/'))return Response.json(sessions.get(url.split('/').at(-1)));
    if(url.includes('/payment_intents/')){const id=decodeURIComponent(url.split('/').at(-1).split('?')[0]);return Response.json({id,livemode:false,amount_received:2500,currency:'usd',latest_charge:{livemode:false,payment_intent:id,receipt_url:'https://pay.stripe.com/receipts/test'}});}
    if(url.endsWith('/refunds')){const id=init.body.get('metadata[acs_event_order_id]');return Response.json({id:'re_test_'+id,metadata:{acs_event_order_id:id},amount:Number(init.body.get('amount')),currency:'usd',payment_intent:init.body.get('payment_intent'),status:'succeeded'});}
    throw Error('Unexpected network request');
  });
  await expectStatus(request(a,path+'/paid-registration','POST',data),200);await expectStatus(request(a,path+'/paid-registration','POST',data),200);assert.equal(created,1);
  assert.match((await expectStatus(request(b,path+'/paid-registration','POST',data),409)).error,/sold out/);
  assert.equal((await expectStatus(request(b,path+'/rsvp'),200)).paymentRemaining,0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM hub_event_rsvps WHERE event_id=?').get(id).n,0);
  await expectStatus(request(a,path+'/cancel-registration','POST'),200);
  await expectStatus(request(b,path+'/paid-registration','POST',data),200);
  const order=db.prepare("SELECT * FROM payment_orders WHERE owner_id=? AND status='pending'").get(b.id);assert.equal(order.amount_cents,2500);
  const session=sessions.get(order.stripe_session_id);session.status='complete';session.payment_status='paid';session.payment_intent='pi_test_'+order.id;
  const raw=JSON.stringify({id:'evt_event_paid',type:'checkout.session.completed',livemode:false,data:{object:session}});
  const deliver=()=>stripeWebhook(new Request('https://example.test/api/payments/webhook',{method:'POST',headers:{'Stripe-Signature':sign(raw,Math.floor(Date.now()/1000))},body:raw}),env);
  await deliver();await deliver();
  const rsvp=db.prepare('SELECT * FROM hub_event_rsvps WHERE event_id=? AND user_id=?').get(id,b.id);assert.equal(rsvp.response,'going');assert.deepEqual(JSON.parse(rsvp.answers)[0].answer,{other:'Vegetarian'});
  assert.equal((await expectStatus(request(b,path+'/rsvp'),200)).registration.status,'paid');
  await expectStatus(request(a,path+'/payment-receipt'),404);
  assert.equal((await expectStatus(request(b,path+'/payment-receipt'),200)).url,'https://pay.stripe.com/receipts/test');
  await expectStatus(request(manager,path,'DELETE'),409);
  await expectStatus(request(a,path+'/paid-registration','POST',data),409);
  await expectStatus(request(b,path+'/request-refund','POST'),200);
  await expectStatus(request(manager,path+'/issue-refund','POST',{orderId:order.id}),403);
  db.prepare("INSERT INTO account_roles VALUES (?,'finance_manager')").run(b.id);
  await expectStatus(request(b,path+'/issue-refund','POST',{orderId:order.id}),403);
  await expectStatus(request(admin,path+'/issue-refund','POST',{orderId:order.id}),200);
  assert.equal(db.prepare('SELECT status FROM payment_orders WHERE id=?').get(order.id).status,'refunded');assert.equal(db.prepare('SELECT COUNT(*) n FROM hub_event_rsvps WHERE event_id=?').get(id).n,0);
  await deliver();assert.equal(db.prepare('SELECT COUNT(*) n FROM hub_event_rsvps WHERE event_id=?').get(id).n,0);
  await expectStatus(request(a,path+'/paid-registration','POST',data),200);
  assert.equal((await expectStatus(request(manager,path+'/payment-review'),200)).registrations.length,3);
  const nextOrder=db.prepare("SELECT * FROM payment_orders WHERE owner_id=? AND status='pending' AND reference_id=?").get(a.id,id);
  const nextSession=sessions.get(nextOrder.stripe_session_id);nextSession.status='complete';nextSession.payment_status='paid';nextSession.payment_intent='pi_recovery';
  db.prepare('UPDATE payment_orders SET created_at=? WHERE id=?').run(Date.now()-7200000,nextOrder.id);
  await expectStatus(request(manager,'finance/recovery'),403);
  assert.equal((await expectStatus(request(admin,'finance/recovery','POST',{id:nextOrder.id}),200)).state,'settled');
  assert.equal(db.prepare('SELECT status FROM payment_orders WHERE id=?').get(nextOrder.id).status,'paid');
  assert.equal(db.prepare("SELECT count(*) n FROM notification_inbox WHERE user_id=? AND id=?").get(a.id,'payment:paid:'+nextOrder.id).n,1);
  const refundEvent=async(amount,key)=>{const raw=JSON.stringify({id:key,type:'charge.refunded',livemode:false,data:{object:{livemode:false,payment_intent:'pi_recovery',currency:'usd',amount:2500,amount_refunded:amount}}});return stripeWebhook(new Request('https://example.test/api/payments/webhook',{method:'POST',headers:{'Stripe-Signature':sign(raw,Math.floor(Date.now()/1000))},body:raw}),env);};
  await refundEvent(500,'evt_external_half');await refundEvent(500,'evt_external_half');
  assert.equal(db.prepare('SELECT refunded_cents FROM event_external_refunds WHERE order_id=?').get(nextOrder.id).refunded_cents,500);
  assert.equal((await expectStatus(request(a,path+'/rsvp'),200)).registration.externalRefunded,500);
  await expectStatus(request(manager,path+'/review-external-refund','POST',{orderId:nextOrder.id,refundedCents:500}),403);
  await expectStatus(request(admin,path+'/review-external-refund','POST',{orderId:nextOrder.id,refundedCents:500}),200);
  assert.equal(db.prepare('SELECT status FROM payment_orders WHERE id=?').get(nextOrder.id).status,'paid');
  await refundEvent(2500,'evt_external_full');await refundEvent(500,'evt_external_old');
  await expectStatus(request(admin,path+'/review-external-refund','POST',{orderId:nextOrder.id,refundedCents:500}),409);
  await expectStatus(request(admin,path+'/review-external-refund','POST',{orderId:nextOrder.id,refundedCents:2500}),200);
  assert.equal(db.prepare('SELECT status FROM payment_orders WHERE id=?').get(nextOrder.id).status,'refunded');
  assert.equal(db.prepare("SELECT sum(amount_cents) n FROM payment_activity WHERE order_id=? AND kind='refund'").get(nextOrder.id).n,2500);
  assert.equal(db.prepare('SELECT count(*) n FROM hub_event_rsvps WHERE event_id=? AND user_id=?').get(id,a.id).n,0);
  assert.equal((await expectStatus(request(admin,'finance/activity'),200)).activity.filter(r=>r.order_id===nextOrder.id).length,3);
  await expectStatus(request(a,'finance/activity'),403);
  assert.equal((await expectStatus(request(admin,'finance/integrity'),200)).verified,true);


  // The richer pricing options reserve discount uses and distinguish manual
  // payments from Stripe receipts and zero-dollar scholarship approvals.
  const {id:optionsId}=await expectStatus(request(manager,'events','POST',{title:'Pricing options',starts:Date.now()+86400000,published:false}),200);
  const opts='events/'+optionsId,initial=await expectStatus(request(manager,opts+'/payment-settings'),200);
  await expectStatus(request(manager,opts+'/payment-settings','PUT',{amountCents:3000,capacity:4,revision:initial.revision,earlyAmountCents:2000,earlyUntil:Date.now()+3600000,discountCodes:[{code:'STUDENT5',amountOffCents:500,maxUses:1}],allowCashCheck:true,allowWaiver:true,refundPolicy:'Full refunds by request.'}),200);
  await expectStatus(request(manager,opts+'/publish','POST'),200);
  const optionsForm=await expectStatus(request(a,opts+'/rsvp'),200);
  assert.equal(optionsForm.paymentAmountCents,2000);assert.equal(optionsForm.paymentRegularCents,3000);assert.equal(optionsForm.paymentAllowCashCheck,true);assert.equal(optionsForm.paymentAllowWaiver,true);assert.equal(optionsForm.paymentRefundPolicy,'Full refunds by request.');
  const quote=method=>({method,code:'student5'}),submit=(method,amountCents,code='')=>({formVersion:optionsForm.formVersion,answers:{},amountCents,method,code});
  const discounted=await expectStatus(request(a,opts+'/payment-quote','POST',quote('cash')),200);assert.equal(discounted.amountCents,1500);assert.equal(discounted.discountCents,500);
  assert.equal((await expectStatus(request(a,opts+'/paid-registration','POST',submit('cash',1500,'student5')),200)).manualPending,true);
  await expectStatus(request(b,opts+'/payment-quote','POST',quote('check')),409);
  const cash=db.prepare("SELECT * FROM payment_orders WHERE reference_id=? AND owner_id=? AND status='pending'").get(optionsId,a.id);
  await expectStatus(request(a,opts+'/confirm-manual','POST',{orderId:cash.id}),403);
  await expectStatus(request(manager,opts+'/confirm-manual','POST',{orderId:cash.id}),200);
  assert.equal((await expectStatus(request(a,opts+'/rsvp'),200)).registration.method,'cash');
  assert.equal((await expectStatus(request(manager,opts+'/payment-review'),200)).registrations[0].received_cents,1500);
  await expectStatus(request(a,opts+'/payment-receipt'),404);
  await expectStatus(request(a,opts+'/request-refund','POST'),200);
  await expectStatus(request(admin,opts+'/issue-refund','POST',{orderId:cash.id}),200);
  assert.equal((await expectStatus(request(a,opts+'/rsvp'),200)).registration.status,'refunded');
  await expectStatus(request(b,opts+'/paid-registration','POST',submit('check',1500,'STUDENT5')),200);
  // Simulate crossing the early-bird cutoff, without editing a real event.
  db.prepare('UPDATE paid_event_settings SET early_until=? WHERE event_id=?').run(Date.now()-1000,optionsId);
  assert.equal((await expectStatus(request(b,opts+'/rsvp'),200)).registration.amountCents,1500);
  assert.equal((await expectStatus(request(a,opts+'/payment-quote','POST',{method:'stripe'}),200)).amountCents,3000);
  await expectStatus(request(b,opts+'/cancel-registration','POST'),200);
  assert.equal((await expectStatus(request(a,opts+'/payment-quote','POST',quote('check')),200)).amountCents,2500);
  await expectStatus(request(b,opts+'/payment-quote','POST',{method:'waiver',code:'STUDENT5'}),400);
  await expectStatus(request(b,opts+'/paid-registration','POST',submit('waiver',3000)),200);
  const waiver=db.prepare("SELECT * FROM payment_orders WHERE reference_id=? AND owner_id=? AND status='pending'").get(optionsId,b.id);
  await expectStatus(request(manager,opts+'/confirm-manual','POST',{orderId:waiver.id}),403);
  await expectStatus(request(admin,opts+'/confirm-manual','POST',{orderId:waiver.id}),200);
  const reviewed=(await expectStatus(request(manager,opts+'/payment-review'),200)).registrations.find(x=>x.id===waiver.id);
  assert.equal(reviewed.status,'paid');assert.equal(reviewed.method,'waiver');assert.equal(reviewed.received_cents,0);assert.equal(reviewed.manual_actor,admin.id);
  assert.equal(db.prepare('SELECT response FROM hub_event_rsvps WHERE event_id=? AND user_id=?').get(optionsId,b.id).response,'going');
  assert.equal(created,3); // no manual request or resolution opens Stripe Checkout
});
