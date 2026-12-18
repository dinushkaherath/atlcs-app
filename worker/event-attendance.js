import {RequestError} from './common.js';
import {groupId,json,payload,short} from './http.js';
import {studentRecordId} from './staff-students.js';
import {requireManagement} from './roles.js';
import {headcountEnabled,headcountGroupsFor} from './event-headcount.js';
import {schoolYear} from '../public/headcount-calc.js';
const attendanceImportLimit=100;

export async function eventAttendanceImportRoute(request,db,identity,eventId) {
  requireManagement(identity,'events');
  const targetQuery=db.prepare('SELECT archived_at,series_id FROM hub_events WHERE id=? AND trashed_at IS NULL').bind(eventId);
  async function activeTarget() {
    const target=await targetQuery.first();
    if (!target) throw new RequestError('Event not found.',404);
    if (target.archived_at!==null) throw new RequestError('Restore this event before importing people.',409);
    return target;
  }
  if (request.method==='GET') {
    const target=await activeTarget();
    const {results}=await db.prepare(`
      SELECT e.id,e.title,e.starts,COALESCE(e.series_id=?,0) AS sameSeries
      FROM hub_events e WHERE e.id<>? AND e.trashed_at IS NULL AND (
        EXISTS(SELECT 1 FROM hub_event_rsvps r WHERE r.event_id=e.id) OR
        EXISTS(SELECT 1 FROM hub_event_attendance a WHERE a.event_id=e.id)
      ) ORDER BY sameSeries DESC,e.starts DESC,e.id
    `).bind(target.series_id,eventId).all();
    return json({events:results,limit:attendanceImportLimit});
  }
  if (request.method!=='POST') throw new RequestError('Attendance import endpoint not found.',404);
  const {sourceIds}=await payload(request);
  if (!Array.isArray(sourceIds)||!sourceIds.length||sourceIds.length>attendanceImportLimit||
      sourceIds.some(id=>typeof id!=='string'||!groupId.test(id)||id===eventId)) {
    throw new RequestError('Select up to '+attendanceImportLimit+' other events to import.');
  }
  const ids=[...new Set(sourceIds)];
  const sourceSql='SELECT id FROM hub_events WHERE trashed_at IS NULL AND id IN (SELECT value FROM json_each(?))';
  const sources=JSON.stringify(ids);
  await activeTarget();
  // Check every source and the destination in the same statement that adds the rows.
  const result=await db.prepare(`
    WITH sources AS (${sourceSql}),
    people(attendee_id,walk_in_name) AS (
      SELECT user_id,NULL FROM hub_event_rsvps WHERE event_id IN (SELECT id FROM sources)
      UNION
      SELECT attendee_id,walk_in_name FROM hub_event_attendance WHERE event_id IN (SELECT id FROM sources)
    )
    INSERT INTO hub_event_attendance
      (event_id,attendee_id,walk_in_name,status,revision,updated_at,updated_by)
    SELECT target.id,p.attendee_id,p.walk_in_name,'unmarked',1,?,?
    FROM hub_events target CROSS JOIN people p
    WHERE target.id=? AND target.archived_at IS NULL AND target.trashed_at IS NULL
      AND (SELECT COUNT(*) FROM sources)=?
      AND NOT EXISTS(SELECT 1 FROM hub_event_rsvps r WHERE r.event_id=target.id AND r.user_id=p.attendee_id)
    ON CONFLICT(event_id,attendee_id) DO NOTHING
  `).bind(sources,Date.now(),identity.userId,eventId,ids.length).run();
  if (!result.meta.changes) {
    await activeTarget();
    const {count}=await db.prepare('SELECT COUNT(*) AS count FROM ('+sourceSql+')').bind(sources).first();
    if (count!==ids.length) throw new RequestError('A selected event is no longer available. Reopen the picker and select your events again.',409);
  }
  return json({added:result.meta.changes});
}

