CREATE TABLE pt_invoice_refunds (
 id TEXT PRIMARY KEY,
 sequence INTEGER UNIQUE,
 invoice_id TEXT NOT NULL REFERENCES pt_invoices(id),
 discount_credit_id TEXT REFERENCES pt_invoices(id),
 refund_date TEXT NOT NULL,
 cash_account_id TEXT NOT NULL REFERENCES pt_accounts(id),
 lines TEXT NOT NULL CHECK (json_valid(lines) AND json_array_length(lines) > 0),
 amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
 status TEXT NOT NULL CHECK (status IN ('draft', 'approved', 'recorded', 'canceled')),
 prepared_by TEXT NOT NULL,
 approved_by TEXT,
 journal_id TEXT UNIQUE REFERENCES pt_journal_entries(id),
 revision TEXT NOT NULL,
 created_at TEXT NOT NULL,
 CHECK ((status = 'recorded') = (sequence IS NOT NULL AND journal_id IS NOT NULL)),
 CHECK (status NOT IN ('approved', 'recorded') OR approved_by IS NOT NULL)
);
CREATE INDEX pt_invoice_refunds_source ON pt_invoice_refunds(invoice_id, status, id);
