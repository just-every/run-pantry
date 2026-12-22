import { all } from './db'

// A manual match need not name a payment. Follow its active posting on the same bank account.
export const matchedPostings = `
  FROM pt_journal_lines j
  JOIN pt_bank_accounts b ON b.account_id = j.account_id
  JOIN pt_match_postings mp ON mp.journal_line_id = j.id AND mp.active = 1
  JOIN pt_matches m ON m.id = mp.match_id AND m.bank_account_id = b.id AND m.status = 'approved'
  JOIN pt_match_bank_lines mb ON mb.match_id = m.id AND mb.active = 1
  JOIN pt_bank_lines l ON l.id = mb.bank_line_id AND l.bank_account_id = b.id`

// Discovery and direct reads must agree on which credits have actually been refunded.
export function creditRefunds(db: D1Database, key?: 'invoice_id' | 'id' | 'source_id', id?: string) {
  return all(db, `SELECT r.id, r.invoice_id, r.refund_date, r.amount_cents, r.status, r.method, r.journal_id, r.bank_account_id,
      c.id AS credit_id, c.number AS credit_number
    FROM pt_customer_refunds r
    JOIN pt_invoices c ON c.id = r.source_id AND c.kind = 'credit' AND c.credit_for = r.invoice_id
    JOIN pt_journal_entries e ON e.id = r.journal_id AND e.status = 'posted' AND e.reversed_by_id IS NULL
    WHERE ${key ? `r.${key} = ? AND` : ''} r.source_kind = 'credit' AND r.status = 'succeeded'
      AND c.status = 'issued' AND c.early_reversal_id IS NULL
    ORDER BY r.refund_date, r.id`, ...(key ? [id] : []))
}

// Only expense deductions created by the approved deposit match are fee evidence.
// Group split bank postings per entry and line so a shared fee is counted once.
export function depositFees(db: D1Database, key?: 'line' | 'entry', id?: string) {
  return all(db, `SELECT e.id, e.number, e.entry_date, expense.account_id, l.id AS bank_line_id,
      SUM(j.credit_cents - j.debit_cents) AS amount_cents
    ${matchedPostings}
    JOIN pt_match_created_entries x ON x.match_id = m.id AND x.entry_id = j.entry_id AND x.payment_id IS NULL
    JOIN pt_journal_entries e ON e.id = x.entry_id AND e.source_kind = 'bank' AND e.status = 'posted' AND e.reversed_by_id IS NULL
    JOIN pt_journal_lines expense ON expense.entry_id = e.id AND expense.debit_cents > 0
    JOIN pt_accounts a ON a.id = expense.account_id AND a.type = 'expense'
    WHERE l.amount_cents > 0 ${key ? `AND ${key === 'line' ? 'l.id' : 'e.id'} = ?` : ''}
    GROUP BY e.id, l.id HAVING SUM(j.credit_cents - j.debit_cents) > 0
    ORDER BY e.entry_date, e.id, l.posted_date, l.id`, ...(key ? [id] : []))
}
