-- Which access the connected Google account granted: drive.file (files ACS makes) and optionally drive.readonly,
-- which lets ACS open imported Drive files from their original place.
ALTER TABLE library_drive ADD COLUMN scope TEXT;
