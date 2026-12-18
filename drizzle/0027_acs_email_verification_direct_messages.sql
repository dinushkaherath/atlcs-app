CREATE TABLE account_email_verification (
  user_id TEXT PRIMARY KEY REFERENCES accounts(user_id) ON DELETE CASCADE,
  verified_at INTEGER,
  token_hash TEXT UNIQUE,
  expires INTEGER,
  last_attempt INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE INDEX account_email_verification_expiry ON account_email_verification(expires) WHERE verified_at IS NULL;
--> statement-breakpoint
CREATE TABLE direct_conversations (
  id TEXT PRIMARY KEY,
  first_user TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  second_user TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  CHECK (first_user < second_user),
  UNIQUE (first_user, second_user)
);
--> statement-breakpoint
CREATE INDEX direct_conversations_second ON direct_conversations(second_user);
--> statement-breakpoint
CREATE TABLE direct_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL REFERENCES direct_conversations(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created INTEGER NOT NULL,
  read_at INTEGER
);
--> statement-breakpoint
CREATE INDEX direct_messages_conversation ON direct_messages(conversation_id, id);
--> statement-breakpoint
CREATE INDEX direct_messages_sender ON direct_messages(sender_id);
--> statement-breakpoint
CREATE INDEX direct_messages_unread ON direct_messages(conversation_id, id) WHERE read_at IS NULL;
--> statement-breakpoint
CREATE TABLE direct_message_blocks (
  blocker TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  blocked TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  CHECK (blocker <> blocked),
  PRIMARY KEY (blocker, blocked)
);
--> statement-breakpoint
CREATE INDEX direct_message_blocks_blocked ON direct_message_blocks(blocked);
--> statement-breakpoint
CREATE TABLE direct_message_email (
  user_id TEXT PRIMARY KEY REFERENCES accounts(user_id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1,
  next_attempt INTEGER NOT NULL DEFAULT 0
);
