-- Append-only operational money movements. Historical snapshots are explicitly
-- distinguished from transitions recorded after migration; no guessed cash dates.
CREATE TABLE payment_activity (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 order_id TEXT NOT NULL REFERENCES payment_orders(id) ON DELETE RESTRICT,
 invoice_id TEXT NOT NULL DEFAULT '',
 purpose TEXT NOT NULL CHECK(purpose IN ('event','giving','merchandise')),
 method TEXT NOT NULL CHECK(method IN ('stripe','cash','check','waiver')),
 kind TEXT NOT NULL CHECK(kind IN ('receipt','refund','waiver','waiver_cancellation')),
 amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
 recorded_at INTEGER NOT NULL,
 date_quality TEXT NOT NULL CHECK(date_quality IN ('recorded','historical_snapshot'))
);
CREATE INDEX payment_activity_date ON payment_activity(recorded_at,id);
CREATE INDEX payment_activity_order ON payment_activity(order_id,id);
-- Backfill current state without pretending an order's creation date is its
-- settlement/refund date. Production has no existing payments at rollout.
INSERT INTO payment_activity(order_id,purpose,method,kind,amount_cents,recorded_at,date_quality)
 SELECT o.id,o.purpose,r.payment_method,CASE WHEN r.payment_method='waiver' THEN 'waiver' ELSE 'receipt' END,o.amount_cents,o.updated_at,'historical_snapshot'
 FROM payment_orders o JOIN paid_event_registrations r ON r.order_id=o.id WHERE o.status IN ('paid','refunded');
INSERT INTO payment_activity(order_id,purpose,method,kind,amount_cents,recorded_at,date_quality)
 SELECT o.id,o.purpose,r.payment_method,CASE WHEN r.payment_method='waiver' THEN 'waiver_cancellation' ELSE 'refund' END,o.amount_cents,o.updated_at,'historical_snapshot'
 FROM payment_orders o JOIN paid_event_registrations r ON r.order_id=o.id WHERE o.status='refunded';
INSERT INTO payment_activity(order_id,purpose,method,kind,amount_cents,recorded_at,date_quality)
 SELECT o.id,o.purpose,'stripe','receipt',o.amount_cents,COALESCE(g.paid_at,o.updated_at),'historical_snapshot'
 FROM payment_orders o JOIN giving_checkouts g ON g.order_id=o.id WHERE g.frequency='once' AND o.status IN ('paid','refunded')
 UNION ALL SELECT o.id,o.purpose,'stripe','receipt',o.amount_cents,COALESCE(s.paid_at,o.updated_at),'historical_snapshot'
 FROM payment_orders o JOIN shop_orders s ON s.id=o.id WHERE o.status IN ('paid','refunded');
INSERT INTO payment_activity(order_id,purpose,method,kind,amount_cents,recorded_at,date_quality)
 SELECT o.id,o.purpose,'stripe','refund',g.refunded_cents,g.updated_at,'historical_snapshot'
 FROM payment_orders o JOIN giving_checkouts g ON g.order_id=o.id WHERE g.frequency='once' AND g.refunded_cents>0 AND o.status IN ('paid','refunded')
 UNION ALL SELECT o.id,o.purpose,'stripe','refund',s.refunded_cents,s.updated_at,'historical_snapshot'
 FROM payment_orders o JOIN shop_orders s ON s.id=o.id WHERE s.refunded_cents>0 AND o.status IN ('paid','refunded');
INSERT INTO payment_activity(order_id,invoice_id,purpose,method,kind,amount_cents,recorded_at,date_quality)
 SELECT i.order_id,i.stripe_invoice_id,'giving','stripe','receipt',i.amount_cents,i.paid_at,'historical_snapshot' FROM giving_invoices i
 UNION ALL SELECT i.order_id,i.stripe_invoice_id,'giving','stripe','refund',i.refunded_cents,i.paid_at,'historical_snapshot' FROM giving_invoices i WHERE i.refunded_cents>0;
