-- Let the format column hold links too. A column's CHECK cannot change in place, so copy it across.
ALTER TABLE staff_library ADD COLUMN format_next TEXT CHECK(format_next IS NULL OR format_next IN ('text','schedule','link'));
--> statement-breakpoint
UPDATE staff_library SET format_next=format WHERE format IS NOT NULL;
--> statement-breakpoint
ALTER TABLE staff_library DROP COLUMN format;
--> statement-breakpoint
ALTER TABLE staff_library RENAME COLUMN format_next TO format;
