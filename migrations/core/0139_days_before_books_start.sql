-- A lock covers the days a month counts. A day before the books start is part of
-- their first month: an entry there moves the opening balances, and with them
-- every month after. Every test of a day against a lock reads this view.
CREATE VIEW pt_locked_days AS
SELECT p.id, p.start_date AS month_start, p.end_date, p.locked_by, p.locked_at, p.revision,
 CASE WHEN e.books_start BETWEEN p.start_date AND p.end_date THEN '0001-01-01' ELSE p.start_date END AS start_date
FROM pt_periods p LEFT JOIN pt_entity e ON e.id = 1
WHERE p.status = 'locked';

-- The two triggers of 0014, with the lock read from the view.
DROP TRIGGER pt_entries_post;
CREATE TRIGGER pt_entries_post BEFORE UPDATE OF status ON pt_journal_entries
WHEN OLD.status = 'draft' AND NEW.status = 'posted'
BEGIN
 SELECT RAISE(ABORT, 'PANTRY_UNBALANCED') WHERE
  (SELECT COUNT(*) FROM pt_journal_lines WHERE entry_id = NEW.id) < 2
  OR (SELECT SUM(debit_cents) FROM pt_journal_lines WHERE entry_id = NEW.id) <> (SELECT SUM(credit_cents) FROM pt_journal_lines WHERE entry_id = NEW.id)
  OR (SELECT SUM(debit_cents) FROM pt_journal_lines WHERE entry_id = NEW.id) <= 0;
 SELECT RAISE(ABORT, 'PANTRY_PERIOD_LOCKED') WHERE EXISTS (
  SELECT 1 FROM pt_locked_days WHERE NEW.entry_date BETWEEN start_date AND end_date);
END;
DROP TRIGGER pt_entries_draft_locked;
CREATE TRIGGER pt_entries_draft_locked BEFORE INSERT ON pt_journal_entries
WHEN EXISTS (SELECT 1 FROM pt_locked_days WHERE NEW.entry_date BETWEEN start_date AND end_date)
BEGIN SELECT RAISE(ABORT, 'PANTRY_PERIOD_LOCKED'); END;