-- Each transition executes in the same database transaction as settlement.
CREATE TRIGGER payment_activity_order_paid AFTER UPDATE OF status ON payment_orders
WHEN OLD.status NOT IN ('paid','refunded') AND NEW.status IN ('paid','refunded')
BEGIN
 INSERT INTO payment_activity(order_id,purpose,method,kind,amount_cents,recorded_at,date_quality)
 SELECT NEW.id,NEW.purpose,COALESCE(r.payment_method,'stripe'),CASE WHEN r.payment_method='waiver' THEN 'waiver' ELSE 'receipt' END,NEW.amount_cents,NEW.updated_at,'recorded'
 FROM (SELECT 1) LEFT JOIN paid_event_registrations r ON r.order_id=NEW.id
 WHERE (NEW.purpose='event' AND r.order_id IS NOT NULL)
 OR EXISTS(SELECT 1 FROM giving_checkouts g WHERE g.order_id=NEW.id AND g.frequency='once')
 OR EXISTS(SELECT 1 FROM shop_orders s WHERE s.id=NEW.id);
 -- A refund can arrive before the one-time gift settles.
 INSERT INTO payment_activity(order_id,purpose,method,kind,amount_cents,recorded_at,date_quality)
 SELECT NEW.id,'giving','stripe','refund',g.refunded_cents,NEW.updated_at,'recorded' FROM giving_checkouts g
 WHERE g.order_id=NEW.id AND g.frequency='once' AND g.refunded_cents>0;
 INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
 SELECT 'payment:paid:'||NEW.id,NEW.owner_id,'Payment update','A payment or registration has been confirmed. Open its details in ACS.',
 CASE NEW.purpose WHEN 'event' THEN '#events/'||NEW.reference_id WHEN 'giving' THEN '#giving/history' ELSE '#shop/orders' END,NEW.updated_at
 WHERE EXISTS(SELECT 1 FROM accounts WHERE user_id=NEW.owner_id)
 AND EXISTS(SELECT 1 FROM payment_activity WHERE order_id=NEW.id AND invoice_id='' AND kind IN ('receipt','waiver'));
END;
CREATE TRIGGER payment_activity_event_return AFTER UPDATE OF status ON payment_orders
WHEN OLD.status='paid' AND NEW.status='refunded' AND NEW.purpose='event'
BEGIN
 INSERT INTO payment_activity(order_id,purpose,method,kind,amount_cents,recorded_at,date_quality)
 SELECT NEW.id,'event',r.payment_method,CASE WHEN r.payment_method='waiver' THEN 'waiver_cancellation' ELSE 'refund' END,NEW.amount_cents,NEW.updated_at,'recorded'
 FROM paid_event_registrations r WHERE r.order_id=NEW.id;
END;
CREATE TRIGGER payment_activity_giving_refund AFTER UPDATE OF refunded_cents ON giving_checkouts
WHEN NEW.frequency='once' AND NEW.refunded_cents>OLD.refunded_cents AND EXISTS(SELECT 1 FROM payment_orders WHERE id=NEW.order_id AND status IN ('paid','refunded'))
BEGIN
 INSERT INTO payment_activity(order_id,purpose,method,kind,amount_cents,recorded_at,date_quality)
 VALUES(NEW.order_id,'giving','stripe','refund',NEW.refunded_cents-OLD.refunded_cents,NEW.updated_at,'recorded');
 INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
 SELECT 'payment:giving-refund:'||NEW.order_id||':'||NEW.refunded_cents,NEW.owner_id,'Giving payment update','A refund has been recorded. Open Giving history for details.','#giving/history',NEW.updated_at WHERE EXISTS(SELECT 1 FROM accounts WHERE user_id=NEW.owner_id);
END;
CREATE TRIGGER payment_activity_shop_refund AFTER UPDATE OF refunded_cents ON shop_orders
WHEN NEW.refunded_cents>OLD.refunded_cents AND EXISTS(SELECT 1 FROM payment_orders WHERE id=NEW.id AND status IN ('paid','refunded'))
BEGIN
 INSERT INTO payment_activity(order_id,purpose,method,kind,amount_cents,recorded_at,date_quality)
 VALUES(NEW.id,'merchandise','stripe','refund',NEW.refunded_cents-OLD.refunded_cents,NEW.updated_at,'recorded');
 INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
 SELECT 'payment:shop-refund:'||NEW.id||':'||NEW.refunded_cents,NEW.owner_id,'Shop payment update','A refund has been recorded. Open your order for details.','#shop/orders',NEW.updated_at WHERE EXISTS(SELECT 1 FROM accounts WHERE user_id=NEW.owner_id);
END;
CREATE TRIGGER payment_notice_event_return AFTER UPDATE OF status ON payment_orders
WHEN OLD.status='paid' AND NEW.status='refunded' AND NEW.purpose='event'
BEGIN
 INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
 SELECT 'payment:event-return:'||NEW.id,NEW.owner_id,'Registration payment update','A registration payment or waiver has been returned or cancelled. Open the event for details.','#events/'||NEW.reference_id,NEW.updated_at WHERE EXISTS(SELECT 1 FROM accounts WHERE user_id=NEW.owner_id);
