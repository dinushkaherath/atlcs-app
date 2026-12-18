ALTER TABLE media_items ADD COLUMN recorded_on TEXT;
--> statement-breakpoint
ALTER TABLE media_items ADD COLUMN release_at INTEGER;
--> statement-breakpoint
ALTER TABLE media_items ADD COLUMN release_sender TEXT;
--> statement-breakpoint
ALTER TABLE announcements ADD COLUMN release_at INTEGER;
--> statement-breakpoint
ALTER TABLE announcements ADD COLUMN release_sender TEXT;
--> statement-breakpoint
CREATE INDEX media_pending_release ON media_items(release_at,id) WHERE release_sender IS NOT NULL;
--> statement-breakpoint
CREATE INDEX announcement_pending_release ON announcements(release_at,id) WHERE release_sender IS NOT NULL;
