CREATE TABLE media_documents (
  id TEXT PRIMARY KEY,
  media_id TEXT NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  size INTEGER NOT NULL,
  created INTEGER NOT NULL
);
CREATE INDEX media_documents_media ON media_documents(media_id,created,id);
CREATE TRIGGER media_document_deleted AFTER DELETE ON media_documents BEGIN
  INSERT OR IGNORE INTO pending_media_deletions(id) VALUES ('media-document-'||OLD.id);
END;
