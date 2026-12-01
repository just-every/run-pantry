ALTER TABLE pt_receipt_cardholders ADD COLUMN active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1));
