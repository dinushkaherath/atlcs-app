-- A folder, an uploaded file and each kind of Library file may share a name in the same folder.
-- Two items of the same type still may not (names ignore case, as before).
DROP INDEX staff_library_names;
--> statement-breakpoint
CREATE UNIQUE INDEX staff_library_names ON staff_library(ifnull(parent,''),name,bytes IS NULL,ifnull(kind,''),ifnull(format,'')) WHERE trashed_at IS NULL;
