-- Retry only explicitly transient provider failures. No message body is retained.
CREATE TABLE push_retries (
  id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL REFERENCES push_subscriptions(endpoint) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  subscription_created INTEGER NOT NULL,
  category TEXT NOT NULL CHECK(category IN ('messages','announcements','media','reels','events')),
  scope_id TEXT,
  due INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX push_retries_due ON push_retries(due,lease_until);
CREATE INDEX push_retries_expiry ON push_retries(expires);
