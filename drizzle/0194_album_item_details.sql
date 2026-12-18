-- Details read on the uploader's device: a video's length in milliseconds and the camera that took a photo.
ALTER TABLE shared_album_items ADD COLUMN duration INTEGER;
--> statement-breakpoint
ALTER TABLE shared_album_items ADD COLUMN camera TEXT;
--> statement-breakpoint
ALTER TABLE shared_album_uploads ADD COLUMN duration INTEGER;
--> statement-breakpoint
ALTER TABLE shared_album_uploads ADD COLUMN camera TEXT;
