-- The Drive folder an administrator chose for large Library files (such as one in a shared drive), and its names to show.
ALTER TABLE library_drive ADD COLUMN folder_name TEXT;
--> statement-breakpoint
ALTER TABLE library_drive ADD COLUMN folder_drive TEXT;
