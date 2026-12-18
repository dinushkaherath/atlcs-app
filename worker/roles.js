import {onboardStaffGrant} from './staff-onboarding.js';
import {csvRows} from '../public/csv.js';
import { RequestError } from './common.js';
import { groupId,json,payload,short } from './http.js';
import { accountEmail,accountTransport } from './accounts.js';
import {queuePush} from './notifications.js';
import { same } from './identity-crypto.js';

const roleLabels={
  administrator:'Administrator',staff:'Staff',intern:'Intern',staff_coach:'Player-coach',
  events_manager:'Events Manager',
  announcements_manager:'Announcements Manager',
  media_manager:'Media Manager',
  community_manager:'Community Manager',
  reading_manager:'Reading Manager',
  resources_manager:'Resources Manager',finance_manager:'Finance Manager',shop_manager:'Shop Manager'
};
const roleDescriptions={
  intern:'Staff permissions. Can see student notes created after their current Intern role was granted.',
  staff:'Maintain a personal timesheet, view the team calendar and manage events, announcements, media, community access, reading and resources. Can assign those six manager roles to others.',
  staff_coach:'Includes Staff, Finance Manager and Shop Manager access. Can assign all manager roles and Staff to others. Review team timesheets, manage visibility and edit the team template.',
  administrator:'All management tools, role assignments, system settings and audit history.',
  events_manager:'Events, RSVPs, attendance and featured events.',
  announcements_manager:'Publish and schedule announcements.',
  media_manager:'Recordings, collections, artwork, and Home photos.',
  community_manager:'Approve or revoke community access and review reported Glimmers.',
  reading_manager:'Shared reading plans and daily Scripture schedules.',
  resources_manager:'Manage the More tab resource links.',finance_manager:'Review payments, giving, refunds and Stripe reconciliation.',shop_manager:'Manage products, stock and merchandise fulfillment.'
};
const areas=['events','announcements','media','community','reading','resources','finance','shop'];
export const isStaffCoach=identity=>Boolean(identity.admin||identity.roles?.includes('staff_coach'));
export const isStaff=identity=>isStaffCoach(identity)||Boolean(identity.roles?.includes('staff'));
export const staffRoleKeys=['administrator','staff','staff_coach'];
export const canManage=(identity,area)=>Boolean(identity.admin||identity.roles?.includes(area+'_manager'));
export const managementPermissions=identity=>Object.fromEntries(areas.map(area=>[area,canManage(identity,area)]));
export function requireManagement(identity,area) {
  if (!identity.email) throw new RequestError('Sign in to manage ACS content.',401);
  if (!(area?canManage(identity,area):identity.admin)) throw new RequestError('You do not have permission to manage this content.',403);
}

const liveSession='SELECT 1 FROM account_sessions WHERE token_hash=? AND user_id=? AND expires>?';
const liveAdmin='SELECT 1 FROM account_sessions JOIN media_admins USING(user_id) WHERE token_hash=? AND user_id=? AND expires>?';
const liveCommunity="SELECT 1 FROM account_sessions JOIN application_roles USING(user_id) WHERE token_hash=? AND user_id=? AND expires>? AND role IN ('administrator','community_manager')";
const audit=(db,identity,target,action,detail)=>db.prepare(
  'INSERT INTO management_audit(actor_id,target_id,action,detail,created) SELECT ?,?,?,?,? WHERE changes()>0'
).bind(identity.userId,target,action,detail,Date.now());
const credentials=identity=>[identity.tokenHash,identity.userId,Date.now()];
const lastAdmin='Cannot revoke the last administrator.';
const directoryPageSize=50;

const searchText=value=>value.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'');
const searchWords=value=>value.match(/[\p{L}\p{N}]+/gu)??[];

function editDistance(word,candidate) {
  let previous=Array.from({length:candidate.length+1},(_,index)=>index);
  let beforePrevious;
  for (let i=1;i<=word.length;i++) {
    const row=[i];
    for (let j=1;j<=candidate.length;j++) {
      let distance=Math.min(row[j-1]+1,previous[j]+1,previous[j-1]+Number(word[i-1]!==candidate[j-1]));
      if (i>1&&j>1&&word[i-1]===candidate[j-2]&&word[i-2]===candidate[j-1]) {
        distance=Math.min(distance,beforePrevious[j-2]+1);
      }
      row.push(distance);
    }
    beforePrevious=previous;
    previous=row;
  }
  return previous[candidate.length];
}

