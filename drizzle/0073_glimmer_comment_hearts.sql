CREATE TABLE reel_comment_hearts (
  comment_id TEXT NOT NULL REFERENCES reel_comments(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  PRIMARY KEY (comment_id,user_id)
);
CREATE INDEX reel_comment_hearts_user ON reel_comment_hearts(user_id);
