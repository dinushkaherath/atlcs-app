CREATE TABLE staff_calendar_links (
  user_id TEXT PRIMARY KEY REFERENCES accounts(user_id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE
);
