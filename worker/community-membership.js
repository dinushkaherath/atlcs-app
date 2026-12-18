import { RequestError } from './common.js';
import { json,payload } from './http.js';

// Effective access is evaluated against current grants; no membership row is created for admins.
export const communityUsersSQL='SELECT user_id FROM community_memberships UNION SELECT user_id FROM media_admins';

export function requireCommunityMembership(identity) {
  if (!identity.email) throw new RequestError('Sign in to access this community feature.',401);
  if (!identity.communityApproved&&!identity.admin) throw new RequestError('An ACS administrator must approve your community access.',403);
}

export async function communityRequestRoute(request,db,identity,onRequest=()=>{}) {
  if (!identity.email) throw new RequestError('Sign in to request community access.',401);
  if (request.method==='POST') {
    await payload(request);
    const now=Date.now();
    const result=await db.prepare(`INSERT OR IGNORE INTO community_access_requests(user_id,requested_at)
      SELECT user_id,? FROM account_sessions WHERE token_hash=? AND user_id=? AND expires>?
      AND user_id NOT IN (${communityUsersSQL})`).bind(now,identity.tokenHash,identity.userId,now).run();
    if(result.meta.changes) onRequest();
  } else if (request.method!=='GET') throw new RequestError('This endpoint could not be found.',404);
  const state=await db.prepare(`SELECT EXISTS(SELECT 1 FROM (${communityUsersSQL}) WHERE user_id=a.user_id) AS approved,
    (SELECT requested_at FROM community_access_requests WHERE user_id=a.user_id) AS requested_at
    FROM accounts a JOIN account_sessions s USING(user_id) WHERE a.user_id=? AND s.token_hash=? AND s.expires>?`)
    .bind(identity.userId,identity.tokenHash,Date.now()).first();
  if (!state) throw new RequestError('Sign in again to request community access.',401);
  return json({status:state.approved?'approved':state.requested_at!==null?'pending':'not_requested'});
}