function directoryMatch(query,words,{name,email}) {
  const fields=[searchText(name),searchText(email)];
  if (fields.includes(query)) return 0;
  if (fields.some(field=>field.startsWith(query))) return 1;
  if (fields.some(field=>field.includes(query))) return 2;
  if (!words.length) return Infinity;
  const candidates=fields.flatMap(searchWords);
  let score=3;
  for (const word of words) {
    if (candidates.includes(word)) continue;
    if (candidates.some(candidate=>candidate.startsWith(word))) {score+=1;continue;}
    if (candidates.some(candidate=>candidate.includes(word))) {score+=2;continue;}
    // Short fragments are common, so only allow typos in terms of four letters or more.
    const limit=word.length>=8?2:word.length>=4?1:0;
    const distance=candidates.reduce((best,candidate)=>limit&&Math.abs(word.length-candidate.length)<=limit
      ?Math.min(best,editDistance(word,candidate)):best,Infinity);
    if (distance>limit) return Infinity;
    score+=3+distance;
  }
  return score;
}

const directoryAccount=({roles,...user})=>({...user,roles:roles?.split(',')??[]});

async function userDirectory(request,db,identity) {
  if (request.method!=='GET') throw new RequestError('Use GET to view users.',405);
  const params=new URL(request.url).searchParams;
  const id=params.get('id');
  const query=searchText(short(params.get('q'),254)).replace(/\s+/g,' ');
  const after=short(params.get('after'),270);
  const access=params.get('access')??'all';
  const role=params.get('role')??'all';
  if (id!==null&&!groupId.test(id)) throw new RequestError('Invalid member code.');
  if (!['all','approved','pending','not_requested'].includes(access)) throw new RequestError('Choose a valid access filter.');
  if (!['all','none','regular_user'].includes(role)&&!Object.hasOwn(roleLabels,role)) throw new RequestError('Choose a valid role filter.');
  const directory=`WITH directory AS (
    SELECT a.user_id AS id,a.email,COALESCE(p.name,'') AS name,
      CASE WHEN EXISTS(SELECT 1 FROM media_admins WHERE user_id=a.user_id)
        OR EXISTS(SELECT 1 FROM community_memberships WHERE user_id=a.user_id) THEN 'approved'
        WHEN r.user_id IS NOT NULL THEN 'pending' ELSE 'not_requested' END AS access,
      r.requested_at AS requestedAt
    FROM accounts a LEFT JOIN profiles p USING(user_id)
    LEFT JOIN community_access_requests r USING(user_id)
    WHERE (? IS NULL OR a.user_id=?)
      AND (?='all' OR EXISTS(SELECT 1 FROM assigned_application_roles WHERE user_id=a.user_id AND role=?)
        OR (? IN ('none','regular_user') AND NOT EXISTS(SELECT 1 FROM assigned_application_roles WHERE user_id=a.user_id)))
  ), matching AS (SELECT * FROM directory WHERE ?='all' OR access=?)`;
  const filters=[id,id,role,role,role,access,access];
  const columns=`id,email,name,access,
    (SELECT group_concat(role) FROM assigned_application_roles WHERE user_id=matching.id) AS roles`;
  const peopleColumns=`${columns},
    (SELECT created_at FROM account_registration_dates WHERE user_id=matching.id) AS registeredAt,
    (SELECT approved_at FROM community_memberships WHERE user_id=matching.id) AS approvedAt`;
  if (params.get('export')==='csv') {
    requireManagement(identity);
    const {results}=await db.prepare(`${directory} SELECT ${columns},requestedAt,phone,created_at,verified_at,approved_at,approved_by
      FROM matching
      LEFT JOIN account_phones ph ON ph.user_id=matching.id
      LEFT JOIN account_registration_dates reg ON reg.user_id=matching.id
      LEFT JOIN account_email_verification v ON v.user_id=matching.id
      LEFT JOIN community_memberships m ON m.user_id=matching.id
      ORDER BY email COLLATE NOCASE`)
      .bind(null,null,'all','all','all','all','all').all();
    const accessNames={approved:'Approved',pending:'Pending',not_requested:'Not requested'};
    const utc=value=>value==null?'':new Date(value).toISOString();
    const rows=results.map(directoryAccount).map(user=>[
      user.id,user.name,user.email,accessNames[user.access],
      user.roles.map(role=>roleLabels[role]).join(', ')||'No management roles',
      utc(user.requestedAt),user.phone,utc(user.created_at),utc(user.verified_at),utc(user.approved_at),user.approved_by
    ]);
    const csv=csvRows([['Member code','Name','Email','Community access','Roles','Access requested at (UTC)','Phone number','Account created at (UTC)','Email verified at (UTC)','Access approved at (UTC)','Approved by (member code)'],...rows]);
    return new Response('\uFEFF'+csv,{headers:{
      'Content-Type':'text/csv; charset=utf-8',
      'Content-Disposition':'attachment; filename="acs-people-'+new Date().toISOString().slice(0,10)+'.csv"',
      'Cache-Control':'private, no-store'
    }});
  }
  if (id) {
    const user=await db.prepare(`${directory} SELECT ${peopleColumns},requestedAt FROM matching`)
      .bind(id,id,'all','all','all','all','all').first();
    if (!user) throw new RequestError('No account uses this member code.',404);
    return json(directoryAccount(user));
  }
  if (!query) {
    const {results}=await db.prepare(`${directory} SELECT ${peopleColumns},(SELECT count(*) FROM matching) AS total
      FROM matching WHERE email>? COLLATE NOCASE ORDER BY email COLLATE NOCASE LIMIT ${directoryPageSize+1}`)
      .bind(...filters,after).all();
    const users=results.slice(0,directoryPageSize).map(({total,...user})=>directoryAccount(user));
    return json({users,total:results[0]?.total??0,next:results.length>directoryPageSize?users.at(-1).email:null});
  }
  const {results}=await db.prepare(`${directory} SELECT ${peopleColumns} FROM matching`).bind(...filters).all();
  const words=searchWords(query);
  const compare=(a,b)=>a.score-b.score||(a.email<b.email?-1:a.email>b.email?1:0);
  const ranked=results.map(user=>({...user,score:directoryMatch(query,words,user)}))
    .filter(user=>Number.isFinite(user.score)).sort(compare);
  const cursor=after.match(/^(\d+):(.+)$/);
  const start=cursor?ranked.findIndex(user=>compare(user,{score:Number(cursor[1]),email:cursor[2]})>0):0;
  const page=start<0?[]:ranked.slice(start,start+directoryPageSize);
  const last=page.at(-1);
  return json({
    users:page.map(({score,...user})=>directoryAccount(user)),
    total:ranked.length,
    next:last&&start+page.length<ranked.length?last.score+':'+last.email:null
  });
}

