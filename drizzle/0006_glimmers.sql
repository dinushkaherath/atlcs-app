ALTER TABLE community_reels ADD COLUMN expires INTEGER;
ALTER TABLE community_reels ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
CREATE TABLE glimmer_views (user_id TEXT NOT NULL, reel_id TEXT NOT NULL, PRIMARY KEY(user_id,reel_id));
CREATE TABLE glimmer_reports (reel_id TEXT NOT NULL REFERENCES community_reels(id) ON DELETE CASCADE, user_id TEXT NOT NULL, reason TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(reel_id,user_id));
