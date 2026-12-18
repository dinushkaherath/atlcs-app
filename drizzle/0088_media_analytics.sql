CREATE TABLE media_analytics (
  id TEXT PRIMARY KEY,
  recording TEXT NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
  visitor TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('audio','video','youtube')),
  started INTEGER NOT NULL,
  seconds REAL NOT NULL CHECK(seconds>=0),
  played INTEGER NOT NULL CHECK(played IN (0,1)),
  completed INTEGER NOT NULL CHECK(completed IN (0,1)),
  download INTEGER NOT NULL CHECK(download IN (0,1))
);
CREATE INDEX media_analytics_started ON media_analytics(started,recording);
