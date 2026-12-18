ALTER TABLE curated_media_collections ADD COLUMN image_id TEXT;
--> statement-breakpoint
ALTER TABLE curated_media_collections ADD COLUMN image_mime TEXT;
--> statement-breakpoint
ALTER TABLE curated_media_collections ADD COLUMN image_base64 TEXT;
--> statement-breakpoint
CREATE UNIQUE INDEX curated_collection_image_id ON curated_media_collections(image_id);