async function grantAccess(env,ctx,eligible,bindings,membershipApprover,auditEntry,staffUser){
  const db=env.DB,now=Date.now(),noticeId=crypto.randomUUID();
  const title='Community access approved';
  const body='You can now join group chats, send direct messages, and view Glimmers.';
  // The grant trigger clears the pending request. Capture it in the same transaction.
  const notice=db.prepare(`INSERT INTO notification_inbox(id,user_id,title,body,path,created)
    SELECT ?,user_id,?,?,'#home',? FROM community_access_requests
    WHERE user_id IN (${eligible}) RETURNING user_id`).bind(noticeId,title,body,now,...bindings);
  const grant=membershipApprover
    ?db.prepare(`INSERT OR IGNORE INTO community_memberships(user_id,approved_at,approved_by)
      SELECT user_id,?,? FROM (${eligible})`).bind(now,membershipApprover,...bindings)
    :db.prepare(`INSERT OR IGNORE INTO media_admins(user_id) ${eligible}`).bind(...bindings);
  const email=db.prepare(`INSERT INTO notification_emails(id,user_id,category,subject,body,path)
    SELECT id,user_id,'approval',title,body,path FROM notification_inbox WHERE id=?
    AND user_id IN (SELECT user_id FROM community_memberships UNION SELECT user_id FROM media_admins)`).bind(noticeId);
  const [notification,result]=await db.batch([notice,grant,...(auditEntry?[auditEntry]:[]),...(staffUser?onboardStaffGrant(db,staffUser):[]),email]);
  const user=notification.results?.[0]?.user_id;
  if(user&&result.meta.changes)queuePush(ctx,env,'community_approval',{user,inboxId:noticeId},title,body,'#home','acs-community-approved');
  return result;
}

