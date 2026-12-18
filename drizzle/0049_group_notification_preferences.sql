CREATE TABLE group_notification_preferences (
  group_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  muted INTEGER NOT NULL CHECK (muted IN (0,1)),
  PRIMARY KEY (group_id,user_id),
  FOREIGN KEY (group_id,user_id) REFERENCES members(group_id,user_id) ON DELETE CASCADE
);