export async function eventAttendanceRoute(request,db,identity,eventId) {
  requireManagement(identity,'events');
  const eventQuery=db.prepare('SELECT archived_at,title,starts,ends,series_id,published FROM hub_events WHERE id=?').bind(eventId);
  if (request.method==='GET') {
    const search=new URL(request.url).searchParams.get('students');
    if (search!==null) {
      const event=await eventQuery.first();
      if (!event) throw new RequestError('Event not found.',404);
      const term=short(search,254).trim().toLowerCase();
      if (!term||event.archived_at!==null) return json({students:[]});
      const {results}=await db.prepare(`
        SELECT s.id AS studentId,COALESCE(t.attendee_id,s.account_id,s.id) AS id,s.name,
          COALESCE(NULLIF(s.email,''),a.email,'') AS email
        FROM staff_students s LEFT JOIN accounts a ON a.user_id=s.account_id
        LEFT JOIN hub_event_attendance t ON t.event_id=? AND t.attendee_id=s.id
        WHERE s.archived_at IS NULL AND (instr(lower(s.name),?) OR instr(lower(s.email),?) OR instr(lower(a.email),?))
        ORDER BY s.name COLLATE NOCASE,s.id LIMIT 50
      `).bind(eventId,term,term,term).all();
      return json({students:results});
    }
    const [event,roster]=await Promise.all([eventQuery.first(),db.prepare(`
      WITH attendees(attendee_id) AS (
        SELECT user_id FROM hub_event_rsvps WHERE event_id=?
        UNION
        SELECT attendee_id FROM hub_event_attendance WHERE event_id=?
      )
      SELECT ids.attendee_id AS id,COALESCE(t.walk_in_name,p.name,'') AS name,
        COALESCE(a.email,'') AS email,t.walk_in_name IS NOT NULL AS walkIn,
        CASE WHEN r.response='ride' THEN 'going' ELSE r.response END AS rsvp,
        COALESCE(t.status,'unmarked') AS status,COALESCE(t.revision,0) AS revision,
        t.checked_in_at AS checkedInAt,t.updated_at AS updatedAt,
        CASE WHEN t.updated_by IS NOT NULL THEN COALESCE(NULLIF(editor.name,''),'Event staff') END AS updatedBy
      FROM attendees ids
      LEFT JOIN hub_event_attendance t ON t.event_id=? AND t.attendee_id=ids.attendee_id
      LEFT JOIN hub_event_rsvps r ON r.event_id=? AND r.user_id=ids.attendee_id AND t.walk_in_name IS NULL
      LEFT JOIN accounts a ON a.user_id=ids.attendee_id AND t.walk_in_name IS NULL
      LEFT JOIN profiles p ON p.user_id=a.user_id
      LEFT JOIN profiles editor ON editor.user_id=t.updated_by
      ORDER BY COALESCE(t.walk_in_name,NULLIF(p.name,''),a.email,'') COLLATE NOCASE,ids.attendee_id
    `).bind(eventId,eventId,eventId,eventId).all()]);
    if (!event) throw new RequestError('Event not found.',404);
    return json({archivedAt:event.archived_at,attendees:roster.results,
      event:{id:eventId,title:event.title,starts:event.starts,ends:event.ends,series_id:event.series_id,published:Boolean(event.published),archivedAt:event.archived_at}});
  }
  if (request.method!=='PUT') throw new RequestError('Event attendance endpoint not found.',404);
  const {id,status,revision,walkInName,studentId}=await payload(request,4096);
  const name=walkInName===undefined?null:short(walkInName,100);
  studentRecordId(id);
  if (!['present','absent','unmarked'].includes(status)||
      !Number.isSafeInteger(revision)||revision<0||(walkInName!==undefined&&(!name||revision!==0||status!=='present'))) {
    throw new RequestError('Choose a valid roster entry and attendance status.');
  }
  const now=Date.now();
  if (studentId!==undefined) {
    studentRecordId(studentId);
    if (revision!==0||walkInName!==undefined) throw new RequestError('Choose a valid student roster entry.');
    const result=await db.prepare(`INSERT INTO hub_event_attendance
      (event_id,attendee_id,walk_in_name,status,revision,checked_in_at,updated_at,updated_by)
      SELECT e.id,COALESCE(s.account_id,s.id),CASE WHEN s.account_id IS NULL THEN s.name END,?,1,?,?,?
      FROM staff_students s JOIN hub_events e ON e.id=? AND e.archived_at IS NULL AND e.trashed_at IS NULL
      WHERE s.id=? AND s.archived_at IS NULL AND COALESCE(s.account_id,s.id)=?
      ON CONFLICT(event_id,attendee_id) DO NOTHING`)
      .bind(status,status==='present'?now:null,now,identity.userId,eventId,studentId,id).run();
    if (!result.meta.changes) throw new RequestError('The roster changed. Search again to see the current entry.',409);
    return json({ok:true});
  }
  const result=revision===0?await db.prepare(`INSERT INTO hub_event_attendance
    (event_id,attendee_id,walk_in_name,status,revision,checked_in_at,updated_at,updated_by)
    SELECT e.id,?,?,?,1,?,?,? FROM hub_events e WHERE e.id=? AND e.archived_at IS NULL
    AND (? IS NOT NULL OR EXISTS(SELECT 1 FROM hub_event_rsvps WHERE event_id=e.id AND user_id=?))
    ON CONFLICT(event_id,attendee_id) DO NOTHING`)
    .bind(id,name,status,status==='present'?now:null,now,identity.userId,eventId,name,id).run():
    await db.prepare(`UPDATE hub_event_attendance SET status=?,revision=revision+1,
      checked_in_at=CASE WHEN ?='present' THEN COALESCE(checked_in_at,?) END,updated_at=?,updated_by=?
      WHERE event_id=? AND attendee_id=? AND revision=?
      AND EXISTS(SELECT 1 FROM hub_events WHERE id=? AND archived_at IS NULL)`)
      .bind(status,status,now,now,identity.userId,eventId,id,revision,eventId).run();
  if (result.meta.changes) return json({ok:true});
  const event=await eventQuery.first();
  if (!event) throw new RequestError('Event not found.',404);
  if (event.archived_at!==null) throw new RequestError('This event is archived. Restore it to edit attendance.',409);
  if (name&&await db.prepare('SELECT 1 FROM hub_event_attendance WHERE event_id=? AND attendee_id=? AND walk_in_name=?')
      .bind(eventId,id,name).first()) return json({ok:true});
  throw new RequestError('This roster entry changed. Review its latest status and try again.',409);
}

