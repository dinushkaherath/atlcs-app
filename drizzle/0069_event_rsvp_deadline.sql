ALTER TABLE hub_events ADD COLUMN rsvp_deadline INTEGER CHECK(rsvp_deadline IS NULL OR (typeof(rsvp_deadline)='integer' AND rsvp_deadline>=0));
