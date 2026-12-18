-- Large Library uploads in parts (R2 multipart), so an interrupted upload can resume where it stopped.
CREATE TABLE library_uploads(
 id TEXT PRIMARY KEY NOT NULL,
 owner TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
 parent TEXT,
 name TEXT NOT NULL,
 size INTEGER NOT NULL CHECK(size>0),
 part_size INTEGER NOT NULL CHECK(part_size>=5242880),
 upload_id TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 expires INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX library_uploads_expires ON library_uploads(expires);
--> statement-breakpoint
CREATE TABLE library_upload_parts(
 upload TEXT NOT NULL REFERENCES library_uploads(id) ON DELETE CASCADE,
 part INTEGER NOT NULL CHECK(part>=1 AND part<=10000),
 etag TEXT NOT NULL,
 PRIMARY KEY(upload,part)
);
