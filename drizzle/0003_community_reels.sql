CREATE TABLE community_reels (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  caption TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  soundtrack_media TEXT REFERENCES media_items(id) ON DELETE SET NULL,
  soundtrack_url TEXT NOT NULL,
  created INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX community_reels_created ON community_reels (created);