async function communityMembershipRoute(request,env,ctx,identity) {
  requireManagement(identity,'community');
  const db=env.DB;
  const method=request.method;
  if (method==='GET') {
    const params=new URL(request.url).searchParams;
    if (params.get('pending')==='1') {
      const focus=params.get('focus');
      if (focus!==null&&!groupId.test(focus)) throw new RequestError('Invalid member code.');
      const {results}=await db.prepare(`SELECT a.user_id AS code,a.email,COALESCE(p.name,'') AS name,r.requested_at AS requestedAt
        FROM community_access_requests r JOIN accounts a USING(user_id) LEFT JOIN profiles p USING(user_id)
        WHERE NOT EXISTS(SELECT 1 FROM community_memberships WHERE user_id=a.user_id)
        AND NOT EXISTS(SELECT 1 FROM media_admins WHERE user_id=a.user_id)
        ORDER BY CASE WHEN a.user_id=? THEN 0 ELSE 1 END,r.requested_at,a.user_id LIMIT 100`).bind(focus).all();
      return json({requests:results});
    }
    const code=params.get('code')?.trim().toLowerCase();
    const email=params.has('email')?accountEmail(params.get('email')):null;
    if (!email&&!groupId.test(code??'')) throw new RequestError('Enter a member email address or the member code from their ACS Profile.');
    const account=await db.prepare(`SELECT a.user_id, a.email, p.name, m.approved_at,
      EXISTS(SELECT 1 FROM media_admins WHERE user_id=a.user_id) AS admin
      FROM accounts a LEFT JOIN profiles p USING(user_id) LEFT JOIN community_memberships m USING(user_id)
      WHERE ${email?'a.email':'a.user_id'}=?`).bind(email??code).first();
    if (!account) throw new RequestError(email?'No account uses this email address.':'No account uses this member code.',404);
    return json({code:account.user_id,email:account.email,name:account.name??'',approved:account.approved_at!==null,...(account.admin?{admin:true}:{})});
  }
  if (method==='PUT') {
    const {code,approved}=await payload(request);
    if (typeof code!=='string'||!groupId.test(code)||typeof approved!=='boolean') {
      throw new RequestError('Choose a member and an approval action.');
    }
    if (!identity.admin&&code===identity.userId) throw new RequestError('Another reviewer must change your community access.',403);
    const session=credentials(identity);
    const result=approved
      ?await grantAccess(env,ctx,`SELECT user_id FROM accounts WHERE user_id=? AND EXISTS(${liveCommunity})`,[code,...session],identity.userId,audit(db,identity,code,'community','approved'))
      :(await db.batch([db.prepare(`DELETE FROM community_memberships WHERE user_id=? AND EXISTS(${liveCommunity}) AND NOT EXISTS(SELECT 1 FROM media_admins WHERE user_id=?)`).bind(code,...session,code),audit(db,identity,code,'community','revoked')]))[0];
    if (!result.meta.changes) {
      if (!await db.prepare(liveCommunity).bind(...session).first()) throw new RequestError('Community management access required.',403);
      if (!await db.prepare('SELECT 1 FROM accounts WHERE user_id=?').bind(code).first()) throw new RequestError('No account uses this member code.',404);
    }
    return json({approved});
  }
  throw new RequestError('This endpoint could not be found.',404);
}

