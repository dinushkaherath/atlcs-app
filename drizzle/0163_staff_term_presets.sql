-- NULL keeps the onboarding behavior of terms created before weekly presets.
ALTER TABLE staff_terms ADD COLUMN weekly_presets TEXT CHECK(weekly_presets IS NULL OR json_valid(weekly_presets));
ALTER TABLE staff_weeks ADD COLUMN preset_stamp TEXT;
ALTER TABLE staff_weeks ADD COLUMN preset_revision INTEGER;
CREATE INDEX staff_weeks_preset_pending ON staff_weeks(term_id,week,user_id) WHERE preset_revision=-1;
CREATE TABLE staff_term_preset_members (
  term_id TEXT NOT NULL REFERENCES staff_terms(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  PRIMARY KEY(term_id,user_id)
);
