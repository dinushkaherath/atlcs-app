ALTER TABLE staff_entry_students ADD COLUMN attendance TEXT
  CHECK (attendance IN ('present','canceled','rescheduled'));
--> statement-breakpoint
ALTER TABLE staff_entry_students ADD COLUMN rescheduled_at TEXT
  CHECK ((attendance IS 'rescheduled') = (rescheduled_at IS NOT NULL));
