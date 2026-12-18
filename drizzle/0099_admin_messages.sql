CREATE TABLE admin_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  admin_id TEXT REFERENCES accounts(user_id) ON DELETE SET NULL,
  from_admin INTEGER NOT NULL CHECK(from_admin IN (0,1)),
  revealed_name TEXT,
  body TEXT NOT NULL,
  created INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX admin_messages_thread ON admin_messages(user_id,id DESC);
