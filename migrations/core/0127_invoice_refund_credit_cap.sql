-- Credit refunds and item receipts draw on the same original payment.
DROP TRIGGER pt_refund_credit_cash_cap;
CREATE TRIGGER pt_refund_credit_cash_cap BEFORE UPDATE OF status ON pt_customer_refunds
WHEN NEW.source_kind = 'credit' AND NEW.status IN ('approved', 'pending', 'succeeded')
BEGIN
 SELECT CASE WHEN NEW.amount_cents +
   (SELECT COALESCE(SUM(r.amount_cents), 0) FROM pt_customer_refunds r
     JOIN pt_invoices c ON c.id = r.source_id
     WHERE r.id <> NEW.id AND r.source_kind = 'credit' AND r.status IN ('approved', 'pending', 'succeeded')
       AND c.credit_for = (SELECT credit_for FROM pt_invoices WHERE id = NEW.source_id)) +
   (SELECT COALESCE(SUM(r.amount_cents), 0) FROM pt_invoice_refunds r
     WHERE r.invoice_id = (SELECT credit_for FROM pt_invoices WHERE id = NEW.source_id) AND r.status IN ('approved', 'recorded'))
   > (SELECT COALESCE(SUM(a.amount_cents), 0) FROM pt_allocations a JOIN pt_payments p ON p.id = a.source_id
     WHERE a.source_kind = 'payment' AND a.target_kind = 'invoice' AND a.voided_by IS NULL AND p.reversal_id IS NULL
       AND a.target_id = (SELECT credit_for FROM pt_invoices WHERE id = NEW.source_id))
 THEN RAISE(ABORT, 'PANTRY_REFUND_AVAILABLE') END;
END;
