-- Series pages, collection order and artwork look recordings up by collection.
CREATE INDEX IF NOT EXISTS media_items_collection ON media_items(collection);
