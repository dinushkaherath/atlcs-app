CREATE TABLE account_phones (user_id TEXT PRIMARY KEY REFERENCES accounts(user_id) ON DELETE CASCADE, phone TEXT NOT NULL);
CREATE INDEX account_phones_lookup ON account_phones(phone);
ALTER TABLE direct_messages ADD COLUMN attachment_key TEXT;
ALTER TABLE direct_messages ADD COLUMN attachment_mime TEXT;
ALTER TABLE direct_messages ADD COLUMN attachment_size INTEGER;
CREATE TRIGGER direct_message_attachment_cleanup AFTER DELETE ON direct_messages
WHEN OLD.attachment_key IS NOT NULL BEGIN
  INSERT OR IGNORE INTO pending_media_deletions(id) VALUES (OLD.attachment_key);
END;
