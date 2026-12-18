-- Payment records are intentionally retained if an account is removed.
CREATE TABLE payment_orders (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK(purpose IN ('event','merchandise','giving')),
  reference_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK(amount_cents BETWEEN 50 AND 1000000),
  currency TEXT NOT NULL CHECK(currency='usd'),
  status TEXT NOT NULL CHECK(status IN ('pending','paid','expired','review')) DEFAULT 'pending',
  stripe_session_id TEXT UNIQUE,
  stripe_payment_intent_id TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX payment_orders_owner ON payment_orders(owner_id,created_at DESC);
CREATE TABLE payment_webhook_events (
  id TEXT PRIMARY KEY,
  received_at INTEGER NOT NULL
);
