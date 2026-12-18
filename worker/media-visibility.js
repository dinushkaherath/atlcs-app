// A manager can replace an imported source without inheriting its YouTube
// visibility. The registry also retains IDs of intentionally deleted imports.
export function publishedRecording(table='media_items'){
  return `((${table}.release_at IS NULL OR ${table}.release_at<=?) AND NOT EXISTS (
    SELECT 1 FROM youtube_live_replays y WHERE y.recording_id=${table}.id AND y.playable=0
    AND ${table}.video='https://www.youtube.com/watch?v='||y.video_id))`;
}
