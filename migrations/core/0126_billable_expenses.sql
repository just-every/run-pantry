CREATE TABLE pt_billable_expenses (
  id TEXT PRIMARY KEY,
  bill_line_id TEXT UNIQUE REFERENCES pt_bill_lines(id),
  bank_line_id TEXT UNIQUE REFERENCES pt_bank_lines(id),
  bank_match_id TEXT REFERENCES pt_matches(id),
  customer_id TEXT NOT NULL REFERENCES pt_contacts(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES pt_time_projects(id) ON DELETE SET NULL,
  description TEXT NOT NULL,
  cost_cents INTEGER NOT NULL CHECK (cost_cents > 0),
  markup_bps INTEGER NOT NULL CHECK (markup_bps >= 0),
  charge_cents INTEGER NOT NULL CHECK (charge_cents >= cost_cents),
  revision TEXT NOT NULL,
  CHECK ((bill_line_id IS NOT NULL AND bank_line_id IS NULL AND bank_match_id IS NULL)
      OR (bill_line_id IS NULL AND bank_line_id IS NOT NULL AND bank_match_id IS NOT NULL))
);
CREATE INDEX pt_billable_expenses_customer ON pt_billable_expenses(customer_id);

-- The invoice line holds the claim. The unique index covers drafts, issued
-- invoices and retained voids, and rolls a conflicting invoice save back.
ALTER TABLE pt_invoice_lines ADD COLUMN billable_expense_id TEXT REFERENCES pt_billable_expenses(id);
CREATE UNIQUE INDEX pt_invoice_lines_billable_expense ON pt_invoice_lines(billable_expense_id)
  WHERE billable_expense_id IS NOT NULL;

-- The entire match must be outflows filed to expense postings. A payment
-- match or a transfer cannot charge the customer a second time.
CREATE VIEW pt_billable_bank_sources AS
SELECT l.id, m.id AS match_id, l.bank_account_id, -l.amount_cents AS cost_cents
FROM pt_bank_lines l
JOIN pt_match_bank_lines mb ON mb.bank_line_id = l.id AND mb.active = 1
JOIN pt_matches m ON m.id = mb.match_id AND m.status = 'approved'
JOIN pt_bank_accounts b ON b.id = l.bank_account_id
WHERE l.amount_cents < 0 AND l.removed_at IS NULL AND l.excluded_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM pt_match_bank_lines mb2 JOIN pt_bank_lines other ON other.id = mb2.bank_line_id
    WHERE mb2.match_id = m.id AND mb2.active = 1
      AND (other.amount_cents >= 0 OR other.removed_at IS NOT NULL OR other.excluded_at IS NOT NULL OR other.bank_account_id <> l.bank_account_id)
  )
  AND (
    SELECT SUM(outflow.amount_cents) FROM pt_match_bank_lines mb2
    JOIN pt_bank_lines outflow ON outflow.id = mb2.bank_line_id
    WHERE mb2.match_id = m.id AND mb2.active = 1
  ) = (
    SELECT SUM(bl.debit_cents - bl.credit_cents) FROM pt_match_postings mp
    JOIN pt_journal_lines bl ON bl.id = mp.journal_line_id
    WHERE mp.match_id = m.id AND mp.active = 1 AND bl.account_id = b.account_id
  )
  AND NOT EXISTS (
    SELECT 1 FROM pt_match_postings mp
    JOIN pt_journal_lines bl ON bl.id = mp.journal_line_id
    JOIN pt_journal_entries j ON j.id = bl.entry_id
    WHERE mp.match_id = m.id AND mp.active = 1 AND (
      j.source_kind <> 'bank' OR j.status <> 'posted' OR j.reversed_by_id IS NOT NULL
      OR NOT EXISTS (
        SELECT 1 FROM pt_journal_lines el JOIN pt_accounts a ON a.id = el.account_id
        WHERE el.entry_id = j.id AND el.debit_cents > 0 AND a.type = 'expense'
      )
      OR EXISTS (
        SELECT 1 FROM pt_journal_lines tl JOIN pt_bank_accounts other ON other.account_id = tl.account_id
        WHERE tl.entry_id = j.id AND other.id <> b.id
      )
    )
  );

CREATE VIEW pt_billable_bill_sources AS
SELECT l.id, l.amount_cents AS cost_cents
FROM pt_bill_lines l
JOIN pt_bills b ON b.id = l.bill_id AND b.status = 'posted' AND b.opening = 0
JOIN pt_journal_entries j ON j.id = b.journal_id AND j.reversed_by_id IS NULL;
