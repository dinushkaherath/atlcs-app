-- Preserve finance notifications and step-up triggers across the role table rebuild.
DROP TRIGGER payment_notice_invoice_failure;
DROP TRIGGER payment_notice_dispute;
DROP TRIGGER event_external_refund_insert;
DROP TRIGGER event_external_refund_update;
DROP TRIGGER payment_notice_recovery_insert;
DROP TRIGGER payment_notice_recovery_update;
DROP TRIGGER payment_lock_role_grant;
DROP TRIGGER payment_lock_role_revoke;
DROP VIEW application_roles;
ALTER TABLE account_roles RENAME TO account_roles_previous;
CREATE TABLE account_roles (
 user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
 role TEXT NOT NULL CHECK(role IN ('events_manager','announcements_manager','media_manager','community_manager','reading_manager','resources_manager','finance_manager','shop_manager','staff','staff_coach')),
 PRIMARY KEY(user_id,role)
);
INSERT INTO account_roles SELECT user_id,role FROM account_roles_previous;
DROP TABLE account_roles_previous;
CREATE VIEW application_roles AS SELECT user_id,'administrator' AS role FROM media_admins UNION ALL SELECT user_id,role FROM account_roles;
CREATE TRIGGER payment_notice_invoice_failure AFTER INSERT ON giving_payment_failures
BEGIN
 INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
 SELECT 'payment:invoice-failed:'||replace(NEW.stripe_invoice_id,'_','-'),g.owner_id,'Monthly giving update','A recurring payment needs attention. Review Giving history.','#giving/history',NEW.last_failed_at FROM giving_checkouts g JOIN accounts a ON a.user_id=g.owner_id WHERE g.order_id=NEW.order_id;
 INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
 SELECT 'finance:invoice-failed:'||replace(NEW.stripe_invoice_id,'_','-')||':'||a.user_id,a.user_id,'Finance review','A recurring payment needs review. Open Finance for details.','#finance',NEW.last_failed_at FROM accounts a WHERE EXISTS(SELECT 1 FROM application_roles r WHERE r.user_id=a.user_id AND r.role IN ('administrator','finance_manager'));
END;
CREATE TRIGGER payment_notice_dispute AFTER INSERT ON finance_disputes
WHEN EXISTS(SELECT 1 FROM payment_orders WHERE stripe_payment_intent_id=NEW.payment_intent_id) OR EXISTS(SELECT 1 FROM giving_invoices WHERE stripe_payment_intent_id=NEW.payment_intent_id)
BEGIN
 INSERT OR IGNORE INTO notification_inbox(id,user_id,title,body,path,created)
 SELECT 'finance:dispute:'||replace(NEW.stripe_dispute_id,'_','-')||':'||a.user_id,a.user_id,'Finance review','A payment dispute needs review. Open Finance for details.','#finance',NEW.checked_at FROM accounts a WHERE EXISTS(SELECT 1 FROM application_roles r WHERE r.user_id=a.user_id AND r.role IN ('administrator','finance_manager'));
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
CREATE TRIGGER payment_lock_role_grant AFTER INSERT ON account_roles
BEGIN DELETE FROM payment_step_up WHERE user_id=NEW.user_id; END;
CREATE TRIGGER payment_lock_role_revoke AFTER DELETE ON account_roles
BEGIN DELETE FROM payment_step_up WHERE user_id=OLD.user_id; END;

CREATE TABLE staff_terms (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, start_date TEXT NOT NULL,
 weeks INTEGER NOT NULL CHECK(weeks BETWEEN 1 AND 30),
 due_weekday INTEGER NOT NULL DEFAULT 1 CHECK(due_weekday BETWEEN 0 AND 6),
 due_minute INTEGER NOT NULL DEFAULT 1439 CHECK(due_minute BETWEEN 0 AND 1439),
 active INTEGER NOT NULL CHECK(active IN (0,1)), revision INTEGER NOT NULL,
 updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL
);
CREATE UNIQUE INDEX staff_active_term ON staff_terms(active) WHERE active=1;

