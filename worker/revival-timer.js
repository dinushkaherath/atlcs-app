import {RequestError} from './common.js';
import {json,payload} from './http.js';
import {quietHoursFor} from './quiet-hours.js';
import {morningRevivalKey} from '../public/quiet-hours.js';

const ownerPattern=/^[a-f0-9-]{36}$/;
export function revivalElapsed(state,now,limit){
  return Math.min(limit,state.elapsed+(state.started===null?0:Math.max(0,now-state.started)));
}

export async function revivalTimer(request,db,identity){
  if(!identity.email)throw new RequestError('Sign in to synchronize Morning Revival.',401);
  const now=Date.now(), user=identity.userId;
  const schedule=await quietHoursFor(db,user);
  if(schedule.revival_content==='seven_minutes')return json({key:null,now});
  const key=morningRevivalKey(schedule,now), limit=schedule.revival_lock_min*60000;
  if(!key)return json({key:null,now});
  const read=()=>db.prepare('SELECT * FROM revival_timer WHERE user_id=? AND window_key=?').bind(user,key).first();
  let state=await read();
  if(!state){
    await db.prepare('INSERT OR IGNORE INTO revival_timer(user_id,window_key,elapsed,revision,updated) VALUES(?,?,0,0,?)')
      .bind(user,key,now).run();
    state=await read();
  }
  if(!state)return json({key:null,now});
  if(request.method==='PUT'){
    const {action,owner,revision,initial,windowKey}=await payload(request);
    if(windowKey!==key)throw new RequestError('The Morning Revival window changed.',409);
    if(!ownerPattern.test(owner??'')||!Number.isSafeInteger(revision)||
      !['start','pause','reset','renew','release','resume'].includes(action))throw new RequestError('Invalid Morning Revival action.');
    const elapsed=revivalElapsed(state,now,limit);
    const running=state.started!==null&&elapsed<limit;
    // Older app versions still send these when the page is shown or hidden.
    const allowed=action==='renew'||action==='release'?false:
      action==='start'?!running&&state.owner!==''&&elapsed<limit:
      action==='resume'?!running&&elapsed<limit:true;
    if(revision===state.revision&&allowed){
      const runningNext=['start','resume'].includes(action);
      const seed=runningNext&&Number.isSafeInteger(initial)?Math.min(limit,Math.max(0,initial)):0;
      const value=action==='reset'?0:Math.max(elapsed,seed);
      await db.prepare(`UPDATE revival_timer SET elapsed=?,started=?,lease_until=NULL,owner=?,revision=revision+1,updated=MAX(updated,?)
        WHERE user_id=? AND window_key=? AND revision=?`)
        .bind(value,runningNext?now:null,runningNext?owner:'',now,user,key,revision).run();
      state=await read();
    }
  }else if(request.method!=='GET')throw new RequestError('Use GET or PUT for Morning Revival.',405);
  if(!state)return json({key:null,now});
  const elapsed=revivalElapsed(state,now,limit);
  const deadline=state.started===null?null:state.started+Math.max(0,limit-state.elapsed);
  return json({key,now,revision:state.revision,elapsed,running:deadline!==null&&elapsed<limit,
    leaseUntil:deadline,owner:state.owner});
}
