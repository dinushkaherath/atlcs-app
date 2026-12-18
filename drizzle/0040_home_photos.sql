CREATE TABLE home_photo_settings (
  id INTEGER PRIMARY KEY CHECK (id=1),
  mode TEXT NOT NULL CHECK (mode IN ('single','carousel')),
  revision TEXT NOT NULL
);
INSERT INTO home_photo_settings VALUES (1,'single','initial');

CREATE TABLE home_photos (
  id TEXT PRIMARY KEY,
  position INTEGER NOT NULL,
  mime TEXT,
  image_base64 TEXT,
  CHECK ((id='original' AND mime IS NULL AND image_base64 IS NULL) OR
    (id<>'original' AND mime IS NOT NULL AND image_base64 IS NOT NULL))
);
INSERT INTO home_photos(id,position) VALUES ('original',0);
