ALTER TABLE hub_events ADD COLUMN hide_list_title INTEGER NOT NULL DEFAULT 0 CHECK (hide_list_title IN (0,1));
