ALTER TABLE hub_events ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;

-- Includes edits made by a rolled-back Worker and archive/restore transitions.
CREATE TRIGGER hub_events_bump_revision AFTER UPDATE ON hub_events
WHEN NEW.revision = OLD.revision
BEGIN
  UPDATE hub_events SET revision = OLD.revision + 1 WHERE id = NEW.id;
END;
