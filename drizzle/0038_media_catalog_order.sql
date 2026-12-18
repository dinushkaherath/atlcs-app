CREATE INDEX media_items_catalog_order ON media_items(COALESCE(release_at,created) DESC,id);
