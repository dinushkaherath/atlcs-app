ALTER TABLE staff_library ADD COLUMN kind TEXT CHECK(kind IN ('document','spreadsheet','form','presentation'));
--> statement-breakpoint
ALTER TABLE staff_library ADD COLUMN content TEXT CHECK(content IS NULL OR json_valid(content));
--> statement-breakpoint
CREATE TABLE staff_library_responses (
  id INTEGER PRIMARY KEY,
  file_id TEXT NOT NULL REFERENCES staff_library(id) ON DELETE CASCADE,
  submitted_at INTEGER NOT NULL,
  answers TEXT NOT NULL CHECK(json_valid(answers))
);
--> statement-breakpoint
CREATE INDEX library_responses_file ON staff_library_responses(file_id,id);
