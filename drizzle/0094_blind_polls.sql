ALTER TABLE group_polls ADD COLUMN blind INTEGER NOT NULL DEFAULT 0 CHECK(blind IN (0,1));
-- A no-deadline blind poll closes permanently when all current group members have voted.
ALTER TABLE group_polls ADD COLUMN revealed_at INTEGER;

CREATE TRIGGER blind_poll_all_voted AFTER INSERT ON group_poll_votes BEGIN
  UPDATE group_polls SET revealed_at=unixepoch()*1000,revision=revision+1
  WHERE id=NEW.poll_id AND blind=1 AND deadline IS NULL AND revealed_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM members m WHERE m.group_id=group_polls.group_id
      AND NOT EXISTS (SELECT 1 FROM group_poll_votes v WHERE v.poll_id=group_polls.id AND v.user_id=m.user_id));
END;

CREATE TRIGGER blind_poll_member_left AFTER DELETE ON members BEGIN
  UPDATE group_polls SET revealed_at=unixepoch()*1000,revision=revision+1
  WHERE group_id=OLD.group_id AND blind=1 AND deadline IS NULL AND revealed_at IS NULL
    AND EXISTS (SELECT 1 FROM members WHERE group_id=OLD.group_id)
    AND NOT EXISTS (SELECT 1 FROM members m WHERE m.group_id=group_polls.group_id
      AND NOT EXISTS (SELECT 1 FROM group_poll_votes v WHERE v.poll_id=group_polls.id AND v.user_id=m.user_id));
END;
