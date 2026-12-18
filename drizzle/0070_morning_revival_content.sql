CREATE TABLE morning_revival_content (
  user_id TEXT PRIMARY KEY REFERENCES morning_revival(user_id) ON DELETE CASCADE,
  revival_content TEXT NOT NULL CHECK(revival_content IN ('scripture','seven_minutes'))
);
