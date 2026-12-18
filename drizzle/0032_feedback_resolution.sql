ALTER TABLE hub_feedback ADD COLUMN resolved_at INTEGER;
CREATE INDEX hub_feedback_resolution ON hub_feedback((resolved_at IS NOT NULL),created_at DESC,id DESC);
