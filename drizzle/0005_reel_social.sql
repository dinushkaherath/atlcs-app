CREATE TABLE reel_reactions (reel_id TEXT NOT NULL REFERENCES community_reels(id) ON DELETE CASCADE, user_id TEXT NOT NULL, emoji TEXT NOT NULL, PRIMARY KEY(reel_id,user_id));
CREATE TABLE reel_comments (id TEXT PRIMARY KEY, reel_id TEXT NOT NULL REFERENCES community_reels(id) ON DELETE CASCADE, user_id TEXT NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL);
CREATE INDEX reel_comments_reel ON reel_comments(reel_id,created);
