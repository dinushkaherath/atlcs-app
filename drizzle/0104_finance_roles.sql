DROP VIEW application_roles;
ALTER TABLE account_roles RENAME TO account_roles_previous;
CREATE TABLE account_roles (
 user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
 role TEXT NOT NULL CHECK(role IN ('events_manager','announcements_manager','media_manager','community_manager','reading_manager','resources_manager','finance_manager','shop_manager')),
 PRIMARY KEY(user_id,role)
);
INSERT INTO account_roles SELECT user_id,role FROM account_roles_previous;
DROP TABLE account_roles_previous;
CREATE VIEW application_roles AS SELECT user_id,'administrator' AS role FROM media_admins UNION ALL SELECT user_id,role FROM account_roles;
CREATE TABLE finance_reconciliation (
 ledger_id TEXT PRIMARY KEY, payment_intent_id TEXT NOT NULL,
 gross_cents INTEGER NOT NULL, refunded_cents INTEGER NOT NULL,
 fee_cents INTEGER, net_cents INTEGER, state TEXT NOT NULL CHECK(state IN ('verified','awaiting','review')),
 detail TEXT NOT NULL, checked_at INTEGER NOT NULL, checked_by TEXT NOT NULL, balance_ids TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(balance_ids))
);
