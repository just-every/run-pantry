-- Earlier mappings did not record the underlying account revision or fiscal
-- boundaries. Keep the old code as a reference and require a fresh review.
ALTER TABLE pt_tax_trial_balance_mappings ADD COLUMN fiscal_start_month INTEGER CHECK (fiscal_start_month BETWEEN 1 AND 12);
ALTER TABLE pt_tax_trial_balance_mappings ADD COLUMN account_revision TEXT;
