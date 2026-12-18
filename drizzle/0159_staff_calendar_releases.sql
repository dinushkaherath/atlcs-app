CREATE TABLE staff_calendar_years (
  year INTEGER PRIMARY KEY CHECK(year BETWEEN 1900 AND 9998),
  revision INTEGER NOT NULL DEFAULT 0,
  released_revision INTEGER,
  released_entries TEXT,
  released_at INTEGER
);
INSERT INTO staff_calendar_years (year,released_at) VALUES (2026,unixepoch()*1000);

ALTER TABLE staff_year_calendar ADD COLUMN calendar_year INTEGER REFERENCES staff_calendar_years(year);
-- The original thirteen-month calendar includes both Augusts.
INSERT OR IGNORE INTO staff_calendar_years(year) SELECT DISTINCT CASE WHEN start_date BETWEEN '2026-08-01' AND '2027-08-31' THEN 2026
 ELSE CAST(substr(start_date,1,4) AS INTEGER)-(substr(start_date,6,2)<'08') END FROM staff_year_calendar;
UPDATE staff_year_calendar SET calendar_year=CASE WHEN start_date BETWEEN '2026-08-01' AND '2027-08-31' THEN 2026
 ELSE CAST(substr(start_date,1,4) AS INTEGER)-(substr(start_date,6,2)<'08') END;
UPDATE staff_calendar_years SET released_revision=revision,released_entries=(
 SELECT json_group_array(json_object('id',id,'title',title,'category',category,'start_date',start_date,'end_date',end_date,'revision',revision))
 FROM (SELECT * FROM staff_year_calendar WHERE calendar_year=2026 ORDER BY start_date,title,id)
) WHERE year=2026;
CREATE TABLE staff_calendar_approvals (
  year INTEGER NOT NULL REFERENCES staff_calendar_years(year),
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  PRIMARY KEY(year,user_id)
);
CREATE TRIGGER calendar_entry_added AFTER INSERT ON staff_year_calendar BEGIN
 UPDATE staff_calendar_years SET revision=revision+1 WHERE year=NEW.calendar_year;
END;
CREATE TRIGGER calendar_entry_changed AFTER UPDATE ON staff_year_calendar BEGIN
 UPDATE staff_calendar_years SET revision=revision+1 WHERE year IN (OLD.calendar_year,NEW.calendar_year);
END;
CREATE TRIGGER calendar_entry_removed AFTER DELETE ON staff_year_calendar BEGIN
 UPDATE staff_calendar_years SET revision=revision+1 WHERE year=OLD.calendar_year;
END;
