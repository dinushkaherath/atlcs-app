CREATE TABLE home_youtube_live (
  id INTEGER PRIMARY KEY CHECK(id=1),
  channel_id TEXT NOT NULL DEFAULT '',
  searched_at INTEGER NOT NULL DEFAULT 0,
  checked_at INTEGER NOT NULL DEFAULT 0,
  streams TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(streams))
);
INSERT INTO home_youtube_live(id) VALUES(1);
