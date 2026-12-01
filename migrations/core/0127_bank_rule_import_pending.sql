-- Pending imports can be enabled by the owner. Retired rules stay retired.
ALTER TABLE pt_bank_rules ADD COLUMN import_pending INTEGER NOT NULL DEFAULT 0
  CHECK (import_pending IN (0, 1) AND (import_pending = 0 OR (active = 0 AND import_source IS NOT NULL)));

UPDATE pt_bank_rules SET import_pending = 1
WHERE import_source IS NOT NULL AND active = 0 AND id NOT IN (
  SELECT subject_id FROM pt_audit WHERE subject_kind = 'bank-rule' AND action = 'bank-rule.retire'
);
