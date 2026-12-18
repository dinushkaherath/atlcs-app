ALTER TABLE media_items ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;

CREATE TABLE media_collection_sort (
  collection TEXT PRIMARY KEY,
  sort_mode TEXT NOT NULL CHECK (sort_mode IN ('manual', 'title_asc', 'title_desc', 'newest', 'oldest')),
  updated INTEGER NOT NULL
);
