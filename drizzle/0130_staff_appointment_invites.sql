CREATE TABLE staff_appointment_invites (
  entry_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  token_hash TEXT UNIQUE,
  expires INTEGER NOT NULL,
  account_id TEXT REFERENCES accounts(user_id) ON DELETE CASCADE,
  PRIMARY KEY(entry_id,student_id),
  FOREIGN KEY(entry_id,student_id) REFERENCES staff_entry_students(entry_id,student_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX staff_appointment_invites_account ON staff_appointment_invites(account_id);
