CREATE TABLE reading_plan_groups (
  group_id TEXT PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL
);
CREATE INDEX reading_plan_groups_plan ON reading_plan_groups(plan_id);

CREATE TRIGGER reading_plan_group_membership BEFORE INSERT ON members
WHEN EXISTS (
  SELECT 1 FROM reading_plan_groups target
  JOIN reading_plan_groups other ON other.plan_id=target.plan_id AND other.group_id<>target.group_id
  JOIN members m ON m.group_id=other.group_id AND m.user_id=NEW.user_id
  WHERE target.group_id=NEW.group_id
)
BEGIN
  SELECT RAISE(ABORT,'reading_plan_membership_conflict');
END;
