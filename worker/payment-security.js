import {RequestError} from './common.js';
import {json,payload} from './http.js';
import {passwordHash,accountTransport} from './accounts.js';
import {same} from './identity-crypto.js';
import {communityLimit} from './rate-limits.js';
import {requireManagement,canManage} from './roles.js';
const lifetime=10*60*1000;
const allowed=identity=>identity.email&&['finance','shop','events'].some(area=>canManage(identity,area));
const writeAudit=(db,identity,action,target,outcome)=>db.prepare('INSERT INTO payment_security_audit(actor_id,action,target,created_at,outcome) VALUES (?,?,?,?,?)').bind(identity.userId,action,target,Date.now(),outcome);
const active=(db,identity,area)=>db.prepare(`SELECT 1 FROM payment_step_up u JOIN account_sessions s ON s.token_hash=u.token_hash AND s.user_id=u.user_id
 JOIN application_roles r ON r.user_id=u.user_id WHERE u.token_hash=? AND u.user_id=? AND u.expires>? AND s.expires>? AND r.role IN ('administrator',?)`).bind(identity.tokenHash??'',identity.userId,Date.now(),Date.now(),area+'_manager');
export async function requirePaymentStepUp(env,identity,area,action,target=''){
  requireManagement(identity,area);
  // Audit only explicitly authorized actions, with no passwords, provider URLs,
  // customer IDs, card data or request bodies.
  const db=env.DB;
  const now=Date.now();
  const result=await db.prepare(`INSERT INTO payment_security_audit(actor_id,action,target,created_at,outcome)
    SELECT ?,?,?,?,'authorized' WHERE EXISTS(
      SELECT 1 FROM payment_step_up u JOIN account_sessions s ON s.token_hash=u.token_hash AND s.user_id=u.user_id JOIN application_roles r ON r.user_id=u.user_id
      WHERE u.token_hash=? AND u.user_id=? AND u.expires>? AND s.expires>? AND r.role IN ('administrator',?))`)
    .bind(identity.userId,String(action).slice(0,80),String(target).slice(0,100),now,identity.tokenHash??'',identity.userId,now,now,area+'_manager').run();
  if(!result.meta.changes)throw new RequestError('Confirm your password to unlock protected payment tools.',428);
}
export async function recheckPaymentAuthorization(env,identity,area){
  if(!await active(env.DB,identity,area).first())throw new RequestError('Payment authorization changed. The action needs review before continuing.',409);
}
export async function paymentSecurityRoute(request,env,identity,id){
  accountTransport(request);
  if(!identity.email)throw new RequestError('Sign in first.',401);
  if(!allowed(identity))throw new RequestError('Payment management access required.',403);
  const db=env.DB;
  if(id==='unlock'&&request.method==='POST'){
    await communityLimit(request,db,identity.userId,'payment-unlock',5,25);
    const {password,mfaCode}=await payload(request,4096);
    const account=await db.prepare('SELECT salt,password_hash FROM accounts WHERE user_id=?').bind(identity.userId).first();
    if(typeof password!=='string'||!password.length||password.length>128||!account||!same(account.password_hash,await passwordHash(password,account.salt))){
      const now=Date.now(),window=Math.floor(now/600000);
      // A wrong password clears the current unlock and repeated failures
      // generate one quiet, private finance notice per ten-minute window.
      await db.batch([writeAudit(db,identity,'unlock','','failed'),
        db.prepare('DELETE FROM payment_step_up WHERE token_hash=?').bind(identity.tokenHash),
        db.prepare(`INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
          SELECT 'finance:unlock-warning:'||?||':'||?||':'||a.user_id,a.user_id,'Payment security review','Repeated unsuccessful payment-tool password confirmations need review.','#finance',?
          FROM accounts a WHERE EXISTS(SELECT 1 FROM application_roles r WHERE r.user_id=a.user_id AND r.role IN ('administrator','finance_manager'))
          AND (SELECT count(*) FROM payment_security_audit WHERE actor_id=? AND action='unlock' AND outcome='failed' AND created_at>=?)>=3`).bind(identity.userId,window,now,identity.userId,window*600000)
      ]);
      throw new RequestError('Password is incorrect.',401);
    }
    const {verifyAccountMfa}=await import('./account-mfa.js');await verifyAccountMfa(env,identity.userId,mfaCode);
    const now=Date.now();
    const [result]=await db.batch([
      db.prepare(`INSERT INTO payment_step_up(token_hash,user_id,expires)
      SELECT s.token_hash,s.user_id,MIN(s.expires,?) FROM account_sessions s JOIN accounts a ON a.user_id=s.user_id
      WHERE s.token_hash=? AND s.user_id=? AND s.expires>? AND a.salt=? AND a.password_hash=?
      AND EXISTS(SELECT 1 FROM application_roles WHERE user_id=s.user_id AND role IN ('administrator','finance_manager','shop_manager','events_manager'))
      ON CONFLICT(token_hash) DO UPDATE SET expires=excluded.expires WHERE payment_step_up.user_id=excluded.user_id`).bind(now+lifetime,identity.tokenHash,identity.userId,now,account.salt,account.password_hash),
      db.prepare("INSERT INTO payment_security_audit(actor_id,action,target,created_at,outcome) SELECT ?,'unlock','',?,'verified' WHERE changes()>0").bind(identity.userId,now)
    ]);
    if(!result.meta.changes)throw new RequestError('Your session or permissions changed. Sign in again.',403);
    return json({ok:true,expires:now+lifetime});
  }
  if(id==='lock'&&request.method==='POST'){
    await db.batch([db.prepare('DELETE FROM payment_step_up WHERE token_hash=? AND user_id=?').bind(identity.tokenHash,identity.userId),writeAudit(db,identity,'lock','','locked')]);
    return json({ok:true});
  }
  if(id==='authorize-directory'&&request.method==='GET'){
    requireManagement(identity);
    if(env.ACS_PAYMENT_STEP_UP==='required')await requirePaymentStepUp(env,identity,'finance','admin:people-export-authorization');
    return json({ok:true});
  }
  if(id==='audit'&&request.method==='GET'){
    await requirePaymentStepUp(env,identity,'finance','audit-read');
    const {results}=await db.prepare('SELECT id,actor_id,action,target,created_at,outcome FROM payment_security_audit '+(identity.admin?'':"WHERE action NOT GLOB 'roles:*' AND action NOT GLOB 'admin:*' ")+'ORDER BY created_at DESC,id DESC LIMIT 100').all();
    return json({entries:results});
  }
  throw new RequestError('Payment security endpoint not found.',404);
}
