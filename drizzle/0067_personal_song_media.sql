CREATE TABLE personal_song_media (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  song_id TEXT NOT NULL,
  slot TEXT NOT NULL CHECK (slot IN ('photo', 'recording')),
  mime TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size > 0),
  created INTEGER NOT NULL,
  ready INTEGER NOT NULL DEFAULT 0 CHECK (ready IN (0, 1))
);

CREATE INDEX personal_song_media_created ON personal_song_media(created, id);
CREATE INDEX personal_song_media_owner ON personal_song_media(user_id);

CREATE TRIGGER enqueue_personal_song_media_deletion AFTER DELETE ON personal_song_media
BEGIN
  INSERT OR IGNORE INTO pending_media_deletions(id) VALUES ('personal-song-' || OLD.id);
END;
