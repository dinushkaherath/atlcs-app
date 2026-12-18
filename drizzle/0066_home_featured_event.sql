CREATE TABLE home_featured_event (
  slot INTEGER PRIMARY KEY CHECK (slot = 1),
  event_id TEXT NOT NULL REFERENCES hub_events(id) ON DELETE CASCADE
);
