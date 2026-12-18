CREATE TABLE community_access_requests (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  requested_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TRIGGER clear_approved_community_request
AFTER INSERT ON community_memberships
BEGIN
  DELETE FROM community_access_requests WHERE user_id=NEW.user_id;
END;
--> statement-breakpoint
CREATE TRIGGER clear_admin_community_request
AFTER INSERT ON media_admins
BEGIN
  DELETE FROM community_access_requests WHERE user_id=NEW.user_id;
END;

--> statement-breakpoint
ALTER TABLE push_preferences ADD COLUMN community_requests INTEGER NOT NULL DEFAULT 1 CHECK(community_requests IN (0,1));
