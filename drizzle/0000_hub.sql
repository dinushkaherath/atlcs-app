CREATE TABLE profiles (
  user_id TEXT PRIMARY KEY,
  name TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE groups (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  language TEXT NOT NULL,
  plan TEXT NOT NULL,
  intro TEXT NOT NULL,
  days TEXT NOT NULL,
  start_date TEXT NOT NULL,
  time TEXT NOT NULL,
  zone TEXT NOT NULL,
  minutes INTEGER NOT NULL,
  venue TEXT NOT NULL,
  venue_info TEXT NOT NULL,
  visibility TEXT NOT NULL,
  capacity INTEGER NOT NULL,
  owner TEXT NOT NULL,
  created INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX groups_visibility ON groups (visibility, created);
--> statement-breakpoint
CREATE TABLE members (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  joined INTEGER NOT NULL,
  PRIMARY KEY (group_id, user_id)
);
--> statement-breakpoint
CREATE INDEX members_user ON members (user_id);
--> statement-breakpoint
CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX messages_group ON messages (group_id, id);
--> statement-breakpoint
CREATE TABLE push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX push_subscriptions_user ON push_subscriptions (user_id);
