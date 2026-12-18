CREATE TABLE account_registration_dates (
  user_id TEXT PRIMARY KEY REFERENCES accounts(user_id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
