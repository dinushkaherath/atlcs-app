CREATE TABLE group_member_permissions (
  group_id TEXT PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
  add_members INTEGER NOT NULL DEFAULT 0 CHECK (add_members IN (0,1)),
  edit_settings INTEGER NOT NULL DEFAULT 0 CHECK (edit_settings IN (0,1))
);
