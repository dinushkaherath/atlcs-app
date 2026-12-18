CREATE TABLE staff_options (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('campus','stage')), label TEXT NOT NULL,
 position INTEGER NOT NULL, retired_at INTEGER, revision INTEGER NOT NULL
);
CREATE UNIQUE INDEX staff_active_option ON staff_options(kind,label COLLATE NOCASE) WHERE retired_at IS NULL;

INSERT INTO staff_options(id,kind,label,position,revision) VALUES
 ('e05f626a-f032-48c3-8e99-c5f969a20a01','campus','GT',0,1),
 ('e05f626a-f032-48c3-8e99-c5f969a20a02','campus','GSU',10,1),
 ('e05f626a-f032-48c3-8e99-c5f969a20a03','campus','Emory',20,1),
 ('e05f626a-f032-48c3-8e99-c5f969a20a04','campus','Not in school',30,1),
 ('e05f626a-f032-48c3-8e99-c5f969a20a05','campus','Other school',40,1);

CREATE TABLE staff_students (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, account_id TEXT REFERENCES accounts(user_id) ON DELETE SET NULL,
 campus TEXT REFERENCES staff_options(id), class_year TEXT NOT NULL DEFAULT '', stage TEXT REFERENCES staff_options(id),
 assigned_staff_id TEXT REFERENCES accounts(user_id) ON DELETE SET NULL, phone TEXT, email TEXT,
 created_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL, created_at INTEGER NOT NULL,
 archived_at INTEGER, revision INTEGER NOT NULL
);
CREATE INDEX staff_students_by_assignee ON staff_students(assigned_staff_id) WHERE archived_at IS NULL;
CREATE INDEX staff_students_by_account ON staff_students(account_id);

CREATE TABLE staff_student_notes (
 id TEXT PRIMARY KEY, student_id TEXT NOT NULL REFERENCES staff_students(id) ON DELETE CASCADE,
 author_id TEXT REFERENCES accounts(user_id) ON DELETE SET NULL, body TEXT NOT NULL,
 created_at INTEGER NOT NULL, edited_at INTEGER, revision INTEGER NOT NULL
);
CREATE INDEX staff_notes_by_student ON staff_student_notes(student_id,created_at);

CREATE TABLE staff_entry_students (
 entry_id TEXT NOT NULL REFERENCES staff_entries(id) ON DELETE CASCADE,
 student_id TEXT NOT NULL REFERENCES staff_students(id) ON DELETE CASCADE,
 PRIMARY KEY(entry_id,student_id)
);
CREATE INDEX staff_entries_by_student ON staff_entry_students(student_id);
