-- Claim a public YouTube broadcast once for the opt-in notification audience.
CREATE TABLE youtube_live_notices (
  broadcast_key TEXT PRIMARY KEY,
  created INTEGER NOT NULL,
  nonce TEXT NOT NULL
);
