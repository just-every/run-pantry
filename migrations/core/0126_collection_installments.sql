ALTER TABLE pt_collection_cases ADD COLUMN installment_proposal TEXT
  CHECK (installment_proposal IS NULL OR json_valid(installment_proposal));
