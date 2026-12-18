CREATE TABLE giving_recovery_checks (
 order_id TEXT PRIMARY KEY REFERENCES giving_checkouts(order_id) ON DELETE RESTRICT,
 checked_at INTEGER NOT NULL,
 cursor TEXT,
 state TEXT NOT NULL CHECK(state IN ('checked','more','review','unavailable')),
 detail TEXT NOT NULL
);
CREATE INDEX giving_recovery_checked ON giving_recovery_checks(checked_at);
CREATE TRIGGER payment_notice_recovery_insert AFTER INSERT ON payment_recovery_checks
WHEN NEW.state IN ('review','unlinked','unavailable')
BEGIN
 INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
 SELECT 'finance:checkout-review:'||NEW.order_id||':'||a.user_id,a.user_id,'Finance review','An older checkout needs attention. Open Finance for details.','#finance',NEW.checked_at
 FROM accounts a WHERE EXISTS(SELECT 1 FROM application_roles r WHERE r.user_id=a.user_id AND r.role IN ('administrator','finance_manager'));
END;
CREATE TRIGGER payment_notice_recovery_update AFTER UPDATE OF state ON payment_recovery_checks
WHEN NEW.state IN ('review','unlinked','unavailable') AND OLD.state<>NEW.state
BEGIN
 INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
 SELECT 'finance:checkout-review:'||NEW.order_id||':'||a.user_id,a.user_id,'Finance review','An older checkout needs attention. Open Finance for details.','#finance',NEW.checked_at
 FROM accounts a WHERE EXISTS(SELECT 1 FROM application_roles r WHERE r.user_id=a.user_id AND r.role IN ('administrator','finance_manager'));
END;
