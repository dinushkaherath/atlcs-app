ALTER TABLE home_photos RENAME TO home_photos_legacy;

CREATE TABLE home_photos (
  id TEXT PRIMARY KEY,
  position INTEGER NOT NULL,
  mime TEXT,
  image_base64 TEXT,
  object_key TEXT UNIQUE,
  CHECK (
    (id='original' AND mime IS NULL AND image_base64 IS NULL AND object_key IS NULL) OR
    (id<>'original' AND mime IS NOT NULL AND ((image_base64 IS NULL) <> (object_key IS NULL)))
  )
);

INSERT INTO home_photos(id,position,mime,image_base64)
SELECT id,position,mime,image_base64 FROM home_photos_legacy;

DROP TABLE home_photos_legacy;
