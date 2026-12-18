ALTER TABLE push_subscriptions ADD COLUMN p256dh TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE push_subscriptions ADD COLUMN auth_secret TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
CREATE TABLE push_preferences (
  user_id TEXT PRIMARY KEY,
  messages INTEGER NOT NULL DEFAULT 1,
  announcements INTEGER NOT NULL DEFAULT 0,
  media INTEGER NOT NULL DEFAULT 0,
  reels INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE announcements (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX announcements_created ON announcements (created);
