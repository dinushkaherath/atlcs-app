import {RequestError} from './common.js';
import {json,payload} from './http.js';
import {stripeSandboxEnabled} from './stripe-payments.js';

export const paidMethods=['stripe','cash','check','waiver'];
export const activeOrderSQL="o.status IN ('pending','paid','review')";
export const effectiveEventFee=(alias='s',clock="CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4) AS INTEGER)")=>`CASE WHEN ${alias}.early_amount_cents IS NOT NULL AND ${alias}.early_until>${clock} THEN ${alias}.early_amount_cents ELSE ${alias}.amount_cents END`;
const codePattern=/^[A-Z0-9][A-Z0-9_-]{2,31}$/;
export function normalizeDiscountCode(value){
  if(value==null||value==='')return '';
  if(typeof value!=='string'||!codePattern.test(value.trim().toUpperCase()))throw new RequestError('Enter a valid discount code.');
  return value.trim().toUpperCase();
}
export function validatedPaymentOptions(body,minimumAmount,starts){
  const earlyAmountCents=body.earlyAmountCents??null,earlyUntil=body.earlyUntil??null;
  if((earlyAmountCents===null)!==(earlyUntil===null)||earlyAmountCents!==null&&(!Number.isSafeInteger(earlyAmountCents)||earlyAmountCents<50||earlyAmountCents>=minimumAmount||!Number.isSafeInteger(earlyUntil)||earlyUntil<=Date.now()||earlyUntil>=starts))throw new RequestError('Early-bird pricing needs a lower fee and a future cutoff before the event.');
  const input=body.discountCodes??[];
  if(!Array.isArray(input)||input.length>20)throw new RequestError('Add up to 20 discount codes.');
  const codes=new Set(),minFee=earlyAmountCents??minimumAmount;
  const discountCodes=input.map(row=>{
    const code=normalizeDiscountCode(row?.code),amountOffCents=row?.amountOffCents,maxUses=row?.maxUses;
    if(!code||codes.has(code)||!Number.isSafeInteger(amountOffCents)||amountOffCents<1||amountOffCents>minFee-50||!Number.isSafeInteger(maxUses)||maxUses<1||maxUses>10000)throw new RequestError('Each code needs a unique name, a redemption limit and a discount leaving at least $0.50 due, including early-bird pricing.');
    codes.add(code);return {code,amountOffCents,maxUses};
  });
  for(const key of ['allowCashCheck','allowWaiver'])if(body[key]!==undefined&&typeof body[key]!=='boolean')throw new RequestError('Choose valid payment methods.');
  if(body.refundPolicy!==undefined&&(typeof body.refundPolicy!=='string'||body.refundPolicy.length>1000))throw new RequestError('Use up to 1,000 characters for the refund policy.');
  return {earlyAmountCents,earlyUntil,discountCodes,allowCashCheck:Boolean(body.allowCashCheck),allowWaiver:Boolean(body.allowWaiver),refundPolicy:(body.refundPolicy??'').trim()};
}
// This SQL is shared by the quote and the atomic order insert. The latter
// rechecks code use, fee and capacity inside its write transaction.
export const paymentQuoteCTE=`WITH inputs AS (SELECT MAX(?,CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4) AS INTEGER)) AS now,? AS event_id,? AS code,? AS method), priced AS (
  SELECT e.id,e.title,e.starts,e.rsvp_deadline,e.published,e.archived_at,e.rsvp_questions,s.capacity,
    ${effectiveEventFee('s','i.now')} AS base_amount,
    COALESCE(CAST(json_extract(c.value,'$.amountOffCents') AS INTEGER),0) AS amount_off,
    i.code,i.method,i.now,
    CASE WHEN i.code='' THEN 1 WHEN c.value IS NULL THEN 0 ELSE (SELECT COUNT(*) FROM paid_event_registrations r JOIN payment_orders o ON o.id=r.order_id WHERE r.event_id=e.id AND r.discount_code=i.code AND ${activeOrderSQL})<CAST(json_extract(c.value,'$.maxUses') AS INTEGER) END AS code_available,
    CASE i.method WHEN 'stripe' THEN 1 WHEN 'cash' THEN s.allow_cash_check WHEN 'check' THEN s.allow_cash_check WHEN 'waiver' THEN s.allow_waiver ELSE 0 END AS method_available,
    (SELECT COUNT(*) FROM payment_orders o WHERE o.purpose='event' AND o.reference_id=e.id AND ${activeOrderSQL}) AS reserved
    FROM inputs i JOIN hub_events e ON e.id=i.event_id JOIN paid_event_settings s ON s.event_id=e.id
    LEFT JOIN json_each(s.discount_codes) c ON json_extract(c.value,'$.code')=i.code
), quoted AS (SELECT *,base_amount-amount_off AS amount_due FROM priced)`;
export async function quotePaidEvent(db,id,{method='stripe',code='',now=Date.now()}={}){
  if(!paidMethods.includes(method))throw new RequestError('Choose a valid payment method.');
  code=normalizeDiscountCode(code);
  if(method==='waiver'&&code)throw new RequestError('Discount codes cannot be combined with a scholarship request.');
  const row=await db.prepare(`${paymentQuoteCTE} SELECT * FROM quoted`).bind(now,id,code,method).first();
  if(!row||!row.published||row.archived_at!=null||row.starts<=row.now+(method==='stripe'?31*60000:0)||(row.rsvp_deadline!=null&&row.rsvp_deadline<=row.now))throw new RequestError('Registration is closed.',409);
  if(!row.method_available)throw new RequestError('This payment option is not offered for the event.',409);
  if(!row.code_available||row.amount_due<50)throw new RequestError('This discount code is invalid or no longer available.',409);
  if(row.reserved>=row.capacity)throw new RequestError('This event is sold out. All places are registered or held in checkout.',409);
  return {amountCents:row.amount_due,baseAmountCents:row.base_amount,discountCents:row.amount_off,code,method};
}
export async function paidEventQuoteRoute(request,env,identity,id){
  if(!stripeSandboxEnabled(env))throw new RequestError('Sandbox payments are unavailable.',503);
  if(!identity.email)throw new RequestError('Sign in to register.',401);
  if(request.method!=='POST')throw new RequestError('Use POST to review registration pricing.',405);
  const {method,code}=await payload(request);
  await limitPaymentAttempts(request,env.DB,identity);
  return json(await quotePaidEvent(env.DB,id,{method,code}));
}

// Quote/checkout attempts share a durable rate limit to curb indiscriminate
// discount guessing and abandoned reservations. Cancellation is never limited.
export async function limitPaymentAttempts(request,db,identity){
  const {digest}=await import('./identity-crypto.js');
  const window=Math.floor(Date.now()/600000),address=request.headers.get('CF-Connecting-IP');
  const keys=[[await digest('payment-attempt:account:'+identity.userId),30]];
  if(address)keys.push([await digest('payment-attempt:network:'+address),200]);
  for(const [key,limit] of keys){
    const row=await db.prepare('INSERT INTO auth_attempts(scope,window,count) VALUES (?,?,1) ON CONFLICT(scope,window) DO UPDATE SET count=MIN(count+1,1001) RETURNING count').bind(key,window).first();
    if(row.count>limit)throw new RequestError('Too many registration attempts. Try again in a few minutes.',429);
  }
}
