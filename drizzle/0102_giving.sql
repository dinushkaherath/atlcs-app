CREATE TABLE giving_funds (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)), revision INTEGER NOT NULL DEFAULT 1,
  position INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
INSERT INTO giving_funds(id,title,description,position,created_at) VALUES
 ('64d927f4-23cd-48fb-a1fa-b8433e2a3c49','General campus work','General support for ACS campus activities.',1,0),
 ('5fbaed58-2758-4ed6-8c3b-4ec1030052ff','Student scholarships','Support for students participating in ACS activities.',2,0),
 ('2d43ce97-f85e-4ec6-b079-a032cc65845a','Conferences and retreats','Support for campus conferences and retreats.',3,0);
CREATE TABLE giving_checkouts (
  order_id TEXT PRIMARY KEY REFERENCES payment_orders(id) ON DELETE RESTRICT,
  owner_id TEXT NOT NULL,
  fund_id TEXT NOT NULL REFERENCES giving_funds(id) ON DELETE RESTRICT,
  fund_title TEXT NOT NULL,
  frequency TEXT NOT NULL CHECK(frequency IN ('once','monthly')),
  state TEXT NOT NULL CHECK(state IN ('pending','complete','active','past_due','cancelled','expired','review')) DEFAULT 'pending',
  stripe_subscription_id TEXT UNIQUE,
  stripe_customer_id TEXT,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0 CHECK(cancel_at_period_end IN (0,1)),
  period_end INTEGER,
  refunded_cents INTEGER NOT NULL DEFAULT 0 CHECK(refunded_cents>=0),
  paid_at INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX giving_open_checkout ON giving_checkouts(owner_id,fund_id,frequency)
  WHERE state='pending' OR (frequency='monthly' AND state IN ('active','past_due','review'));
CREATE INDEX giving_checkout_owner ON giving_checkouts(owner_id,updated_at DESC);
CREATE TABLE giving_invoices (
  stripe_invoice_id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES giving_checkouts(order_id) ON DELETE RESTRICT,
  stripe_payment_intent_id TEXT UNIQUE NOT NULL,
  amount_cents INTEGER NOT NULL CHECK(amount_cents BETWEEN 50 AND 1000000),
  refunded_cents INTEGER NOT NULL DEFAULT 0 CHECK(refunded_cents BETWEEN 0 AND amount_cents),
  currency TEXT NOT NULL CHECK(currency='usd'), paid_at INTEGER NOT NULL
);
CREATE INDEX giving_invoices_order ON giving_invoices(order_id,paid_at DESC);
-- Never orphan a recurring payment contract through account deletion, including
-- a concurrent checkout that starts during an account-deletion request.
CREATE TRIGGER giving_account_delete_guard BEFORE DELETE ON accounts
WHEN EXISTS(SELECT 1 FROM giving_checkouts WHERE owner_id=OLD.user_id AND frequency='monthly' AND state IN ('pending','active','past_due','review'))
BEGIN SELECT RAISE(ABORT,'Cancel monthly giving before deleting your account.'); END;