END;
CREATE TRIGGER payment_activity_invoice_paid AFTER INSERT ON giving_invoices
BEGIN
 INSERT INTO payment_activity(order_id,invoice_id,purpose,method,kind,amount_cents,recorded_at,date_quality)
 VALUES(NEW.order_id,NEW.stripe_invoice_id,'giving','stripe','receipt',NEW.amount_cents,NEW.paid_at,'recorded');
 INSERT INTO payment_activity(order_id,invoice_id,purpose,method,kind,amount_cents,recorded_at,date_quality)
 SELECT NEW.order_id,NEW.stripe_invoice_id,'giving','stripe','refund',NEW.refunded_cents,CAST(strftime('%s','now') AS INTEGER)*1000,'recorded' WHERE NEW.refunded_cents>0;
 INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
 SELECT 'payment:invoice:'||replace(NEW.stripe_invoice_id,'_','-'),g.owner_id,'Monthly giving update','A monthly gift has been confirmed. Open Giving history for details.','#giving/history',NEW.paid_at FROM giving_checkouts g JOIN accounts a ON a.user_id=g.owner_id WHERE g.order_id=NEW.order_id;
END;
CREATE TRIGGER payment_activity_invoice_refund AFTER UPDATE OF refunded_cents ON giving_invoices
WHEN NEW.refunded_cents>OLD.refunded_cents
BEGIN
 INSERT INTO payment_activity(order_id,invoice_id,purpose,method,kind,amount_cents,recorded_at,date_quality)
 VALUES(NEW.order_id,NEW.stripe_invoice_id,'giving','stripe','refund',NEW.refunded_cents-OLD.refunded_cents,CAST(strftime('%s','now') AS INTEGER)*1000,'recorded');
 INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
 SELECT 'payment:invoice-refund:'||replace(NEW.stripe_invoice_id,'_','-')||':'||NEW.refunded_cents,g.owner_id,'Monthly giving update','A refund has been recorded. Open Giving history for details.','#giving/history',CAST(strftime('%s','now') AS INTEGER)*1000 FROM giving_checkouts g JOIN accounts a ON a.user_id=g.owner_id WHERE g.order_id=NEW.order_id;
END;
CREATE TRIGGER payment_notice_invoice_failure AFTER INSERT ON giving_payment_failures
BEGIN
 INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
 SELECT 'payment:invoice-failed:'||replace(NEW.stripe_invoice_id,'_','-'),g.owner_id,'Monthly giving update','A recurring payment needs attention. Review Giving history.','#giving/history',NEW.last_failed_at FROM giving_checkouts g JOIN accounts a ON a.user_id=g.owner_id WHERE g.order_id=NEW.order_id;
 INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
 SELECT 'finance:invoice-failed:'||replace(NEW.stripe_invoice_id,'_','-')||':'||a.user_id,a.user_id,'Finance review','A recurring payment needs review. Open Finance for details.','#finance',NEW.last_failed_at FROM accounts a WHERE EXISTS(SELECT 1 FROM application_roles r WHERE r.user_id=a.user_id AND r.role IN ('administrator','finance_manager'));
END;
CREATE TRIGGER payment_notice_shop_pickup AFTER UPDATE OF fulfillment ON shop_orders
WHEN OLD.fulfillment<>NEW.fulfillment AND NEW.fulfillment IN ('ready','picked_up')
BEGIN
 INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
 SELECT 'payment:pickup:'||NEW.id||':'||NEW.fulfillment,NEW.owner_id,'Shop order update',CASE NEW.fulfillment WHEN 'ready' THEN 'Your order is ready for pickup. Open your orders for instructions.' ELSE 'Your pickup has been recorded. Open your orders for details.' END,'#shop/orders',NEW.updated_at WHERE EXISTS(SELECT 1 FROM accounts WHERE user_id=NEW.owner_id);
END;
CREATE TRIGGER payment_notice_dispute AFTER INSERT ON finance_disputes
WHEN EXISTS(SELECT 1 FROM payment_orders WHERE stripe_payment_intent_id=NEW.payment_intent_id) OR EXISTS(SELECT 1 FROM giving_invoices WHERE stripe_payment_intent_id=NEW.payment_intent_id)
BEGIN
 INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
 SELECT 'finance:dispute:'||replace(NEW.stripe_dispute_id,'_','-')||':'||a.user_id,a.user_id,'Finance review','A payment dispute needs review. Open Finance for details.','#finance',NEW.checked_at FROM accounts a WHERE EXISTS(SELECT 1 FROM application_roles r WHERE r.user_id=a.user_id AND r.role IN ('administrator','finance_manager'));
END;
