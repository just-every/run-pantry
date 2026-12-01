-- An already approved revaluation attests that its source bill was fully open
-- on the closing date. Later settlements and reversals still use their own dates.
CREATE TRIGGER pt_currency_revaluation_allocation_date BEFORE INSERT ON pt_allocations
WHEN NEW.target_kind = 'bill' AND EXISTS (
  SELECT 1 FROM pt_currency_documents d
  JOIN pt_currency_bill_revaluations x ON x.document_id = d.id
  WHERE d.kind = 'bill' AND d.target_id = NEW.target_id AND x.as_of >= NEW.allocation_date
)
BEGIN SELECT RAISE(ABORT, 'PANTRY_FX_REVALUATION_SOURCE'); END;

CREATE TRIGGER pt_currency_revaluation_bill_reverse_date BEFORE UPDATE OF reversed_by_id ON pt_journal_entries
WHEN OLD.source_kind = 'bill' AND NEW.reversed_by_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM pt_currency_documents d
  JOIN pt_currency_bill_revaluations x ON x.document_id = d.id
  JOIN pt_journal_entries r ON r.id = NEW.reversed_by_id
  WHERE d.kind = 'bill' AND d.target_id = OLD.source_id AND x.as_of >= r.entry_date
)
BEGIN SELECT RAISE(ABORT, 'PANTRY_FX_REVALUATION_SOURCE'); END;
