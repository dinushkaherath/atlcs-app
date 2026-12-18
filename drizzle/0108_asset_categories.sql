CREATE TABLE asset_categories (
 id TEXT PRIMARY KEY,
 name TEXT NOT NULL COLLATE NOCASE UNIQUE
);
--> statement-breakpoint
INSERT INTO asset_categories(id,name) VALUES ('home','Home photos'),('event','Event graphics'),('artwork','Artwork'),('recording','Recordings'),('chat','Chat contributions'),('member','Member uploads');
--> statement-breakpoint
CREATE TABLE asset_category_memberships (
 asset_id TEXT NOT NULL REFERENCES asset_library(id) ON DELETE CASCADE,
 category_id TEXT NOT NULL REFERENCES asset_categories(id) ON DELETE CASCADE,
 PRIMARY KEY(asset_id,category_id)
);
--> statement-breakpoint
CREATE INDEX asset_category_memberships_category ON asset_category_memberships(category_id,asset_id);
--> statement-breakpoint
INSERT INTO asset_category_memberships SELECT id,category FROM asset_library;
--> statement-breakpoint
CREATE TRIGGER asset_default_category AFTER INSERT ON asset_library BEGIN
 INSERT INTO asset_category_memberships(asset_id,category_id)
 SELECT NEW.id,id FROM asset_categories WHERE id=NEW.category;
END;
