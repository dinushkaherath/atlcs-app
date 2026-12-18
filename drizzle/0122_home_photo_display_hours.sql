ALTER TABLE home_photos ADD COLUMN display_hours TEXT CHECK (display_hours IS NULL OR json_valid(display_hours));
