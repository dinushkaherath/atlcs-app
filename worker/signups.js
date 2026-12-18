// Sign-up interest form, email verification for new accounts, and the staff list of sign-ups.
// See the "Sign-up as an interest form" spec in the atlcs.app project.
import { encoder,encode64,RequestError } from './common.js';
import { json,short,payload,groupId } from './http.js';
import { same,digest } from './identity-crypto.js';
import { communityLimit } from './rate-limits.js';
import { resetEmailConfigured,sendResetEmail,signupCodeHtml } from './email.js';
import { accountEmail,accountTransport,passwordHash,sessionDetails,accountCookie,accountLifetime } from './accounts.js';
import { isStaff } from './roles.js';

export const signupCampuses=['gt','gsu','emory','other'];
export const signupLevels=['undergrad','masters','phd','other'];
export const signupInterests=['one_on_one','club_meeting','sunday_worship','events','community','prayer','serving','exploring'];
const codeLifetime=15*60*1000,verifiedLifetime=30*60*1000,resendDelay=60*1000,maxAttempts=5;
const fail=(message,status=400)=>{throw new RequestError(message,status);};

export function atlantaYear(now=Date.now()){
  return Number(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric'}).format(now));
}

function signupFields(body,now){
  let name;
  if(body.firstName!==undefined||body.lastName!==undefined){
    const first=short(body.firstName,40),last=short(body.lastName,40);
    if(!first)fail('Enter your first name.');
    if(!last)fail('Enter your last name.');
    name=short(first+' '+last,60);
  }else name=short(body.name,60);
  if(!name)fail('Enter your name.');
  const email=accountEmail(body.email);
  const phone=short(body.phone,30);
  if(phone&&(!/^\+?[0-9 ().-]+$/.test(phone)||phone.replace(/\D/g,'').length<7))fail('Enter a valid phone number, or leave it blank.');
  if(typeof body.isStudent!=='boolean')fail('Tell us whether you are a college student.');
  const interests=Array.isArray(body.interests)?[...new Set(body.interests)]:[];
  if(interests.some(item=>!signupInterests.includes(item)))fail('Choose interests from the list.');
  const fields={name,email,phone,isStudent:body.isStudent,campus:null,campusOther:'',level:null,classYear:null,profession:'',interests};
  if(body.isStudent){
    if(!signupCampuses.includes(body.campus))fail('Choose your campus.');
    fields.campus=body.campus;
    if(body.campus==='other'){fields.campusOther=short(body.campusOther,100);if(!fields.campusOther)fail('Enter the name of your school.');}
    if(!signupLevels.includes(body.level))fail('Choose undergrad or graduate level.');
    fields.level=body.level;
    const year=atlantaYear(now);
    if(!Number.isInteger(body.classYear)||body.classYear<year||body.classYear>year+7)fail('Choose your expected graduation year.');
    fields.classYear=body.classYear;
  } else {
    fields.profession=short(body.profession,100);
    if(!fields.profession)fail('Enter your profession.');
  }
  return fields;
}

async function codeHash(env,email,code){
  const key=await crypto.subtle.importKey('raw',encoder.encode(env.ACS_SESSION_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return encode64(await crypto.subtle.sign('HMAC',key,encoder.encode('signup-code:'+email+':'+code)));
}
function newCode(){
  const value=new Uint32Array(1),limit=2**32-(2**32%1_000_000);
  do {crypto.getRandomValues(value);} while(value[0]>=limit);
  return String(value[0]%1_000_000).padStart(6,'0');
}
const codeText=code=>/^[0-9]{6}$/.test(code)?code:fail('Enter the six-digit code from your email.');

// Sends (or re-sends) a code unless one was sent in the last minute.
async function sendCode(env,email){
  const db=env.DB,now=Date.now();
  if(!resetEmailConfigured(env))fail('Verification email is temporarily unavailable. Your answers were saved; try creating your account later.',503);
  const code=newCode(),hash=await codeHash(env,email,code);
  const saved=await db.prepare(`INSERT INTO signup_verifications(email,code_hash,sent_at,expires,attempts,verified_at) VALUES (?,?,?,?,0,NULL)
    ON CONFLICT(email) DO UPDATE SET code_hash=excluded.code_hash,sent_at=excluded.sent_at,expires=excluded.expires,attempts=0,verified_at=NULL
    WHERE signup_verifications.sent_at<=?`).bind(email,hash,now,now+codeLifetime,now-resendDelay).run();
  if(!saved.meta.changes){
    const row=await db.prepare('SELECT sent_at FROM signup_verifications WHERE email=?').bind(email).first();
    return {sent:false,retryAfter:Math.max(1,Math.ceil(((row?.sent_at??now)+resendDelay-now)/1000))};
  }
  try{
    await sendResetEmail(env,email,'Your ACS sign-up code is:\n\n'+code+
      '\n\nEnter this code in the app within 15 minutes to verify your email and finish creating your atlcs.app account.'+
      '\n\nIf you did not sign up, you can ignore this email.','Your ACS sign-up code',signupCodeHtml(code));
  }catch(error){
    // Let the person try again right away.
    await db.prepare('DELETE FROM signup_verifications WHERE email=? AND code_hash=?').bind(email,hash).run();
    console.warn('Sign-up email could not be sent.',/^E_[A-Z_]{1,60}$/.test(error?.code)?error.code:'UNCONFIRMED');
    fail('We could not send the verification email. Check the address and try again.',502);
  }
  return {sent:true,retryAfter:resendDelay/1000};
}

async function checkCode(env,email,code,{requireVerified=false}={}){
  const db=env.DB,now=Date.now();
  const row=await db.prepare('SELECT * FROM signup_verifications WHERE email=?').bind(email).first();
  if(!row||row.expires<=now)fail('This code has expired. Send a new code.',410);
  if(row.attempts>=maxAttempts)fail('Too many incorrect codes. Send a new code.',429);
  if(!same(row.code_hash,await codeHash(env,email,code))){
    await db.prepare('UPDATE signup_verifications SET attempts=attempts+1 WHERE email=? AND code_hash=?').bind(email,row.code_hash).run();
    fail('That code is not correct. Check your email and try again.');
  }
  if(requireVerified&&!row.verified_at)fail('Verify your email first.',409);
  return row;
}

const accountFor=(db,email)=>db.prepare('SELECT user_id FROM accounts WHERE email=?').bind(email).first();

export async function signupRoute(request,env,identity,action){
  const db=env.DB,body=await payload(request);
  if(action==='interest'){
    const now=Date.now(),fields=signupFields(body,now),email=fields.email;
    const createAccount=body.createAccount===true;
    await communityLimit(request,db,email,'signup-interest',6,30);
    const existing=await db.prepare('SELECT id,account_id FROM signup_interests WHERE email=?').bind(email).first();
    const hasAccount=Boolean(await accountFor(db,email));
    // A verified person's answers can only be changed from their account.
    if(!existing?.account_id){
      await db.prepare(`INSERT INTO signup_interests(id,email,name,phone,is_student,campus,campus_other,level,class_year,profession,interests,wants_account,created_at,updated_at,revision)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)
        ON CONFLICT(email) DO UPDATE SET name=excluded.name,phone=excluded.phone,is_student=excluded.is_student,campus=excluded.campus,
          campus_other=excluded.campus_other,level=excluded.level,class_year=excluded.class_year,profession=excluded.profession,
          interests=excluded.interests,wants_account=MAX(signup_interests.wants_account,excluded.wants_account),updated_at=excluded.updated_at,
          revision=signup_interests.revision+1 WHERE signup_interests.account_id IS NULL`)
        .bind(existing?.id??crypto.randomUUID(),email,fields.name,fields.phone,Number(fields.isStudent),fields.campus,fields.campusOther,fields.level,
          fields.classYear,fields.profession,JSON.stringify(fields.interests),Number(createAccount&&!hasAccount),now,now).run();
    }
    if(hasAccount)return json({saved:true,accountExists:true});
    if(!createAccount)return json({saved:true});
    return json({saved:true,verification:await sendCode(env,email)});
  }
  if(action==='resend-signup-code'){
    const email=accountEmail(body.email);
    await communityLimit(request,db,email,'signup-code-resend',5,30);
    if(await accountFor(db,email))return json({accountExists:true});
    if(!await db.prepare('SELECT 1 FROM signup_interests WHERE email=?').bind(email).first())fail('Fill out the sign-up form first.',404);
    return json({verification:await sendCode(env,email)});
  }
  if(action==='verify-signup'){
    const email=accountEmail(body.email),code=codeText(body.code);
    await communityLimit(request,db,email,'signup-code-verify',10,60);
    const row=await checkCode(env,email,code);
    if(!row.verified_at)await db.prepare('UPDATE signup_verifications SET verified_at=?,expires=? WHERE email=? AND code_hash=?')
      .bind(Date.now(),Date.now()+verifiedLifetime,email,row.code_hash).run();
    return json({verified:true});
  }
  if(action==='complete-signup'){
    accountTransport(request);
    if(identity.email)fail('Sign out before creating another account.',409);
    const email=accountEmail(body.email),code=codeText(body.code),password=body.password;
    if(typeof password!=='string'||password.length<12||password.length>128)fail('Choose a password with 12–128 characters.');
    await communityLimit(request,db,email,'signup-complete',10,60);
    const row=await checkCode(env,email,code,{requireVerified:true});
    const interest=await db.prepare('SELECT id,name FROM signup_interests WHERE email=?').bind(email).first();
    if(!interest)fail('Fill out the sign-up form first.',404);
    if(await accountFor(db,email))fail('This email already has an account. Sign in instead.',409);
    const user=identity.userId,now=Date.now();
    const salt=encode64(crypto.getRandomValues(new Uint8Array(16))),hashed=await passwordHash(password,salt);
    const token=encode64(crypto.getRandomValues(new Uint8Array(32)));
    const tokenHash=await digest(token);
    try{
      await db.batch([
        db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').bind(user,email,salt,hashed),
        db.prepare('INSERT INTO account_registration_dates VALUES (?,?)').bind(user,now),
        db.prepare('INSERT INTO profiles VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET name=excluded.name').bind(user,interest.name),
        db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').bind(tokenHash,user,now+accountLifetime*1000),
        sessionDetails(db,tokenHash,request,now),
        db.prepare('INSERT INTO push_preferences(user_id,announcements) VALUES (?,1) ON CONFLICT(user_id) DO NOTHING').bind(user),
        db.prepare('UPDATE signup_interests SET account_id=?,wants_account=1,updated_at=?,revision=revision+1 WHERE id=?').bind(user,now,interest.id),
        db.prepare('DELETE FROM signup_verifications WHERE email=? AND code_hash=?').bind(email,row.code_hash)
      ]);
    }catch(error){
      if(/UNIQUE constraint failed.*accounts/i.test(error.message))fail('This email already has an account. Sign in instead.',409);
      throw error;
    }
    const response=json({ok:true},201);
    response.headers.append('Set-Cookie',accountCookie(request,token,accountLifetime));
    return response;
  }
  fail('This endpoint could not be found.',404);
}
export const signupActions=['interest','resend-signup-code','verify-signup','complete-signup'];

// Staff list. Interns are excluded because sign-ups hold contact details.
export async function staffSignupsRoute(request,db,identity,id){
  if(!isStaff(identity)||(identity.roles.includes('intern')&&!identity.roles.some(role=>role==='staff_coach'||role==='administrator')))fail('Staff access required.',403);
  const respond=value=>Response.json(value,{headers:{'Cache-Control':'private, no-store'}});
  if(!id&&request.method==='GET'){
    const {results}=await db.prepare(`SELECT s.id,s.email,s.name,s.phone,s.is_student,s.campus,s.campus_other,s.level,s.class_year,s.profession,s.interests,
      s.wants_account,s.account_id,s.student_id,s.followed_up_at,COALESCE(NULLIF(p.name,''),'') AS followed_up_by,
      s.created_at,s.updated_at,s.revision FROM signup_interests s LEFT JOIN profiles p ON p.user_id=s.followed_up_by
      ORDER BY s.followed_up_at IS NOT NULL,s.created_at DESC LIMIT 500`).all();
    return respond({signups:results.map(row=>({...row,interests:JSON.parse(row.interests)}))});
  }
  if(id&&groupId.test(id)&&request.method==='PUT'){
    const body=await payload(request);
    if(!Number.isSafeInteger(body.revision))fail('Review the saved revision.');
    const sets=[],values=[];
    if(typeof body.followedUp==='boolean'){sets.push('followed_up_at=?','followed_up_by=?');values.push(body.followedUp?Date.now():null,body.followedUp?identity.userId:null);}
    if(Object.hasOwn(body,'studentId')){
      if(body.studentId!==null&&(typeof body.studentId!=='string'||!/^[0-9a-f-]{36}$/.test(body.studentId)))fail('Choose a valid student record.');
      if(body.studentId&&!await db.prepare('SELECT 1 FROM staff_students WHERE id=?').bind(body.studentId).first())fail('Student not found.',404);
      sets.push('student_id=?');values.push(body.studentId);
    }
    if(!sets.length)fail('Nothing to update.');
    const result=await db.prepare(`UPDATE signup_interests SET ${sets.join(',')},revision=revision+1 WHERE id=? AND revision=?`).bind(...values,id,body.revision).run();
    if(!result.meta.changes)return Response.json({error:'This sign-up changed. Refresh and try again.'},{status:409,headers:{'Cache-Control':'private, no-store'}});
    return respond({ok:true,revision:body.revision+1});
  }
  fail('This staff endpoint could not be found.',404);
}
