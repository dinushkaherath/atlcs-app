// Append after the grant's audit statement, whose changes() is zero for a duplicate grant.
export function onboardStaffGrant(db,user){
  return [db.prepare(`INSERT INTO staff_timesheet_onboarding(user_id) SELECT ? WHERE changes()>0
    ON CONFLICT(user_id) DO NOTHING`).bind(user),...populateStaffTimesheets(db,user)];
}

// Legacy terms keep their original once-per-account onboarding. A grant made before setup
// stays pending until an active term and a usable shared template exist.
export function populateStaffTimesheets(db,user=null,termId=null,newTerm=false){
  const context=`WITH RECURSIVE
    team_template AS (SELECT id FROM staff_templates WHERE owner_id IS NULL
      ORDER BY team_default DESC,updated_at,id LIMIT 1),
    blocks AS (SELECT b.* FROM team_template t JOIN staff_template_blocks b ON b.template_id=t.id
      JOIN staff_categories c ON c.id=b.category_id AND c.archived_at IS NULL),
    term AS (SELECT id,start_date,weeks FROM staff_terms WHERE active=1 AND weekly_presets IS NULL),
    recipients AS (SELECT o.user_id FROM staff_timesheet_onboarding o
      WHERE o.completed=0 AND (?1 IS NULL OR o.user_id=?1)
      AND EXISTS(SELECT 1 FROM staff_chat_users s WHERE s.user_id=o.user_id)
      AND EXISTS(SELECT 1 FROM term) AND EXISTS(SELECT 1 FROM blocks))`;
  const eligible=context+`,
    numbers(week) AS (SELECT 1 UNION ALL SELECT week+1 FROM numbers,term WHERE week<term.weeks),
    eligible AS (SELECT r.user_id,t.id AS term_id,t.start_date,n.week FROM recipients r CROSS JOIN term t CROSS JOIN numbers n
      LEFT JOIN staff_weeks w ON w.user_id=r.user_id AND w.term_id=t.id AND w.week=n.week
      WHERE w.submitted_at IS NULL AND NOT EXISTS(SELECT 1 FROM staff_schedule_entries e
        WHERE e.user_id=r.user_id AND e.term_id=t.id AND e.week=n.week))`;
  return [
    db.prepare(eligible+` INSERT INTO staff_weeks(user_id,term_id,week,revision)
      SELECT user_id,term_id,week,1 FROM eligible WHERE true
      ON CONFLICT(user_id,term_id,week) DO UPDATE SET revision=staff_weeks.revision+1`).bind(user),
    db.prepare(eligible+` INSERT INTO staff_entries(id,user_id,term_id,week,date,start_minute,end_minute,overnight_minutes,
      category_id,title,note,person,status,source,revision,updated_at)
      SELECT lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-8'||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6))),
        e.user_id,e.term_id,e.week,date(e.start_date,printf('+%d days',(e.week-1)*7+b.weekday)),
        b.start_minute,min(1680,b.end_minute),max(0,b.end_minute-1680),b.category_id,b.title,b.note,b.person,
        'planned','template',1,unixepoch()*1000 FROM eligible e CROSS JOIN blocks b`).bind(user),
    db.prepare(context+' UPDATE staff_timesheet_onboarding SET completed=1 WHERE user_id IN (SELECT user_id FROM recipients)').bind(user),
    ...populateTermPresets(db,user,termId,newTerm)
  ];
}

