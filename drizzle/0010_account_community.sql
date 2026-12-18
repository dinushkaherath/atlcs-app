CREATE TABLE quiet_hours (user_id TEXT PRIMARY KEY, start_min INTEGER NOT NULL, end_min INTEGER NOT NULL, zone TEXT NOT NULL);
CREATE TABLE group_reads (group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,user_id TEXT NOT NULL,last_id INTEGER NOT NULL,PRIMARY KEY(group_id,user_id));
CREATE TABLE group_pins (group_id TEXT PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE);
CREATE TABLE notification_inbox (id TEXT PRIMARY KEY,user_id TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,path TEXT NOT NULL,created INTEGER NOT NULL,read_at INTEGER);
CREATE INDEX notification_inbox_user ON notification_inbox(user_id,created DESC);
