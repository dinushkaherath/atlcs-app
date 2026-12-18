-- A form's owner can be told about each response, and responses can also be added to a linked spreadsheet.
CREATE TABLE library_form_settings(
 form_id TEXT PRIMARY KEY NOT NULL REFERENCES staff_library(id) ON DELETE CASCADE,
 notify INTEGER NOT NULL DEFAULT 0,
 sheet_id TEXT REFERENCES staff_library(id) ON DELETE SET NULL,
 updated_at INTEGER NOT NULL
);