// Only an unmodified copy can follow subsequent edits to its weekly preset.
// The pending revision exists only inside this atomic batch.
function populateTermPresets(db,user,termId,newTerm){
  const scope='((?1 IS NULL AND t.active=1) OR t.id=?1)';
  const weeks=`WITH RECURSIVE numbered(id,start_date,weeks,presets,week) AS (
      SELECT t.id,t.start_date,t.weeks,t.weekly_presets,1 FROM staff_terms t WHERE ${scope} AND t.weekly_presets IS NOT NULL
      UNION ALL SELECT id,start_date,weeks,presets,week+1 FROM numbered WHERE week<weeks),
    choices AS (SELECT n.*,coalesce(json_extract(presets,'$['||(week-1)||']'),
      (SELECT id FROM staff_templates WHERE owner_id IS NULL ORDER BY team_default DESC,updated_at,id LIMIT 1)) AS choice FROM numbered n),
    schedules AS (SELECT c.*,s.id AS template_id,coalesce(s.id||':'||s.revision,'empty') AS stamp FROM choices c
      LEFT JOIN staff_templates s ON s.id=c.choice AND s.owner_id IS NULL
      WHERE c.choice='empty' OR s.id IS NOT NULL)`;
  return [
    db.prepare(`INSERT OR IGNORE INTO staff_term_preset_members(term_id,user_id)
      SELECT t.id,u.user_id FROM staff_terms t CROSS JOIN staff_chat_users u WHERE ${scope} AND t.weekly_presets IS NOT NULL
        AND (t.active=1 OR ?3 OR EXISTS(SELECT 1 FROM staff_weeks w WHERE w.term_id=t.id AND w.user_id=u.user_id))
        AND (?2 IS NULL OR u.user_id=?2)`).bind(termId,user,Number(newTerm)),
    db.prepare(weeks+` INSERT INTO staff_weeks(user_id,term_id,week,revision,preset_stamp,preset_revision)
      SELECT u.user_id,s.id,s.week,1,s.stamp,-1 FROM schedules s JOIN staff_term_preset_members m ON m.term_id=s.id JOIN staff_chat_users u ON u.user_id=m.user_id
      WHERE (?2 IS NULL OR u.user_id=?2)
        AND (s.choice<>'empty' OR EXISTS(SELECT 1 FROM staff_weeks w WHERE w.term_id=s.id AND w.week=s.week AND w.user_id=u.user_id))
        AND NOT EXISTS(SELECT 1 FROM staff_schedule_entries e
        WHERE e.user_id=u.user_id AND e.term_id=s.id AND e.week=s.week AND e.organizer_id<>u.user_id)
      ON CONFLICT(user_id,term_id,week) DO UPDATE SET revision=revision+1,preset_revision=-1,preset_stamp=excluded.preset_stamp
      WHERE staff_weeks.preset_revision=staff_weeks.revision AND staff_weeks.submitted_at IS NULL
        AND staff_weeks.preset_stamp<>excluded.preset_stamp`).bind(termId,user),
    db.prepare(`DELETE FROM staff_entries WHERE (user_id,term_id,week) IN
      (SELECT user_id,term_id,week FROM staff_weeks WHERE preset_revision=-1)`),
    db.prepare(weeks+` INSERT INTO staff_entries(id,user_id,term_id,week,date,start_minute,end_minute,overnight_minutes,
      category_id,title,note,person,status,source,revision,updated_at)
      SELECT lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-8'||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6))),
        w.user_id,s.id,s.week,date(s.start_date,printf('+%d days',(s.week-1)*7+b.weekday)),b.start_minute,
        min(1680,b.end_minute),max(0,b.end_minute-1680),b.category_id,b.title,b.note,b.person,'planned','template',1,unixepoch()*1000
      FROM schedules s JOIN staff_weeks w ON w.term_id=s.id AND w.week=s.week AND w.preset_revision=-1
      JOIN staff_template_blocks b ON b.template_id=s.template_id JOIN staff_categories c ON c.id=b.category_id AND c.archived_at IS NULL`).bind(termId),
    db.prepare('UPDATE staff_weeks SET preset_revision=revision WHERE preset_revision=-1'),
    db.prepare(`UPDATE staff_timesheet_onboarding SET completed=1 WHERE completed=0 AND user_id IN
      (SELECT m.user_id FROM staff_term_preset_members m JOIN staff_terms t ON t.id=m.term_id WHERE t.active=1)`)
  ];
}
