CREATE TABLE staff_coord_years (
 id TEXT PRIMARY KEY NOT NULL,
 name TEXT NOT NULL,
 start_date TEXT NOT NULL,
 end_date TEXT NOT NULL CHECK(end_date>start_date),
 revision INTEGER NOT NULL DEFAULT 0,
 created_at INTEGER NOT NULL,
 created_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL
);
CREATE TABLE staff_coord_dates (
 id TEXT PRIMARY KEY NOT NULL,
 year_id TEXT NOT NULL REFERENCES staff_coord_years(id) ON DELETE CASCADE,
 campus TEXT NOT NULL,
 label TEXT NOT NULL,
 start_date TEXT NOT NULL,
 end_date TEXT CHECK(end_date IS NULL OR end_date>=start_date),
 position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX staff_coord_dates_year ON staff_coord_dates(year_id,start_date);
CREATE TABLE staff_coord_projects (
 id TEXT PRIMARY KEY NOT NULL,
 year_id TEXT NOT NULL REFERENCES staff_coord_years(id) ON DELETE CASCADE,
 title TEXT NOT NULL,
 stage TEXT NOT NULL DEFAULT 'not_started' CHECK(stage IN ('not_started','planning','ready','underway','done')),
 plan_date TEXT,
 promote_date TEXT,
 start_date TEXT,
 end_date TEXT CHECK(end_date IS NULL OR start_date IS NULL OR end_date>=start_date),
 members_json TEXT NOT NULL DEFAULT '[]',
 links_json TEXT NOT NULL DEFAULT '[]',
 folder_url TEXT,
 notes TEXT NOT NULL DEFAULT '',
 learnings TEXT NOT NULL DEFAULT '',
 recurring INTEGER NOT NULL DEFAULT 1,
 previous_id TEXT REFERENCES staff_coord_projects(id) ON DELETE SET NULL,
 created_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL,
 created_at INTEGER NOT NULL,
 updated_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL,
 updated_at INTEGER NOT NULL,
 revision INTEGER NOT NULL DEFAULT 0,
 archived_at INTEGER
);
CREATE INDEX staff_coord_projects_year ON staff_coord_projects(year_id,archived_at);
CREATE TABLE staff_coord_tasks (
 id TEXT PRIMARY KEY NOT NULL,
 project_id TEXT NOT NULL REFERENCES staff_coord_projects(id) ON DELETE CASCADE,
 text TEXT NOT NULL,
 due_date TEXT,
 done_at INTEGER,
 done_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL,
 position INTEGER NOT NULL DEFAULT 0,
 created_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL,
 created_at INTEGER NOT NULL
);
CREATE INDEX staff_coord_tasks_project ON staff_coord_tasks(project_id,position);
CREATE TRIGGER staff_coord_member_account_delete BEFORE DELETE ON accounts BEGIN
 UPDATE staff_coord_projects SET
  members_json=(SELECT json_group_array(json(j.value)) FROM json_each(members_json) j WHERE j.value->>'id' IS NOT OLD.user_id),
  revision=revision+1
 WHERE EXISTS(SELECT 1 FROM json_each(members_json) j WHERE j.value->>'id'=OLD.user_id);
END;
