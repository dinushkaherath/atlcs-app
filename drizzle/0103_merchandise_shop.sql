CREATE TABLE shop_products (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 0 CHECK(active IN (0,1)), preorder_until INTEGER,
  pickup_details TEXT NOT NULL DEFAULT '', photo_mime TEXT, photo_base64 TEXT, photo_alt TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1, edit_token TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE shop_variants (
  id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES shop_products(id) ON DELETE RESTRICT,
  size TEXT NOT NULL DEFAULT '', color TEXT NOT NULL DEFAULT '',
  price_cents INTEGER NOT NULL CHECK(price_cents BETWEEN 50 AND 1000000),
  stock_on_hand INTEGER NOT NULL CHECK(stock_on_hand BETWEEN 0 AND 100000),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)), UNIQUE(product_id,size,color)
);
CREATE INDEX shop_variants_product ON shop_variants(product_id);
CREATE TABLE shop_orders (
  id TEXT PRIMARY KEY REFERENCES payment_orders(id) ON DELETE RESTRICT, owner_id TEXT NOT NULL,
  fulfillment TEXT NOT NULL DEFAULT 'pending' CHECK(fulfillment IN ('pending','awaiting_pickup','ready','picked_up','cancelled')),
  revision INTEGER NOT NULL DEFAULT 1, paid_at INTEGER, ready_at INTEGER, picked_up_at INTEGER,
  fulfillment_actor TEXT, refunded_cents INTEGER NOT NULL DEFAULT 0 CHECK(refunded_cents>=0),
  financial_review INTEGER NOT NULL DEFAULT 0 CHECK(financial_review IN (0,1)), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX shop_pending_account ON shop_orders(owner_id) WHERE fulfillment='pending';
CREATE INDEX shop_orders_owner ON shop_orders(owner_id,created_at DESC);
CREATE TABLE shop_order_lines (
  order_id TEXT NOT NULL REFERENCES shop_orders(id) ON DELETE RESTRICT,
  variant_id TEXT NOT NULL REFERENCES shop_variants(id) ON DELETE RESTRICT,
  product_title TEXT NOT NULL, size TEXT NOT NULL, color TEXT NOT NULL, pickup_details TEXT NOT NULL,
  preorder INTEGER NOT NULL CHECK(preorder IN (0,1)), unit_cents INTEGER NOT NULL CHECK(unit_cents BETWEEN 50 AND 1000000),
  quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 20), PRIMARY KEY(order_id,variant_id)
);
CREATE INDEX shop_lines_variant ON shop_order_lines(variant_id,order_id);
CREATE TABLE shop_refunds (
  order_id TEXT PRIMARY KEY REFERENCES shop_orders(id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK(status IN ('requested','pending','succeeded','failed','declined')),
  requested_at INTEGER NOT NULL, initiated_at INTEGER, initiated_by TEXT,
  restock INTEGER NOT NULL DEFAULT 0 CHECK(restock IN (0,1)), stripe_refund_id TEXT UNIQUE, updated_at INTEGER NOT NULL
);
CREATE TABLE shop_inventory_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, variant_id TEXT NOT NULL REFERENCES shop_variants(id) ON DELETE RESTRICT,
  actor_id TEXT, order_id TEXT, delta INTEGER NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL
);
-- Enforce stock reservation even if a manager edits while another checkout is open.
CREATE TRIGGER shop_stock_reservation_guard BEFORE UPDATE OF stock_on_hand ON shop_variants
WHEN NEW.stock_on_hand < COALESCE((SELECT SUM(l.quantity) FROM shop_order_lines l JOIN payment_orders o ON o.id=l.order_id WHERE l.variant_id=NEW.id AND o.status IN ('pending','review')),0)
BEGIN SELECT RAISE(ABORT,'Stock cannot be below reserved units.'); END;
CREATE TABLE shop_fulfillment_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL REFERENCES shop_orders(id) ON DELETE RESTRICT,
  actor_id TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('ready','picked_up')), created_at INTEGER NOT NULL
);
CREATE TRIGGER shop_account_delete_guard BEFORE DELETE ON accounts
WHEN EXISTS(SELECT 1 FROM shop_orders s JOIN payment_orders o ON o.id=s.id WHERE s.owner_id=OLD.user_id AND s.fulfillment IN ('pending','awaiting_pickup','ready') AND o.status IN ('pending','paid','review'))
BEGIN SELECT RAISE(ABORT,'Resolve outstanding shop orders before deleting your account.'); END;
