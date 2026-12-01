-- Earlier recommendations approved manual preparation only. A new review
-- identifies the local approver and the last journal posted before approval.
ALTER TABLE pt_learned_recognition ADD COLUMN draft_approval_operator_id TEXT;
ALTER TABLE pt_learned_recognition ADD COLUMN draft_approval_journal_number INTEGER;
