CREATE TABLE community_memberships (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  approved_at INTEGER NOT NULL,
  approved_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL
);
--> statement-breakpoint
INSERT INTO community_memberships(user_id,approved_at)
SELECT user_id,verified_at FROM account_email_verification WHERE verified_at IS NOT NULL;
