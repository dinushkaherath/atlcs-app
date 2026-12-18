CREATE TABLE event_external_refunds (
 order_id TEXT PRIMARY KEY REFERENCES paid_event_registrations(order_id) ON DELETE RESTRICT,
 refunded_cents INTEGER NOT NULL CHECK(refunded_cents>0),
 updated_at INTEGER NOT NULL,
 reviewed_at INTEGER,
 reviewed_by TEXT
);
-- Delta records preserve incremental provider refunds. A later full-return
-- acknowledgement releases the registration without adding the amount again.
DROP TRIGGER payment_activity_event_return;
CREATE TRIGGER payment_activity_event_return AFTER UPDATE OF status ON payment_orders
WHEN OLD.status='paid' AND NEW.status='refunded' AND NEW.purpose='event'
BEGIN
 INSERT INTO payment_activity(order_id,purpose,method,kind,amount_cents,recorded_at,date_quality)
 SELECT NEW.id,'event',r.payment_method,CASE WHEN r.payment_method='waiver' THEN 'waiver_cancellation' ELSE 'refund' END,
 NEW.amount_cents-COALESCE(x.refunded_cents,0),NEW.updated_at,'recorded'
 FROM paid_event_registrations r LEFT JOIN event_external_refunds x ON x.order_id=r.order_id WHERE r.order_id=NEW.id AND NEW.amount_cents>COALESCE(x.refunded_cents,0);
END;
CREATE TRIGGER event_external_refund_insert AFTER INSERT ON event_external_refunds
BEGIN
 INSERT INTO payment_activity(order_id,purpose,method,kind,amount_cents,recorded_at,date_quality)
 VALUES(NEW.order_id,'event','stripe','refund',NEW.refunded_cents,NEW.updated_at,'recorded');
 INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
 SELECT 'finance:event-refund:'||NEW.order_id||':'||NEW.refunded_cents||':'||a.user_id,a.user_id,'Finance review','An event payment refund needs review. Open Finance for details.','#finance',NEW.updated_at
 FROM accounts a WHERE EXISTS(SELECT 1 FROM application_roles r WHERE r.user_id=a.user_id AND r.role IN ('administrator','finance_manager'));
END;
CREATE TRIGGER event_external_refund_update AFTER UPDATE OF refunded_cents ON event_external_refunds
WHEN NEW.refunded_cents>OLD.refunded_cents
BEGIN
 INSERT INTO payment_activity(order_id,purpose,method,kind,amount_cents,recorded_at,date_quality)
 VALUES(NEW.order_id,'event','stripe','refund',NEW.refunded_cents-OLD.refunded_cents,NEW.updated_at,'recorded');
 INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
 SELECT 'finance:event-refund:'||NEW.order_id||':'||NEW.refunded_cents||':'||a.user_id,a.user_id,'Finance review','An event payment refund needs review. Open Finance for details.','#finance',NEW.updated_at
 FROM accounts a WHERE EXISTS(SELECT 1 FROM application_roles r WHERE r.user_id=a.user_id AND r.role IN ('administrator','finance_manager'));
END;
