CREATE TABLE reading_plan_reminders (
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  plan TEXT NOT NULL,
  time TEXT,
  zone TEXT NOT NULL,
  PRIMARY KEY(user_id,plan)
);
