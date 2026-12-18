ALTER TABLE staff_calendar_years ADD COLUMN released_shared_august INTEGER NOT NULL DEFAULT 0;

-- Pending reviews predate the shared August content.
UPDATE staff_calendar_years SET revision=revision+1 WHERE released_revision IS NOT revision;

DROP TRIGGER calendar_entry_added;
DROP TRIGGER calendar_entry_changed;
DROP TRIGGER calendar_entry_removed;

-- An entry can appear on both academic-year calendars in an overlapping August.
CREATE TRIGGER calendar_entry_added AFTER INSERT ON staff_year_calendar BEGIN
 UPDATE staff_calendar_years SET revision=revision+1
 WHERE year BETWEEN NEW.calendar_year-1 AND NEW.calendar_year+1
   AND NEW.start_date<=(year+1)||'-08-31' AND NEW.end_date>=year||'-08-01';
END;
CREATE TRIGGER calendar_entry_changed AFTER UPDATE ON staff_year_calendar BEGIN
 UPDATE staff_calendar_years SET revision=revision+1
 WHERE (year BETWEEN OLD.calendar_year-1 AND OLD.calendar_year+1
   AND OLD.start_date<=(year+1)||'-08-31' AND OLD.end_date>=year||'-08-01')
 OR (year BETWEEN NEW.calendar_year-1 AND NEW.calendar_year+1
   AND NEW.start_date<=(year+1)||'-08-31' AND NEW.end_date>=year||'-08-01');
END;
CREATE TRIGGER calendar_entry_removed AFTER DELETE ON staff_year_calendar BEGIN
 UPDATE staff_calendar_years SET revision=revision+1
 WHERE year BETWEEN OLD.calendar_year-1 AND OLD.calendar_year+1
   AND OLD.start_date<=(year+1)||'-08-31' AND OLD.end_date>=year||'-08-01';
END;
