CREATE TABLE hub_feedback (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL CHECK(category IN ('bug','suggestion')),
  message TEXT NOT NULL CHECK(length(message) BETWEEN 1 AND 1000),
  created_at INTEGER NOT NULL,
  email_status TEXT NOT NULL DEFAULT 'not_configured' CHECK(email_status IN ('not_configured','pending','accepted','failed'))
);
CREATE INDEX hub_feedback_created ON hub_feedback(created_at DESC,id DESC);
