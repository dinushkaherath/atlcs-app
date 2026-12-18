CREATE TABLE group_leaders (
  group_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (group_id, user_id),
  FOREIGN KEY (group_id, user_id) REFERENCES members(group_id, user_id) ON DELETE CASCADE
);
--> statement-breakpoint
-- Older groups were created together with an owner membership. Repair that
-- membership if missing before assigning leadership.
INSERT OR IGNORE INTO members (group_id, user_id, joined)
SELECT id, owner, created FROM groups;
--> statement-breakpoint
INSERT INTO group_leaders (group_id, user_id)
SELECT id, owner FROM groups;
--> statement-breakpoint
CREATE TRIGGER group_leader_on_owner_join AFTER INSERT ON members
WHEN EXISTS (SELECT 1 FROM groups WHERE id=NEW.group_id AND owner=NEW.user_id)
BEGIN
  INSERT INTO group_leaders (group_id, user_id) VALUES (NEW.group_id, NEW.user_id);
END;
--> statement-breakpoint
CREATE TRIGGER group_leader_on_removal BEFORE DELETE ON group_leaders
WHEN EXISTS (SELECT 1 FROM groups WHERE id=OLD.group_id)
BEGIN
  SELECT RAISE(ABORT, 'A group must have a leader')
  WHERE NOT EXISTS (SELECT 1 FROM group_leaders WHERE group_id=OLD.group_id AND user_id<>OLD.user_id);

  -- Keep the existing account-deletion ownership guard and group quota working.
  UPDATE groups
  SET owner=(SELECT user_id FROM group_leaders WHERE group_id=OLD.group_id AND user_id<>OLD.user_id ORDER BY user_id LIMIT 1)
  WHERE id=OLD.group_id AND owner=OLD.user_id;
END;
--> statement-breakpoint
CREATE TABLE group_deletion_requests (
  group_id TEXT PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  requested_by TEXT NOT NULL,
  created INTEGER NOT NULL,
  FOREIGN KEY (group_id, requested_by) REFERENCES group_leaders(group_id, user_id) ON DELETE CASCADE
);
