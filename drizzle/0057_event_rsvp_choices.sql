CREATE TABLE hub_event_rsvps_next (
  event_id TEXT NOT NULL REFERENCES hub_events(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  response TEXT NOT NULL CHECK(response IN ('going','ride','not_going')),
  answers TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(answers) AND json_type(answers)='array'),
  updated_at INTEGER,
  PRIMARY KEY(event_id,user_id)
);
--> statement-breakpoint
INSERT INTO hub_event_rsvps_next (event_id,user_id,response,answers,updated_at)
  SELECT event_id,user_id,response,answers,updated_at FROM hub_event_rsvps;
--> statement-breakpoint
DROP TABLE hub_event_rsvps;
--> statement-breakpoint
ALTER TABLE hub_event_rsvps_next RENAME TO hub_event_rsvps;
--> statement-breakpoint
CREATE INDEX event_rsvps_user ON hub_event_rsvps(user_id);
--> statement-breakpoint
CREATE INDEX hub_event_rsvps_user ON hub_event_rsvps(user_id,event_id);
