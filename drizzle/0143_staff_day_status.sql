ALTER TABLE staff_weeks ADD COLUMN day_statuses TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(day_statuses) AND json_type(day_statuses)='object');
