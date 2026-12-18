ALTER TABLE hub_events ADD COLUMN series_id TEXT;
CREATE INDEX hub_events_series ON hub_events(series_id);
CREATE TABLE group_song_lists (id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE, user_id TEXT NOT NULL, title TEXT NOT NULL, songs TEXT NOT NULL, created INTEGER NOT NULL);
CREATE INDEX group_song_lists_group ON group_song_lists(group_id, created);
