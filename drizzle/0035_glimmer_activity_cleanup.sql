ALTER TABLE community_reels ADD COLUMN media_pruned_at INTEGER;

-- Companion tables keep positional inserts in older Workers valid after rollback.
CREATE TABLE glimmer_view_times (
  user_id TEXT NOT NULL,
  reel_id TEXT NOT NULL,
  at INTEGER,
  PRIMARY KEY (user_id,reel_id),
  FOREIGN KEY (user_id,reel_id) REFERENCES glimmer_views(user_id,reel_id) ON DELETE CASCADE
);
INSERT INTO glimmer_view_times (user_id,reel_id) SELECT user_id,reel_id FROM glimmer_views;
CREATE INDEX glimmer_views_activity ON glimmer_view_times(reel_id,at DESC,user_id);
CREATE TRIGGER glimmer_view_record_time AFTER INSERT ON glimmer_views BEGIN
  INSERT INTO glimmer_view_times(user_id,reel_id,at)
  VALUES (NEW.user_id,NEW.reel_id,CAST(strftime('%s','now') AS INTEGER)*1000);
END;
--> statement-breakpoint
CREATE TABLE reel_reaction_times (
  reel_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  at INTEGER,
  PRIMARY KEY (reel_id,user_id),
  FOREIGN KEY (reel_id,user_id) REFERENCES reel_reactions(reel_id,user_id) ON DELETE CASCADE
);
INSERT INTO reel_reaction_times(reel_id,user_id) SELECT reel_id,user_id FROM reel_reactions;
CREATE INDEX reel_reactions_activity ON reel_reaction_times(reel_id,at DESC,user_id);
CREATE TRIGGER glimmer_reaction_record_time AFTER INSERT ON reel_reactions BEGIN
  INSERT INTO reel_reaction_times(reel_id,user_id,at)
  VALUES (NEW.reel_id,NEW.user_id,CAST(strftime('%s','now') AS INTEGER)*1000);
END;
--> statement-breakpoint
CREATE TRIGGER glimmer_reaction_update_time AFTER UPDATE OF emoji ON reel_reactions WHEN NEW.emoji<>OLD.emoji BEGIN
  UPDATE reel_reaction_times SET at=CAST(strftime('%s','now') AS INTEGER)*1000
  WHERE reel_id=NEW.reel_id AND user_id=NEW.user_id;
END;
--> statement-breakpoint

-- Preserve access revocations for legacy posts that already expired early.
UPDATE community_reels SET archived=1
WHERE expires<created+86400000 AND expires<=CAST(strftime('%s','now') AS INTEGER)*1000;
UPDATE community_reels SET expires=created+86400000
WHERE expires IS NULL OR expires>created+86400000
  OR (expires<created+86400000 AND expires>CAST(strftime('%s','now') AS INTEGER)*1000);

CREATE INDEX community_reels_cleanup ON community_reels(created, id) WHERE media_pruned_at IS NULL;
CREATE INDEX media_items_video_reference ON media_items(video) WHERE video<>'';
CREATE INDEX media_items_audio_reference ON media_items(audio) WHERE audio<>'';
