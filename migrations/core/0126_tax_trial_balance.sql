CREATE TABLE pt_tax_trial_balance_mappings (
  fiscal_year INTEGER NOT NULL CHECK (fiscal_year BETWEEN 2000 AND 9998),
  account_id TEXT NOT NULL REFERENCES pt_accounts(id),
  tax_code TEXT CHECK (tax_code IS NULL OR tax_code GLOB '[0-9][0-9][0-9]'),
  revision TEXT NOT NULL,
  PRIMARY KEY (fiscal_year, account_id)
);
