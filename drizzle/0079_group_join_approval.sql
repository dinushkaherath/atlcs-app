CREATE TABLE group_locks (
  group_id TEXT PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE group_join_requests (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES group_locks(group_id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  created INTEGER NOT NULL,
  UNIQUE (group_id, user_id)
);
--> statement-breakpoint
CREATE TRIGGER group_join_request_completed AFTER INSERT ON members
BEGIN
  DELETE FROM group_join_requests WHERE group_id=NEW.group_id AND user_id=NEW.user_id;
END;
