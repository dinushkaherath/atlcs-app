ALTER TABLE push_retries ADD COLUMN delivery_category TEXT;

CREATE TABLE notification_delivery (
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  inbox INTEGER,
  push INTEGER,
  PRIMARY KEY(user_id,category)
);

CREATE INDEX notification_delivery_reminders ON notification_delivery(category,user_id) WHERE inbox=1 OR push=1;

CREATE TABLE notification_claims (
  id TEXT PRIMARY KEY,
  created INTEGER NOT NULL,
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  nonce TEXT NOT NULL
);
CREATE INDEX notification_claims_created ON notification_claims(created);

CREATE TABLE glimmer_tag_sets (
  reel_id TEXT PRIMARY KEY REFERENCES community_reels(id) ON DELETE CASCADE,
  members TEXT NOT NULL,
  revision TEXT NOT NULL
);
