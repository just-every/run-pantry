-- The workspace currency: a business keeps its books in the currency it chose at set-up (a two-decimal ISO 4217
-- code), not only USD. Amounts stay integer cents; no stored amount changes, and existing books stay USD.
-- Additive only, so archives made before this migration still import: 0014's pt_entity.currency keeps its
-- CHECK (currency = 'USD'), since widening a CHECK would need a table rebuild. book_currency is the workspace
-- currency the application reads and writes.
ALTER TABLE pt_entity ADD COLUMN book_currency TEXT NOT NULL DEFAULT 'USD' CHECK (length(book_currency) = 3 AND book_currency GLOB '[A-Z][A-Z][A-Z]');
