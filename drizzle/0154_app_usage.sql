CREATE TABLE app_usage (
  id TEXT PRIMARY KEY,
  visitor TEXT NOT NULL,
  day TEXT NOT NULL,
  page TEXT NOT NULL,
  action TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX app_usage_report ON app_usage(day,page,visitor,action);
