-- Rebuild before creating references so existing sandbox orders remain intact.
CREATE TABLE payment_orders_next (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK(purpose IN ('event','merchandise','giving')),
  reference_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK(amount_cents BETWEEN 50 AND 1000000),
  currency TEXT NOT NULL CHECK(currency='usd'),
  status TEXT NOT NULL CHECK(status IN ('pending','paid','expired','review','refunded')) DEFAULT 'pending',
  stripe_session_id TEXT UNIQUE, stripe_payment_intent_id TEXT UNIQUE,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
INSERT INTO payment_orders_next SELECT * FROM payment_orders;
DROP TABLE payment_orders;
ALTER TABLE payment_orders_next RENAME TO payment_orders;
CREATE INDEX payment_orders_owner ON payment_orders(owner_id,created_at DESC);
CREATE TABLE paid_event_settings (
  event_id TEXT PRIMARY KEY REFERENCES hub_events(id) ON DELETE RESTRICT,
  amount_cents INTEGER NOT NULL CHECK(amount_cents BETWEEN 50 AND 1000000),
  capacity INTEGER NOT NULL CHECK(capacity BETWEEN 1 AND 10000)
);
CREATE TABLE paid_event_registrations (
  order_id TEXT PRIMARY KEY REFERENCES payment_orders(id) ON DELETE RESTRICT,
  event_id TEXT NOT NULL REFERENCES paid_event_settings(event_id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  answers TEXT NOT NULL CHECK(json_valid(answers) AND json_type(answers)='array')
);
CREATE INDEX paid_event_registrations_event ON paid_event_registrations(event_id);
CREATE UNIQUE INDEX paid_event_active_order ON payment_orders(reference_id,owner_id)
  WHERE purpose='event' AND status IN ('pending','paid','review');
-- A paid event can never accept an ordinary RSVPing attendee without settlement,
-- including writes from an outdated frontend or Worker.
CREATE TRIGGER paid_event_rsvp_insert BEFORE INSERT ON hub_event_rsvps
WHEN NEW.response IN ('going','ride') AND EXISTS(SELECT 1 FROM paid_event_settings WHERE event_id=NEW.event_id)
 AND NOT EXISTS(SELECT 1 FROM payment_orders WHERE purpose='event' AND reference_id=NEW.event_id AND owner_id=NEW.user_id AND status='paid')
BEGIN SELECT RAISE(ABORT,'Paid registration required'); END;
CREATE TRIGGER paid_event_rsvp_update BEFORE UPDATE ON hub_event_rsvps
WHEN EXISTS(SELECT 1 FROM paid_event_settings WHERE event_id=NEW.event_id)
 AND (NEW.response IN ('going','ride') OR OLD.response IN ('going','ride'))
 AND NOT EXISTS(SELECT 1 FROM payment_orders WHERE purpose='event' AND reference_id=NEW.event_id AND owner_id=NEW.user_id AND status='paid')
BEGIN SELECT RAISE(ABORT,'Paid registration required'); END;

CREATE TABLE paid_event_refunds (
  order_id TEXT PRIMARY KEY REFERENCES paid_event_registrations(order_id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK(status IN ('requested','pending','succeeded','failed')),
  requested_at INTEGER NOT NULL,
  initiated_at INTEGER,
  initiated_by TEXT,
  stripe_refund_id TEXT UNIQUE,
  updated_at INTEGER NOT NULL
);