// Only these direct roles can delegate grants. Manager permissions alone do not delegate.
const staffGrants=areas.filter(area=>area!=='finance'&&area!=='shop').map(area=>area+'_manager');
const coachGrants=[...staffGrants,'finance_manager','shop_manager','staff','intern'];
const assignableRoles=identity=>identity.admin?Object.keys(roleLabels):isStaffCoach(identity)?coachGrants:isStaff(identity)?staffGrants:[];

async function changeRole(env,ctx,identity,email,role,assign) {
  const delegated=!identity.admin;
  if(delegated&&(!assign||email===identity.email.toLowerCase()||!assignableRoles(identity).includes(role))){
    throw new RequestError('You do not have permission to assign this role or change this account.',403);
  }
  const db=env.DB;
  const admin=role==='administrator';
  const target='SELECT user_id FROM accounts WHERE email=?';
  const session=credentials(identity);
  const targetId=(await db.prepare(target).bind(email).first())?.user_id;
  if (!targetId) throw new RequestError('No account uses this email address.',404);
  if(admin&&!assign&&targetId===identity.userId){
    throw new RequestError('Another administrator must revoke your Administrator role.',409);
  }
  if(env.ACS_PAYMENT_STEP_UP==='required'){
    const {requirePaymentStepUp}=await import('./payment-security.js');
    await requirePaymentStepUp(env,identity,delegated?'events':'finance','roles:'+role);
  }
  const authority=delegated?`SELECT 1 FROM account_sessions JOIN assigned_application_roles USING(user_id)
    WHERE token_hash=? AND user_id=? AND expires>? AND (role='staff_coach' OR (role IN ('staff','intern') AND ?=1))`:liveAdmin;
  const grantBindings=delegated?[...session,Number(staffGrants.includes(role))]:session;
  const entry=audit(db,identity,targetId,assign?'role_granted':'role_revoked',role);
  let result;
  try {
    if(admin&&assign){
      result=await grantAccess(env,ctx,target+` AND user_id=? AND EXISTS(${liveAdmin})`,[email,targetId,...session],null,entry,targetId);
    }else if(role==='intern'){
      const change=assign?db.prepare(`INSERT OR IGNORE INTO staff_intern_grants(user_id,granted_at)
        SELECT user_id,? FROM accounts WHERE email=? AND user_id=? AND EXISTS(${authority})`)
        .bind(Date.now(),email,targetId,...grantBindings):
        db.prepare(`DELETE FROM staff_intern_grants WHERE user_id=? AND EXISTS(${liveAdmin})`).bind(targetId,...session);
      result=(await db.batch([change,entry,...(assign?onboardStaffGrant(db,targetId):[])]))[0];
    }else if(assign){
      result=(await db.batch([db.prepare(`INSERT OR IGNORE INTO account_roles(user_id,role)
        SELECT user_id,? FROM accounts WHERE email=? AND user_id=? AND EXISTS(${authority})`)
        .bind(role,email,targetId,...grantBindings),entry,...(['staff','staff_coach'].includes(role)?onboardStaffGrant(db,targetId):[])]))[0];
    }else{
      const table=admin?'media_admins':'account_roles';
      result=(await db.batch([db.prepare(`DELETE FROM ${table} WHERE user_id=(${target}) AND user_id=? ${admin?'':'AND role=?'} AND EXISTS(${liveAdmin})`)
        .bind(email,targetId,...(admin?[]:[role]),...session),entry]))[0];
    }
  } catch(error) {
    if (admin&&!assign&&error.message.includes(lastAdmin)) throw new RequestError(lastAdmin,409);
    throw error;
  }
  if (result.meta.changes) return true;
  if (!await db.prepare(authority).bind(...grantBindings).first()) {
    throw new RequestError('Your role or session changed. Sign in again.',403);
  }
  if (!await db.prepare(target).bind(email).first()) throw new RequestError('No account uses this email address.',404);
  return false;
}

