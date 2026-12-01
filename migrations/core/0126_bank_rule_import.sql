-- Source provenance travels with the native rule and its frozen filing snapshots.
ALTER TABLE pt_bank_rules ADD COLUMN import_source TEXT CHECK (import_source IS NULL OR json_valid(import_source));
