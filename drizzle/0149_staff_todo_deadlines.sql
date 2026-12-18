-- Older tasks are kept until staff supply the missing details.
ALTER TABLE staff_todos ADD COLUMN assignee_id TEXT REFERENCES accounts(user_id) ON DELETE SET NULL;
ALTER TABLE staff_todos ADD COLUMN due_at INTEGER CHECK(due_at > 0);
CREATE INDEX staff_todos_open_deadlines ON staff_todos(due_at, assignee_id) WHERE done=0;
CREATE TRIGGER staff_todos_require_details BEFORE INSERT ON staff_todos
WHEN NEW.assignee_id IS NULL OR NEW.due_at IS NULL
BEGIN
  SELECT RAISE(ABORT,'A staff task requires an assignee and deadline');
END;