export async function roleRoute(request,env,ctx,identity,id) {
  if (!identity.email) throw new RequestError('Sign in to use the admin panel.',401);
  const db=env.DB;
  const method=request.method;
  if (id==='access'&&method==='GET') {
    const key=env.ACS_ADMIN_BOOTSTRAP_TOKEN;
    const setup=!identity.admin&&typeof key==='string'&&key.length>=24
      &&!await db.prepare('SELECT 1 FROM media_admins LIMIT 1').first();
    return json({admin:identity.admin,permissions:managementPermissions(identity),setup,requiresKey:true});
  }
  if (id==='setup'&&method==='POST') {
    accountTransport(request);
    const {key}=await payload(request);
    const expected=env.ACS_ADMIN_BOOTSTRAP_TOKEN;
    if (!(typeof expected==='string'&&expected.length>=24&&typeof key==='string'&&same(key,expected))) {
      throw new RequestError('Admin setup could not be authorized.',403);
    }
    const session=credentials(identity);
    const result=await grantAccess(env,ctx,`SELECT user_id FROM accounts WHERE user_id=?
      AND NOT EXISTS(SELECT 1 FROM media_admins) AND EXISTS(${liveSession})`,[identity.userId,...session],null,audit(db,identity,identity.userId,'role_granted','administrator'),identity.userId);
    if (!result.meta.changes&&!await db.prepare(liveAdmin).bind(...session).first()) {
      throw new RequestError('Admin setup is already complete or your session has expired.',409);
    }
    return json({ok:true});
  }

  if (id==='roles'&&method==='GET'&&!new URL(request.url).searchParams.has('email')) {requireManagement(identity,'community');return json({roleLabels,roleDescriptions,assignableRoles:assignableRoles(identity)});}
  if (id==='users') {requireManagement(identity,'community');if(new URL(request.url).searchParams.get('export')==='csv'&&env.ACS_PAYMENT_STEP_UP==='required'){requireManagement(identity);const {requirePaymentStepUp}=await import('./payment-security.js');await requirePaymentStepUp(env,identity,'finance','admin:people-export');}return userDirectory(request,db,identity);}
  if (id==='community-membership') return communityMembershipRoute(request,env,ctx,identity);
  if (id==='roles'&&method==='PUT') {
    if (!isStaff(identity)) throw new RequestError('Role assignment requires staff access.',403);
    const {role,assign,email:input}=await payload(request);
    const email=accountEmail(input);
    if (typeof role!=='string'||!Object.hasOwn(roleLabels,role)||typeof assign!=='boolean') {
      throw new RequestError('Choose a valid role and action.');
    }
    const changed=await changeRole(env,ctx,identity,email,role,assign);
    return json({changed,selfDemoted:false});
  }
  requireManagement(identity);
  if (id==='audit'&&method==='GET') {
    const target=new URL(request.url).searchParams.get('target');
    if (!groupId.test(target??'')) throw new RequestError('Choose an account.');
    const {results}=await db.prepare(`SELECT a.*,COALESCE(p.name,ac.email,a.actor_id) AS actor
      FROM management_audit a LEFT JOIN accounts ac ON ac.user_id=a.actor_id LEFT JOIN profiles p ON p.user_id=a.actor_id
      WHERE a.target_id=? ORDER BY a.id DESC LIMIT 100`).bind(target).all();
    return json({entries:results});
  }
  if (id==='admins') {
    // Preserve the existing administrator API for clients using a cached app shell.
    if (method==='GET') {
      const {results}=await db.prepare('SELECT email FROM accounts JOIN media_admins USING(user_id) ORDER BY email').all();
      return json({admins:results.map(row=>row.email)});
    }
    if (method==='POST') {
      const email=accountEmail((await payload(request)).email);
      const added=await changeRole(env,ctx,identity,email,'administrator',true);
      return json({email,added},added?201:200);
    }
  }
  if (id==='roles') {
    if (method==='GET') {
      const query=new URL(request.url).searchParams.get('email');
      if (query===null) return json({roleLabels,roleDescriptions});
      const email=accountEmail(query);
      const account=await db.prepare(`SELECT a.email,
        (SELECT group_concat(role) FROM assigned_application_roles WHERE user_id=a.user_id) AS roles
        FROM accounts a WHERE a.email=?`).bind(email).first();
      if (!account) throw new RequestError('No account uses this email address.',404);
      return json({email:account.email,roles:account.roles?.split(',')??[]});
    }

  }
  throw new RequestError('This endpoint could not be found.',404);
}
