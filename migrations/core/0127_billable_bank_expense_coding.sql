-- A bank line is billed for its entire outflow. Do not offer it when any
-- part of the match was filed outside expense or its separate tax account.
CREATE VIEW pt_billable_bank_expenses AS
SELECT s.*
FROM pt_billable_bank_sources s
JOIN pt_bank_accounts b ON b.id = s.bank_account_id
WHERE NOT EXISTS (
  SELECT 1 FROM pt_match_postings mp
  JOIN pt_journal_lines bank_line ON bank_line.id = mp.journal_line_id
  JOIN pt_journal_lines category_line ON category_line.entry_id = bank_line.entry_id
  JOIN pt_accounts a ON a.id = category_line.account_id
  WHERE mp.match_id = s.match_id AND mp.active = 1
    AND a.id <> b.account_id
    AND (category_line.credit_cents > 0 OR (a.type <> 'expense' AND a.subtype <> 'tax'))
);
