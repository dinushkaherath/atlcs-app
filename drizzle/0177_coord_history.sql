ALTER TABLE staff_year_calendar ADD COLUMN deleted_by TEXT;
--> statement-breakpoint
ALTER TABLE staff_coordination_links ADD COLUMN deleted_by TEXT;
--> statement-breakpoint
ALTER TABLE staff_coordination_links ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
