ALTER TABLE hub_events ADD COLUMN ends INTEGER CHECK(ends IS NULL OR ends>starts);
--> statement-breakpoint
ALTER TABLE hub_events ADD COLUMN rsvp_questions TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(rsvp_questions) AND json_type(rsvp_questions)='array');
--> statement-breakpoint
ALTER TABLE hub_event_rsvps ADD COLUMN answers TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(answers) AND json_type(answers)='array');
--> statement-breakpoint
ALTER TABLE hub_event_rsvps ADD COLUMN updated_at INTEGER;
