CREATE TABLE pending_keyboard_prompts (
  user_id TEXT PRIMARY KEY REFERENCES accounts(user_id) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO pending_keyboard_prompts (user_id) SELECT user_id FROM accounts;
