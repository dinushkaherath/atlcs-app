ALTER TABLE curated_media_collections ADD COLUMN sort_mode TEXT NOT NULL DEFAULT 'manual'
  CHECK(sort_mode IN ('manual','newest','oldest','title_asc','title_desc'));
