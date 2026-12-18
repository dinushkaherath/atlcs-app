// Remove only derived view state for IDs no longer present in either source.
// Preserve archived/expired community Glimmers and disabled catalog entries:
// administrators may restore them later. Bound the deletion batch per tick.
export async function pruneOrphanViews(db) {
  return db.prepare(`DELETE FROM glimmer_views WHERE rowid IN (
    SELECT v.rowid FROM glimmer_views v
    WHERE NOT EXISTS (SELECT 1 FROM community_reels r WHERE r.id=v.reel_id)
      AND NOT EXISTS (SELECT 1 FROM media_items m WHERE m.id=v.reel_id)
    LIMIT 500
  )`).run();
}
