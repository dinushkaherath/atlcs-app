ALTER TABLE hub_feedback ADD COLUMN resolution_reply TEXT;
--> statement-breakpoint
CREATE TABLE email_preferences (
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  PRIMARY KEY(user_id,category)
);
--> statement-breakpoint
CREATE TABLE notification_emails (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  path TEXT NOT NULL,
  event_id TEXT,
  created INTEGER NOT NULL DEFAULT (unixepoch()*1000),
  available INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE INDEX notification_emails_due ON notification_emails(available);
--> statement-breakpoint
CREATE TRIGGER email_feedback AFTER UPDATE OF resolved_at ON hub_feedback WHEN OLD.resolved_at IS NULL AND NEW.resolved_at IS NOT NULL
BEGIN
  INSERT INTO notification_emails(id,user_id,category,subject,body,path,event_id)
    SELECT lower(hex(randomblob(16))),a.user_id,'resolution','Your ACS feedback was resolved','Open ACS to view your private feedback status.','#feedback/'||NEW.id,NULL
    FROM accounts a WHERE a.user_id=NEW.resolution_recipient;
END;
--> statement-breakpoint
CREATE TRIGGER email_rsvp AFTER INSERT ON hub_event_rsvps WHEN NEW.response IN ('going','ride')
BEGIN
  INSERT INTO notification_emails(id,user_id,category,subject,body,path,event_id)
    SELECT lower(hex(randomblob(16))),a.user_id,'rsvps','ACS RSVP confirmed',e.title,'#events/'||e.id,e.id
    FROM accounts a JOIN hub_events e ON e.id=NEW.event_id WHERE a.user_id=NEW.user_id AND e.published=1;
END;
--> statement-breakpoint
CREATE TRIGGER email_rsvp_change AFTER UPDATE OF response ON hub_event_rsvps WHEN NEW.response IN ('going','ride') AND OLD.response<>NEW.response
BEGIN
  INSERT INTO notification_emails(id,user_id,category,subject,body,path,event_id)
    SELECT lower(hex(randomblob(16))),a.user_id,'rsvps','ACS RSVP confirmed',e.title,'#events/'||e.id,e.id
    FROM accounts a JOIN hub_events e ON e.id=NEW.event_id WHERE a.user_id=NEW.user_id AND e.published=1;
END;
--> statement-breakpoint
CREATE TRIGGER email_move AFTER UPDATE ON hub_events WHEN OLD.published=1 AND COALESCE(OLD.ends,OLD.starts)>=unixepoch()*1000 AND NEW.published=1 AND (NEW.starts<>OLD.starts OR NEW.ends IS NOT OLD.ends OR NEW.location<>OLD.location)
BEGIN
  INSERT INTO notification_emails(id,user_id,category,subject,body,path,event_id)
    SELECT lower(hex(randomblob(16))),a.user_id,'rsvps','ACS event details changed',NEW.title,'#events/'||NEW.id,NEW.id
    FROM hub_event_rsvps r JOIN accounts a USING(user_id) WHERE r.event_id=NEW.id AND r.response IN ('going','ride');
END;
--> statement-breakpoint
CREATE TRIGGER email_cancel AFTER UPDATE ON hub_events WHEN OLD.published=1 AND COALESCE(OLD.ends,OLD.starts)>=unixepoch()*1000 AND NEW.published=0
BEGIN
  INSERT INTO notification_emails(id,user_id,category,subject,body,path,event_id)
    SELECT lower(hex(randomblob(16))),a.user_id,'rsvps','ACS event removed from the schedule',OLD.title||' is no longer on the ACS schedule.','#events',NULL
    FROM hub_event_rsvps r JOIN accounts a USING(user_id) WHERE r.event_id=NEW.id AND r.response IN ('going','ride');
END;
