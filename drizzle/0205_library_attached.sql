-- Pictures that belong to a document or presentation (imported, pasted or added with Insert photo) record it in attached_to.
-- They are left out of folder lists but still found by search, and move and go to trash with their document.
ALTER TABLE staff_library ADD COLUMN attached_to TEXT;
CREATE INDEX staff_library_attached ON staff_library(attached_to) WHERE attached_to IS NOT NULL;
-- Reading documents and presentations again marks the pictures they already hold.
UPDATE library_text SET revision=-1 WHERE item_id IN (SELECT id FROM staff_library WHERE kind IN ('document','presentation') AND trashed_at IS NULL);
