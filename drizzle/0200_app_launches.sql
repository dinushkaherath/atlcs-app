-- How long the app took to show its first page, one row per launch. No browser or account is kept.
CREATE TABLE app_launches (
  id TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('cached','first')),
  ms INTEGER NOT NULL CHECK (ms BETWEEN 0 AND 120000)
);
--> statement-breakpoint
CREATE INDEX app_launches_report ON app_launches(day,kind,ms);
