CREATE TABLE pt_currency_bill_revaluations (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES pt_currency_documents(id),
  rate_id TEXT NOT NULL REFERENCES pt_currency_rates(id),
  as_of TEXT NOT NULL,
  revision TEXT NOT NULL,
  journal_id TEXT NOT NULL UNIQUE REFERENCES pt_journal_entries(id),
  reversal_id TEXT NOT NULL UNIQUE REFERENCES pt_journal_entries(id),
  UNIQUE(document_id, as_of)
);
CREATE INDEX pt_currency_bill_revaluations_date ON pt_currency_bill_revaluations(as_of);
