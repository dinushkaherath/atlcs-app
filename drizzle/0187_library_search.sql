-- Words inside Library files, for searching their contents. A plain table rather than FTS5, because
-- D1 cannot export databases with virtual tables and production backups use export.
CREATE TABLE library_text(
 item_id TEXT PRIMARY KEY NOT NULL REFERENCES staff_library(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL,
 body TEXT NOT NULL,
 indexed_at INTEGER NOT NULL
);
