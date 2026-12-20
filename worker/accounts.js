import { encoder,encode64,RequestError } from './common.js';
import { json,short,groupId,payload } from './http.js';
import { same,digest } from './identity-crypto.js';
import { authLimit,communityLimit } from './rate-limits.js';
import { resetEmailConfigured,sendResetEmail } from './email.js';
import { drainMediaDeletions } from './media-cleanup.js';
import { communityInboxFilter } from './notification-settings.js';

// Coarse human-readable descriptions only; no full user-agent or IP history.
function deviceLabel(request){
  const ua=(request.headers.get('User-Agent')??'').slice(0,500);
  const system=/iPhone/i.test(ua)?'iPhone':/iPad/i.test(ua)?'iPad':/Android/i.test(ua)?'Android':/Windows/i.test(ua)?'Windows':/Macintosh|Mac OS X/i.test(ua)?'Mac':/Linux/i.test(ua)?'Linux':'Unknown device';
  const browser=/Edg/i.test(ua)?'Edge':/Firefox|FxiOS/i.test(ua)?'Firefox':/Chrome|CriOS/i.test(ua)?'Chrome':/Safari/i.test(ua)?'Safari':'Browser';
  return system+' · '+browser;
}
// Mirrors the application_roles view without its per-request cross join over every account.
const staffImpliedRoles=['events_manager','announcements_manager','media_manager','community_manager','reading_manager','resources_manager'];
const coachImpliedRoles=[...staffImpliedRoles,'finance_manager','shop_manager'];
export function withImpliedRoles(assigned){
  if(assigned.includes('intern'))assigned=[...assigned,'staff'];
  const implied=assigned.includes('staff_coach')?coachImpliedRoles:assigned.includes('staff')?staffImpliedRoles:[];
  return [...new Set([...assigned,...implied])];
}
const newDeviceId=()=>crypto.randomUUID().replaceAll('-','');
export const sessionDetails=(db,tokenHash,request,now)=>db.prepare('INSERT INTO account_session_details(token_hash,device_id,device_label,created_at,last_seen) SELECT token_hash,?,?,?,? FROM account_sessions WHERE token_hash=?').bind(newDeviceId(),deviceLabel(request),now,now,tokenHash);
export async function session(request,env,guestOnly=false) {
  if (!env.ACS_SESSION_SECRET) throw new RequestError('The app service has not been configured.',503);
  const cookieHeader=request.headers.get('cookie')??'';
  const accountToken=cookieHeader.match(/(?:^|;\s*)acs_account=([\w-]{43})(?:;|$)/)?.[1];
  if (accountToken&&!guestOnly) {
    accountTransport(request);
    const tokenHash=await digest(accountToken);
    const account=await env.DB.prepare(`SELECT a.user_id,a.email,d.device_id,d.last_seen,EXISTS(SELECT 1 FROM account_mfa WHERE user_id=a.user_id) AS mfa_enrolled,
      (SELECT group_concat(role) FROM (
        SELECT 'administrator' AS role FROM media_admins WHERE user_id=a.user_id
        UNION ALL SELECT role FROM account_roles WHERE user_id=a.user_id
        UNION ALL SELECT 'intern' FROM staff_intern_grants WHERE user_id=a.user_id
      )) AS roles,
      EXISTS(SELECT 1 FROM community_memberships WHERE user_id=a.user_id) AS community_approved
      FROM account_sessions s JOIN accounts a ON a.user_id=s.user_id LEFT JOIN account_session_details d ON d.token_hash=s.token_hash WHERE s.token_hash=? AND s.expires>?`).bind(tokenHash,Date.now()).first();
    if (account) {
      const now=Date.now();
      // One activity write per session per hour; legacy sessions are labeled
      // on their first authenticated request without inventing creation dates.
      if(!account.device_id||account.last_seen==null||account.last_seen<now-3600000){
        await env.DB.prepare(`INSERT INTO account_session_details(token_hash,device_id,device_label,last_seen)
          SELECT token_hash,?,?,? FROM account_sessions WHERE token_hash=? AND expires>?
          ON CONFLICT(token_hash) DO UPDATE SET last_seen=excluded.last_seen,device_label=excluded.device_label
          WHERE account_session_details.last_seen IS NULL OR account_session_details.last_seen<?`).bind(newDeviceId(),deviceLabel(request),now,tokenHash,now,now-3600000).run();
      }
      const actualRoles=withImpliedRoles(account.roles?.split(',')??[]),managementLocked=env.ACS_MANAGER_MFA_REQUIRED==='1'&&actualRoles.length>0&&!account.mfa_enrolled;
      const roles=managementLocked?[]:actualRoles;
      return {userId:account.user_id,email:account.email,admin:roles.includes('administrator'),roles,actualRoles,managementLocked,
        communityApproved:actualRoles.includes('administrator')||Boolean(account.community_approved),tokenHash};
    }
  }
  const key=await guestKey(env.ACS_SESSION_SECRET);
  const sign=async value=>encode64(await crypto.subtle.sign('HMAC',key,encoder.encode(value)));
  const cookie=cookieHeader.match(/(?:^|;\s*)acs_session=([^;]+)/)?.[1]??'';
  const [userId,signature]=cookie.split('.');
  if (groupId.test(userId)&&signature&&same(signature,await sign(userId))) {
    const account=await env.DB.prepare('SELECT 1 FROM accounts WHERE user_id=?').bind(userId).first();
    if (!account&&!await env.DB.prepare('SELECT 1 FROM retired_identities WHERE user_id=?').bind(userId).first()) return {userId};
  }
  const id=crypto.randomUUID();
  const secure=new URL(request.url).protocol==='https:'?'; Secure':'';
  return {userId:id,cookie:'acs_session='+id+'.'+await sign(id)+'; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000'+secure};
}
// The guest signing key is imported once per Worker instance and per secret.
const guestKeys=new Map();
function guestKey(secret){
  if(!guestKeys.has(secret)){
    guestKeys.clear();
    guestKeys.set(secret,crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']).catch(error=>{guestKeys.delete(secret);throw error;}));
  }
  return guestKeys.get(secret);
}
export const accountLifetime=30*24*60*60;
export function accountCookie(request,value,maxAge) {
  const secure=new URL(request.url).protocol==='https:'?'; Secure':'';
  return 'acs_account='+value+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+maxAge+secure;
}
function secureAccountUrl(url) {
  return url.protocol==='https:'||(url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname));
}
export function accountTransport(request) {
  if (!secureAccountUrl(new URL(request.url))) {
    throw new RequestError('Open the HTTPS preview to use email and password.',403);
  }
}
export async function passwordHash(password,salt) {
  const key=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits']);
  // Workerd caps the iteration count. Hash six PBKDF2 blocks so verifying the stored value needs every block.
  const blocks=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:encoder.encode(salt),iterations:100000},key,1536);
  return encode64(await crypto.subtle.digest('SHA-256',blocks));
}
export const emailPattern=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const resetLifetime=30*60*1000;
const resetCodeRange=100_000_000;
function resetCode() {
  const value=new Uint32Array(1);
  const limit=2**32-(2**32%resetCodeRange);
  do {crypto.getRandomValues(value);} while (value[0]>=limit);
  return String(value[0]%resetCodeRange).padStart(8,'0');
}
async function resetCodeHash(env,email,code) {
  const key=await crypto.subtle.importKey('raw',encoder.encode(env.ACS_SESSION_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return encode64(await crypto.subtle.sign('HMAC',key,encoder.encode('password-reset-code:'+email+':'+code)));
}
export function accountEmail(value) {
  const email=typeof value==='string'?value.trim().toLowerCase():'';
  if (email.length>254||!emailPattern.test(email)) throw new RequestError('Enter a valid email address.');
  return email;
}
async function emailPasswordReset(env,email) {
  const db=env.DB;
  const account=await db.prepare(`SELECT user_id,salt,password_hash FROM accounts WHERE email=?`).bind(email).first();
  if (!account) return;
  const code=resetCode();
  const tokenHash=await resetCodeHash(env,email,code);
  const saved=await db.prepare(`INSERT INTO password_resets(token_hash,user_id,expires)
    SELECT ?,user_id,? FROM accounts WHERE user_id=? AND salt=? AND password_hash=?
    ON CONFLICT(token_hash) DO UPDATE SET expires=excluded.expires`)
    .bind(tokenHash,Date.now()+resetLifetime,account.user_id,account.salt,account.password_hash).run();
  if (!saved.meta.changes) return;
  await sendResetEmail(env,email,
    'Your password reset code is:\n\n'+code+
    '\n\nEnter this code in ACS within 30 minutes to choose a new password.'+
    '\n\nIf you did not request a password reset, you can ignore this email.');
}

export async function accountDevices(request,env,identity){
  accountTransport(request);
  if(!identity.email)throw new RequestError('Sign in to see your devices.',401);
  if(request.method!=='GET')throw new RequestError('Use GET to view sessions.',405);
  const {results}=await env.DB.prepare(`SELECT d.device_id AS id,d.device_label AS label,d.created_at,d.last_seen,s.expires,(s.token_hash=?) AS current
    FROM account_sessions s JOIN account_session_details d ON d.token_hash=s.token_hash
    WHERE s.user_id=? AND s.expires>? ORDER BY current DESC,COALESCE(d.last_seen,0) DESC,d.device_id LIMIT 101`).bind(identity.tokenHash,identity.userId,Date.now()).all();
  const {results:history}=await env.DB.prepare('SELECT action,device_label,created_at FROM account_security_events WHERE user_id=? ORDER BY id DESC LIMIT 30').bind(identity.userId).all();
  return json({devices:results.slice(0,100),hasMore:results.length>100,history});
}
export async function accountRoute(request,env,identity,action,ctx) {
  accountTransport(request);
  const db=env.DB;
  const body=await payload(request);
  if (action==='sign-out') {
    const guest=identity.tokenHash?await session(request,env,true):null;
    if (identity.tokenHash) await db.prepare('DELETE FROM account_sessions WHERE token_hash=?').bind(identity.tokenHash).run();
    const response=json({ok:true});
    response.headers.append('Set-Cookie',accountCookie(request,'',0));
    if (guest?.cookie) response.headers.append('Set-Cookie',guest.cookie);
    return response;
  }
  if (action==='request-password-reset') {
    const email=accountEmail(body.email);
    if (!resetEmailConfigured(env)) {
      throw new RequestError('Password reset email is temporarily unavailable.',503);
    }
    await communityLimit(request,db,email,'password-reset-request',3,20);
    // Return the same response before looking up the account or contacting the provider.
    ctx.waitUntil(emailPasswordReset(env,email).catch(error=>{
      const reason=/^E_[A-Z_]{1,60}$/.test(error?.code)?error.code:'UNCONFIRMED';
      console.warn('Password reset email could not be confirmed.',reason);
    }));
    return json({ok:true},202);
  }
  if (action==='reset-password') {
    const email=accountEmail(body.email);
    const code=typeof body.code==='string'?body.code.trim():'';
    if (!/^[0-9]{8}$/.test(code)) throw new RequestError('Enter the eight-digit code from your email.');
    if (typeof body.newPassword!=='string'||body.newPassword.length<12||body.newPassword.length>128) throw new RequestError('Use 12–128 characters for the new password.');
    await communityLimit(request,db,email,'password-reset-confirm',10,50);
    const tokenHash=await resetCodeHash(env,email,code);
    const record=await db.prepare('SELECT user_id FROM password_resets WHERE token_hash=? AND expires>?').bind(tokenHash,Date.now()).first();
    if (!record) throw new RequestError('This reset code is invalid or has expired.');
    const salt=encode64(crypto.getRandomValues(new Uint8Array(16)));
    const hash=await passwordHash(body.newPassword,salt);
    const user=record.user_id;
    // Consume every outstanding code and revoke sessions only if this reset won the race.
    const results=await db.batch([
      db.prepare(`UPDATE accounts SET salt=?,password_hash=? WHERE user_id=?
        AND EXISTS (SELECT 1 FROM password_resets WHERE token_hash=? AND user_id=? AND expires>?)`).bind(salt,hash,user,tokenHash,user,Date.now()),
      db.prepare('DELETE FROM password_resets WHERE user_id=? AND EXISTS (SELECT 1 FROM accounts WHERE user_id=? AND salt=? AND password_hash=?)').bind(user,user,salt,hash),
      db.prepare('DELETE FROM account_sessions WHERE user_id=? AND EXISTS (SELECT 1 FROM accounts WHERE user_id=? AND salt=? AND password_hash=?)').bind(user,user,salt,hash)
    ]);
    if (!results[0].meta.changes) throw new RequestError('This reset code is invalid or has expired.');
    return json({ok:true});
  }
  if (['change-password','sign-out-all','export','delete-account','revoke-device'].includes(action)) {
    if (!identity.email) throw new RequestError('Sign in first.',401);
    const user=identity.userId;
    const account=await db.prepare('SELECT salt,password_hash FROM accounts WHERE user_id=?').bind(user).first();
    await authLimit(request,db,identity.email,user);
    if(!account||typeof body.password!=='string'||body.password.length>128||!same(account.password_hash,await passwordHash(body.password,account.salt))) throw new RequestError('Password is incorrect.',401);
    const {verifyAccountMfa}=await import('./account-mfa.js');await verifyAccountMfa(env,user,body.mfaCode);
    if(action==='revoke-device'){
      if(typeof body.deviceId!=='string'||!/^[a-f0-9]{32}$/.test(body.deviceId))throw new RequestError('Choose a valid device.');
      const now=Date.now(),target=await db.prepare(`SELECT s.token_hash,d.device_label FROM account_sessions s JOIN account_session_details d ON d.token_hash=s.token_hash
        WHERE d.device_id=? AND s.user_id=? AND s.expires>?`).bind(body.deviceId,user,now).first();
      if(!target)throw new RequestError('This device session is no longer available.',404);
      if(target.token_hash===identity.tokenHash)throw new RequestError('Use Sign out for this device.',409);
      const [revoked]=await db.batch([
        db.prepare(`DELETE FROM account_sessions WHERE token_hash=? AND user_id=? AND token_hash<>? AND EXISTS(SELECT 1 FROM account_sessions WHERE token_hash=? AND user_id=? AND expires>?)
          AND EXISTS(SELECT 1 FROM accounts WHERE user_id=? AND salt=? AND password_hash=?)`).bind(target.token_hash,user,identity.tokenHash,identity.tokenHash,user,now,user,account.salt,account.password_hash),
        db.prepare("INSERT INTO account_security_events(user_id,action,device_label,created_at) SELECT ?,'revoke_device',?,? WHERE changes()>0").bind(user,target.device_label,now)
      ]);
      if(!revoked.meta.changes)throw new RequestError('The session changed. Refresh your devices.',409);
      return json({ok:true});
    }
    if(action==='delete-account') {
      if(body.confirmation!=='DELETE') throw new RequestError('Type DELETE to confirm.');
      const adminDeletion='Administrator accounts must be reviewed and demoted before deletion.';
      if(identity.admin||identity.actualRoles?.includes('administrator')) throw new RequestError(adminDeletion,409);
      if(await db.prepare('SELECT 1 FROM groups WHERE owner=? LIMIT 1').bind(user).first()) throw new RequestError('Transfer or remove your owned groups before deleting your account.',409);
      const tables=['profiles','members','messages','reel_comments','reel_reactions','glimmer_views','glimmer_reports','hub_event_rsvps','group_prayers','group_prayer_responses','group_polls','group_poll_votes','group_song_lists','push_retries','push_subscriptions','push_preferences','quiet_hours','group_reads','notification_inbox'];
      const queries=[db.prepare('INSERT INTO retired_identities VALUES (?)').bind(user),db.prepare('INSERT OR IGNORE INTO pending_media_deletions SELECT id FROM community_reels WHERE user_id=?').bind(user),db.prepare('DELETE FROM glimmer_views WHERE reel_id IN (SELECT id FROM community_reels WHERE user_id=?)').bind(user),...tables.map(t=>db.prepare('DELETE FROM '+t+' WHERE user_id=?').bind(user)),db.prepare('DELETE FROM community_reels WHERE user_id=?').bind(user),db.prepare('DELETE FROM accounts WHERE user_id=?').bind(user)];
      try {await db.batch(queries);}
      catch(error) {
        if (error.message.includes(adminDeletion)) throw new RequestError(adminDeletion,409);
        if(error.message.includes('Resolve outstanding shop orders before deleting your account.'))throw new RequestError('Resolve outstanding pickup or checkout orders before deleting your account.',409);
        if(error.message.includes('Cancel monthly giving before deleting your account.'))throw new RequestError('Cancel monthly giving in Giving history before deleting your account.',409);
        throw error;
      }
      // Storage cleanup is retryable; records are already inaccessible through the API.
      await drainMediaDeletions(env);
      const response=json({ok:true});response.headers.append('Set-Cookie',accountCookie(request,'',0));return response;
    }
    if(action==='export') {
      const data={email:identity.email,phone:(await db.prepare('SELECT phone FROM account_phones WHERE user_id=?').bind(user).first())?.phone??''};
      const tables=['profiles','profile_avatars','hub_event_rsvps','push_preferences','notification_delivery','email_preferences','quiet_hours','morning_revival','morning_revival_content'];
      const community=['members','community_reels','reel_comments','reel_comment_hearts','reel_reactions','glimmer_views',
        'glimmer_reports','group_prayers','group_prayer_responses','group_prayer_times','group_polls','group_poll_votes','group_song_lists','group_reads'];
      for(const table of tables) {
        data[table]=(await db.prepare('SELECT * FROM '+table+' WHERE user_id=?').bind(user).all()).results;
      }
      data.shop_orders=(await db.prepare(`SELECT s.id,o.status,o.amount_cents,o.currency,s.fulfillment,s.refunded_cents,s.created_at,s.paid_at,s.ready_at,s.picked_up_at FROM shop_orders s JOIN payment_orders o ON o.id=s.id WHERE s.owner_id=? ORDER BY s.created_at DESC`).bind(user).all()).results;
      data.shop_order_lines=(await db.prepare(`SELECT l.order_id,l.product_title,l.size,l.color,l.pickup_details,l.preorder,l.quantity,l.unit_cents FROM shop_order_lines l JOIN shop_orders s ON s.id=l.order_id WHERE s.owner_id=?`).bind(user).all()).results;
      data.giving=(await db.prepare(`SELECT g.fund_title,g.frequency,g.state,o.amount_cents,o.currency,o.status,g.refunded_cents,g.cancel_at_period_end,g.period_end,o.created_at,g.paid_at FROM giving_checkouts g JOIN payment_orders o ON o.id=g.order_id WHERE g.owner_id=? ORDER BY o.created_at DESC`).bind(user).all()).results;
      data.giving_invoices=(await db.prepare(`SELECT g.fund_title,i.amount_cents,i.refunded_cents,i.currency,i.paid_at FROM giving_invoices i JOIN giving_checkouts g ON g.order_id=i.order_id WHERE g.owner_id=? ORDER BY i.paid_at DESC`).bind(user).all()).results;
      data.admin_messages=(await db.prepare('SELECT id,from_admin,revealed_name,body,created FROM admin_messages WHERE user_id=? ORDER BY id').bind(user).all()).results;
      data.shared_album_uploads=(await db.prepare('SELECT i.album_id,a.title AS album,i.name,i.caption,i.mime,i.size,i.taken_at,i.created_at FROM shared_album_items i JOIN shared_albums a ON a.id=i.album_id WHERE i.uploader_id=? ORDER BY i.created_at').bind(user).all()).results;
      data.shared_album_comments=(await db.prepare('SELECT i.album_id,a.title AS album,i.name AS item,c.body,c.created_at FROM shared_album_comments c JOIN shared_album_items i ON i.id=c.item_id JOIN shared_albums a ON a.id=i.album_id WHERE c.user_id=? ORDER BY c.created_at').bind(user).all()).results;
      data.shared_album_access_requests=(await db.prepare('SELECT album_id,message,created_at,declined_at FROM shared_album_access_requests WHERE user_id=? ORDER BY created_at').bind(user).all()).results;
      data.shared_album_reactions=(await db.prepare('SELECT i.album_id,a.title AS album,i.name AS item,r.reaction,r.created_at FROM shared_album_reactions r JOIN shared_album_items i ON i.id=r.item_id JOIN shared_albums a ON a.id=i.album_id WHERE r.user_id=? ORDER BY r.created_at').bind(user).all()).results;
      data.shared_album_tags=(await db.prepare('SELECT i.album_id,a.title AS album,i.name AS item,t.x IS NOT NULL AS face,t.created_at FROM shared_album_tags t JOIN shared_album_items i ON i.id=t.item_id JOIN shared_albums a ON a.id=i.album_id WHERE t.user_id=? ORDER BY t.created_at').bind(user).all()).results;
      data.notification_inbox=(await db.prepare('SELECT * FROM notification_inbox WHERE user_id=?'+communityInboxFilter(identity)).bind(user).all()).results;
      data.personal_preferences=(await db.prepare('SELECT key,value FROM personal_preferences WHERE user_id=?').bind(user).all()).results;
      const content=await db.prepare('SELECT kind,item,value FROM account_content WHERE user_id=? AND value<>?')
        .bind(user,'null').all();
      data.account_content=content.results.map(row=>({...row,value:JSON.parse(row.value)}));
      if (identity.communityApproved) {
        for(const table of community) {
          data[table]=(await db.prepare('SELECT * FROM '+table+' WHERE user_id=?').bind(user).all()).results;
        }
        data.messages=(await db.prepare(`SELECT id,group_id,user_id,body,created,reply_to,edited_at,deleted_at,attachment_mime
          FROM messages WHERE user_id=?`).bind(user).all()).results;
        data.direct_messages=(await db.prepare(`SELECT m.conversation_id,m.id,m.body,m.created,m.read_at,m.attachment_mime,m.sender_id=? AS mine
          FROM direct_messages m JOIN direct_conversations c ON c.id=m.conversation_id
          WHERE c.first_user=? OR c.second_user=? ORDER BY m.id`).bind(user,user,user).all()).results;
        data.direct_message_email=(await db.prepare('SELECT enabled FROM direct_message_email WHERE user_id=?').bind(user).first())?.enabled!==0;
        data.groups=(await db.prepare('SELECT * FROM groups WHERE owner=?').bind(user).all()).results;
      } else {
        data.communityExportRequiresApproval=true;
      }
      return json(data);
    }
    if(action==='change-password') {
      if(typeof body.newPassword!=='string'||body.newPassword.length<12||body.newPassword.length>128)throw new RequestError('Use 12–128 characters for the new password.');
      const salt=encode64(crypto.getRandomValues(new Uint8Array(16))),hash=await passwordHash(body.newPassword,salt);
      // A concurrent recovery/password change or logout invalidates this request.
      // Subsequent mutations are guarded by the freshly generated credential, and
      // run in the same atomic D1 batch as the compare-and-swap update.
      const results=await db.batch([
        db.prepare(`UPDATE accounts SET salt=?,password_hash=? WHERE user_id=? AND salt=? AND password_hash=?
          AND EXISTS (SELECT 1 FROM account_sessions WHERE token_hash=? AND user_id=? AND expires>?)`).bind(salt,hash,user,account.salt,account.password_hash,identity.tokenHash,user,Date.now()),
        db.prepare('DELETE FROM password_resets WHERE user_id=? AND EXISTS (SELECT 1 FROM accounts WHERE user_id=? AND salt=? AND password_hash=?)').bind(user,user,salt,hash),
        db.prepare('DELETE FROM account_sessions WHERE user_id=? AND EXISTS (SELECT 1 FROM accounts WHERE user_id=? AND salt=? AND password_hash=?)').bind(user,user,salt,hash)
      ]);
      if(!results[0].meta.changes)throw new RequestError('Account security changed. Sign in again.',409);
    } else {
      const result=await db.prepare(`DELETE FROM account_sessions WHERE user_id=? AND EXISTS
        (SELECT 1 FROM accounts WHERE user_id=? AND salt=? AND password_hash=?)`).bind(user,user,account.salt,account.password_hash).run();
      if(!result.meta.changes)throw new RequestError('Account security changed. Sign in again.',409);
    }
    const response=json({ok:true});response.headers.append('Set-Cookie',accountCookie(request,'',0));return response;
  }
  if (!['sign-in','register'].includes(action)) throw new RequestError('This endpoint could not be found.',404);
  if (identity.email) throw new RequestError('Sign out before using another account.',409);
  const email=typeof body.email==='string'?body.email.trim().toLowerCase():'';
  const password=body.password;
  if (email.length>254||!emailPattern.test(email)||typeof password!=='string'||!password||password.length>128) {
    throw new RequestError('Enter a valid email address and password.');
  }
  await authLimit(request,db,email,identity.userId);
  const token=encode64(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash=await digest(token);
  const expiry=Date.now()+accountLifetime*1000;
  const existing=await db.prepare('SELECT user_id,salt,password_hash FROM accounts WHERE email=?').bind(email).first();
  let user=identity.userId;
  if (action==='register') {
    // New accounts go through the verified sign-up flow in signups.js.
    if (env.ACS_REQUIRE_EMAIL_VERIFICATION==='1') throw new RequestError('Sign up with the form so we can verify your email.',410);
    if (password.length<12) throw new RequestError('Choose a password with at least 12 characters.');
    const name=short(body.name,60);
    if (!name) throw new RequestError('Enter a display name.');
    if (existing) throw new RequestError('This account could not be created. Try signing in.',409);
    const salt=encode64(crypto.getRandomValues(new Uint8Array(16)));
    const hashed=await passwordHash(password,salt);
    try {
      await db.batch([
        db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').bind(user,email,salt,hashed),
        db.prepare('INSERT INTO account_registration_dates VALUES (?,?)').bind(user,Date.now()),
        db.prepare('INSERT INTO profiles VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET name=excluded.name').bind(user,name),
        db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').bind(tokenHash,user,expiry),
        sessionDetails(db,tokenHash,request,Date.now()),
        db.prepare('INSERT INTO push_preferences(user_id,announcements) VALUES (?,1) ON CONFLICT(user_id) DO NOTHING').bind(user)
      ]);
    } catch(error) {
      if (/UNIQUE constraint failed.*accounts/i.test(error.message)) throw new RequestError('This account could not be created. Try signing in.',409);
      throw error;
    }
  } else {
    const hash=await passwordHash(password,existing?.salt??'atlcs-no-account-placeholder');
    if (!existing||!same(existing.password_hash,hash)) throw new RequestError('Email or password is incorrect.',401);
    user=existing.user_id;
    const {verifyAccountMfa}=await import('./account-mfa.js');let verifiedMfa;
    try{verifiedMfa=await verifyAccountMfa(env,user,body.mfaCode);}catch(error){
      // Only a correct-password attempt with repeated rejected second factors
      // generates a quiet account notice; never echo a code or source address.
      if(error.status===401){
        const window=Math.floor(Date.now()/600000),scope=await digest('account-mfa-failed:'+user);
        const count=await db.prepare('INSERT INTO auth_attempts(scope,window,count) VALUES (?,?,1) ON CONFLICT(scope,window) DO UPDATE SET count=MIN(count+1,101) RETURNING count').bind(scope,window).first();
        if(count.count>=3)await db.prepare("INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created) VALUES (?,?,'Account security','Several sign-in attempts did not pass two-factor verification. Review your signed-in devices.','#profile',?)").bind('account:mfa-warning:'+user+':'+window,user,Date.now()).run();
      }
      throw error;
    }
    // The credentials may have changed while PBKDF2 was running. Do not mint
    // a session if a password change or recovery committed in the meantime.
    const now=Date.now();
    const [saved]=await db.batch([
      db.prepare(`INSERT INTO account_sessions(token_hash,user_id,expires) SELECT ?,user_id,? FROM accounts WHERE user_id=? AND salt=? AND password_hash=?
        AND ((? IS NULL AND NOT EXISTS(SELECT 1 FROM account_mfa WHERE user_id=accounts.user_id)) OR EXISTS(SELECT 1 FROM account_mfa WHERE user_id=accounts.user_id AND encrypted_secret=?))`).bind(tokenHash,expiry,user,existing.salt,existing.password_hash,verifiedMfa||null,verifiedMfa||null),
      sessionDetails(db,tokenHash,request,now),
      db.prepare("INSERT INTO account_security_events(user_id,action,device_label,created_at) SELECT ?,'sign_in',?,? WHERE EXISTS(SELECT 1 FROM account_sessions WHERE token_hash=?)").bind(user,deviceLabel(request),now,tokenHash),
      db.prepare(`INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
        SELECT ?,?,'Account security','Your account signed in on another session. Review signed-in devices in Profile if this was unexpected.','#profile',?
        WHERE EXISTS(SELECT 1 FROM account_sessions WHERE token_hash=? AND user_id=?) AND EXISTS(SELECT 1 FROM account_sessions WHERE user_id=? AND token_hash<>? AND expires>?)`).bind('account:signin:'+crypto.randomUUID(),user,now,tokenHash,user,user,tokenHash,now)
    ]);
    if(!saved.meta.changes)throw new RequestError('Email or password is incorrect.',401);
  }
  const response=json({ok:true},action==='register'?201:200);
  response.headers.append('Set-Cookie',accountCookie(request,token,accountLifetime));
  return response;
}
