import {communityUsersSQL} from './community-membership.js';
import {emailOptions} from '../public/notification-categories.js';
import {resetEmailConfigured,sendEmail} from './email.js';

const origin='https://atlcs.app/';
const dateFormat=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',weekday:'long',month:'long',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});

export function emailNotice(db,user,category,{title,body,path},id,condition='1',params=[]){
  return db.prepare(`INSERT OR IGNORE INTO notification_emails(id,user_id,category,subject,body,path)
    SELECT ?,user_id,?,?,?,? FROM accounts WHERE user_id=? AND ${condition}
    AND COALESCE((SELECT enabled FROM email_preferences WHERE user_id=? AND category=?),?)=1`)
    .bind(id,category,title,body,path,user,...params,user,category,Number(emailOptions[category][1]));
}

async function stillRelevant(db,row,now){
  if(now-row.created>7*86400000)return false;
  if(row.category==='approval')return db.prepare(`SELECT 1 FROM (${communityUsersSQL}) WHERE user_id=?`).bind(row.user_id).first();
  if(row.path.startsWith('#invite/')){
    const group=row.path.slice('#invite/'.length),sender=row.id.split(':')[1];
    return db.prepare(`SELECT 1 FROM groups g JOIN members m ON m.group_id=g.id JOIN (${communityUsersSQL}) sender ON sender.user_id=m.user_id
      WHERE g.id=? AND m.user_id=? AND EXISTS(SELECT 1 FROM (${communityUsersSQL}) WHERE user_id=?)
      AND NOT EXISTS(SELECT 1 FROM members WHERE user_id=? AND group_id=g.id)
      AND NOT EXISTS(SELECT 1 FROM direct_message_blocks WHERE (blocker=? AND blocked=?) OR (blocker=? AND blocked=?))
      AND (EXISTS(SELECT 1 FROM group_leaders WHERE user_id=m.user_id AND group_id=g.id)
        OR (NOT EXISTS(SELECT 1 FROM group_locks WHERE group_id=g.id) AND
          COALESCE((SELECT add_members FROM group_member_permissions WHERE group_id=g.id),0)=1))`)
      .bind(group,sender,row.user_id,row.user_id,sender,row.user_id,row.user_id,sender).first();
  }
  if(['invitations','requests'].includes(row.category)){
    const group=row.path.slice('#messages/'.length);
    const requestId=row.category==='requests'?row.id.split(':')[1]:null;
    const table=row.category==='requests'?'group_leaders':'members';
    return db.prepare(`SELECT 1 FROM ${table} m JOIN (${communityUsersSQL}) USING(user_id)
      WHERE m.group_id=? AND m.user_id=? AND NOT EXISTS(SELECT 1 FROM group_notification_preferences n WHERE n.group_id=m.group_id AND n.user_id=m.user_id AND n.muted=1)
      AND (? IS NULL OR EXISTS(SELECT 1 FROM group_join_requests WHERE id=? AND group_id=m.group_id))`)
      .bind(group,row.user_id,requestId,requestId).first();
  }
  if(row.category==='resolution')return db.prepare('SELECT 1 FROM hub_feedback WHERE id=? AND resolution_recipient=? AND resolved_at IS NOT NULL').bind(row.path.slice('#feedback/'.length),row.user_id).first();
  if(row.category==='overdue'){
    const term=row.id.split(':')[1],week=Number(row.path.split('/').pop());
    return db.prepare(`SELECT 1 FROM staff_weeks w JOIN staff_terms t ON t.id=w.term_id
      WHERE w.term_id=? AND t.active=1 AND w.week=? AND w.user_id=? AND w.submitted_at IS NULL AND w.counted=1
      AND EXISTS(SELECT 1 FROM application_roles WHERE user_id=w.user_id AND role IN ('administrator','staff','staff_coach'))`).bind(term,week,row.user_id).first();
  }
  if(row.category==='reading'){
    const {readingEmailDue}=await import('./personal-reminders.js');
    return readingEmailDue(db,row,now);
  }
  return true;
}

export async function deliverNotificationEmails(env,now=Date.now()){
  if(!resetEmailConfigured(env))return;
  const db=env.DB;
  const {results}=await db.prepare(`UPDATE notification_emails SET available=?,attempts=attempts+1
    WHERE id IN (SELECT id FROM notification_emails WHERE available<=? ORDER BY available,rowid LIMIT 20)
    RETURNING *`).bind(now+600000,now).all();
  for(const row of results){
    try{
      const recipient=await db.prepare(`SELECT a.email FROM accounts a LEFT JOIN email_preferences p
        ON p.user_id=a.user_id AND p.category=? WHERE a.user_id=? AND COALESCE(p.enabled,?)=1`).bind(row.category,row.user_id,Number(emailOptions[row.category][1])).first();
      let body=row.body,eligible=recipient&&await stillRelevant(db,row,now);
      if(row.event_id){
        const event=await db.prepare(`SELECT e.* FROM hub_events e JOIN hub_event_rsvps r ON r.event_id=e.id
          WHERE e.id=? AND r.user_id=? AND e.published=1 AND r.response IN ('going','ride')`).bind(row.event_id,row.user_id).first();
        eligible=eligible&&Boolean(event);
        if(event)body=[event.title,dateFormat.format(event.starts),event.ends?'Ends '+dateFormat.format(event.ends):'',event.location,
          'Add to calendar: '+origin+'api/events/'+event.id+'/calendar.ics'].filter(Boolean).join('\n');
      }
      if(eligible){
        const text=body+'\n\nOpen ACS: '+origin+row.path;
        if(env.RESET_EMAIL)await env.RESET_EMAIL.send({from:'noreply@atlcs.app',to:recipient.email,subject:row.subject,text});
        else await sendEmail(env,recipient.email,row.subject,text);
      }
      await db.prepare('DELETE FROM notification_emails WHERE id=? AND attempts=?').bind(row.id,row.attempts).run();
    }catch(error){
      console.warn('Notification email delivery failed',row.category,error.name);
      await db.prepare('UPDATE notification_emails SET available=? WHERE id=? AND attempts=?')
        .bind(now+Math.min(86400000,300000*2**Math.min(row.attempts,8)),row.id,row.attempts).run();
    }
  }
}
