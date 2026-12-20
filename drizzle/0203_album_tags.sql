-- People tagged in shared album photos and videos. A tag may mark a face with a box (fractions of the picture,
-- left, top, width and height between 0 and 1) or just say the person is in it. One tag per person per item;
-- tags go with the item, the album and the tagged account; a tagger's deleted account leaves the tag.
CREATE TABLE shared_album_tags(
 item_id TEXT NOT NULL REFERENCES shared_album_items(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
 tagged_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL,
 x REAL,y REAL,w REAL,h REAL,
 created_at INTEGER NOT NULL,
 PRIMARY KEY(item_id,user_id),
 CHECK((x IS NULL AND y IS NULL AND w IS NULL AND h IS NULL) OR
   (x>=0 AND y>=0 AND w>0 AND h>0 AND x+w<=1.0001 AND y+h<=1.0001))
);
--> statement-breakpoint
CREATE INDEX shared_album_tags_user ON shared_album_tags(user_id);
--> statement-breakpoint
CREATE INDEX shared_album_tags_by ON shared_album_tags(tagged_by);
