CREATE TABLE media_transcripts (
 media_id TEXT PRIMARY KEY REFERENCES media_items(id) ON DELETE CASCADE,
 body TEXT NOT NULL CHECK(length(body)<=5000),
 updated INTEGER NOT NULL
);
