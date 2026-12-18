CREATE TABLE morning_revival (
  user_id TEXT PRIMARY KEY REFERENCES quiet_hours(user_id) ON DELETE CASCADE,
  revival_mode TEXT NOT NULL CHECK(revival_mode IN ('last_hour','custom','off')),
  revival_start_min INTEGER CHECK(revival_start_min BETWEEN 0 AND 1439),
  revival_end_min INTEGER CHECK(revival_end_min BETWEEN 0 AND 1439),
  revival_lock_min INTEGER NOT NULL CHECK(revival_lock_min BETWEEN 0 AND 35791),
  CHECK(revival_mode<>'custom' OR (revival_start_min IS NOT NULL AND revival_end_min IS NOT NULL AND revival_start_min<>revival_end_min))
);
