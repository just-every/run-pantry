-- The tax a journal line books: its code, the side it counts on and the amount
-- before tax it belongs to. NULL is a line that says nothing about tax, so a
-- line posted before this keeps its meaning.
ALTER TABLE pt_journal_lines ADD COLUMN tax_code TEXT REFERENCES pt_tax_codes(id);
ALTER TABLE pt_journal_lines ADD COLUMN tax_side TEXT CHECK (tax_side IS NULL OR tax_side IN ('sales', 'purchases'));
ALTER TABLE pt_journal_lines ADD COLUMN tax_net_cents INTEGER CHECK ((tax_code IS NULL) = (tax_side IS NULL) AND (tax_code IS NULL) = (tax_net_cents IS NULL) AND (tax_net_cents IS NULL OR tax_net_cents > 0));
