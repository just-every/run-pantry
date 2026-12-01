CREATE TABLE pt_sales_tax_filings (
  id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  due_date TEXT NOT NULL,
  basis TEXT NOT NULL CHECK (basis IN ('cash', 'accrual')),
  revision TEXT NOT NULL,
  filed_on TEXT,
  document_id TEXT UNIQUE REFERENCES pt_documents(id),
  remittance_id TEXT UNIQUE REFERENCES pt_journal_entries(id),
  filed_liability_cents INTEGER,
  CHECK (period_start <= period_end AND period_end <= due_date),
  CHECK (
    (filed_on IS NULL AND document_id IS NULL AND remittance_id IS NULL AND filed_liability_cents IS NULL)
    OR (filed_on IS NOT NULL AND filed_on >= period_end AND document_id IS NOT NULL AND filed_liability_cents IS NOT NULL
      AND ((filed_liability_cents > 0) = (remittance_id IS NOT NULL)))
  ),
  UNIQUE (state, period_start, period_end)
);
