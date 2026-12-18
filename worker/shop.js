import {RequestError} from './common.js';
import {json,payload,groupId,short} from './http.js';
import {requirePaymentStepUp,recheckPaymentAuthorization} from './payment-security.js';
import {requireManagement,canManage} from './roles.js';
import {readImageData} from './upload-validation.js';
import {stripeSandboxEnabled,acceptsNewPayments,requireNewPayments,createStripeCheckout,retrieveEventCheckout,expireEventCheckout,eventPaymentReceipt,stripeSandboxRequest} from './stripe-payments.js';
import {limitPaymentAttempts} from './paid-event-pricing.js';

const reserved=`COALESCE((SELECT SUM(l.quantity) FROM shop_order_lines l JOIN payment_orders o ON o.id=l.order_id WHERE l.variant_id=v.id AND o.status IN ('pending','review')),0)`;
const shopOrder=`SELECT o.*,s.fulfillment,s.revision,s.paid_at,s.ready_at,s.picked_up_at,s.refunded_cents,s.financial_review,f.status AS refund_status,f.restock FROM payment_orders o JOIN shop_orders s ON s.id=o.id LEFT JOIN shop_refunds f ON f.order_id=o.id`;
const nowSQL="CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4) AS INTEGER)";
function requireShop(env){if(!stripeSandboxEnabled(env))throw new RequestError('The shop is not available yet.',503);}
function method(request,expected){if(request.method!==expected)throw new RequestError('Use '+expected+' for this action.',405);}
function signedIn(identity){if(!identity.email)throw new RequestError('Sign in to place or manage an order.',401);}
const ownOrder=(db,identity,id)=>db.prepare(`${shopOrder} WHERE o.id=? AND o.owner_id=? AND o.purpose='merchandise'`).bind(id,identity.userId).first();
const lookupOrder=(db,id)=>db.prepare(`${shopOrder} WHERE o.id=? AND o.purpose='merchandise'`).bind(id).first();
const getLines=async(db,id)=>(await db.prepare('SELECT variant_id,product_title,size,color,pickup_details,preorder,unit_cents,quantity FROM shop_order_lines WHERE order_id=? ORDER BY variant_id').bind(id).all()).results;

