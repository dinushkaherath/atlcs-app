ALTER TABLE staff_coord_tasks ADD COLUMN assignee_id TEXT REFERENCES accounts(user_id) ON DELETE SET NULL;
ALTER TABLE staff_coord_tasks ADD COLUMN assignee_name TEXT;
UPDATE staff_coord_tasks SET (assignee_id,assignee_name)=(
 SELECT members_json->>'$[0].id',members_json->>'$[0].name' FROM staff_coord_projects WHERE id=project_id
);
