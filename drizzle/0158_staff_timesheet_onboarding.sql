CREATE TABLE staff_timesheet_onboarding (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  completed INTEGER NOT NULL DEFAULT 0 CHECK(completed IN (0,1))
);
CREATE INDEX staff_timesheet_onboarding_pending ON staff_timesheet_onboarding(user_id) WHERE completed=0;

-- Existing staff already manage their calendars, including deliberately empty weeks.
INSERT INTO staff_timesheet_onboarding(user_id,completed) SELECT user_id,1 FROM staff_chat_users;
