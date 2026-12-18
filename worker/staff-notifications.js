import {due,dueLabel,staffDay,weekOfDate} from '../public/staff-calc.js';
import {sendPush} from './notifications.js';
import {inboxChoice} from './notification-delivery.js';
import {staffRoleKeys} from './roles.js';

// Select recipients immediately after the guarded mutation. A SELECT preserves SQLite's changes() for the inbox insert.
export async function staffNoticeWrite(db,writes,notify,category,title,actor,message,path,audience,args,resultIndex=writes.length-1){
  const prefix='team:'+crypto.randomUUID()+':';
  const source=`SELECT ?||r.user_id AS id,r.user_id,? AS title,
    COALESCE((SELECT NULLIF(name,'') FROM profiles WHERE user_id=?),'A teammate')||? AS body,? AS path,
    ${inboxChoice(category,'r.user_id')} AS inbox
    FROM (${audience}) r WHERE changes()>0 AND r.user_id<>? AND EXISTS(
      SELECT 1 FROM application_roles WHERE user_id=r.user_id AND role IN (?,?,?))`;
  const values=[prefix,title,actor,message,path,...args,actor,...staffRoleKeys];
  const results=await db.batch([...writes,db.prepare(source).bind(...values),
    db.prepare(`INSERT INTO notification_inbox(id,user_id,title,body,path,created)
      SELECT id,user_id,title,body,path,? FROM (${source}) WHERE inbox`).bind(Date.now(),...values)]);
  for(const row of results[writes.length].results)notify({...row,category});
  return results[resultIndex];
}

export async function runTimesheetReminders(env,now=Date.now()){
  const db=env.DB,term=await db.prepare('SELECT * FROM staff_terms WHERE active=1').first();
  if(!term)return 0;
  const current=weekOfDate(term,staffDay(now).date);
  // A deadline belongs to the following staff week. Its reminder can cross the week boundary.
  for(const week of [current-1,current]){
    if(week<1||week>term.weeks)continue;
    const deadline=due(term,week);
    if(now<Math.floor(deadline/60000)*60000-2*3600000||now>deadline)continue;
    const nonce=crypto.randomUUID(),prefix=`timesheet:${term.id}:${week}:`;
    const title='Timesheet due soon',body=`Submit your week ${week} timesheet by ${dueLabel(term,week)} (Atlanta time).`;
    const path='#team/sheet/week/'+week,category='team_timesheets';
    const [claims,inbox]=await db.batch([
      db.prepare(`INSERT OR IGNORE INTO notification_claims(id,created,user_id,nonce)
        SELECT DISTINCT ?||r.user_id,?,r.user_id,? FROM application_roles r
        JOIN staff_terms t ON t.id=? AND t.active=1 AND t.revision=?
        LEFT JOIN staff_weeks w ON w.user_id=r.user_id AND w.term_id=t.id AND w.week=?
        WHERE r.role IN (?,?,?) AND w.submitted_at IS NULL AND COALESCE(w.counted,1)=1
        RETURNING id,user_id`).bind(prefix,now,nonce,term.id,term.revision,week,...staffRoleKeys),
      db.prepare(`INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
        SELECT id,user_id,?,?,?,? FROM notification_claims c WHERE c.id GLOB ? AND c.nonce=?
        AND ${inboxChoice(category,'c.user_id')} RETURNING id`).bind(title,body,path,now,prefix+'*',nonce)
    ]);
    const visible=new Set(inbox.results.map(row=>row.id));
    for(const row of claims.results){
      await sendPush(env,'staff_appointment',{user:row.user_id,deliveryCategory:category,inboxId:visible.has(row.id)?row.id:undefined},
        {title,body,path,tag:row.id});
    }
    return claims.results.length;
  }
  return 0;
}

export async function queueOverdueEmails(db,now){
  const term=await db.prepare('SELECT * FROM staff_terms WHERE active=1').first();
  if(!term)return;
  const period=weekOfDate(term,staffDay(now).date);
  let lastDue=Math.min(period,term.weeks);
  while(lastDue>0&&due(term,lastDue)>=now)lastDue--;
  if(lastDue<1)return;
  const nonce=crypto.randomUUID(),prefix='overdue:'+term.id+':'+period+':';
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO notification_claims(id,created,user_id,nonce)
      SELECT ?||w.user_id,?,w.user_id,? FROM staff_weeks w JOIN email_preferences p USING(user_id)
      WHERE w.term_id=? AND w.week<=? AND w.counted=1 AND w.submitted_at IS NULL
      AND p.category='overdue' AND p.enabled=1
      AND EXISTS(SELECT 1 FROM application_roles r WHERE r.user_id=w.user_id AND r.role IN (?,?,?))
      AND EXISTS(SELECT 1 FROM staff_schedule_entries e WHERE e.term_id=w.term_id AND e.user_id=w.user_id AND e.week=w.week)
      GROUP BY w.user_id`).bind(prefix,now,nonce,term.id,lastDue,...staffRoleKeys),
    db.prepare(`INSERT INTO notification_emails(id,user_id,category,subject,body,path)
      SELECT c.id,c.user_id,'overdue','ACS timesheet overdue','Please review and submit your week '||MIN(w.week)||' timesheet.',
        '#team/sheet/week/'||MIN(w.week) FROM notification_claims c JOIN staff_weeks w USING(user_id)
      WHERE c.nonce=? AND w.term_id=? AND w.week<=? AND w.counted=1 AND w.submitted_at IS NULL
      AND EXISTS(SELECT 1 FROM staff_schedule_entries e WHERE e.term_id=w.term_id AND e.user_id=w.user_id AND e.week=w.week)
      GROUP BY c.id`).bind(nonce,term.id,lastDue)
  ]);
}
