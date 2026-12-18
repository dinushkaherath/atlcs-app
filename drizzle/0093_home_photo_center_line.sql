ALTER TABLE home_photos ADD COLUMN center_line INTEGER CHECK (center_line BETWEEN 0 AND 100);
