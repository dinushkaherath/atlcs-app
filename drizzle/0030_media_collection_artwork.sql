CREATE TABLE media_collection_artwork (
  collection TEXT PRIMARY KEY,
  artwork TEXT NOT NULL DEFAULT '',
  image_id TEXT UNIQUE,
  image_mime TEXT,
  image_base64 TEXT,
  updated INTEGER NOT NULL
);
