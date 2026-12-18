-- Team portal addresses now use the names shown in the app (#team, lists, coord, sheet).
-- Rewrite stored inbox and queued email destinations so "mark read when opened" matches them.
-- Same mapping as public/team-routes.js; the app also rewrites any #staff link it opens.
UPDATE notification_inbox SET path=CASE
  WHEN path GLOB '#staff/calendar/team/template' OR path GLOB '#staff/calendar/team/template[/?]*' THEN '#team/sheet/team-template'||substr(path,30)
  WHEN path GLOB '#staff/calendar/team' OR path GLOB '#staff/calendar/team[/?]*' THEN '#team/sheet/submissions'||substr(path,21)
  WHEN path GLOB '#staff/team/template' OR path GLOB '#staff/team/template[/?]*' THEN '#team/sheet/team-template'||substr(path,21)
  WHEN path GLOB '#staff/team' OR path GLOB '#staff/team[/?]*' THEN '#team/sheet/submissions'||substr(path,12)
  WHEN path GLOB '#staff/calendar/sheet' OR path GLOB '#staff/calendar/sheet[/?]*' THEN '#team/sheet/person'||substr(path,22)
  WHEN path GLOB '#staff/calendar' OR path GLOB '#staff/calendar[/?]*' THEN '#team/sheet'||substr(path,16)
  WHEN path GLOB '#staff/coor' OR path GLOB '#staff/coor[/?]*' THEN '#team/coord'||substr(path,12)
  WHEN path GLOB '#staff/list' OR path GLOB '#staff/list[/?]*' THEN '#team/lists'||substr(path,12)
  WHEN path='#staff' OR path='#staff/' THEN '#team'
  ELSE '#team'||substr(path,7) END
WHERE path GLOB '#staff' OR path GLOB '#staff[/?]*';
--> statement-breakpoint
UPDATE notification_emails SET path=CASE
  WHEN path GLOB '#staff/calendar/team/template' OR path GLOB '#staff/calendar/team/template[/?]*' THEN '#team/sheet/team-template'||substr(path,30)
  WHEN path GLOB '#staff/calendar/team' OR path GLOB '#staff/calendar/team[/?]*' THEN '#team/sheet/submissions'||substr(path,21)
  WHEN path GLOB '#staff/team/template' OR path GLOB '#staff/team/template[/?]*' THEN '#team/sheet/team-template'||substr(path,21)
  WHEN path GLOB '#staff/team' OR path GLOB '#staff/team[/?]*' THEN '#team/sheet/submissions'||substr(path,12)
  WHEN path GLOB '#staff/calendar/sheet' OR path GLOB '#staff/calendar/sheet[/?]*' THEN '#team/sheet/person'||substr(path,22)
  WHEN path GLOB '#staff/calendar' OR path GLOB '#staff/calendar[/?]*' THEN '#team/sheet'||substr(path,16)
  WHEN path GLOB '#staff/coor' OR path GLOB '#staff/coor[/?]*' THEN '#team/coord'||substr(path,12)
  WHEN path GLOB '#staff/list' OR path GLOB '#staff/list[/?]*' THEN '#team/lists'||substr(path,12)
  WHEN path='#staff' OR path='#staff/' THEN '#team'
  ELSE '#team'||substr(path,7) END
WHERE path GLOB '#staff' OR path GLOB '#staff[/?]*';
