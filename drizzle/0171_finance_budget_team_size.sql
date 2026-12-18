CREATE TABLE finance_budget_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  team_size INTEGER NOT NULL CHECK(team_size BETWEEN 1 AND 1000),
  revision INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL,
  updated_at INTEGER
);

INSERT INTO finance_budget_settings (id,team_size) VALUES (1,9);

ALTER TABLE finance_budget_lines ADD COLUMN calculation TEXT NOT NULL DEFAULT 'fixed'
  CHECK(calculation IN ('fixed','team','custom','students','mixed'));

ALTER TABLE finance_budget_lines ADD COLUMN student_count INTEGER
  CHECK(student_count BETWEEN 0 AND 1000000);

ALTER TABLE finance_budget_lines ADD COLUMN student_unit_cents INTEGER
  CHECK(student_unit_cents BETWEEN 0 AND 1000000000);
