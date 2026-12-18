CREATE TABLE giving_payment_failures (
 stripe_invoice_id TEXT PRIMARY KEY,
 order_id TEXT NOT NULL REFERENCES giving_checkouts(order_id) ON DELETE RESTRICT,
 first_failed_at INTEGER NOT NULL,
 last_failed_at INTEGER NOT NULL,
 attempt_count INTEGER NOT NULL DEFAULT 1 CHECK(attempt_count>=1),
 resolved_at INTEGER
);
CREATE INDEX giving_payment_failures_order ON giving_payment_failures(order_id,last_failed_at DESC);
