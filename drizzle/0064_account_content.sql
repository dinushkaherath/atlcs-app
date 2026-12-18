CREATE TABLE account_content (
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  item TEXT NOT NULL,
  value TEXT,
  revision INTEGER NOT NULL,
  mutation TEXT NOT NULL,
  PRIMARY KEY(user_id,kind,item)
);

CREATE TABLE revival_timer (
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  window_key TEXT NOT NULL,
  elapsed INTEGER NOT NULL,
  started INTEGER,
  lease_until INTEGER,
  owner TEXT,
  revision INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  PRIMARY KEY(user_id,window_key)
);
CREATE INDEX revival_timer_updated ON revival_timer(updated);
