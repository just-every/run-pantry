-- The workspace currency: a business keeps its books in the currency it chose at set-up (two-decimal ISO 4217
-- code), not only USD. Amounts stay integer cents; no stored amount changes. Rebuilds pt_entity only to widen
-- its currency CHECK; every row and column carries over unchanged, and existing books stay USD. D1 refuses the
-- rename while a trigger names a missing pt_entity, so the two adjusting-entry triggers that read it are set
-- aside around the rebuild and recreated exactly as 0046 wrote them.
DROP TRIGGER pt_entries_adjusting_insert;
DROP TRIGGER pt_entries_adjusting_update;

CREATE TABLE pt_entity_next (
 id INTEGER PRIMARY KEY CHECK (id = 1),
 legal_name TEXT NOT NULL,
 entity_type TEXT NOT NULL,
 state TEXT NOT NULL,
 currency TEXT NOT NULL DEFAULT 'USD' CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]'),
 fiscal_year_start INTEGER NOT NULL CHECK (fiscal_year_start BETWEEN 1 AND 12),
 book_basis TEXT NOT NULL DEFAULT 'accrual' CHECK (book_basis = 'accrual'),
 tax_method TEXT NOT NULL CHECK (tax_method IN ('cash', 'accrual', 'undeclared')),
 policies TEXT NOT NULL DEFAULT '',
 books_start TEXT NOT NULL,
 revision TEXT NOT NULL,
 updated_by TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
INSERT INTO pt_entity_next (id, legal_name, entity_type, state, currency, fiscal_year_start, book_basis, tax_method, policies, books_start, revision, updated_by, updated_at)
 SELECT id, legal_name, entity_type, state, currency, fiscal_year_start, book_basis, tax_method, policies, books_start, revision, updated_by, updated_at FROM pt_entity;
DROP TABLE pt_entity;
ALTER TABLE pt_entity_next RENAME TO pt_entity;

CREATE TRIGGER pt_entries_adjusting_insert BEFORE INSERT ON pt_journal_entries
WHEN NEW.adjusting = 1
BEGIN
 SELECT RAISE(ABORT, 'PANTRY_ADJUSTING_YEAR_END') WHERE
  NEW.source_kind <> 'manual'
  OR NEW.entry_date IS NOT date(NEW.entry_date, 'start of month', '+1 month', '-1 day')
  OR CAST(strftime('%m', date(NEW.entry_date, '+1 day')) AS INTEGER)
     IS NOT (SELECT fiscal_year_start FROM pt_entity WHERE id = 1);
END;

CREATE TRIGGER pt_entries_adjusting_update BEFORE UPDATE ON pt_journal_entries
WHEN NEW.adjusting = 1 AND OLD.status = 'draft'
BEGIN
 SELECT RAISE(ABORT, 'PANTRY_ADJUSTING_YEAR_END') WHERE
  NEW.source_kind <> 'manual'
  OR NEW.entry_date IS NOT date(NEW.entry_date, 'start of month', '+1 month', '-1 day')
  OR CAST(strftime('%m', date(NEW.entry_date, '+1 day')) AS INTEGER)
     IS NOT (SELECT fiscal_year_start FROM pt_entity WHERE id = 1);
END;
