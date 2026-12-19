-- Reactions and comments on shared album photos and videos. Anyone who can open the album can react and comment.
-- One reaction per person per item; both go with the item, the album or the account.
CREATE TABLE shared_album_reactions(
 item_id TEXT NOT NULL REFERENCES shared_album_items(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
 reaction TEXT NOT NULL CHECK(reaction IN ('heart','laugh','wow','pray','like','fire')),
 created_at INTEGER NOT NULL,
 PRIMARY KEY(item_id,user_id)
);
--> statement-breakpoint
CREATE INDEX shared_album_reactions_user ON shared_album_reactions(user_id);
--> statement-breakpoint
CREATE TABLE shared_album_comments(
 id TEXT PRIMARY KEY,
 item_id TEXT NOT NULL REFERENCES shared_album_items(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
 body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 1000),
 created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX shared_album_comments_item ON shared_album_comments(item_id,created_at,id);
--> statement-breakpoint
CREATE INDEX shared_album_comments_user ON shared_album_comments(user_id);
