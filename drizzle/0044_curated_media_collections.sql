CREATE TABLE curated_media_collections (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  entries TEXT NOT NULL CHECK (json_valid(entries) AND json_type(entries)='array'),
  revision TEXT NOT NULL
);
