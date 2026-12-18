-- Comments and suggested changes on Library files. A thread is its first comment; replies point to it.
CREATE TABLE library_comments(
 id TEXT PRIMARY KEY NOT NULL,
 file_id TEXT NOT NULL REFERENCES staff_library(id) ON DELETE CASCADE,
 thread_id TEXT REFERENCES library_comments(id) ON DELETE CASCADE,
 author_id TEXT REFERENCES accounts(user_id) ON DELETE SET NULL,
 body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 4000),
 anchor TEXT CHECK(anchor IS NULL OR json_valid(anchor)),
 suggestion TEXT CHECK(suggestion IS NULL OR length(suggestion)<=4000),
 created_at INTEGER NOT NULL,
 edited_at INTEGER,
 resolved_at INTEGER,
 resolved_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL,
 outcome TEXT CHECK(outcome IS NULL OR outcome IN ('resolved','accepted','rejected'))
);
--> statement-breakpoint
CREATE INDEX library_comments_file ON library_comments(file_id,created_at);
--> statement-breakpoint
CREATE INDEX library_comments_thread ON library_comments(thread_id) WHERE thread_id IS NOT NULL;
--> statement-breakpoint
-- People who asked to hear about changes to a file. notified_at limits alerts to one an hour.
CREATE TABLE library_followers(
 file_id TEXT NOT NULL REFERENCES staff_library(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
 created_at INTEGER NOT NULL,
 notified_at INTEGER,
 PRIMARY KEY(file_id,user_id)
);
--> statement-breakpoint
CREATE INDEX library_followers_user ON library_followers(user_id);
