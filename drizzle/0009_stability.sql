CREATE INDEX IF NOT EXISTS group_prayers_group_created ON group_prayers(group_id,created);
CREATE INDEX IF NOT EXISTS group_polls_group_created ON group_polls(group_id,created);
CREATE INDEX IF NOT EXISTS event_rsvps_user ON hub_event_rsvps(user_id);
CREATE INDEX IF NOT EXISTS glimmer_views_reel ON glimmer_views(reel_id);
CREATE INDEX IF NOT EXISTS glimmer_reports_created ON glimmer_reports(created);
CREATE INDEX IF NOT EXISTS groups_owner ON groups(owner);
