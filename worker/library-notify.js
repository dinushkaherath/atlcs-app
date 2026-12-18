import {inboxChoice} from './notification-delivery.js';
import {sendPush} from './notifications.js';

// One inbox notice and push alert per person, following their "Library files" choices.
// `key` makes the notice idempotent, so a retried request does not notify twice.
export async function notifyLibrary(env,ctx,users,{title,body,path,key}){
  const recipients=[...new Set(users.filter(Boolean))];
  if(!recipients.length)return;
  const now=Date.now(),prefix='library:'+key+':';
  const {results}=await env.DB.prepare(`INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
    SELECT ?||a.user_id,a.user_id,?,?,?,? FROM accounts a WHERE a.user_id IN (SELECT value FROM json_each(?)) AND ${inboxChoice('library','a.user_id')}
    RETURNING id,user_id`).bind(prefix,title,body,path,now,JSON.stringify(recipients)).all();
  const visible=new Set(results.map(row=>row.user_id));
  const work=Promise.all(recipients.map(user=>sendPush(env,'staff_appointment',
    {user,deliveryCategory:'library',inboxId:visible.has(user)?prefix+user:undefined},{title,body,path,tag:prefix+user})
    .catch(error=>console.error('Library push failed',error.name))));
  if(ctx?.waitUntil)ctx.waitUntil(work);else await work;
}
