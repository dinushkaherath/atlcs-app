ALTER TABLE staff_templates ADD COLUMN team_default INTEGER NOT NULL DEFAULT 0
 CHECK(team_default IN (0,1) AND (team_default=0 OR owner_id IS NULL));
CREATE UNIQUE INDEX staff_team_default_template ON staff_templates(team_default) WHERE team_default=1;
