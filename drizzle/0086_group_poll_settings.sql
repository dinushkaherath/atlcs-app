ALTER TABLE group_polls ADD COLUMN deadline INTEGER;
ALTER TABLE group_polls ADD COLUMN multiple INTEGER NOT NULL DEFAULT 0 CHECK(multiple IN (0,1));
ALTER TABLE group_polls ADD COLUMN members_edit INTEGER NOT NULL DEFAULT 0 CHECK(members_edit IN (0,1));
ALTER TABLE group_polls ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
-- Keep the original single choice as the first selection for existing ballots.
ALTER TABLE group_poll_votes ADD COLUMN choices TEXT;

DROP TRIGGER poll_chat_post;
CREATE TRIGGER poll_chat_post AFTER INSERT ON group_polls BEGIN
  INSERT INTO messages(group_id,user_id,body,created,fellowship_id)
    VALUES (NEW.group_id,NEW.user_id,NEW.question,NEW.created,NEW.id);
END;

UPDATE messages SET body=(SELECT question FROM group_polls WHERE id=messages.fellowship_id)
WHERE deleted_at IS NULL AND EXISTS(SELECT 1 FROM group_polls WHERE id=messages.fellowship_id);

CREATE TRIGGER poll_settings_revision AFTER UPDATE OF revision ON group_polls
WHEN NEW.revision<>OLD.revision BEGIN
  -- A changed choice list or selection mode invalidates old ballots, never reassigns them.
  DELETE FROM group_poll_votes WHERE poll_id=NEW.id AND (NEW.options<>OLD.options OR NEW.multiple<>OLD.multiple);
  UPDATE messages SET body=NEW.question WHERE fellowship_id=NEW.id AND deleted_at IS NULL;
  INSERT INTO group_chat_revisions(group_id,revision)
    SELECT group_id,1 FROM messages WHERE fellowship_id=NEW.id AND deleted_at IS NULL
    ON CONFLICT(group_id) DO UPDATE SET revision=revision+1;
  UPDATE messages SET revision=(SELECT revision FROM group_chat_revisions WHERE group_id=messages.group_id)
    WHERE fellowship_id=NEW.id AND deleted_at IS NULL;
END;
