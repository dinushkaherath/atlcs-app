import {RequestError,encode64,encoder} from './common.js';
import {digest,same} from './identity-crypto.js';
import {json,payload} from './http.js';
import {passwordHash,accountTransport} from './accounts.js';
import {communityLimit} from './rate-limits.js';
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const base32=bytes=>{let n=0,bits=0,out='';for(const byte of bytes){n=(n<<8)|byte;bits+=8;while(bits>=5){bits-=5;out+=alphabet[(n>>>bits)&31];}}if(bits)out+=alphabet[(n<<(5-bits))&31];return out;};
const decode64=value=>Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
const configured=env=>typeof env.ACS_MFA_ENCRYPTION_SECRET==='string'&&env.ACS_MFA_ENCRYPTION_SECRET.length>=32&&env.ACS_MFA_ENCRYPTION_SECRET!==env.ACS_SESSION_SECRET;
async function key(env){
 if(!configured(env))throw new RequestError('Authenticator setup is currently unavailable.',503);
 return crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',encoder.encode('acs-mfa-v1:'+env.ACS_MFA_ENCRYPTION_SECRET)),{name:'AES-GCM'},false,['encrypt','decrypt']);
}
async function encrypt(env,user,secret){
 const iv=crypto.getRandomValues(new Uint8Array(12)),cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode(user)},await key(env),secret);
 return encode64(iv)+'.'+encode64(cipher);
}
async function decrypt(env,user,value){
 try{const [iv,cipher]=value.split('.');return new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:decode64(iv),additionalData:encoder.encode(user)},await key(env),decode64(cipher)));}
 catch{throw new RequestError('Authenticator verification is temporarily unavailable. Use a recovery code if available.',503);}
}
// RFC 6238, SHA-1, 30-second counter, six decimal digits.
export async function totp(secret,counter){
 const buffer=new ArrayBuffer(8);new DataView(buffer).setBigUint64(0,BigInt(counter));const k=await crypto.subtle.importKey('raw',secret,{name:'HMAC',hash:'SHA-1'},false,['sign']);
 const h=new Uint8Array(await crypto.subtle.sign('HMAC',k,buffer));const offset=h.at(-1)&15;
 return String((new DataView(h.buffer).getUint32(offset)&0x7fffffff)%1000000).padStart(6,'0');
}
async function matchingCounter(secret,code,now=Date.now()){
 if(typeof code!=='string'||!/^\d{6}$/.test(code))return null;
 const current=Math.floor(now/30000);
 for(const c of [current,current-1,current+1])if(c>=0&&same(await totp(secret,c),code))return c;
 return null;
}
const recoveryHash=(user,code)=>digest('acs-mfa-recovery:'+user+':'+code.toUpperCase().replaceAll('-','').trim());
const codeSet=()=>Array.from({length:8},()=>Array.from(crypto.getRandomValues(new Uint8Array(10)),b=>b.toString(16).padStart(2,'0')).join('').toUpperCase().match(/.{1,5}/g).join('-'));
export async function verifyAccountMfa(env,user,code){
 const db=env.DB,mfa=await db.prepare('SELECT encrypted_secret,last_counter FROM account_mfa WHERE user_id=?').bind(user).first();
 if(!mfa)return false;
 if(typeof code!=='string'||!code.trim())throw new RequestError('Enter your authenticator code or a recovery code.',428);
 const input=code.trim();
 if(/^[A-Fa-f0-9-]{20,23}$/.test(input)){
   const result=await db.prepare('DELETE FROM account_mfa_recovery WHERE user_id=? AND code_hash=? AND EXISTS(SELECT 1 FROM account_mfa WHERE user_id=? AND encrypted_secret=?)').bind(user,await recoveryHash(user,input),user,mfa.encrypted_secret).run();
   if(result.meta.changes)return mfa.encrypted_secret;
 }else{
   const counter=await matchingCounter(await decrypt(env,user,mfa.encrypted_secret),input);
   if(counter!==null&&counter>mfa.last_counter){
     const result=await db.prepare('UPDATE account_mfa SET last_counter=? WHERE user_id=? AND encrypted_secret=? AND last_counter<?').bind(counter,user,mfa.encrypted_secret,counter).run();
     if(result.meta.changes)return mfa.encrypted_secret;
   }
 }
 throw new RequestError('Authenticator or recovery code is incorrect or already used.',401);
}
async function confirmPassword(request,env,identity,password){
 await communityLimit(request,env.DB,identity.userId,'mfa-settings',6,30);
 const account=await env.DB.prepare('SELECT salt,password_hash FROM accounts WHERE user_id=?').bind(identity.userId).first();
 if(!account||typeof password!=='string'||!password.length||password.length>128||!same(account.password_hash,await passwordHash(password,account.salt)))throw new RequestError('Password is incorrect.',401);
 return account;
}
export async function accountMfaRoute(request,env,identity,id){
 accountTransport(request);if(!identity.email)throw new RequestError('Sign in first.',401);
 const db=env.DB,user=identity.userId,now=Date.now();
 if(id==='status'&&request.method==='GET'){
   const enabled=Boolean(await db.prepare('SELECT 1 FROM account_mfa WHERE user_id=?').bind(user).first());
   const count=(await db.prepare('SELECT count(*) n FROM account_mfa_recovery WHERE user_id=?').bind(user).first()).n;
   return json({available:configured(env),enabled,recoveryRemaining:count,required:env.ACS_MANAGER_MFA_REQUIRED==='1'&&Boolean((identity.actualRoles??identity.roles)?.length)});
 }
 if(request.method!=='POST')throw new RequestError('Use POST for this action.',405);
 const body=await payload(request,4096);
 if(id==='setup'){
   await confirmPassword(request,env,identity,body.password);
   if(await db.prepare('SELECT 1 FROM account_mfa WHERE user_id=?').bind(user).first())throw new RequestError('Authenticator is already enabled.',409);
   const secret=crypto.getRandomValues(new Uint8Array(20)),encrypted=await encrypt(env,user,secret);
   const saved=await db.prepare(`INSERT INTO account_mfa_enrollment(user_id,token_hash,encrypted_secret,expires)
     SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM account_sessions WHERE token_hash=? AND user_id=? AND expires>?) AND NOT EXISTS(SELECT 1 FROM account_mfa WHERE user_id=?)
     ON CONFLICT(user_id) DO UPDATE SET token_hash=excluded.token_hash,encrypted_secret=excluded.encrypted_secret,expires=excluded.expires`).bind(user,identity.tokenHash,encrypted,now+600000,identity.tokenHash,user,now,user).run();
   if(!saved.meta.changes)throw new RequestError('Account security changed. Sign in again.',409);
   return json({secret:base32(secret),expires:now+600000});
 }
 if(id==='confirm'){
   await communityLimit(request,db,user,'mfa-confirm',5,25);
   const enrollment=await db.prepare('SELECT encrypted_secret FROM account_mfa_enrollment WHERE user_id=? AND token_hash=? AND expires>?').bind(user,identity.tokenHash,now).first();
   if(!enrollment)throw new RequestError('Setup expired. Start again.',409);
   const counter=await matchingCounter(await decrypt(env,user,enrollment.encrypted_secret),body.code);
   if(counter===null)throw new RequestError('Enter a valid authenticator code.',401);
   const codes=codeSet(),hashes=await Promise.all(codes.map(c=>recoveryHash(user,c)));
   const [saved]=await db.batch([
     db.prepare(`INSERT OR IGNORE INTO account_mfa(user_id,encrypted_secret,last_counter,enabled_at)
       SELECT user_id,encrypted_secret,?,? FROM account_mfa_enrollment WHERE user_id=? AND token_hash=? AND expires>? AND encrypted_secret=?
       AND EXISTS(SELECT 1 FROM account_sessions WHERE token_hash=? AND user_id=? AND expires>?)`).bind(counter,now,user,identity.tokenHash,now,enrollment.encrypted_secret,identity.tokenHash,user,now),
     db.prepare(`INSERT INTO account_mfa_recovery(user_id,code_hash) SELECT ?,value FROM json_each(?) WHERE changes()>0`).bind(user,JSON.stringify(hashes)),
     db.prepare('DELETE FROM account_mfa_enrollment WHERE user_id=? AND encrypted_secret=?').bind(user,enrollment.encrypted_secret),
     db.prepare('DELETE FROM account_sessions WHERE user_id=? AND token_hash<>? AND EXISTS(SELECT 1 FROM account_mfa WHERE user_id=? AND encrypted_secret=?)').bind(user,identity.tokenHash,user,enrollment.encrypted_secret)
   ]);
   if(!saved.meta.changes)throw new RequestError('Setup changed. Refresh your account security.',409);
   return json({ok:true,recoveryCodes:codes});
 }
 if(id==='disable'||id==='regenerate'){
   await confirmPassword(request,env,identity,body.password);
   if(id==='disable'&&env.ACS_MANAGER_MFA_REQUIRED==='1'&&(identity.actualRoles??identity.roles)?.length)throw new RequestError('Management accounts must keep two-factor authentication enabled.',403);
   const verified=await verifyAccountMfa(env,user,body.code);if(!verified)throw new RequestError('Authenticator is not enabled.',409);
   if(id==='disable'){
     const [removed]=await db.batch([db.prepare('DELETE FROM account_mfa WHERE user_id=? AND encrypted_secret=? AND EXISTS(SELECT 1 FROM account_sessions WHERE token_hash=? AND user_id=? AND expires>?)').bind(user,verified,identity.tokenHash,user,now),db.prepare('DELETE FROM account_sessions WHERE user_id=? AND token_hash<>? AND changes()>0').bind(user,identity.tokenHash)]);
     if(!removed.meta.changes)throw new RequestError('Account security changed.',409);
     return json({ok:true});
   }
   const codes=codeSet(),hashes=await Promise.all(codes.map(c=>recoveryHash(user,c)));
   const [removed,inserted]=await db.batch([db.prepare('DELETE FROM account_mfa_recovery WHERE user_id=? AND EXISTS(SELECT 1 FROM account_mfa WHERE user_id=? AND encrypted_secret=?) AND EXISTS(SELECT 1 FROM account_sessions WHERE token_hash=? AND user_id=? AND expires>?)').bind(user,user,verified,identity.tokenHash,user,now),db.prepare('INSERT INTO account_mfa_recovery(user_id,code_hash) SELECT ?,value FROM json_each(?) WHERE EXISTS(SELECT 1 FROM account_mfa WHERE user_id=? AND encrypted_secret=?) AND EXISTS(SELECT 1 FROM account_sessions WHERE token_hash=? AND user_id=? AND expires>?)').bind(user,JSON.stringify(hashes),user,verified,identity.tokenHash,user,now)]);
   if(!inserted.meta.changes)throw new RequestError('Account security changed.',409);
   return json({ok:true,recoveryCodes:codes});
 }
 throw new RequestError('Account authenticator endpoint not found.',404);
}
