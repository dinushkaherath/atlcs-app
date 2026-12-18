CREATE TABLE staff_event_reviews (
  event_id TEXT PRIMARY KEY NOT NULL REFERENCES hub_events(id) ON DELETE CASCADE,
  reviewed INTEGER NOT NULL CHECK (reviewed IN (0, 1))
);
