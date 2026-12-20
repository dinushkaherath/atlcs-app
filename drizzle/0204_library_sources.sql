-- Where a Library item was imported from: its Google Drive, Docs, Sheets or Slides link.
-- Library files made from a Google file can be updated from it again (File › Update from Google Drive).
CREATE TABLE library_sources (
  file_id TEXT PRIMARY KEY NOT NULL REFERENCES staff_library(id) ON DELETE CASCADE,
  link TEXT NOT NULL,
  linked_at INTEGER NOT NULL,
  updated_at INTEGER
);
