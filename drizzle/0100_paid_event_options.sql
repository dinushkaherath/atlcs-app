-- Immutable order snapshots distinguish amounts due from manually received funds.
ALTER TABLE paid_event_settings ADD COLUMN early_amount_cents INTEGER CHECK(early_amount_cents IS NULL OR early_amount_cents BETWEEN 50 AND 1000000);
ALTER TABLE paid_event_settings ADD COLUMN early_until INTEGER;
ALTER TABLE paid_event_settings ADD COLUMN discount_codes TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(discount_codes) AND json_type(discount_codes)='array');
ALTER TABLE paid_event_settings ADD COLUMN allow_cash_check INTEGER NOT NULL DEFAULT 0 CHECK(allow_cash_check IN (0,1));
ALTER TABLE paid_event_settings ADD COLUMN allow_waiver INTEGER NOT NULL DEFAULT 0 CHECK(allow_waiver IN (0,1));
ALTER TABLE paid_event_settings ADD COLUMN refund_policy TEXT NOT NULL DEFAULT '';
ALTER TABLE paid_event_registrations ADD COLUMN base_amount_cents INTEGER;
ALTER TABLE paid_event_registrations ADD COLUMN discount_code TEXT;
ALTER TABLE paid_event_registrations ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'stripe' CHECK(payment_method IN ('stripe','cash','check','waiver'));
ALTER TABLE paid_event_registrations ADD COLUMN manual_actor TEXT;
ALTER TABLE paid_event_registrations ADD COLUMN manual_resolved_at INTEGER;
ALTER TABLE paid_event_registrations ADD COLUMN manual_resolution TEXT CHECK(manual_resolution IS NULL OR manual_resolution IN ('confirmed','declined','cancelled'));
CREATE INDEX paid_event_code_usage ON paid_event_registrations(event_id,discount_code);
