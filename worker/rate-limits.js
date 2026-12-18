import { RequestError } from './common.js';
import { digest } from './identity-crypto.js';

export async function authLimit(request,db,email,user) {
  const window=Math.floor(Date.now()/600000);
  const address=request.headers.get('CF-Connecting-IP');
  const keys=[await digest('email:'+email),await digest('client:'+(address||user))];
  const counters=await Promise.all(keys.map(key=>db.prepare('INSERT INTO auth_attempts(scope,window,count) VALUES (?,?,1) ON CONFLICT(scope,window) DO UPDATE SET count=MIN(count+1,101) RETURNING count').bind(key,window).first()));
  if (counters[0].count>10||counters[1].count>50) throw new RequestError('Too many attempts. Try again in a few minutes.',429);
}
const ordinaryInteractions=new Set([
  'feedback','comment','glimmer-reaction','group-message-interaction','direct-message-interaction',
  'group-message-send','direct-message-send','fellowship-create'
]);

// Fixed ten-minute windows, shared by all worker instances through D1.
export async function communityLimit(request,db,user,scope,memberLimit,networkLimit) {
  const window=Math.floor(Date.now()/600000);
  const address=request.headers.get('CF-Connecting-IP');
  const admin=ordinaryInteractions.has(scope)&&await db.prepare(
    'SELECT 1 FROM media_admins JOIN accounts USING(user_id) WHERE user_id=?').bind(user).first();
  const keys=admin?[]:[[await digest('community:'+scope+':member:'+user),memberLimit]];
  if(address||admin)keys.push([await digest('community:'+scope+(admin?':admin-network:':':network:')+(address||user)),admin?Math.max(networkLimit,120):networkLimit]);
  for(const [key,limit] of keys){
    const row=await db.prepare('INSERT INTO auth_attempts(scope,window,count) VALUES (?,?,1) ON CONFLICT(scope,window) DO UPDATE SET count=MIN(count+1,1001) RETURNING count').bind(key,window).first();
    if(row.count>limit)throw new RequestError('Too many community actions. Try again in a few minutes.',429);
  }
}
