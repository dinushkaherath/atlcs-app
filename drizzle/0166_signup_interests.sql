-- Interest-form sign-ups. One row per email; a repeat submission updates it.
-- account_id is set once the person verifies their email and chooses a password.
CREATE TABLE signup_interests (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  is_student INTEGER NOT NULL CHECK(is_student IN (0,1)),
  campus TEXT CHECK(campus IS NULL OR campus IN ('gt','gsu','emory','other')),
  campus_other TEXT NOT NULL DEFAULT '',
  level TEXT CHECK(level IS NULL OR level IN ('undergrad','masters','phd','other')),
  class_year INTEGER,
  profession TEXT NOT NULL DEFAULT '',
  interests TEXT NOT NULL DEFAULT '[]',
  wants_account INTEGER NOT NULL DEFAULT 0 CHECK(wants_account IN (0,1)),
  account_id TEXT REFERENCES accounts(user_id) ON DELETE SET NULL,
  student_id TEXT REFERENCES staff_students(id) ON DELETE SET NULL,
  followed_up_at INTEGER,
  followed_up_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  CHECK((is_student=1 AND campus IS NOT NULL AND level IS NOT NULL AND class_year IS NOT NULL) OR (is_student=0 AND profession<>''))
);
CREATE INDEX signup_interests_recent ON signup_interests(created_at DESC);

-- Six-digit email codes for new accounts. Only the HMAC of the code is stored.
CREATE TABLE signup_verifications (
  email TEXT PRIMARY KEY COLLATE NOCASE,
  code_hash TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  verified_at INTEGER
);