// A single series-scoped read includes archived occurrences and preserves RSVP-only rows.
export async function eventSeriesStatsRoute(request,db,identity,eventId) {
  requireManagement(identity,'events');
  if(request.method!=='GET') throw new RequestError('Event statistics endpoint not found.',404);
  const event=eventId?await db.prepare('SELECT series_id FROM hub_events WHERE id=? AND trashed_at IS NULL').bind(eventId).first():null;
  if(eventId&&!event) throw new RequestError('Event not found.',404);
  // A one-time event reports its own occurrence; a repeating event reports its whole series.
  const single=Boolean(eventId&&!event.series_id);
  const scope=!eventId?' WHERE trashed_at IS NULL':single?' WHERE trashed_at IS NULL AND id=?':' WHERE trashed_at IS NULL AND series_id=?';
  const args=!eventId?[]:single?[eventId]:[event.series_id];
  const [occurrences,roster]=await Promise.all([
    db.prepare('SELECT id,title,starts,ends,category,audience,series_id,published,archived_at AS archivedAt FROM hub_events'+scope+' ORDER BY starts,id').bind(...args).all(),
    db.prepare(`
      WITH series AS (SELECT id FROM hub_events${scope}),
      ids(event_id,attendee_id) AS (
        SELECT event_id,user_id FROM hub_event_rsvps WHERE event_id IN (SELECT id FROM series)
        UNION SELECT event_id,attendee_id FROM hub_event_attendance WHERE event_id IN (SELECT id FROM series)
      )
      SELECT ids.event_id AS eventId,ids.attendee_id AS id,
        COALESCE(t.walk_in_name,NULLIF(p.name,''),a.email,'Guest') AS name,
        t.walk_in_name IS NOT NULL AS walkIn,
        CASE WHEN r.response='ride' THEN 'going' ELSE r.response END AS rsvp,
        COALESCE(t.status,'unmarked') AS status,
        t.headcount_group AS hcGroup,t.headcount_gender AS hcGender,t.headcount_new AS hcNew
      FROM ids LEFT JOIN hub_event_attendance t ON t.event_id=ids.event_id AND t.attendee_id=ids.attendee_id
      LEFT JOIN hub_event_rsvps r ON r.event_id=ids.event_id AND r.user_id=ids.attendee_id AND t.walk_in_name IS NULL
      LEFT JOIN accounts a ON a.user_id=ids.attendee_id AND t.walk_in_name IS NULL
      LEFT JOIN profiles p ON p.user_id=a.user_id
      ORDER BY name COLLATE NOCASE,ids.attendee_id,ids.event_id
    `).bind(...args).all()
  ]);
  // Headcount series also report each attendee's group, so the statistics can draw the Overview.
  const headcount=Boolean(eventId)&&await headcountEnabled(db,{id:eventId,series_id:event.series_id});
  if(headcount){
    // A check-in counts as what it was recorded as that week; otherwise the person's current group.
    const groups=await headcountGroupsFor(db,scope,args);
    const starts=new Map(occurrences.results.map(occurrence=>[occurrence.id,occurrence.starts]));
    for(const person of roster.results){
      Object.assign(person,person.hcGroup
        ?{group:person.hcGroup,gender:person.hcGender??'',newYear:person.hcNew?schoolYear(starts.get(person.eventId)):null}
        :groups.get(person.id)??{group:'guest',gender:'',newYear:null});
    }
  }
  for(const person of roster.results){delete person.hcGroup;delete person.hcGender;delete person.hcNew;}
  return json({occurrences:occurrences.results,attendees:roster.results,single,headcount});
}
