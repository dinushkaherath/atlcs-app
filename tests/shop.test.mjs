import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile,readdir} from 'node:fs/promises';
import {createHash,createHmac,randomBytes,randomUUID} from 'node:crypto';
import worker from '../worker/index.js';
const secret='whsec_shop_fixture';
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
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jH9sAAAAASUVORK5CYII=';
test('shop cart reserves stock atomically, settles once, tracks pickup and restores stock only on approved refund',async t=>{
  const {db,env,user,route,webhook,expectStatus}=await fixture(t),admin=user(true),a=user(),b=user();
  const v1=randomUUID(),v2=randomUUID();const product={title:'ACS shirt',description:'Test only',pickupDetails:'Pickup at meeting',active:false,photo:png,photoAlt:'Test shirt',variants:[{id:v1,size:'M',color:'Black',priceCents:2000,stock:1,active:true},{id:v2,size:'L',color:'Blue',priceCents:2200,stock:2,active:true}]};
  const {id}=await expectStatus(route(admin,'shop/products','POST',product),200);
  assert.equal((await expectStatus(route(a,'shop'),200)).products.length,0);
  assert.equal((await route(a,'shop/photos/'+id)).status,404);assert.equal((await route(admin,'shop/photos/'+id)).status,200);
  await expectStatus(route(a,'shop/products','POST',product),403);
  await expectStatus(route(admin,'shop/products/'+id,'PUT',{...product,revision:1,active:true}),200);
  assert.equal((await route(a,'shop/photos/'+id)).status,200);
  await expectStatus(route(admin,'shop/products/'+id,'PUT',{...product,revision:1,active:true}),409);
  await expectStatus(route(null,'shop/quote','POST',{cart:[{variantId:v1,quantity:1}]}),401);
  const requested=[{variantId:v1,quantity:1},{variantId:v2,quantity:2}];const quote=await expectStatus(route(a,'shop/quote','POST',{cart:requested}),200);assert.equal(quote.totalCents,6400);
  const cart=quote.lines.map(l=>({variantId:l.variant_id,quantity:l.quantity,unitCents:l.unit_cents}));
  const body={id:randomUUID(),cart,totalCents:6400};await expectStatus(route(a,'shop/checkout','POST',{...body,totalCents:6000}),409);
  const sessions=new Map();let created=0;
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    if(url.endsWith('/checkout/sessions')){created++;const id=init.body.get('client_reference_id');assert.equal(init.body.get('payment_intent_data[metadata][acs_shop_order_id]'),id);let amount=0;for(let i=0;init.body.has(`line_items[${i}][quantity]`);i++)amount+=Number(init.body.get(`line_items[${i}][quantity]`))*Number(init.body.get(`line_items[${i}][price_data][unit_amount]`));const s={id:'cs_test_'+id,livemode:false,mode:'payment',client_reference_id:id,metadata:{acs_order_id:id},amount_total:amount,currency:'usd',status:'open',payment_status:'unpaid',url:'https://checkout.stripe.com/test'};sessions.set(s.id,s);return Response.json(s);}
    if(url.endsWith('/expire')){const id=url.split('/').at(-2);const s=sessions.get(id);s.status='expired';return Response.json(s);}
    if(url.includes('/checkout/sessions/'))return Response.json(sessions.get(url.split('/').at(-1)));
    if(url.endsWith('/refunds')){const id=init.body.get('metadata[acs_shop_order_id]');return Response.json({id:'re_'+id,metadata:{acs_shop_order_id:id},amount:Number(init.body.get('amount')),currency:'usd',payment_intent:init.body.get('payment_intent'),status:'succeeded'});}
    if(url.includes('/payment_intents/')){const id=decodeURIComponent(url.split('/').at(-1).split('?')[0]);return Response.json({id,livemode:false,amount_received:6400,currency:'usd',latest_charge:{livemode:false,payment_intent:id,receipt_url:'https://pay.stripe.com/receipts/test'}});}
    throw Error('Unexpected Stripe request '+url);
  });
  await expectStatus(route(a,'shop/checkout','POST',body),200);await expectStatus(route(a,'shop/checkout','POST',{...body,id:randomUUID()}),200);assert.equal(created,1);
  assert.throws(()=>db.prepare('DELETE FROM accounts WHERE user_id=?').run(a.id),/Resolve outstanding shop orders/);
  assert.equal((await expectStatus(route(b,'shop'),200)).products[0].variants.find(v=>v.id===v1).available,0);
  await expectStatus(route(b,'shop/checkout','POST',{...body,id:randomUUID()}),409);
  await expectStatus(route(b,'shop/'+body.id+'/resume','POST'),404);
  await expectStatus(route(a,'shop/'+body.id+'/fulfillment','POST',{state:'ready',revision:1}),403);
  const current=(await expectStatus(route(admin,'shop/products'),200)).products[0];
  await expectStatus(route(admin,'shop/products/'+id,'PUT',{...product,active:true,revision:current.revision,variants:product.variants.map(v=>({...v,stock:0}))}),409);
  await expectStatus(route(a,'shop/'+body.id+'/cancel','POST'),200);
  const final={...body,id:randomUUID()};await expectStatus(route(b,'shop/checkout','POST',final),200);
  const s=sessions.get('cs_test_'+final.id);assert.equal(s.amount_total,6400);s.status='complete';s.payment_status='paid';s.payment_intent='pi_'+final.id;
  await expectStatus(webhook('checkout.session.completed',s,'evt_settle'),200);await expectStatus(webhook('checkout.session.completed',s,'evt_settle'),200);await expectStatus(webhook('checkout.session.completed',s,'evt_other_delivery'),200);
  assert.equal(db.prepare('SELECT stock_on_hand FROM shop_variants WHERE id=?').get(v1).stock_on_hand,0);assert.equal(db.prepare('SELECT stock_on_hand FROM shop_variants WHERE id=?').get(v2).stock_on_hand,0);
  let order=(await expectStatus(route(b,'shop/orders'),200)).orders[0];assert.equal(order.status,'paid');assert.equal(order.fulfillment,'awaiting_pickup');assert.equal(order.lines.length,2);
  assert.equal((await expectStatus(route(a,'shop/orders'),200)).orders.length,1);await expectStatus(route(a,'shop/'+final.id+'/receipt'),404);assert.equal((await expectStatus(route(b,'shop/'+final.id+'/receipt'),200)).url,'https://pay.stripe.com/receipts/test');
  await expectStatus(route(admin,'shop/'+final.id+'/fulfillment','POST',{state:'picked_up',revision:order.revision}),409);
  await expectStatus(route(admin,'shop/'+final.id+'/fulfillment','POST',{state:'ready',revision:order.revision}),200);
  await expectStatus(route(admin,'shop/'+final.id+'/fulfillment','POST',{state:'picked_up',revision:order.revision}),409);
  order=(await expectStatus(route(b,'shop/orders'),200)).orders[0];await expectStatus(route(admin,'shop/'+final.id+'/fulfillment','POST',{state:'picked_up',revision:order.revision}),200);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM shop_fulfillment_audit WHERE order_id=?').get(final.id).n,2);
  await expectStatus(route(b,'shop/'+final.id+'/request-refund','POST'),200);await expectStatus(route(b,'shop/'+final.id+'/issue-refund','POST',{restock:true}),403);
  db.prepare("INSERT INTO account_roles VALUES (?,'finance_manager')").run(b.id);
  await expectStatus(route(b,'shop/'+final.id+'/issue-refund','POST',{restock:true}),403);
  await expectStatus(route(admin,'shop/'+final.id+'/issue-refund','POST',{restock:true}),200);
  const refund={id:'re_'+final.id,metadata:{acs_shop_order_id:final.id},amount:6400,currency:'usd',payment_intent:s.payment_intent,status:'succeeded'};
  await expectStatus(webhook('refund.updated',refund),200);order=(await expectStatus(route(b,'shop/orders'),200)).orders[0];assert.equal(order.status,'refunded');assert.equal(order.refunded_cents,6400);assert.equal(order.fulfillment,'cancelled');
  assert.equal(db.prepare('SELECT stock_on_hand FROM shop_variants WHERE id=?').get(v1).stock_on_hand,1);assert.equal(db.prepare('SELECT stock_on_hand FROM shop_variants WHERE id=?').get(v2).stock_on_hand,2);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM shop_inventory_audit WHERE order_id=? AND reason='verified refund return'").get(final.id).n,2);
  const noRestock={...body,id:randomUUID()};await expectStatus(route(a,'shop/checkout','POST',noRestock),200);const another=sessions.get('cs_test_'+noRestock.id);another.status='complete';another.payment_status='paid';another.payment_intent='pi_'+noRestock.id;await expectStatus(webhook('checkout.session.completed',another),200);
  await expectStatus(route(a,'shop/'+noRestock.id+'/request-refund','POST'),200);await expectStatus(route(admin,'shop/'+noRestock.id+'/issue-refund','POST',{restock:false}),200);assert.equal(db.prepare('SELECT stock_on_hand FROM shop_variants WHERE id=?').get(v1).stock_on_hand,0);
  const externalVariant=randomUUID();await expectStatus(route(admin,'shop/products','POST',{title:'External refund',pickupDetails:'Test',active:true,variants:[{id:externalVariant,size:'',color:'',priceCents:1000,stock:1,active:true}]}),200);
  const external={id:randomUUID(),cart:[{variantId:externalVariant,quantity:1,unitCents:1000}],totalCents:1000};await expectStatus(route(a,'shop/checkout','POST',external),200);const outside=sessions.get('cs_test_'+external.id);outside.status='complete';outside.payment_status='paid';outside.payment_intent='pi_'+external.id;await expectStatus(webhook('checkout.session.completed',outside),200);
  await expectStatus(webhook('charge.refunded',{livemode:false,metadata:{acs_shop_order_id:external.id},payment_intent:outside.payment_intent,currency:'usd',amount:1000,amount_refunded:1000}),200);
  const externalOrder=(await expectStatus(route(admin,'shop/manage'),200)).orders.find(o=>o.id===external.id);assert.equal(externalOrder.status,'refunded');assert.equal(externalOrder.financial_review,1);assert.equal(externalOrder.fulfillment,'cancelled');assert.equal(db.prepare('SELECT stock_on_hand FROM shop_variants WHERE id=?').get(externalVariant).stock_on_hand,0);
  const preorderId=randomUUID();const {id:preorder}=await expectStatus(route(admin,'shop/products','POST',{title:'Preorder',pickupDetails:'Later',active:true,preorderUntil:Date.now()-1000,variants:[{id:preorderId,size:'',color:'',priceCents:1000,stock:3,active:true}]}),200);
  await expectStatus(route(a,'shop/quote','POST',{cart:[{variantId:preorderId,quantity:1}]}),409);
  assert.equal((await expectStatus(route(b,'shop/'+final.id+'/status'),200)).status,'refunded');
  env.ACS_PAYMENT_MODE='live';assert.deepEqual(await expectStatus(route(a,'shop'),200),{enabled:false});await expectStatus(route(a,'shop/orders'),503);
});