async function catalog(db,manage=false){
  const {results:products}=await db.prepare(`SELECT id,title,description,active,preorder_until,pickup_details,photo_alt,photo_base64 IS NOT NULL AS has_photo,revision FROM shop_products ${manage?'':'WHERE active=1'} ORDER BY created_at,id LIMIT 501`).all();
  const {results:variants}=await db.prepare(`SELECT v.id,v.product_id,v.size,v.color,v.price_cents,v.active,MAX(0,v.stock_on_hand-${reserved}) AS available${manage?',v.stock_on_hand,'+reserved+' AS reserved':''} FROM shop_variants v JOIN shop_products p ON p.id=v.product_id ${manage?'':'WHERE p.active=1 AND v.active=1'} ORDER BY v.product_id,v.size,v.color`).all();
  const byProduct=new Map();for(const v of variants){if(!byProduct.has(v.product_id))byProduct.set(v.product_id,[]);byProduct.get(v.product_id).push(v);}
  return products.map(({has_photo,...p})=>({...p,active:Boolean(p.active),photo:has_photo?'/api/shop/photos/'+p.id+'?v='+p.revision:null,variants:byProduct.get(p.id)??[]}));
}
async function productPhoto(request,env,identity,id){
  if(!groupId.test(id??'')||!['GET','HEAD'].includes(request.method))throw new RequestError('Product photo not found.',404);
  const item=await env.DB.prepare('SELECT photo_mime,photo_base64,active FROM shop_products WHERE id=?').bind(id).first();
  if(!item?.photo_base64||(!item.active&&!canManage(identity,'shop')))throw new RequestError('Product photo not found.',404);
  const bytes=request.method==='HEAD'?null:Uint8Array.from(atob(item.photo_base64),c=>c.charCodeAt(0));
  return new Response(bytes,{headers:{'Content-Type':item.photo_mime,'Cache-Control':'private, no-store','Content-Security-Policy':"default-src 'none'",'X-Content-Type-Options':'nosniff'}});
}
function productFields(body){
  const title=short(body.title,120),description=short(body.description,2000),pickupDetails=short(body.pickupDetails,600),preorderUntil=body.preorderUntil??null,photoAlt=short(body.photoAlt,300);
  if(!title||typeof body.active!=='boolean'||!pickupDetails||preorderUntil!==null&&(!Number.isSafeInteger(preorderUntil)||preorderUntil<0||preorderUntil>Date.now()+31536000000))throw new RequestError('Enter a product name, pickup instructions and valid preorder deadline.');
  if(!Array.isArray(body.variants)||body.variants.length<1||body.variants.length>40)throw new RequestError('Provide 1 to 40 product variants.');
  const keys=new Set(),ids=new Set();
  const variants=body.variants.map(v=>{const id=v.id??crypto.randomUUID(),size=short(v.size,40),color=short(v.color,40),key=size.toLowerCase()+'\0'+color.toLowerCase();
    if(!groupId.test(id)||ids.has(id)||keys.has(key)||!Number.isSafeInteger(v.priceCents)||v.priceCents<50||v.priceCents>1000000||!Number.isSafeInteger(v.stock)||v.stock<0||v.stock>100000||typeof v.active!=='boolean')throw new RequestError('Use unique variants, valid prices and nonnegative inventory.');
    ids.add(id);keys.add(key);return {id,size,color,price:v.priceCents,stock:v.stock,active:Number(v.active)};});
  if(body.active&&!variants.some(v=>v.active))throw new RequestError('Publish at least one available variant.');
  return {title,description,pickupDetails,preorderUntil,photoAlt,active:Number(body.active),variants};
}
async function manageProducts(request,env,identity,id){
  await requirePaymentStepUp(env,identity,'shop','shop:products',id??'');const db=env.DB;
  if(!id&&request.method==='GET')return json({products:await catalog(db,true)});
  if(id&&!groupId.test(id)||!['POST','PUT'].includes(request.method)||Boolean(id)!==(request.method==='PUT'))throw new RequestError('Product endpoint not found.',404);
  const body=await payload(request,450000),f=productFields(body),photo=await readImageData(body.photo),token=crypto.randomUUID(),now=Date.now(),productId=id??crypto.randomUUID();
  const existing=id?await db.prepare('SELECT revision FROM shop_products WHERE id=?').bind(id).first():null;
  if(id&&(!existing||existing.revision!==body.revision))throw new RequestError('Product changed. Reopen it to review the current inventory.',409);
  if(!id&&(await db.prepare('SELECT COUNT(*) AS count FROM shop_products').first()).count>=500)throw new RequestError('Product limit reached.',409);
  // Existing variants cannot be deleted or reused by a different product. Keep
  // them and mark unavailable to preserve order history and reservations.
  const {results:prior}=id?await db.prepare('SELECT id,size,color,stock_on_hand FROM shop_variants WHERE product_id=?').bind(id).all():{results:[]};
  const variantIds=f.variants.map(v=>v.id),priorMap=new Map(prior.map(v=>[v.id,v]));
  if(prior.some(v=>!variantIds.includes(v.id)))throw new RequestError('Keep existing variants and turn off availability instead of deleting them.');
  // A variant's size/color identity is frozen. New sizes/colors get new IDs.
  if(prior.some(v=>{const next=f.variants.find(item=>item.id===v.id);return next.size!==v.size||next.color!==v.color;}))throw new RequestError('Existing sizes and colors cannot be renamed. Add another variant and turn off the old one.');
  const first=id?db.prepare(`UPDATE shop_products SET title=?,description=?,active=?,preorder_until=?,pickup_details=?,photo_alt=?,photo_mime=CASE WHEN ? THEN ? ELSE photo_mime END,photo_base64=CASE WHEN ? THEN ? ELSE photo_base64 END,edit_token=?,revision=revision+1 WHERE id=? AND revision=?`)
    .bind(f.title,f.description,f.active,f.preorderUntil,f.pickupDetails,f.photoAlt,Number(photo!==undefined),photo?.mime??null,Number(photo!==undefined),photo?.encoded??null,token,id,body.revision):
    db.prepare('INSERT INTO shop_products(id,title,description,active,preorder_until,pickup_details,photo_mime,photo_base64,photo_alt,edit_token,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').bind(productId,f.title,f.description,f.active,f.preorderUntil,f.pickupDetails,photo?.mime??null,photo?.encoded??null,f.photoAlt,token,now);
  const editGuard='EXISTS(SELECT 1 FROM shop_products WHERE id=? AND edit_token=?)';
  const statements=[first];
  for(const v of f.variants){
    const old=priorMap.get(v.id);
    if(old){statements.push(db.prepare(`INSERT INTO shop_inventory_audit(variant_id,actor_id,delta,reason,created_at) SELECT id,?,?-stock_on_hand,'manager adjustment',? FROM shop_variants WHERE id=? AND stock_on_hand<>? AND ${editGuard}`).bind(identity.userId,v.stock,now,v.id,v.stock,productId,token));
      statements.push(db.prepare(`UPDATE shop_variants SET price_cents=?,stock_on_hand=?,active=? WHERE id=? AND product_id=? AND ${editGuard}`).bind(v.price,v.stock,v.active,v.id,productId,productId,token));
    }else{statements.push(db.prepare(`INSERT INTO shop_variants(id,product_id,size,color,price_cents,stock_on_hand,active) SELECT ?,?,?,?,?,?,? WHERE ${editGuard}`).bind(v.id,productId,v.size,v.color,v.price,v.stock,v.active,productId,token));
      statements.push(db.prepare(`INSERT INTO shop_inventory_audit(variant_id,actor_id,delta,reason,created_at) SELECT ?,?,?,'initial stock',? WHERE ?<>0 AND ${editGuard}`).bind(v.id,identity.userId,v.stock,now,v.stock,productId,token));}
  }
  try{const [result]=await db.batch(statements);if(!result.meta.changes)throw new RequestError('Product changed. Reopen it to review inventory.',409);}
  catch(error){if(String(error.message).includes('Stock cannot be below reserved units'))throw new RequestError('Inventory cannot be less than reserved checkout units.',409);if(String(error.message).includes('UNIQUE constraint'))throw new RequestError('Variant already exists. Review the product.',409);throw error;}
  return json({id:productId});
}
function validateCart(input,withPrice=false){
  if(!Array.isArray(input)||!input.length||input.length>20)throw new RequestError('Choose 1 to 20 different items.');
  const seen=new Set();let quantity=0;
  const result=input.map(item=>{const {variantId,quantity:count,unitCents}=item??{};
    if(!groupId.test(variantId??'')||seen.has(variantId)||!Number.isSafeInteger(count)||count<1||count>20||withPrice&&(!Number.isSafeInteger(unitCents)||unitCents<50||unitCents>1000000))throw new RequestError('Choose valid quantities and current prices.');
    seen.add(variantId);quantity+=count;return {variantId,quantity:count,...(withPrice?{unitCents}:{})};});
  if(quantity>50)throw new RequestError('Choose up to 50 items per order.');
  return result.sort((a,b)=>a.variantId.localeCompare(b.variantId));
}
const cartCTE=`WITH requested AS (SELECT json_extract(value,'$.variantId') AS variant_id,json_extract(value,'$.quantity') AS quantity,json_extract(value,'$.unitCents') AS expected_unit FROM json_each(?)), available AS (
 SELECT v.id AS variant_id,p.id AS product_id,p.title AS product_title,v.size,v.color,p.pickup_details,p.preorder_until,v.price_cents AS unit_cents,r.quantity,r.expected_unit,MAX(0,v.stock_on_hand-${reserved}) AS available
 FROM requested r JOIN shop_variants v ON v.id=r.variant_id JOIN shop_products p ON p.id=v.product_id
 WHERE v.active=1 AND p.active=1 AND (p.preorder_until IS NULL OR p.preorder_until>${nowSQL}))`;
