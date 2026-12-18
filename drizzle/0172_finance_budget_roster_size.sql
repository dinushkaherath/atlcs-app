ALTER TABLE finance_budget_settings ADD COLUMN use_roster INTEGER NOT NULL DEFAULT 1
  CHECK(use_roster IN (0,1));

-- Keep a saved size that differs from the current staff roster.
UPDATE finance_budget_settings SET use_roster=0
WHERE revision>1 AND team_size<>(
  SELECT count(DISTINCT user_id) FROM application_roles
  WHERE role IN ('administrator','staff','staff_coach')
);
