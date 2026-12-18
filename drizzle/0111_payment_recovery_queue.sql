CREATE TABLE payment_recovery_checks (
 order_id TEXT PRIMARY KEY REFERENCES payment_orders(id) ON DELETE RESTRICT,
 checked_at INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('open','expired','settled','unlinked','review','unavailable')),
 detail TEXT NOT NULL
);
CREATE INDEX payment_recovery_checked ON payment_recovery_checks(checked_at);
