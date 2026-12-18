CREATE TABLE direct_notification_preferences (
  conversation_id TEXT NOT NULL REFERENCES direct_conversations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  muted INTEGER NOT NULL CHECK (muted IN (0,1)),
  PRIMARY KEY (conversation_id,user_id)
);
