-- VAT and GST. A code without a country is a US state sales tax code, as before.
-- A reverse-charge code charges the customer nothing (rate_milli_percent stays 0)
-- and keeps the rate the business accounts for itself on purchases separately.
ALTER TABLE pt_tax_codes ADD COLUMN country TEXT CHECK (country IS NULL OR country GLOB '[A-Z][A-Z]');
ALTER TABLE pt_tax_codes ADD COLUMN tax_name TEXT CHECK (tax_name IS NULL OR tax_name IN ('VAT', 'GST'));
ALTER TABLE pt_tax_codes ADD COLUMN treatment TEXT CHECK (treatment IS NULL OR treatment IN ('standard', 'reduced', 'zero', 'exempt', 'reverse-charge'));
ALTER TABLE pt_tax_codes ADD COLUMN reverse_rate_milli_percent INTEGER NOT NULL DEFAULT 0 CHECK (reverse_rate_milli_percent BETWEEN 0 AND 30000);

-- What a purchase line is for tax. 'net' is a cost whose tax has its own 'tax'
-- line; 'reverse' is a cost whose tax the business accounts for itself. NULL is
-- a line recorded without VAT or GST.
ALTER TABLE pt_bill_lines ADD COLUMN tax_code TEXT REFERENCES pt_tax_codes(id);
ALTER TABLE pt_bill_lines ADD COLUMN tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0);
ALTER TABLE pt_bill_lines ADD COLUMN tax_role TEXT CHECK (tax_role IS NULL OR tax_role IN ('net', 'reverse', 'tax'));

-- Tax the business reclaims is not a cost to bill on to a customer.
DROP VIEW pt_billable_bill_sources;
CREATE VIEW pt_billable_bill_sources AS
SELECT l.id, l.amount_cents AS cost_cents
FROM pt_bill_lines l
JOIN pt_bills b ON b.id = l.bill_id AND b.status = 'posted' AND b.opening = 0
JOIN pt_journal_entries j ON j.id = b.journal_id AND j.reversed_by_id IS NULL
WHERE l.tax_role IS NOT 'tax';
