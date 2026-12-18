CREATE TABLE youtube_channel_imports (
  collection_id TEXT PRIMARY KEY REFERENCES curated_media_collections(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL UNIQUE,
  playlists TEXT NOT NULL CHECK(json_valid(playlists)),
  checked_at INTEGER NOT NULL DEFAULT 0,
  attempted_at INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE youtube_channel_discovery (
  id INTEGER PRIMARY KEY CHECK(id=1),
  cursor TEXT NOT NULL DEFAULT '',
  completed_at INTEGER NOT NULL DEFAULT 0
);
INSERT INTO youtube_channel_discovery(id) VALUES(1);
