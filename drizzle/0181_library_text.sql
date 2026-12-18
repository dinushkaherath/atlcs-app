-- Plain-text files share the document machinery: edits, live merging and versions.
ALTER TABLE staff_library ADD COLUMN format TEXT CHECK(format IS NULL OR format='text');
