-- SQLite cannot alter the old currency CHECK in place. The adjusting-entry
-- triggers read pt_entity and must be detached while its name is absent.
DROP TRIGGER pt_entries_adjusting_insert;
DROP TRIGGER pt_entries_adjusting_update;

CREATE TABLE pt_entity_regional (
 id INTEGER PRIMARY KEY CHECK (id = 1),
 legal_name TEXT NOT NULL,
 entity_type TEXT NOT NULL,
 state TEXT NOT NULL,
 currency TEXT NOT NULL DEFAULT 'USD' CHECK (currency IN ('USD', 'AUD')),
 fiscal_year_start INTEGER NOT NULL CHECK (fiscal_year_start BETWEEN 1 AND 12),
 book_basis TEXT NOT NULL DEFAULT 'accrual' CHECK (book_basis = 'accrual'),
 tax_method TEXT NOT NULL CHECK (tax_method IN ('cash', 'accrual', 'undeclared')),
 policies TEXT NOT NULL DEFAULT '',
 books_start TEXT NOT NULL,
 revision TEXT NOT NULL,
 updated_by TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 address_country TEXT NOT NULL DEFAULT 'US' CHECK (address_country IN ('US', 'AU')),
 tax_profile TEXT NOT NULL DEFAULT 'us-sales-tax' CHECK (tax_profile IN ('us-sales-tax', 'au-gst', 'none'))
);

INSERT INTO pt_entity_regional (id, legal_name, entity_type, state, currency, fiscal_year_start, book_basis, tax_method, policies, books_start, revision, updated_by, updated_at)
SELECT id, legal_name, entity_type, state, currency, fiscal_year_start, book_basis, tax_method, policies, books_start, revision, updated_by, updated_at FROM pt_entity;

DROP TABLE pt_entity;
ALTER TABLE pt_entity_regional RENAME TO pt_entity;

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
