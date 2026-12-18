ALTER TABLE hub_events ADD COLUMN trashed_at INTEGER CHECK(trashed_at IS NULL OR archived_at IS NOT NULL);
--> statement-breakpoint
CREATE INDEX hub_events_trash_expiry ON hub_events(trashed_at) WHERE trashed_at IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER event_trash_cleanup_settings BEFORE DELETE ON hub_events
WHEN OLD.trashed_at IS NOT NULL
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM payment_orders WHERE purpose='event' AND reference_id=OLD.id)
 THEN RAISE(ABORT,'Retain event payment history') END;
 DELETE FROM paid_event_settings WHERE event_id=OLD.id;
END;
--> statement-breakpoint
DROP TRIGGER preserve_archived_event_data;
--> statement-breakpoint
CREATE TRIGGER preserve_archived_event_data BEFORE DELETE ON hub_events
WHEN OLD.trashed_at IS NULL OR OLD.trashed_at>(unixepoch()*1000-2592000000)
BEGIN
 SELECT RAISE(ABORT,'Events must be archived or remain in Trash for 30 days.');
END;
