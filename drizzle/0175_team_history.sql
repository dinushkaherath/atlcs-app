ALTER TABLE staff_library ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE staff_todos ADD COLUMN deleted_by TEXT;
--> statement-breakpoint
ALTER TABLE staff_coord_tasks ADD COLUMN deleted_by TEXT;
