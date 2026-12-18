CREATE TABLE media_admins (
  user_id TEXT PRIMARY KEY REFERENCES accounts(user_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE media_items (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  collection TEXT NOT NULL,
  video TEXT NOT NULL,
  audio TEXT NOT NULL,
  artwork TEXT NOT NULL,
  duration INTEGER NOT NULL,
  reel INTEGER NOT NULL,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX media_items_created ON media_items (created);