CREATE TABLE staff_categories (
 id TEXT PRIMARY KEY, owner_id TEXT REFERENCES accounts(user_id) ON DELETE CASCADE,
 code TEXT NOT NULL, name TEXT NOT NULL, group_name TEXT NOT NULL, color TEXT NOT NULL,
 min_hours REAL, counts_serving INTEGER NOT NULL, is_appointment INTEGER NOT NULL DEFAULT 0,
 position INTEGER NOT NULL, archived_at INTEGER, revision INTEGER NOT NULL
);
CREATE UNIQUE INDEX staff_category_code ON staff_categories(COALESCE(owner_id,''),code) WHERE archived_at IS NULL;

CREATE TABLE staff_templates (
 id TEXT PRIMARY KEY, owner_id TEXT REFERENCES accounts(user_id) ON DELETE CASCADE,
 name TEXT NOT NULL, revision INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE staff_template_blocks (
 id TEXT PRIMARY KEY, template_id TEXT NOT NULL REFERENCES staff_templates(id) ON DELETE CASCADE,
 weekday INTEGER NOT NULL CHECK(weekday BETWEEN 0 AND 6),
 start_minute INTEGER NOT NULL, end_minute INTEGER NOT NULL,
 category_id TEXT NOT NULL, title TEXT NOT NULL, note TEXT NOT NULL, person TEXT NOT NULL DEFAULT '',
 repeat_id TEXT NOT NULL
);
CREATE INDEX staff_blocks_by_template ON staff_template_blocks(template_id);
CREATE TABLE staff_settings (
 user_id TEXT PRIMARY KEY REFERENCES accounts(user_id) ON DELETE CASCADE,
 sleep REAL NOT NULL DEFAULT 7.5, hour_format TEXT NOT NULL DEFAULT 'dec',
 default_template_id TEXT REFERENCES staff_templates(id) ON DELETE SET NULL,
 revision INTEGER NOT NULL
);
CREATE TABLE staff_timesheet_visibility (
 user_id TEXT PRIMARY KEY REFERENCES accounts(user_id) ON DELETE CASCADE,
 level TEXT NOT NULL CHECK(level IN ('coaches','team','selected')),
 revision INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL
);
CREATE TABLE staff_timesheet_viewers (
 owner_id TEXT REFERENCES staff_timesheet_visibility(user_id) ON DELETE CASCADE,
 viewer_id TEXT REFERENCES accounts(user_id) ON DELETE CASCADE,
 PRIMARY KEY(owner_id,viewer_id), CHECK(owner_id<>viewer_id)
);
CREATE TABLE staff_weeks (
 user_id TEXT REFERENCES accounts(user_id) ON DELETE CASCADE,
 term_id TEXT REFERENCES staff_terms(id), week INTEGER CHECK(week BETWEEN 1 AND 30),
 sickness INTEGER NOT NULL DEFAULT 0, fatigue INTEGER NOT NULL DEFAULT 0,
 notes TEXT NOT NULL DEFAULT '', counted INTEGER NOT NULL DEFAULT 1, submitted_at INTEGER,
 revision INTEGER NOT NULL, PRIMARY KEY(user_id,term_id,week)
);
CREATE TABLE staff_entries (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, term_id TEXT NOT NULL, week INTEGER NOT NULL,
 date TEXT NOT NULL, start_minute INTEGER NOT NULL CHECK(start_minute BETWEEN 0 AND 1425 AND start_minute%15=0),
 end_minute INTEGER NOT NULL CHECK(end_minute>start_minute AND end_minute<=1440 AND end_minute%15=0),
 category_id TEXT NOT NULL, title TEXT NOT NULL, note TEXT NOT NULL, person TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL CHECK(status IN ('planned','done','tardy','absent')),
 source TEXT NOT NULL CHECK(source IN ('manual','template')),
 event_id TEXT REFERENCES hub_events(id) ON DELETE SET NULL,
 revision INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 FOREIGN KEY(user_id,term_id,week) REFERENCES staff_weeks(user_id,term_id,week) ON DELETE CASCADE
);
CREATE INDEX staff_entries_by_week ON staff_entries(user_id,term_id,week);
CREATE INDEX staff_entries_by_date ON staff_entries(date);
