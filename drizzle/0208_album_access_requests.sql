-- Requests to see a shared album, from people who opened its link without access.
-- A manager approves (adding them as a viewer or contributor, which removes the request) or declines (declined_at).
CREATE TABLE shared_album_access_requests (
  album_id TEXT NOT NULL REFERENCES shared_albums(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  message TEXT CHECK (message IS NULL OR length(message) <= 300),
  created_at INTEGER NOT NULL,
  declined_at INTEGER,
  declined_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL,
  PRIMARY KEY (album_id, user_id)
);
--> statement-breakpoint
CREATE INDEX shared_album_access_requests_user ON shared_album_access_requests(user_id);
