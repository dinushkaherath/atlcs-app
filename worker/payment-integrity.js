// Compare durable operational money activity to current authoritative ACS records.
// Waivers are nominal amounts, not receipts. Monthly setup is never income.
export const paymentIntegritySQL=`WITH expected AS (
 SELECT o.id AS order_id,'' AS invoice_id,
 CASE WHEN o.status IN ('paid','refunded') AND r.payment_method<>'waiver' THEN o.amount_cents ELSE 0 END AS received,
 CASE WHEN o.status='refunded' AND r.payment_method<>'waiver' THEN o.amount_cents ELSE COALESCE(x.refunded_cents,0) END AS refunded,
 CASE WHEN o.status IN ('paid','refunded') AND r.payment_method='waiver' THEN o.amount_cents ELSE 0 END AS waived,
 CASE WHEN o.status='refunded' AND r.payment_method='waiver' THEN o.amount_cents ELSE 0 END AS waiver_cancelled
 FROM payment_orders o JOIN paid_event_registrations r ON r.order_id=o.id LEFT JOIN event_external_refunds x ON x.order_id=o.id
 UNION ALL
 SELECT o.id,'',CASE WHEN o.status IN ('paid','refunded') THEN o.amount_cents ELSE 0 END,CASE WHEN o.status IN ('paid','refunded') THEN g.refunded_cents ELSE 0 END,0,0
 FROM payment_orders o JOIN giving_checkouts g ON g.order_id=o.id WHERE g.frequency='once'
 UNION ALL
 SELECT o.id,'',CASE WHEN o.status IN ('paid','refunded') THEN o.amount_cents ELSE 0 END,CASE WHEN o.status IN ('paid','refunded') THEN s.refunded_cents ELSE 0 END,0,0
 FROM payment_orders o JOIN shop_orders s ON s.id=o.id
 UNION ALL
 SELECT i.order_id,i.stripe_invoice_id,i.amount_cents,i.refunded_cents,0,0 FROM giving_invoices i
), actual AS (
 SELECT order_id,invoice_id,SUM(CASE WHEN kind='receipt' THEN amount_cents ELSE 0 END) AS received,
 SUM(CASE WHEN kind='refund' THEN amount_cents ELSE 0 END) AS refunded,
 SUM(CASE WHEN kind='waiver' THEN amount_cents ELSE 0 END) AS waived,
 SUM(CASE WHEN kind='waiver_cancellation' THEN amount_cents ELSE 0 END) AS waiver_cancelled
 FROM payment_activity GROUP BY order_id,invoice_id
), mismatches AS (
 SELECT e.order_id,e.invoice_id FROM expected e LEFT JOIN actual a USING(order_id,invoice_id)
 WHERE e.received<>COALESCE(a.received,0) OR e.refunded<>COALESCE(a.refunded,0) OR e.waived<>COALESCE(a.waived,0) OR e.waiver_cancelled<>COALESCE(a.waiver_cancelled,0)
 UNION ALL
 SELECT a.order_id,a.invoice_id FROM actual a LEFT JOIN expected e USING(order_id,invoice_id) WHERE e.order_id IS NULL
)
SELECT count(*) AS mismatches FROM mismatches`;
