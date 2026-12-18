CREATE TABLE staff_coord_versions (
  project TEXT NOT NULL REFERENCES staff_coord_projects(id) ON DELETE CASCADE,
  field TEXT NOT NULL CHECK(field IN ('notes','learnings')),
  version INTEGER NOT NULL,
  content TEXT NOT NULL,
  project_revision INTEGER,
  operation TEXT,
  edit_id TEXT,
  author TEXT REFERENCES accounts(user_id) ON DELETE SET NULL,
  saved_at INTEGER NOT NULL,
  PRIMARY KEY(project,field,version),
  UNIQUE(project,field,edit_id)
);
CREATE TABLE staff_coord_cursors (
  project TEXT NOT NULL REFERENCES staff_coord_projects(id) ON DELETE CASCADE,
  author TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  session TEXT NOT NULL,
  field TEXT NOT NULL,
  version INTEGER NOT NULL,
  position INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(project,author,session)
);
CREATE INDEX staff_coord_cursor_expiry ON staff_coord_cursors(updated_at);

INSERT INTO staff_coord_versions(project,field,version,content,author,saved_at)
 SELECT id,'notes',0,notes,updated_by,updated_at FROM staff_coord_projects;
CREATE TRIGGER coord_notes_initial AFTER INSERT ON staff_coord_projects BEGIN
 INSERT INTO staff_coord_versions(project,field,version,content,author,saved_at)
 VALUES(NEW.id,'notes',0,NEW.notes,NEW.created_by,NEW.created_at);
END;
-- Preserve writes by older app shells in the same version stream.
CREATE TRIGGER coord_notes_legacy AFTER UPDATE OF notes ON staff_coord_projects
 WHEN NEW.notes IS NOT OLD.notes AND NEW.notes IS NOT
 (SELECT content FROM staff_coord_versions WHERE project=NEW.id AND field='notes' ORDER BY version DESC LIMIT 1)
BEGIN
 INSERT INTO staff_coord_versions(project,field,version,content,author,saved_at)
 SELECT NEW.id,'notes',MAX(version)+1,NEW.notes,NEW.updated_by,NEW.updated_at
 FROM staff_coord_versions WHERE project=NEW.id AND field='notes';
END;
CREATE TRIGGER coord_notes_edit AFTER INSERT ON staff_coord_versions
 WHEN NEW.field='notes' AND NEW.operation IS NOT NULL BEGIN
 UPDATE staff_coord_projects SET notes=NEW.content,revision=revision+1,updated_at=NEW.saved_at,updated_by=NEW.author WHERE id=NEW.project;
END;

INSERT INTO staff_coord_versions(project,field,version,content,author,saved_at)
 SELECT id,'learnings',0,learnings,updated_by,updated_at FROM staff_coord_projects;
CREATE TRIGGER coord_learnings_initial AFTER INSERT ON staff_coord_projects BEGIN
 INSERT INTO staff_coord_versions(project,field,version,content,author,saved_at)
 VALUES(NEW.id,'learnings',0,NEW.learnings,NEW.created_by,NEW.created_at);
END;
-- Preserve writes by older app shells in the same version stream.
CREATE TRIGGER coord_learnings_legacy AFTER UPDATE OF learnings ON staff_coord_projects
 WHEN NEW.learnings IS NOT OLD.learnings AND NEW.learnings IS NOT
 (SELECT content FROM staff_coord_versions WHERE project=NEW.id AND field='learnings' ORDER BY version DESC LIMIT 1)
BEGIN
 INSERT INTO staff_coord_versions(project,field,version,content,author,saved_at)
 SELECT NEW.id,'learnings',MAX(version)+1,NEW.learnings,NEW.updated_by,NEW.updated_at
 FROM staff_coord_versions WHERE project=NEW.id AND field='learnings';
END;
CREATE TRIGGER coord_learnings_edit AFTER INSERT ON staff_coord_versions
 WHEN NEW.field='learnings' AND NEW.operation IS NOT NULL BEGIN
 UPDATE staff_coord_projects SET learnings=NEW.content,revision=revision+1,updated_at=NEW.saved_at,updated_by=NEW.author WHERE id=NEW.project;
END;
