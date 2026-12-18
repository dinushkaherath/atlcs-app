ALTER TABLE push_preferences ADD COLUMN events INTEGER NOT NULL DEFAULT 0;
CREATE INDEX hub_event_rsvps_user ON hub_event_rsvps(user_id,event_id);
