CREATE TABLE event_graphics (
  id TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  image_base64 TEXT NOT NULL
);
--> statement-breakpoint
ALTER TABLE hub_events ADD COLUMN graphic_id TEXT REFERENCES event_graphics(id);
--> statement-breakpoint
ALTER TABLE hub_events ADD COLUMN graphic_alt TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
CREATE INDEX hub_events_graphic ON hub_events(graphic_id) WHERE graphic_id IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER delete_replaced_event_graphic
AFTER UPDATE OF graphic_id ON hub_events
WHEN OLD.graphic_id IS NOT NULL AND OLD.graphic_id IS NOT NEW.graphic_id
BEGIN
  DELETE FROM event_graphics WHERE id=OLD.graphic_id
    AND NOT EXISTS (SELECT 1 FROM hub_events WHERE graphic_id=OLD.graphic_id);
END;
--> statement-breakpoint
CREATE TRIGGER delete_unused_event_graphic
AFTER DELETE ON hub_events
WHEN OLD.graphic_id IS NOT NULL
BEGIN
  DELETE FROM event_graphics WHERE id=OLD.graphic_id
    AND NOT EXISTS (SELECT 1 FROM hub_events WHERE graphic_id=OLD.graphic_id);
END;
