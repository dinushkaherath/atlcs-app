ALTER TABLE hub_feedback ADD COLUMN resolution_recipient TEXT REFERENCES accounts(user_id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE hub_feedback ADD COLUMN resolution_notice_id TEXT;
--> statement-breakpoint
CREATE INDEX hub_feedback_resolution_recipient ON hub_feedback(resolution_recipient) WHERE resolution_recipient IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER notify_feedback_resolved
AFTER UPDATE OF resolved_at ON hub_feedback
WHEN OLD.resolved_at IS NULL AND NEW.resolved_at IS NOT NULL AND NEW.resolution_recipient IS NOT NULL
BEGIN
  INSERT INTO notification_inbox(id,user_id,title,body,path,created,read_at)
  VALUES (COALESCE(NEW.resolution_notice_id,lower(hex(randomblob(16)))),NEW.resolution_recipient,'Feedback resolved',
    'ACS marked your feedback as resolved.','#feedback/'||NEW.id,NEW.resolved_at,NULL);
END;
