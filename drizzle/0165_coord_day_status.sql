ALTER TABLE staff_calendar_years ADD COLUMN day_overrides TEXT NOT NULL DEFAULT '{}';
ALTER TABLE staff_calendar_years ADD COLUMN released_day_overrides TEXT NOT NULL DEFAULT '{}';