async function quoteCart(db,cart){
  const {results}=await db.prepare(`${cartCTE} SELECT * FROM available ORDER BY variant_id`).bind(JSON.stringify(cart)).all();
  if(results.length!==cart.length)throw new RequestError('An item is no longer available or its preorder ended. Review your cart.',409);
  if(results.some(r=>r.quantity>r.available))throw new RequestError('An item has insufficient stock. Review your cart quantities.',409);
  const total=results.reduce((sum,r)=>sum+r.unit_cents*r.quantity,0);
  if(!Number.isSafeInteger(total)||total<50||total>1000000)throw new RequestError('Order total must be between $0.50 and $10,000.');
  return {lines:results,totalCents:total};
}
async function openShopCheckout(request,env,order){
  if(order.status!=='pending'||order.fulfillment!=='pending')throw new RequestError('This checkout is no longer open.',409);
  if(!order.stripe_session_id&&Date.now()-order.created_at>1800000)throw new RequestError('Checkout requires reconciliation. Contact an administrator.',409);
  const lines=await getLines(env.DB,order.id),origin=new URL(request.url).origin;
  const lineItems=lines.map(l=>({title:'ACS TEST — '+l.product_title+([l.size,l.color].filter(Boolean).length?' ('+[l.size,l.color].filter(Boolean).join(', ')+')':''),unitCents:l.unit_cents,quantity:l.quantity}));
  const session=order.stripe_session_id?await retrieveEventCheckout(env,order):await createStripeCheckout(env,order,{title:'ACS TEST merchandise',successUrl:origin+'/#shop/orders',cancelUrl:origin+'/#shop/orders',expiresAt:Math.floor(order.created_at/1000)+3600,lineItems,shop:true});
  if(session.mode!=='payment'||session.status!=='open'||typeof session.url!=='string'||!session.url.startsWith('https://checkout.stripe.com/'))throw new RequestError('This checkout changed. Refresh your orders.',409);
  const result=await env.DB.prepare("UPDATE payment_orders SET stripe_session_id=?,updated_at=? WHERE id=? AND status='pending' AND (stripe_session_id IS NULL OR stripe_session_id=?)").bind(session.id,Date.now(),order.id,session.id).run();
  if(!result.meta.changes)throw new RequestError('Checkout changed. Refresh your orders.',409);
  return json({id:order.id,url:session.url});
}
async function startOrder(request,env,identity){
  requireNewPayments(env,'merchandise');
  method(request,'POST');signedIn(identity);const body=await payload(request),cart=validateCart(body.cart,true),id=body.id,total=body.totalCents;
  if(!groupId.test(id??'')||!Number.isSafeInteger(total)||total<50||total>1000000)throw new RequestError('Review the current cart total.');
  await limitPaymentAttempts(request,env.DB,identity);const db=env.DB,now=Date.now();
  const active=()=>db.prepare(`${shopOrder} WHERE o.owner_id=? AND s.fulfillment='pending' AND o.status='pending'`).bind(identity.userId).first();
  let order=await active();
  if(!order){
    const quote=await quoteCart(db,cart);
    if(quote.totalCents!==total||quote.lines.some(r=>r.unit_cents!==r.expected_unit))throw new RequestError('Prices changed. Review the cart again.',409);
    const data=JSON.stringify(cart);
    await db.batch([
      db.prepare(`${cartCTE} INSERT OR IGNORE INTO payment_orders(id,owner_id,purpose,reference_id,amount_cents,currency,created_at,updated_at)
        SELECT ?,?,'merchandise',?,?,'usd',?,? WHERE (SELECT COUNT(*) FROM available)=? AND NOT EXISTS(SELECT 1 FROM available WHERE quantity>available OR unit_cents<>expected_unit)
        AND (SELECT SUM(unit_cents*quantity) FROM available)=? AND EXISTS(SELECT 1 FROM account_sessions WHERE user_id=? AND token_hash=? AND expires>?)
        AND NOT EXISTS(SELECT 1 FROM shop_orders WHERE owner_id=? AND fulfillment='pending')`).bind(data,id,identity.userId,id,total,now,now,cart.length,total,identity.userId,identity.tokenHash??'',now,identity.userId),
      db.prepare(`INSERT INTO shop_orders(id,owner_id,created_at,updated_at) SELECT id,owner_id,?,? FROM payment_orders WHERE id=? AND purpose='merchandise' AND changes()>0`).bind(now,now,id),
      db.prepare(`${cartCTE} INSERT INTO shop_order_lines(order_id,variant_id,product_title,size,color,pickup_details,preorder,unit_cents,quantity)
        SELECT ?,variant_id,product_title,size,color,pickup_details,preorder_until IS NOT NULL,unit_cents,quantity FROM available WHERE changes()>0 AND EXISTS(SELECT 1 FROM shop_orders WHERE id=?)`).bind(data,id,id)
    ]);
    order=await active();
    if(!order){await quoteCart(db,cart);throw new RequestError('Cart changed. Review inventory and current pricing.',409);}
  }
  const lines=await getLines(db,order.id);
  if(order.amount_cents!==total||lines.length!==cart.length||lines.some((l,i)=>l.variant_id!==cart[i].variantId||l.quantity!==cart[i].quantity||l.unit_cents!==cart[i].unitCents))throw new RequestError('A different checkout is pending. Resume or cancel it from Orders before starting another.',409);
  return openShopCheckout(request,env,order);
}

