CREATE TABLE staff_library (
  id TEXT PRIMARY KEY NOT NULL,
  parent TEXT REFERENCES staff_library(id),
  name TEXT NOT NULL COLLATE NOCASE,
  bytes INTEGER CHECK(bytes > 0),
  creator TEXT REFERENCES accounts(user_id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  trashed_at INTEGER
);
--> statement-breakpoint
CREATE UNIQUE INDEX staff_library_names ON staff_library(ifnull(parent,''),name) WHERE trashed_at IS NULL;
