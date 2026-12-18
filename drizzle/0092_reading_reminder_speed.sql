CREATE TABLE reading_reminder_speed (
  user_id TEXT PRIMARY KEY REFERENCES accounts(user_id) ON DELETE CASCADE,
  words_per_minute INTEGER NOT NULL CHECK(words_per_minute BETWEEN 1 AND 10000)
);