async function orders(request,env,identity,manage=false){
  method(request,'GET');if(manage)await requirePaymentStepUp(env,identity,canManage(identity,'finance')?'finance':'shop','shop:orders');else signedIn(identity);
  const after=new URL(request.url).searchParams.get('after')??'';if(after&&!groupId.test(after))throw new RequestError('Invalid order page.');
  const db=env.DB;
  const {results}=await db.prepare(`SELECT o.id,o.status,o.amount_cents,o.created_at,s.fulfillment,s.revision,s.paid_at,s.ready_at,s.picked_up_at,s.refunded_cents,s.financial_review,f.status AS refund_status,f.restock${manage?',a.email,p.name,s.fulfillment_actor,(o.owner_id=?) AS isOwn':''}
    FROM payment_orders o JOIN shop_orders s ON s.id=o.id LEFT JOIN shop_refunds f ON f.order_id=o.id ${manage?'LEFT JOIN accounts a ON a.user_id=o.owner_id LEFT JOIN profiles p ON p.user_id=o.owner_id':''}
    WHERE o.purpose='merchandise' AND o.id>? ${manage?'':'AND o.owner_id=?'} ORDER BY o.id LIMIT 51`).bind(...(manage?[identity.userId]:[]),after,...(manage?[]:[identity.userId])).all();
  const more=results.length>50;if(more)results.pop();
  const ids=results.map(r=>r.id),lines=ids.length?(await db.prepare(`SELECT order_id,variant_id,product_title,size,color,pickup_details,preorder,unit_cents,quantity FROM shop_order_lines WHERE order_id IN (${ids.map(()=>'?').join(',')}) ORDER BY order_id,variant_id`).bind(...ids).all()).results:[];
  const byId=new Map();for(const line of lines){if(!byId.has(line.order_id))byId.set(line.order_id,[]);byId.get(line.order_id).push(line);}
  return json({orders:results.map(r=>({...r,lines:byId.get(r.id)??[]})),next:more?results.at(-1).id:null});
}
async function cancelOrder(env,order){
  if(order.status!=='pending'||order.fulfillment!=='pending'||!order.stripe_session_id)throw new RequestError('No open checkout can be cancelled.',409);
  await expireEventCheckout(env,order);
  await env.DB.prepare("UPDATE shop_orders SET fulfillment='cancelled',revision=revision+1,updated_at=? WHERE id=? AND fulfillment='pending' AND EXISTS(SELECT 1 FROM payment_orders WHERE id=? AND status='expired')").bind(Date.now(),order.id,order.id).run();
  return json({ok:true});
}
async function requestRefund(env,identity,order){
  if(order.status!=='paid'||order.financial_review||order.refunded_cents)throw new RequestError('Contact an administrator to review this payment.',409);
  const now=Date.now();const [result]=await env.DB.batch([env.DB.prepare(`INSERT OR IGNORE INTO shop_refunds(order_id,status,requested_at,updated_at)
    SELECT o.id,'requested',?,? FROM payment_orders o JOIN shop_orders s ON s.id=o.id WHERE o.id=? AND o.owner_id=? AND o.status='paid' AND s.financial_review=0 AND s.refunded_cents=0`).bind(now,now,order.id,identity.userId),env.DB.prepare('UPDATE shop_orders SET revision=revision+1,updated_at=? WHERE id=? AND changes()>0').bind(now,order.id)]);
  if(!result.meta.changes)throw new RequestError('A refund is already requested or the payment changed.',409);return json({ok:true});
}
async function fulfillment(request,env,identity,order){
  requireManagement(identity,'shop');const {state,revision}=await payload(request);
  if(!['ready','picked_up'].includes(state)||!Number.isSafeInteger(revision))throw new RequestError('Choose the next fulfillment state.');
  const previous=state==='ready'?'awaiting_pickup':'ready',now=Date.now();
  const [result]=await env.DB.batch([env.DB.prepare(`UPDATE shop_orders SET fulfillment=?,revision=revision+1,fulfillment_actor=?,updated_at=?,${state==='ready'?'ready_at':'picked_up_at'}=? WHERE id=? AND revision=? AND fulfillment=? AND financial_review=0 AND refunded_cents=0
    AND EXISTS(SELECT 1 FROM payment_orders WHERE id=? AND status='paid') AND NOT EXISTS(SELECT 1 FROM shop_refunds WHERE order_id=? AND status IN ('requested','pending','succeeded'))`).bind(state,identity.userId,now,now,order.id,revision,previous,order.id,order.id),env.DB.prepare('INSERT INTO shop_fulfillment_audit(order_id,actor_id,state,created_at) SELECT ?,?,?,? WHERE changes()>0').bind(order.id,identity.userId,state,now)]);
  if(!result.meta.changes)throw new RequestError('Order changed, is unpaid, or has a refund pending. Refresh the order.',409);
  return json({ok:true});
}
async function decideRefund(request,env,identity,order,decline){
  requireManagement(identity,'finance');if(order.owner_id===identity.userId)throw new RequestError('Another Finance Manager must review your own refund.',403);const db=env.DB,body=await payload(request),now=Date.now();
  if(order.status!=='paid'||order.financial_review||order.refunded_cents)throw new RequestError('Payment needs reconciliation.',409);
  if(decline){const [result]=await db.batch([db.prepare("UPDATE shop_refunds SET status='declined',initiated_by=?,initiated_at=?,updated_at=? WHERE order_id=? AND status='requested'").bind(identity.userId,now,now,order.id),db.prepare('UPDATE shop_orders SET revision=revision+1,updated_at=? WHERE id=? AND changes()>0').bind(now,order.id)]);if(!result.meta.changes)throw new RequestError('Refund request changed.',409);return json({ok:true});}
  if(typeof body.restock!=='boolean'||!['requested','pending'].includes(order.refund_status)||!order.stripe_payment_intent_id)throw new RequestError('Review the current refund request and restock choice.',409);
  if(await db.prepare('SELECT 1 FROM finance_disputes WHERE payment_intent_id=? LIMIT 1').bind(order.stripe_payment_intent_id).first())throw new RequestError('This payment has a dispute. Review it in Stripe before issuing a refund.',409);
  const refund=await db.prepare('SELECT * FROM shop_refunds WHERE order_id=?').bind(order.id).first();
  if(refund.initiated_at&&(now-refund.initiated_at>3600000||Boolean(refund.restock)!==body.restock))throw new RequestError('Refund requires reconciliation. Keep the original restock choice.',409);
  const started=await db.prepare(`UPDATE shop_refunds SET status='pending',restock=?,initiated_at=COALESCE(initiated_at,?),initiated_by=COALESCE(initiated_by,?),updated_at=? WHERE order_id=? AND (status='requested' OR (status='pending' AND restock=?))
    AND EXISTS(SELECT 1 FROM payment_orders o JOIN shop_orders s ON s.id=o.id WHERE o.id=? AND o.status='paid' AND s.financial_review=0 AND s.refunded_cents=0)`).bind(Number(body.restock),now,identity.userId,now,order.id,Number(body.restock),order.id).run();
  if(!started.meta.changes)throw new RequestError('Refund changed. Refresh the order.',409);
  await recheckPaymentAuthorization(env,identity,'finance');
  const remote=await stripeSandboxRequest(env,'refunds',{method:'POST',idempotencyKey:'acs-shop-refund-'+order.id,data:new URLSearchParams({payment_intent:order.stripe_payment_intent_id,amount:String(order.amount_cents),'metadata[acs_shop_order_id]':order.id})});
  await applyShopRefund(db,order,remote);return json({ok:true});
}
export async function shopRoute(request,env,identity,id,action){
  if(id==='availability'&&!action&&request.method==='GET')return json({enabled:stripeSandboxEnabled(env),signedIn:Boolean(identity.email),canManage:Boolean((canManage(identity,'shop')||canManage(identity,'finance'))&&stripeSandboxEnabled(env))});
  if(!id&&request.method==='GET'){if(!stripeSandboxEnabled(env))return json({enabled:false});return json({enabled:true,signedIn:Boolean(identity.email),canManage:canManage(identity,'shop')||canManage(identity,'finance'),canEditProducts:canManage(identity,'shop'),canFulfill:canManage(identity,'shop'),canRefund:canManage(identity,'finance'),accepting:acceptsNewPayments(env,'merchandise'),products:await catalog(env.DB)});}
  requireShop(env);
  if(id==='photos')return productPhoto(request,env,identity,action);
  if(id==='products')return manageProducts(request,env,identity,action);
  if(id==='orders'&&!action)return orders(request,env,identity);
  if(id==='manage'&&!action)return orders(request,env,identity,true);
  if(id==='quote'&&!action){method(request,'POST');signedIn(identity);await limitPaymentAttempts(request,env.DB,identity);const body=await payload(request);return json(await quoteCart(env.DB,validateCart(body.cart)));}
  if(id==='checkout'&&!action)return startOrder(request,env,identity);
  signedIn(identity);if(!groupId.test(id??''))throw new RequestError('Order endpoint not found.',404);
  const managing=['fulfillment','issue-refund','decline-refund'].includes(action);
  if(managing)await requirePaymentStepUp(env,identity,action==='fulfillment'?'shop':'finance','shop:'+action,id);
  const order=managing?await lookupOrder(env.DB,id):await ownOrder(env.DB,identity,id);if(!order)throw new RequestError('Order not found.',404);
  if(action==='status'){method(request,'GET');return json({id:order.id,status:order.status,fulfillment:order.fulfillment});}
  if(action==='receipt'){method(request,'GET');if(!['paid','refunded'].includes(order.status)||!order.stripe_payment_intent_id)throw new RequestError('Receipt not available.',404);return json({url:await eventPaymentReceipt(env,order)});}
  method(request,'POST');
  if(action==='resume')return openShopCheckout(request,env,order);
  if(action==='cancel')return cancelOrder(env,order);
  if(action==='request-refund')return requestRefund(env,identity,order);
  if(action==='fulfillment')return fulfillment(request,env,identity,order);
  if(action==='issue-refund'||action==='decline-refund')return decideRefund(request,env,identity,order,action==='decline-refund');
  throw new RequestError('Order endpoint not found.',404);
}

