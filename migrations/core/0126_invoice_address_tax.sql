-- Business-maintained address rules on immutable tax rate versions.
ALTER TABLE pt_tax_codes ADD COLUMN address_city TEXT NOT NULL DEFAULT '';
ALTER TABLE pt_tax_codes ADD COLUMN address_postal TEXT NOT NULL DEFAULT '';
ALTER TABLE pt_tax_codes ADD COLUMN address_street TEXT NOT NULL DEFAULT '';
ALTER TABLE pt_tax_codes ADD COLUMN jurisdictions TEXT CHECK (jurisdictions IS NULL OR json_valid(jurisdictions));
ALTER TABLE pt_tax_codes ADD COLUMN retired_name TEXT;
CREATE INDEX pt_tax_codes_address ON pt_tax_codes(state, address_postal, address_city) WHERE active = 1;

ALTER TABLE pt_invoices ADD COLUMN tax_address TEXT CHECK (tax_address IS NULL OR json_valid(tax_address));
ALTER TABLE pt_invoice_lines ADD COLUMN tax_jurisdictions TEXT CHECK (tax_jurisdictions IS NULL OR json_valid(tax_jurisdictions));
