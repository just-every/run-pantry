CREATE TABLE pt_receipt_cardholders (
 bank_account_id TEXT PRIMARY KEY REFERENCES pt_bank_accounts(id),
 email TEXT NOT NULL,
 consented_by TEXT NOT NULL,
 consented_at TEXT NOT NULL,
 revision TEXT NOT NULL
);

ALTER TABLE pt_books_agent ADD COLUMN receipt_reminder_days INTEGER NOT NULL DEFAULT 7
 CHECK (receipt_reminder_days BETWEEN 1 AND 90);
ALTER TABLE pt_questions ADD COLUMN receipt_card_revision TEXT;
ALTER TABLE pt_questions ADD COLUMN receipt_card_attempted_at TEXT;
ALTER TABLE pt_questions ADD COLUMN receipt_card_replied_at TEXT;
