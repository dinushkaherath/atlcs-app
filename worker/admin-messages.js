import {RequestError} from './common.js';
import {json,payload,groupId} from './http.js';
import {communityLimit} from './rate-limits.js';

export async function adminMessages(request,db,identity) {
  if(!identity.email)throw new RequestError('Sign in to message administrators.',401);
  const url=new URL(request.url);
  const match=/^\/api\/(admin-messages|admin\/messages)(?:\/([^/]+))?$/.exec(url.pathname);
  if(!match)throw new RequestError('Not found.',404);
  const management=match[1]==='admin/messages';
  if(management&&!identity.admin)throw new RequestError('Administrator access required.',403);
  if(!management&&match[2])throw new RequestError('Not found.',404);
  const user=management?match[2]:identity.userId;
  if(request.method==='GET'&&!user){
    const before=Number(url.searchParams.get('before')??Number.MAX_SAFE_INTEGER);
    if(!Number.isSafeInteger(before)||before<1)throw new RequestError('Invalid cursor.');
    const {results}=await db.prepare(`SELECT m.user_id AS id,COALESCE(p.name,a.email) AS name,a.email,m.body,m.created,m.from_admin,m.id AS cursor
      FROM admin_messages m JOIN accounts a ON a.user_id=m.user_id LEFT JOIN profiles p ON p.user_id=a.user_id
      WHERE m.id=(SELECT MAX(id) FROM admin_messages WHERE user_id=m.user_id) AND m.id<? ORDER BY m.id DESC LIMIT 51`).bind(before).all();
    return json({threads:results.slice(0,50),next:results.length>50?results[49].cursor:null});
  }
  if(!user||!groupId.test(user))throw new RequestError('Conversation not found.',404);
  const account=await db.prepare('SELECT a.email,p.name FROM accounts a LEFT JOIN profiles p USING(user_id) WHERE a.user_id=?').bind(user).first();
  if(!account)throw new RequestError('Conversation not found.',404);
  if(management&&!await db.prepare('SELECT 1 FROM admin_messages WHERE user_id=? LIMIT 1').bind(user).first())throw new RequestError('Conversation not found.',404);
  if(request.method==='GET'){
    const before=Number(url.searchParams.get('before')??Number.MAX_SAFE_INTEGER);
    if(!Number.isSafeInteger(before)||before<1)throw new RequestError('Invalid cursor.');
    const {results}=await db.prepare(`SELECT m.id,m.body,m.created,m.from_admin,m.revealed_name,
      CASE WHEN ? AND m.from_admin=1 THEN COALESCE(p.name,a.email,'Former administrator') ELSE NULL END AS internal_name
      FROM admin_messages m LEFT JOIN accounts a ON a.user_id=m.admin_id LEFT JOIN profiles p ON p.user_id=m.admin_id
      WHERE m.user_id=? AND m.id<? ORDER BY m.id DESC LIMIT 101`).bind(Number(management),user,before).all();
    return json({name:account.name||account.email,messages:results.slice(0,100).reverse(),next:results.length>100?results[99].id:null});
  }
  if(request.method!=='POST')throw new RequestError('Method not allowed.',405);
  const data=await payload(request,24000);
  const body=typeof data.body==='string'?data.body.trim():'';
  if(!body||body.length>4000||('reveal' in data&&typeof data.reveal!=='boolean'))throw new RequestError('Enter a message of up to 4,000 characters.');
  await communityLimit(request,db,identity.userId,'admin-message-send',30,120);
  const name=management&&data.reveal?(await db.prepare('SELECT name FROM profiles WHERE user_id=?').bind(identity.userId).first())?.name:null;
  if(management&&data.reveal&&!name?.trim())throw new RequestError('Set your display name in Profile before revealing it.');
  const now=Date.now(),notice=crypto.randomUUID();
  const insert=db.prepare('INSERT INTO admin_messages(user_id,admin_id,from_admin,revealed_name,body,created) VALUES (?,?,?,?,?,?)')
    .bind(user,management?identity.userId:null,Number(management),name||null,body,now);
  const notify=management?
    db.prepare('INSERT INTO notification_inbox VALUES (?,?,?,?,?,?,NULL)').bind(notice,user,'Reply from ACS admins','An administrator replied to your message.','#admin-messages',now):
    db.prepare(`INSERT INTO notification_inbox SELECT ?||user_id,user_id,?,?,?,?,NULL FROM application_roles WHERE role='administrator' AND user_id<>?`)
      .bind(notice+':','New message to admins','A user sent a private message.','#admin/messages/'+user,now,user);
  await db.batch([insert,notify]);
  return json({ok:true},201);
}
