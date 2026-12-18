CREATE TABLE asset_library (
 id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
 category TEXT NOT NULL CHECK(category IN ('home','event','artwork','recording','chat','member')),
 title TEXT NOT NULL,
 mime TEXT NOT NULL,
 object_key TEXT,
 image_base64 TEXT,
 source_id TEXT,
 created INTEGER NOT NULL DEFAULT (unixepoch()*1000),
 CHECK ((object_key IS NULL) <> (image_base64 IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX asset_library_object ON asset_library(object_key) WHERE object_key IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX asset_library_source ON asset_library(category,source_id) WHERE source_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX asset_library_order ON asset_library(created DESC,id DESC);
--> statement-breakpoint
INSERT OR IGNORE INTO asset_library(category,title,mime,object_key,image_base64,source_id) SELECT 'home','Home photo '||id,mime,object_key,image_base64,id FROM home_photos WHERE id<>'original';
--> statement-breakpoint
CREATE TRIGGER asset_home_photos_home_insert AFTER INSERT ON home_photos BEGIN
INSERT OR IGNORE INTO asset_library(category,title,mime,object_key,image_base64,source_id) SELECT 'home','Home photo '||NEW.id,NEW.mime,NEW.object_key,NEW.image_base64,NEW.id  WHERE NEW.id<>'original';
END;
--> statement-breakpoint
CREATE TRIGGER asset_home_photos_home_update AFTER UPDATE OF object_key,image_base64 ON home_photos BEGIN
INSERT OR IGNORE INTO asset_library(category,title,mime,object_key,image_base64,source_id) SELECT 'home','Home photo '||NEW.id,NEW.mime,NEW.object_key,NEW.image_base64,NEW.id  WHERE NEW.id<>'original';
END;
--> statement-breakpoint
INSERT OR IGNORE INTO asset_library(category,title,mime,object_key,image_base64,source_id) SELECT 'artwork',collection,image_mime,NULL,image_base64,image_id FROM media_collection_artwork WHERE image_id IS NOT NULL AND image_base64 IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER asset_media_collection_artwork_artwork_insert AFTER INSERT ON media_collection_artwork BEGIN
INSERT OR IGNORE INTO asset_library(category,title,mime,object_key,image_base64,source_id) SELECT 'artwork',NEW.collection,NEW.image_mime,NULL,NEW.image_base64,NEW.image_id  WHERE NEW.image_id IS NOT NULL AND NEW.image_base64 IS NOT NULL;
END;
--> statement-breakpoint
CREATE TRIGGER asset_media_collection_artwork_artwork_update AFTER UPDATE OF image_id ON media_collection_artwork BEGIN
INSERT OR IGNORE INTO asset_library(category,title,mime,object_key,image_base64,source_id) SELECT 'artwork',NEW.collection,NEW.image_mime,NULL,NEW.image_base64,NEW.image_id  WHERE NEW.image_id IS NOT NULL AND NEW.image_base64 IS NOT NULL;
END;
--> statement-breakpoint
INSERT OR IGNORE INTO asset_library(category,title,mime,object_key,image_base64,source_id) SELECT 'artwork',title,image_mime,NULL,image_base64,image_id FROM curated_media_collections WHERE image_id IS NOT NULL AND image_base64 IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER asset_curated_media_collections_artwork_insert AFTER INSERT ON curated_media_collections BEGIN
INSERT OR IGNORE INTO asset_library(category,title,mime,object_key,image_base64,source_id) SELECT 'artwork',NEW.title,NEW.image_mime,NULL,NEW.image_base64,NEW.image_id  WHERE NEW.image_id IS NOT NULL AND NEW.image_base64 IS NOT NULL;
END;
--> statement-breakpoint
CREATE TRIGGER asset_curated_media_collections_artwork_update AFTER UPDATE OF image_id ON curated_media_collections BEGIN
INSERT OR IGNORE INTO asset_library(category,title,mime,object_key,image_base64,source_id) SELECT 'artwork',NEW.title,NEW.image_mime,NULL,NEW.image_base64,NEW.image_id  WHERE NEW.image_id IS NOT NULL AND NEW.image_base64 IS NOT NULL;
END;
--> statement-breakpoint
INSERT OR IGNORE INTO asset_library(category,title,mime,object_key,image_base64,source_id) SELECT 'event',e.title,g.mime,NULL,g.image_base64,g.id FROM event_graphics g JOIN hub_events e ON e.graphic_id=g.id WHERE 1;
--> statement-breakpoint
CREATE TRIGGER asset_event_insert AFTER INSERT ON hub_events BEGIN
 INSERT OR IGNORE INTO asset_library(category,title,mime,image_base64,source_id)
 SELECT 'event',NEW.title,mime,image_base64,id FROM event_graphics WHERE id=NEW.graphic_id;
 END;
--> statement-breakpoint
CREATE TRIGGER asset_event_update AFTER UPDATE OF graphic_id ON hub_events BEGIN
 INSERT OR IGNORE INTO asset_library(category,title,mime,image_base64,source_id)
 SELECT 'event',NEW.title,mime,image_base64,id FROM event_graphics WHERE id=NEW.graphic_id;
 END;
--> statement-breakpoint
INSERT OR IGNORE INTO asset_library(category,title,mime,object_key,image_base64,source_id) SELECT 'recording',title||CASE WHEN collection<>'' THEN ' · '||collection ELSE '' END,'video/'||CASE lower(substr(video,length(video)-3)) WHEN '.mp4' THEN 'mp4' WHEN '.mov' THEN 'quicktime' WHEN 'webm' THEN 'webm' WHEN '.mp3' THEN 'mpeg' ELSE 'mp4' END,substr(video,20),NULL,NULL FROM media_items WHERE video GLOB '/api/media/content/*';
--> statement-breakpoint
CREATE TRIGGER asset_recording_video_insert AFTER INSERT ON media_items BEGIN
INSERT OR IGNORE INTO asset_library(category,title,mime,object_key,image_base64,source_id) SELECT 'recording',NEW.title||CASE WHEN NEW.collection<>'' THEN ' · '||NEW.collection ELSE '' END,'video/'||CASE lower(substr(NEW.video,length(NEW.video)-3)) WHEN '.mp4' THEN 'mp4' WHEN '.mov' THEN 'quicktime' WHEN 'webm' THEN 'webm' WHEN '.mp3' THEN 'mpeg' ELSE 'mp4' END,substr(NEW.video,20),NULL,NULL  WHERE NEW.video GLOB '/api/media/content/*';
END;
--> statement-breakpoint
CREATE TRIGGER asset_recording_video_update AFTER UPDATE OF video ON media_items BEGIN
INSERT OR IGNORE INTO asset_library(category,title,mime,object_key,image_base64,source_id) SELECT 'recording',NEW.title||CASE WHEN NEW.collection<>'' THEN ' · '||NEW.collection ELSE '' END,'video/'||CASE lower(substr(NEW.video,length(NEW.video)-3)) WHEN '.mp4' THEN 'mp4' WHEN '.mov' THEN 'quicktime' WHEN 'webm' THEN 'webm' WHEN '.mp3' THEN 'mpeg' ELSE 'mp4' END,substr(NEW.video,20),NULL,NULL  WHERE NEW.video GLOB '/api/media/content/*';
END;
--> statement-breakpoint
INSERT OR IGNORE INTO asset_library(category,title,mime,object_key,image_base64,source_id) SELECT 'recording',title||CASE WHEN collection<>'' THEN ' · '||collection ELSE '' END,'audio/'||CASE lower(substr(audio,length(audio)-3)) WHEN '.mp4' THEN 'mp4' WHEN '.mov' THEN 'quicktime' WHEN 'webm' THEN 'webm' WHEN '.mp3' THEN 'mpeg' ELSE 'mp4' END,substr(audio,20),NULL,NULL FROM media_items WHERE audio GLOB '/api/media/content/*';
--> statement-breakpoint
CREATE TRIGGER asset_recording_audio_insert AFTER INSERT ON media_items BEGIN
INSERT OR IGNORE INTO asset_library(category,title,mime,object_key,image_base64,source_id) SELECT 'recording',NEW.title||CASE WHEN NEW.collection<>'' THEN ' · '||NEW.collection ELSE '' END,'audio/'||CASE lower(substr(NEW.audio,length(NEW.audio)-3)) WHEN '.mp4' THEN 'mp4' WHEN '.mov' THEN 'quicktime' WHEN 'webm' THEN 'webm' WHEN '.mp3' THEN 'mpeg' ELSE 'mp4' END,substr(NEW.audio,20),NULL,NULL  WHERE NEW.audio GLOB '/api/media/content/*';
END;
--> statement-breakpoint
CREATE TRIGGER asset_recording_audio_update AFTER UPDATE OF audio ON media_items BEGIN
INSERT OR IGNORE INTO asset_library(category,title,mime,object_key,image_base64,source_id) SELECT 'recording',NEW.title||CASE WHEN NEW.collection<>'' THEN ' · '||NEW.collection ELSE '' END,'audio/'||CASE lower(substr(NEW.audio,length(NEW.audio)-3)) WHEN '.mp4' THEN 'mp4' WHEN '.mov' THEN 'quicktime' WHEN 'webm' THEN 'webm' WHEN '.mp3' THEN 'mpeg' ELSE 'mp4' END,substr(NEW.audio,20),NULL,NULL  WHERE NEW.audio GLOB '/api/media/content/*';
END;
--> statement-breakpoint
INSERT OR IGNORE INTO asset_library(category,title,mime,object_key,image_base64,source_id) SELECT 'artwork',title,'image/jpeg',NULL,substr(artwork,24),NULL FROM media_items WHERE artwork GLOB 'data:image/jpeg;base64,*';
--> statement-breakpoint
CREATE TRIGGER asset_recording_art_insert AFTER INSERT ON media_items WHEN NEW.artwork GLOB 'data:image/jpeg;base64,*' BEGIN
INSERT OR IGNORE INTO asset_library(category,title,mime,object_key,image_base64,source_id) SELECT 'artwork',NEW.title,'image/jpeg',NULL,substr(NEW.artwork,24),NULL  WHERE NEW.artwork GLOB 'data:image/jpeg;base64,*';
END;
--> statement-breakpoint
CREATE TRIGGER asset_recording_art_update AFTER UPDATE OF artwork ON media_items WHEN NEW.artwork GLOB 'data:image/jpeg;base64,*' AND OLD.artwork<>NEW.artwork BEGIN
INSERT OR IGNORE INTO asset_library(category,title,mime,object_key,image_base64,source_id) SELECT 'artwork',NEW.title,'image/jpeg',NULL,substr(NEW.artwork,24),NULL  WHERE NEW.artwork GLOB 'data:image/jpeg;base64,*';
END;
--> statement-breakpoint
ALTER TABLE asset_library ADD COLUMN gallery INTEGER NOT NULL DEFAULT 0 CHECK(gallery IN (0,1));