const recorded=(db,id)=>db.prepare('SELECT 1 FROM payment_webhook_events WHERE id=?').bind(id).first();
const eventReceipt=(db,id)=>db.prepare('INSERT OR IGNORE INTO payment_webhook_events(id,received_at) VALUES (?,?)').bind(id,Date.now());
const stockLines='SELECT variant_id FROM shop_order_lines WHERE order_id=?';
const stockProducts=`SELECT DISTINCT v.product_id FROM shop_variants v JOIN shop_order_lines l ON l.variant_id=v.id WHERE l.order_id=?`;
async function settleShop(db,order,session,event){
  const now=Date.now();
  if(!order.stripe_session_id||session.id!==order.stripe_session_id||session.client_reference_id!==order.id||session.amount_total!==order.amount_cents||session.currency!==order.currency||session.mode!=='payment'||session.livemode!==false)throw new RequestError('Shop payment requires reconciliation.',409);
  if(event.type==='checkout.session.expired'){
    await db.batch([db.prepare("UPDATE payment_orders SET status='expired',updated_at=? WHERE id=? AND status='pending'").bind(now,order.id),db.prepare("UPDATE shop_orders SET fulfillment='cancelled',revision=revision+1,updated_at=? WHERE id=? AND fulfillment='pending' AND EXISTS(SELECT 1 FROM payment_orders WHERE id=? AND status='expired')").bind(now,order.id,order.id),eventReceipt(db,event.id)]);return;
  }
  if(session.payment_status!=='paid'||typeof session.payment_intent!=='string'||!session.payment_intent.startsWith('pi_')||(order.stripe_payment_intent_id&&order.stripe_payment_intent_id!==session.payment_intent))throw new RequestError('Shop payment requires reconciliation.',409);
  if(!['pending','paid','refunded'].includes(order.status))throw new RequestError('Unexpected shop settlement. Reconcile with Stripe.',409);
  const lines=await getLines(db,order.id);if(!lines.length||lines.reduce((sum,l)=>sum+l.unit_cents*l.quantity,0)!==order.amount_cents)throw new RequestError('Shop order items require reconciliation.',409);
  const guard="EXISTS(SELECT 1 FROM shop_orders s JOIN payment_orders o ON o.id=s.id WHERE s.id=? AND s.fulfillment='pending' AND o.status='paid')";
  await db.batch([
    db.prepare("UPDATE payment_orders SET status='paid',stripe_payment_intent_id=?,updated_at=? WHERE id=? AND status='pending'").bind(session.payment_intent,now,order.id),
    db.prepare(`INSERT INTO shop_inventory_audit(variant_id,order_id,delta,reason,created_at) SELECT variant_id,order_id,-quantity,'settled purchase',? FROM shop_order_lines WHERE order_id=? AND ${guard}`).bind(now,order.id,order.id),
    db.prepare(`UPDATE shop_variants SET stock_on_hand=stock_on_hand-(SELECT quantity FROM shop_order_lines WHERE order_id=? AND variant_id=shop_variants.id) WHERE id IN (${stockLines}) AND ${guard}`).bind(order.id,order.id,order.id),
    db.prepare(`UPDATE shop_products SET revision=revision+1 WHERE id IN (${stockProducts}) AND ${guard}`).bind(order.id,order.id),
    db.prepare(`UPDATE shop_orders SET fulfillment='awaiting_pickup',paid_at=?,revision=revision+1,updated_at=? WHERE id=? AND fulfillment='pending' AND ${guard}`).bind(now,now,order.id,order.id),eventReceipt(db,event.id)
  ]);
}
export async function applyShopRefund(db,order,refund,eventId=null){
  if(typeof refund?.id!=='string'||!refund.id.startsWith('re_')||refund.metadata?.acs_shop_order_id!==order.id||refund.amount!==order.amount_cents||refund.currency!==order.currency||refund.payment_intent!==order.stripe_payment_intent_id)throw new RequestError('Shop refund requires reconciliation.',409);
  const existing=await db.prepare('SELECT status,stripe_refund_id FROM shop_refunds WHERE order_id=?').bind(order.id).first();
  if(!existing||!['pending','succeeded','failed'].includes(existing.status)||(existing.stripe_refund_id&&existing.stripe_refund_id!==refund.id))throw new RequestError('Shop refund requires reconciliation.',409);
  const status=refund.status==='succeeded'?'succeeded':['failed','canceled'].includes(refund.status)?'failed':'pending',now=Date.now();
  const restockGuard=`EXISTS(SELECT 1 FROM payment_orders o JOIN shop_refunds f ON f.order_id=o.id WHERE o.id=? AND o.status='paid' AND f.status='succeeded' AND f.stripe_refund_id=? AND f.restock=1) AND NOT EXISTS(SELECT 1 FROM shop_order_lines l JOIN shop_variants v ON v.id=l.variant_id WHERE l.order_id=? AND v.stock_on_hand+l.quantity>100000)`;
  const doneGuard=`EXISTS(SELECT 1 FROM shop_refunds f WHERE f.order_id=? AND f.status='succeeded' AND f.stripe_refund_id=?)`;
  await db.batch([
    db.prepare("UPDATE shop_refunds SET status=?,stripe_refund_id=?,updated_at=? WHERE order_id=? AND status='pending' AND (stripe_refund_id IS NULL OR stripe_refund_id=?)").bind(status,refund.id,now,order.id,refund.id),
    db.prepare(`INSERT INTO shop_inventory_audit(variant_id,order_id,actor_id,delta,reason,created_at) SELECT l.variant_id,l.order_id,f.initiated_by,l.quantity,'verified refund return',? FROM shop_order_lines l JOIN shop_refunds f ON f.order_id=l.order_id WHERE l.order_id=? AND ${restockGuard}`).bind(now,order.id,order.id,refund.id,order.id),
    db.prepare(`UPDATE shop_variants SET stock_on_hand=stock_on_hand+(SELECT quantity FROM shop_order_lines WHERE order_id=? AND variant_id=shop_variants.id) WHERE id IN (${stockLines}) AND ${restockGuard}`).bind(order.id,order.id,order.id,refund.id,order.id),
    db.prepare(`UPDATE shop_products SET revision=revision+1 WHERE id IN (${stockProducts}) AND EXISTS(SELECT 1 FROM payment_orders WHERE id=? AND status='paid') AND EXISTS(SELECT 1 FROM shop_inventory_audit WHERE order_id=? AND reason='verified refund return')`).bind(order.id,order.id,order.id),
    db.prepare(`UPDATE shop_orders SET fulfillment='cancelled',refunded_cents=?,financial_review=CASE WHEN EXISTS(SELECT 1 FROM shop_refunds WHERE order_id=shop_orders.id AND restock=1) AND NOT EXISTS(SELECT 1 FROM shop_inventory_audit WHERE order_id=shop_orders.id AND reason='verified refund return') THEN 1 ELSE financial_review END,revision=revision+1,updated_at=? WHERE id=? AND EXISTS(SELECT 1 FROM payment_orders WHERE id=? AND status='paid') AND ${doneGuard}`).bind(order.amount_cents,now,order.id,order.id,order.id,refund.id),
    db.prepare(`UPDATE payment_orders SET status='refunded',updated_at=? WHERE id=? AND status='paid' AND ${doneGuard}`).bind(now,order.id,order.id,refund.id),...(eventId?[eventReceipt(db,eventId)]:[])
  ]);
}
export async function handleShopEvent(env,event){
  const db=env.DB,o=event.data?.object;if(!o)return false;
  if(['checkout.session.completed','checkout.session.expired'].includes(event.type)){
    const id=o.metadata?.acs_order_id;if(!groupId.test(id??''))return false;
    const base=await db.prepare('SELECT purpose FROM payment_orders WHERE id=?').bind(id).first();if(base?.purpose!=='merchandise')return false;
    const order=await lookupOrder(db,id);if(!order)throw new RequestError('Shop order requires reconciliation.',409);
    if(await recorded(db,event.id))return true;await settleShop(db,order,o,event);return true;
  }
  if(['refund.created','refund.updated','refund.failed'].includes(event.type)){
    const id=o.metadata?.acs_shop_order_id;if(!groupId.test(id??''))return false;const order=await lookupOrder(db,id);if(!order)return false;
    if(await recorded(db,event.id))return true;await applyShopRefund(db,order,o,event.id);return true;
  }
  if(event.type==='charge.refunded'){
    const id=o.metadata?.acs_shop_order_id;if(!groupId.test(id??''))return false;const order=await lookupOrder(db,id);if(!order)return false;
    if(await recorded(db,event.id))return true;
    if(o.livemode!==false||o.currency!==order.currency||o.amount!==order.amount_cents||o.payment_intent!==order.stripe_payment_intent_id||!Number.isSafeInteger(o.amount_refunded)||o.amount_refunded<0||o.amount_refunded>order.amount_cents)throw new RequestError('Shop refund requires reconciliation.',409);
    // ACS-initiated refunds have their own verified object and restock choice.
    // Dashboard refunds never automatically restock physical merchandise.
    if(order.refund_status==='succeeded')return true;
    if(order.refund_status==='pending'&&o.amount_refunded===order.amount_cents){
      if(typeof o.id!=='string'||!/^ch_[A-Za-z0-9_]+$/.test(o.id))throw new RequestError('Shop refund requires reconciliation.',409);
      const list=await stripeSandboxRequest(env,'refunds?charge='+o.id+'&limit=20');
      if(!Array.isArray(list.data)||list.has_more)throw new RequestError('Shop refund requires reconciliation.',409);
      const own=list.data.find(r=>r.metadata?.acs_shop_order_id===order.id&&r.status==='succeeded'&&r.amount===order.amount_cents);
      if(own){await applyShopRefund(db,order,own,event.id);return true;}
    }
    await db.batch([db.prepare('UPDATE shop_orders SET refunded_cents=MAX(refunded_cents,?),financial_review=1,fulfillment=CASE WHEN ?=? AND fulfillment<>\'picked_up\' THEN \'cancelled\' ELSE fulfillment END,revision=revision+1,updated_at=? WHERE id=?').bind(o.amount_refunded,o.amount_refunded,order.amount_cents,Date.now(),order.id),db.prepare("UPDATE payment_orders SET status='refunded',updated_at=? WHERE id=? AND status='paid' AND ?=amount_cents").bind(Date.now(),order.id,o.amount_refunded),eventReceipt(db,event.id)]);return true;
  }
  return false;
}
