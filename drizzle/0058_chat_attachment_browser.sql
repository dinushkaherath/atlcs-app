CREATE INDEX group_attachment_timeline ON messages(group_id,created DESC,id DESC)
  WHERE attachment_key IS NOT NULL AND deleted_at IS NULL;
--> statement-breakpoint
CREATE INDEX direct_attachment_timeline ON direct_messages(conversation_id,created DESC,id DESC)
  WHERE attachment_key IS NOT NULL AND deleted_at IS NULL;
