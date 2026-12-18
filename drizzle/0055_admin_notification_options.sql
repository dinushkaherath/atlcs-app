ALTER TABLE push_preferences ADD COLUMN feedback INTEGER NOT NULL DEFAULT 1 CHECK(feedback IN (0,1));
--> statement-breakpoint
ALTER TABLE push_preferences ADD COLUMN glimmer_reports INTEGER NOT NULL DEFAULT 1 CHECK(glimmer_reports IN (0,1));
