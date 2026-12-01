CREATE TABLE pt_sales_receipts (
 id TEXT PRIMARY KEY,
 number INTEGER NOT NULL UNIQUE,
 request_hash TEXT NOT NULL,
 sale_date TEXT NOT NULL,
 customer_id TEXT REFERENCES pt_contacts(id),
 method TEXT NOT NULL CHECK (method IN ('cash', 'check')),
 reference TEXT NOT NULL,
 business_name TEXT NOT NULL,
 clearing_account_id TEXT NOT NULL REFERENCES pt_accounts(id),
 subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents > 0),
 tax_cents INTEGER NOT NULL CHECK (tax_cents >= 0),
 total_cents INTEGER NOT NULL CHECK (total_cents = subtotal_cents + tax_cents),
 journal_id TEXT NOT NULL UNIQUE REFERENCES pt_journal_entries(id)
);

CREATE TABLE pt_sales_receipt_lines (
 receipt_id TEXT NOT NULL REFERENCES pt_sales_receipts(id),
 line_no INTEGER NOT NULL,
 item_id TEXT NOT NULL REFERENCES pt_items(id),
 name TEXT NOT NULL,
 quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
 rate_cents INTEGER NOT NULL CHECK (rate_cents >= 0),
 amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
 tax_code TEXT REFERENCES pt_tax_codes(id),
 tax_name TEXT,
 tax_cents INTEGER NOT NULL CHECK (tax_cents >= 0),
 PRIMARY KEY (receipt_id, line_no)
);

CREATE TABLE pt_sales_deposits (
 id TEXT PRIMARY KEY,
 deposit_date TEXT NOT NULL,
 bank_account_id TEXT NOT NULL REFERENCES pt_bank_accounts(id),
 total_cents INTEGER NOT NULL CHECK (total_cents > 0),
 journal_id TEXT NOT NULL UNIQUE REFERENCES pt_journal_entries(id)
);

CREATE TABLE pt_sales_deposit_receipts (
 deposit_id TEXT NOT NULL REFERENCES pt_sales_deposits(id),
 receipt_id TEXT NOT NULL REFERENCES pt_sales_receipts(id),
 PRIMARY KEY (deposit_id, receipt_id)
);
CREATE INDEX pt_sales_deposit_receipt ON pt_sales_deposit_receipts(receipt_id);

CREATE TRIGGER pt_sales_receipt_reverse_before_deposit
BEFORE UPDATE OF reversed_by_id ON pt_journal_entries
WHEN NEW.reversed_by_id IS NOT NULL AND EXISTS (
 SELECT 1 FROM pt_sales_receipts r
 JOIN pt_sales_deposit_receipts dr ON dr.receipt_id = r.id
 JOIN pt_sales_deposits d ON d.id = dr.deposit_id
 JOIN pt_journal_entries dj ON dj.id = d.journal_id
 WHERE r.journal_id = OLD.id AND dj.reversed_by_id IS NULL
)
BEGIN
 SELECT RAISE(ABORT, 'PANTRY_SALE_DEPOSIT_ACTIVE');
END;
