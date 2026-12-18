CREATE TABLE backup_runs (
  id TEXT PRIMARY KEY NOT NULL,
  finished_at INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('success','failure')),
  bytes INTEGER,
  checksum TEXT,
  objects INTEGER
);
CREATE INDEX backup_runs_recent ON backup_runs(finished_at DESC,id);
CREATE INDEX backup_runs_success ON backup_runs(finished_at DESC,id) WHERE outcome='success';
