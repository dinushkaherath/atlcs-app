CREATE TABLE staff_template_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  coach_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  template_id TEXT NOT NULL REFERENCES staff_templates(id) ON DELETE CASCADE,
  term_id TEXT NOT NULL REFERENCES staff_terms(id) ON DELETE CASCADE,
  term_revision INTEGER NOT NULL,
  proposal TEXT NOT NULL,
  UNIQUE(user_id, coach_id, template_id, term_id, term_revision, proposal)
);
