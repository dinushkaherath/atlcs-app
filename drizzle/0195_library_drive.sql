-- One Google account an administrator connects for large Team Library files. The refresh token is encrypted.
CREATE TABLE library_drive(
 id INTEGER PRIMARY KEY CHECK(id=1),
 refresh_cipher TEXT,
 email TEXT,
 folder_id TEXT,
 connected_at INTEGER,
 connected_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL
);
