import {api} from '../api.js';
import {esc,heading,linkButton,empty,confirmAction,iconButton,notice,get,put} from '../ui.js';
import {bindForm,jsonRequest,protectInput} from './forms.js';
import {thumbnailData} from './image-upload.js';
import {csvRows} from '../csv.js';

const money=cents=>new Intl.NumberFormat(undefined,{style:'currency',currency:'USD'}).format(cents/100);
const sandboxNote='<p class="muted">Stripe sandbox only. No money changes hands. Local pickup only; no shipping.</p>';
const variantName=v=>[v.size,v.color].filter(Boolean).join(' · ')||'Standard';
const fulfillmentName=value=>({pending:'Awaiting payment',awaiting_pickup:'Preparing for pickup',ready:'Ready for pickup',picked_up:'Picked up',cancelled:'Cancelled'})[value]??value;
const cartKey='shop-cart',pendingKey='shop-pending-cart';
const cartShape=cart=>cart.map(({variantId,quantity})=>({variantId,quantity})).sort((a,b)=>a.variantId.localeCompare(b.variantId));
const sameCart=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&JSON.stringify(cartShape(a))===JSON.stringify(cartShape(b));
function readCart(){const value=get(cartKey,[]);return Array.isArray(value)?value.filter(item=>typeof item?.variantId==='string'&&Number.isSafeInteger(item.quantity)&&item.quantity>0&&item.quantity<=20):[];}
function saveCart(cart){if(!put(cartKey,cart))notice('Cart could not be saved on this device.');}
function openCheckout(reply){const url=new URL(reply.url);if(url.origin!=='https://checkout.stripe.com')throw new Error('Checkout destination is unavailable.');location.assign(url.href);}
function csvDownload(rows,name){const url=URL.createObjectURL(new Blob(['\uFEFF',csvRows(rows)],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=name+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function preorderText(p){return p.preorder_until?'<p class="muted">'+(p.preorder_until<=Date.now()?'Preorder closed ':'Preorder by ')+esc(new Date(p.preorder_until).toLocaleString())+'</p>':'';}
function photo(p){return p.photo?'<img src="'+esc(p.photo)+'" class="event-graphic" alt="'+esc(p.photo_alt||p.title)+'" loading="lazy" decoding="async">':'';}
async function shopCatalog(view,info){
  let cart=readCart(),pendingId=null,busy=false,checkoutPending=false;
  const pending=info.signedIn?get(pendingKey,null):null;
  if(pending?.id){try{const record=await api('shop/'+pending.id+'/status');if(record.status==='pending'){checkoutPending=true;}else{if(record.status==='paid'&&sameCart(cart,pending.cart)){cart=[];saveCart(cart);}put(pendingKey,null);}}catch{checkoutPending=true;}}
  if(!view.isConnected||view.hidden)return;
  const variants=new Map(info.products.flatMap(p=>p.variants.map(v=>[v.id,{...v,product:p}])));
  view.innerHTML=heading('Shop')+sandboxNote+'<div class="form-actions">'+(info.signedIn?linkButton('My orders','#shop/orders','outline','history'):linkButton('Sign in to order','#profile','outline','profile'))+(info.canManage?linkButton('Manage shop',info.canEditProducts?'#shop/manage':'#shop/fulfillment','outline','settings'):'')+'</div><section class="stack" data-catalog>'+(!info.products.length?empty('No products are currently available.'):info.products.map(p=>'<article class="panel stack" data-product="'+esc(p.id)+'">'+photo(p)+'<h2>'+esc(p.title)+'</h2>'+(p.description?'<p>'+esc(p.description)+'</p>':'')+preorderText(p)+'<p class="muted">Pickup: '+esc(p.pickup_details)+'</p>'+
    (p.variants.length?'<form class="stack"><label class="field">Size / color<select name="variant">'+p.variants.map(v=>'<option value="'+esc(v.id)+'"'+(v.available<=0||p.preorder_until&&p.preorder_until<=Date.now()?' disabled':'')+'>'+esc(variantName(v))+' · '+esc(money(v.price_cents))+' · '+(v.available>0?v.available+' available':'Sold out')+'</option>').join('')+'</select></label><label class="field">Quantity<input type="number" name="quantity" min="1" max="20" value="1" required></label><button type="submit" class="button primary"'+(!info.signedIn||!p.variants.some(v=>v.available>0)||p.preorder_until&&p.preorder_until<=Date.now()?' disabled':'')+'>Add to cart</button><p role="status"></p></form>':'<p class="muted">No available variants.</p>')+'</article>').join(''))+'</section><section class="panel stack" data-cart><h2>Your cart</h2><div data-cart-items></div><p role="status" data-cart-status></p><button class="button primary" type="button" data-checkout>Review cart and pay</button></section>';
  const area=view.querySelector('[data-cart-items]'),status=view.querySelector('[data-cart-status]'),checkout=view.querySelector('[data-checkout]');
  function renderCart(){
    const total=cart.reduce((sum,item)=>sum+(variants.get(item.variantId)?.price_cents??item.unitCents??0)*item.quantity,0),hasUnavailable=cart.some(item=>{const v=variants.get(item.variantId);return !v||v.available<item.quantity||v.product.preorder_until&&v.product.preorder_until<=Date.now();});
    area.innerHTML=cart.length?cart.map((item,i)=>{const v=variants.get(item.variantId),label=v?v.product.title+' · '+variantName(v):item.title??'Unavailable item';return '<article class="panel stack"><h3>'+esc(label)+'</h3><p>'+esc(money((v?.price_cents??item.unitCents??0)*item.quantity))+'</p>'+(!v||v.available<item.quantity?'<p class="muted">Current stock is insufficient. Adjust or remove this item.</p>':'')+'<div class="form-actions"><label class="field">Quantity<input data-cart-quantity="'+i+'" type="number" min="1" max="20" value="'+item.quantity+'" aria-label="Quantity for '+esc(label)+'"></label>'+iconButton('trash','Remove '+label,{danger:true,attributes:'data-remove-cart="'+i+'"'})+'</div></article>';}).join('')+'<p><strong>Estimated total '+esc(money(total))+'</strong></p>':'<p class="muted">Your cart is empty.</p>';
    checkout.disabled=busy||checkoutPending||info.accepting===false||!info.signedIn||!cart.length||hasUnavailable;
    if(info.accepting===false)status.textContent='New shop orders are paused. Existing orders can still be managed.';else if(checkoutPending)status.textContent='A checkout is pending or needs review. Open My orders to resume or cancel it.';
  }
  function changed(){saveCart(cart);pendingId=null;renderCart();}
  view.querySelectorAll('[data-catalog] form').forEach(form=>form.addEventListener('submit',event=>{event.preventDefault();if(busy)return;const data=new FormData(form),v=variants.get(data.get('variant')),count=Number(data.get('quantity')),message=form.querySelector('[role=status]');
    if(!v||!Number.isSafeInteger(count)||count<1)return;
    const existing=cart.find(item=>item.variantId===v.id),next=(existing?.quantity??0)+count;
    if(next>20||next>v.available||cart.reduce((sum,item)=>sum+item.quantity,0)+count>50||!existing&&cart.length>=20){message.textContent='Requested quantity exceeds the cart or current stock limit.';return;}
    if(existing)existing.quantity=next;else cart.push({variantId:v.id,quantity:count,title:v.product.title+' · '+variantName(v),unitCents:v.price_cents});changed();message.textContent='Added to your cart.';
  }));
  area.addEventListener('click',event=>{const button=event.target.closest('[data-remove-cart]');if(button&&!busy){cart.splice(Number(button.dataset.removeCart),1);changed();}});
  area.addEventListener('change',event=>{const input=event.target.closest('[data-cart-quantity]');if(!input||busy)return;const item=cart[Number(input.dataset.cartQuantity)],quantity=Number(input.value);if(!item||!Number.isSafeInteger(quantity)||quantity<1||quantity>20||cart.reduce((sum,v)=>sum+v.quantity,0)-item.quantity+quantity>50){renderCart();return;}item.quantity=quantity;changed();});
  checkout.onclick=async()=>{if(busy)return;busy=true;checkout.disabled=true;status.textContent='Checking prices and availability…';
    try{const submitted=cartShape(cart);const quote=await api('shop/quote',jsonRequest('POST',{cart:submitted}));const summary=quote.lines.map(l=>l.quantity+' × '+l.product_title+' ('+variantName(l)+') · '+money(l.quantity*l.unit_cents)).join('\n');
      if(!await confirmAction(summary+'\nTotal: '+money(quote.totalCents)+'. Local pickup, sandbox only. Continue to Stripe?',{label:'Open test checkout'})){status.textContent='';return;}
      const reviewed=quote.lines.map(l=>({variantId:l.variant_id,quantity:l.quantity,unitCents:l.unit_cents}));pendingId??=crypto.randomUUID();
      const result=await api('shop/checkout',jsonRequest('POST',{id:pendingId,cart:reviewed,totalCents:quote.totalCents}));put(pendingKey,{id:result.id,cart:submitted});openCheckout(result);
    }catch(error){status.textContent=error.message;}finally{busy=false;renderCart();}
  };renderCart();
}
async function loadOrders(manage){const list=[];let after='';do{const page=await api('shop/'+(manage?'manage':'orders')+'?after='+encodeURIComponent(after));list.push(...page.orders);after=page.next;}while(after);return list.sort((a,b)=>b.created_at-a.created_at);}
function orderDescription(order){return '<ul>'+order.lines.map(l=>'<li>'+l.quantity+' × '+esc(l.product_title)+' · '+esc(variantName(l))+' · '+esc(money(l.unit_cents*l.quantity))+(l.preorder?' (Preorder)':'')+'<br><small>Pickup: '+esc(l.pickup_details)+'</small></li>').join('')+'</ul>';}
async function orderView(view,manage,info={}){
  view.innerHTML=heading(manage?'Shop orders and fulfillment':'My orders')+sandboxNote+'<div class="form-actions">'+linkButton(manage&&info.canEditProducts?'Manage products':'Continue shopping',manage&&info.canEditProducts?'#shop/manage':'#shop','outline')+'<button type="button" class="button outline" data-refresh>Refresh orders</button></div><p role="status" data-status>Loading orders…</p><div class="stack" data-orders></div>';
  const target=view.querySelector('[data-orders]'),status=view.querySelector('[data-status]');let loading=false;
  const refresh=async()=>{if(loading||!view.isConnected||view.hidden)return;loading=true;status.textContent='Loading orders…';
    try{const orders=await loadOrders(manage);if(!view.isConnected||view.hidden)return;
      if(!manage){const pending=get(pendingKey,null),order=pending&&orders.find(o=>o.id===pending.id);if(order&&order.status!=='pending'){if(order.status==='paid'&&sameCart(readCart(),pending.cart))saveCart([]);put(pendingKey,null);}}
      const paid=orders.filter(o=>['paid','refunded'].includes(o.status)),net=paid.reduce((sum,o)=>sum+o.amount_cents-o.refunded_cents,0);
      target.innerHTML=(manage?'<section class="panel"><p>Net test shop payments: <strong>'+esc(money(net))+'</strong></p><button class="button outline" data-export type="button">Export orders CSV</button> <button class="button outline" data-export-items type="button">Export order items CSV</button></section>':'')+
        (orders.length?orders.map(o=>'<article class="panel stack" data-order="'+esc(o.id)+'"><h2>Order '+esc(o.id.slice(0,8).toUpperCase())+'</h2>'+(manage?'<h3>'+esc(o.name||o.email||'Deleted account')+'</h3>':'')+'<p><strong>'+esc(money(o.amount_cents))+'</strong> · Payment '+esc(o.status)+' · '+esc(fulfillmentName(o.fulfillment))+'</p><p class="muted">'+esc(new Date(o.created_at).toLocaleString())+'</p>'+orderDescription(o)+(o.refunded_cents?'<p>Refunded '+esc(money(o.refunded_cents))+'</p>':'')+(o.refund_status?'<p>Refund request: '+esc(o.refund_status)+'</p>':'')+(o.financial_review?'<p><strong>Financial reconciliation required. Contact an administrator.</strong></p>':'')+
        (!manage&&o.status==='pending'?'<div class="form-actions"><button class="button primary" type="button" data-action="resume">Resume checkout</button><button class="button outline" type="button" data-action="cancel">Cancel checkout</button></div>':'')+
        (!manage&&['paid','refunded'].includes(o.status)?'<button class="button outline" type="button" data-action="receipt">Show Stripe receipt</button>':'')+
        (!manage&&o.status==='paid'&&!o.refund_status&&!o.financial_review&&!o.refunded_cents?'<button class="button outline" type="button" data-action="request-refund">Request refund</button>':'')+
        (manage&&info.canFulfill&&o.status==='paid'&&!o.financial_review&&!o.refunded_cents&&!['pending','requested','succeeded'].includes(o.refund_status)?(o.fulfillment==='awaiting_pickup'?'<button class="button primary" type="button" data-action="ready">Mark ready for pickup</button>':o.fulfillment==='ready'?'<button class="button primary" type="button" data-action="picked_up">Confirm picked up</button>':''):'')+
        (manage&&info.canRefund&&!o.isOwn&&o.status==='paid'&&!o.financial_review&&!o.refunded_cents&&['requested','pending'].includes(o.refund_status)?'<div class="form-actions">'+(o.refund_status==='requested'||o.restock?'<button class="button outline" type="button" data-action="refund-restock">Refund and restock</button>':'')+(o.refund_status==='requested'||!o.restock?'<button class="button outline" type="button" data-action="refund-no-restock">Refund without restock</button>':'')+(o.refund_status==='requested'?'<button class="button outline" type="button" data-action="decline-refund">Decline refund</button>':'')+'</div>':'')+'</article>').join(''):'<p class="muted">No orders yet.</p>');
      target.querySelector('[data-export]')?.addEventListener('click',()=>csvDownload([['Order ID','Name','Email','Payment','Fulfillment','Gross (USD)','Refunded (USD)','Net (USD)','Created (UTC)'],...orders.map(o=>{const gross=['paid','refunded'].includes(o.status)?o.amount_cents:0;return [o.id,o.name,o.email,o.status,o.fulfillment,(gross/100).toFixed(2),(o.refunded_cents/100).toFixed(2),((gross-o.refunded_cents)/100).toFixed(2),new Date(o.created_at).toISOString()];})],'acs-sandbox-shop-orders'));
      target.querySelector('[data-export-items]')?.addEventListener('click',()=>csvDownload([['Order ID','Product','Size','Color','Quantity','Unit (USD)','Line total (USD)','Preorder','Pickup notes'],...orders.flatMap(o=>o.lines.map(l=>[o.id,l.product_title,l.size,l.color,l.quantity,(l.unit_cents/100).toFixed(2),(l.unit_cents*l.quantity/100).toFixed(2),l.preorder?'Yes':'No',l.pickup_details]))],'acs-sandbox-shop-order-items'));
      target.querySelectorAll('[data-action]').forEach(button=>button.onclick=async()=>{
        const o=orders.find(x=>x.id===button.closest('[data-order]').dataset.order),action=button.dataset.action;
        const messages={cancel:'Cancel this checkout and release reserved stock?', 'request-refund':'Request a full test refund? An administrator must review it.',ready:'Confirm these items are physically ready for collection?',picked_up:'Confirm merchandise was handed to the customer?', 'refund-restock':'Issue a full sandbox refund and return these units to inventory? Confirm the items were never collected or were physically returned.', 'refund-no-restock':'Issue a full sandbox refund without returning units to inventory?', 'decline-refund':'Decline this refund request?'};
        if(messages[action]&&!await confirmAction(messages[action],{label:button.textContent,danger:action.startsWith('refund-')}))return;
        button.disabled=true;try{
          if(action==='receipt'){const {url}=await api('shop/'+o.id+'/receipt');const address=new URL(url);if(address.origin!=='https://pay.stripe.com')throw new Error('Receipt is unavailable.');const a=document.createElement('a');a.href=address.href;a.textContent='Open secure Stripe receipt';a.className='button outline';a.target='_blank';a.rel='noopener noreferrer';button.replaceWith(a);return;}
          let path=action,body;
          if(['ready','picked_up'].includes(action)){path='fulfillment';body={state:action,revision:o.revision};}
          if(action.startsWith('refund-')){path='issue-refund';body={restock:action==='refund-restock'};}
          if(action==='decline-refund')body={};
          const reply=await api('shop/'+o.id+'/'+path,body?jsonRequest('POST',body):{method:'POST'});if(action==='resume'){openCheckout(reply);return;}await refresh();
        }catch(error){status.textContent=error.message;}finally{button.disabled=false;}
      });status.textContent='Stripe verifies payment independently of the checkout return page.';
    }catch(error){status.textContent=error.message;}finally{loading=false;}
  };view.querySelector('[data-refresh]').onclick=refresh;await refresh();
}

const localTime=value=>value==null?'':new Date(value-new Date(value).getTimezoneOffset()*60000).toISOString().slice(0,16);
function variantField(v={id:crypto.randomUUID(),size:'',color:'',price_cents:2000,stock_on_hand:0,active:1},existing=false){
  return '<fieldset class="panel stack" data-variant="'+esc(v.id)+'" data-existing="'+Number(existing)+'"><legend>'+esc(existing?variantName(v):'New variant')+'</legend><div class="form-grid"><label class="field">Size<input data-size maxlength="40" value="'+esc(v.size)+'"'+(existing?' readonly':'')+'></label><label class="field">Color<input data-color maxlength="40" value="'+esc(v.color)+'"'+(existing?' readonly':'')+'></label></div><div class="form-grid"><label class="field">Price (USD)<input data-price type="number" min="0.50" max="10000" step="0.01" required value="'+(v.price_cents/100).toFixed(2)+'"></label><label class="field">Stock on hand / preorder capacity<input data-stock type="number" min="0" max="100000" step="1" required value="'+v.stock_on_hand+'"></label></div><p class="muted">'+(existing?String(v.reserved??0)+' currently reserved in checkout. Keep existing variants for order history.':'Leave size and color blank for a standard product.')+'</p><label class="check-label"><input type="checkbox" data-active'+(v.active?' checked':'')+'> Available</label>'+(!existing?iconButton('trash','Remove new variant',{danger:true,attributes:'data-remove-variant'}):'')+'</fieldset>';
}
async function productManagement(view){
  view.innerHTML=heading('Manage shop')+sandboxNote+'<div class="form-actions">'+linkButton('Shop orders and fulfillment','#shop/fulfillment','primary','history')+linkButton('View shop','#shop','outline')+'</div><section class="stack" data-products><p role="status">Loading catalog…</p></section><div data-editor></div>';
  const list=view.querySelector('[data-products]'),editor=view.querySelector('[data-editor]');let guard=null,busy=false;
  async function load(){
    try{const {products}=await api('shop/products');if(!list.isConnected)return;
      list.innerHTML='<div class="section-head"><h2>Products</h2><button class="button primary" type="button" data-add-product>Add product</button></div><button class="button outline" type="button" data-inventory-export>Export inventory CSV</button>'+(products.length?products.map(p=>'<article class="panel stack" data-product="'+esc(p.id)+'">'+photo(p)+'<h3>'+esc(p.title)+'</h3><p>'+ (p.active?'Published':'Hidden / draft')+'</p>'+preorderText(p)+'<ul>'+p.variants.map(v=>'<li>'+esc(variantName(v))+' · '+esc(money(v.price_cents))+' · '+v.stock_on_hand+' on hand / '+v.reserved+' reserved / '+v.available+' available'+(!v.active?' · Hidden':'')+'</li>').join('')+'</ul><button class="button outline" type="button" data-edit-product="'+esc(p.id)+'">Edit product</button></article>').join(''):'<p class="muted">No products yet. Create a draft to get started.</p>');
      list.querySelector('[data-add-product]').onclick=()=>open(null);
      list.querySelectorAll('[data-edit-product]').forEach(button=>button.onclick=()=>open(products.find(p=>p.id===button.dataset.editProduct)));
      list.querySelector('[data-inventory-export]').onclick=()=>csvDownload([['Product','Size','Color','Product available','Variant available','Price (USD)','Stock on hand','Reserved','Available','Preorder deadline (UTC)'],...products.flatMap(p=>p.variants.map(v=>[p.title,v.size,v.color,p.active?'Yes':'No',v.active?'Yes':'No',(v.price_cents/100).toFixed(2),v.stock_on_hand,v.reserved,v.available,p.preorder_until?new Date(p.preorder_until).toISOString():'']))],'acs-sandbox-shop-inventory');
    }catch(error){list.innerHTML=empty(error.message);}
  }
  async function open(product){
    if(busy||guard&&!await guard.discard())return;
    const p=product??{title:'',description:'',pickup_details:'',preorder_until:null,photo_alt:'',photo:null,active:false,variants:[]};
    editor.innerHTML='<form class="panel stack"><h2>'+esc(product?'Edit '+p.title:'Add product')+'</h2><label class="field">Product name<input name="title" maxlength="120" required value="'+esc(p.title)+'"></label><label class="field">Description<textarea name="description" maxlength="2000">'+esc(p.description)+'</textarea></label><label class="field">Pickup instructions<textarea name="pickupDetails" maxlength="600" required>'+esc(p.pickup_details)+'</textarea></label><label class="field">Preorder deadline (optional)<input name="preorderUntil" type="datetime-local" value="'+esc(localTime(p.preorder_until))+'"></label><p class="muted">Set a deadline to accept limited preorders. Enter expected pickup timing above; manually mark orders ready when items arrive.</p>'+photo(p)+'<label class="field">Product photo (optional)<input name="photo" type="file" accept="image/jpeg,image/png,image/webp"></label><label class="field">Photo description for screen readers<input name="photoAlt" maxlength="300" value="'+esc(p.photo_alt)+'"></label>'+(p.photo?'<label class="check-label"><input name="removePhoto" type="checkbox"> Remove existing photo</label>':'')+'<h3>Variants</h3><div class="stack" data-variants>'+ (p.variants.length?p.variants.map(v=>variantField(v,true)).join(''):variantField())+'</div><button class="button outline" type="button" data-add-variant>Add variant</button><label class="check-label"><input name="active" type="checkbox"'+(p.active?' checked':'')+'> Publish product in shop</label><div class="form-actions"><button type="submit" class="button primary">Save product</button><button type="button" class="button outline" data-cancel-editor>Cancel</button></div><p role="status"></p></form>';
    const form=editor.querySelector('form'),variants=form.querySelector('[data-variants]');
    guard=protectInput(form,{extra:()=>[...variants.querySelectorAll('[data-variant]')].map(n=>n.dataset.variant)});
    form.querySelector('[data-add-variant]').onclick=()=>{if(variants.children.length>=40)return;variants.insertAdjacentHTML('beforeend',variantField());variants.lastElementChild.querySelector('[data-size]').focus();};
    variants.addEventListener('click',event=>{const remove=event.target.closest('[data-remove-variant]');if(remove&&variants.children.length>1)remove.closest('[data-variant]').remove();});
    form.querySelector('[data-cancel-editor]').onclick=async()=>{if(!busy&&await guard.discard()){editor.replaceChildren();guard=null;}};
    bindForm(form,async data=>{
      busy=true;try{
        const entries=[...variants.querySelectorAll('[data-variant]')].map(v=>({id:v.dataset.variant,size:v.querySelector('[data-size]').value,color:v.querySelector('[data-color]').value,priceCents:Math.round(Number(v.querySelector('[data-price]').value)*100),stock:Number(v.querySelector('[data-stock]').value),active:v.querySelector('[data-active]').checked}));
        const body={title:data.get('title'),description:data.get('description'),pickupDetails:data.get('pickupDetails'),photoAlt:data.get('photoAlt'),preorderUntil:data.get('preorderUntil')?new Date(data.get('preorderUntil')).getTime():null,active:data.has('active'),variants:entries,revision:product?.revision};
        const file=data.get('photo');if(file?.size)body.photo=await thumbnailData(file);else if(data.has('removePhoto'))body.photo=null;
        await api('shop/products'+(product?'/'+product.id:''),jsonRequest(product?'PUT':'POST',body));guard.saved();guard=null;editor.replaceChildren();notice('Product saved.');await load();
      }finally{busy=false;}
    },{lockFields:true});form.elements.title.focus();editor.scrollIntoView({block:'start'});
  }
  await load();
}
export async function renderShop(view,part){
  view.innerHTML=heading('Shop')+'<p role="status">Loading shop…</p>';
  try{const info=await api('shop');if(!view.isConnected||view.hidden)return;if(!info.enabled){view.innerHTML=heading('Shop')+empty('The shop is currently unavailable.');return;}
    if(['manage','fulfillment'].includes(part)){if(!info.canManage||(part==='manage'&&!info.canEditProducts)){view.innerHTML=heading('Shop')+empty('Shop management access is required.');return;}return part==='manage'?productManagement(view):orderView(view,true,info);}
    if(part==='orders'){if(!info.signedIn){view.innerHTML=heading('My orders')+empty('Sign in to see your orders.',linkButton('Open Profile','#profile','primary'));return;}return orderView(view,false);}
    return shopCatalog(view,info);
  }catch(error){if(view.isConnected)view.innerHTML=heading('Shop')+empty(error.message);}
}
