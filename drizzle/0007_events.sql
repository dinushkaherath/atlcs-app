CREATE TABLE hub_events (id TEXT PRIMARY KEY, title TEXT NOT NULL, starts INTEGER NOT NULL, location TEXT NOT NULL, details TEXT NOT NULL);
CREATE TABLE hub_event_rsvps (event_id TEXT NOT NULL REFERENCES hub_events(id) ON DELETE CASCADE, user_id TEXT NOT NULL, response TEXT NOT NULL CHECK(response IN ('going','ride')), PRIMARY KEY(event_id,user_id));
CREATE INDEX hub_events_starts ON hub_events(starts);
