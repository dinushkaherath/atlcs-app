CREATE TABLE finance_disputes (
 stripe_dispute_id TEXT PRIMARY KEY,
 payment_intent_id TEXT NOT NULL,
 charge_id TEXT NOT NULL,
 amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
 currency TEXT NOT NULL,
 status TEXT NOT NULL,
 reason TEXT NOT NULL,
 due_at INTEGER,
 created_at INTEGER NOT NULL,
 checked_at INTEGER NOT NULL
);
CREATE INDEX finance_disputes_intent ON finance_disputes(payment_intent_id);
