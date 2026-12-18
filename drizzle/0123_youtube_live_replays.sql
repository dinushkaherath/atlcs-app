CREATE TABLE youtube_live_replays (
  video_id TEXT PRIMARY KEY,
  recording_id TEXT NOT NULL UNIQUE,
  checked_at INTEGER NOT NULL,
  playable INTEGER NOT NULL CHECK (playable IN (0, 1))
);
--> statement-breakpoint
CREATE INDEX youtube_live_replays_checked ON youtube_live_replays (checked_at, video_id);
