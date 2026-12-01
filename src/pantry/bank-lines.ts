import { lineSuggestions, suggestionStats } from './line-suggestions'
// Bank lines across accounts, newest first, as the Transactions screen shows
// them: how each was filed (by a person, by a rule, or not yet), where it came
// from (file or feed), and the feed's pending transactions beside them.
import { requireThat, type Data } from './core'
import { all, one } from './db'
import { recordedPaymentCandidates } from './recorded-payments'
import { depositProposals } from './automatch'
import { transferState } from './transfers'

// A match can span statement periods. Look for the exact line and match in
// the completed proof rather than treating the whole match as reconciled.
export const bankLineProof = `SELECT r.id FROM pt_reconciliations r JOIN pt_statements s ON s.id = r.statement_id
  WHERE r.bank_account_id = l.bank_account_id AND l.posted_date BETWEEN s.start_date AND r.end_date
    AND EXISTS (SELECT 1 FROM json_each(r.proof, '$.lines') p
      WHERE json_extract(p.value, '$.id') = l.id AND json_extract(p.value, '$.match') = m.id)
  ORDER BY r.end_date DESC, r.id LIMIT 1`

/** The report reader resolves only the requested bank line within this installation. */
export async function bankLineView(db: D1Database, id: string): Promise<Data> {
  const line = await one(db, `SELECT l.id, l.posted_date, l.description, l.amount_cents, l.reference, l.source, l.removed_at, b.name AS bank,
    CASE WHEN s.id IS NOT NULL THEN json_object('id', s.id, 'name', s.source_name, 'documentId', s.document_id,
      'from', s.start_date, 'to', s.end_date) END AS statement,
    CASE WHEN m.id IS NOT NULL THEN json_object('id', m.id, 'automatic', m.automatic, 'note', m.note, 'approvedBy', m.approved_by,
      'approvedAt', m.approved_at, 'postings', json((SELECT json_group_array(json_object(
        'id', jl.id, 'entryId', e.id, 'number', e.number, 'date', e.entry_date, 'memo', e.memo, 'amount', jl.debit_cents - jl.credit_cents)
        ORDER BY e.entry_date, e.number, jl.id)
        FROM pt_match_postings mp JOIN pt_journal_lines jl ON jl.id = mp.journal_line_id
        JOIN pt_journal_entries e ON e.id = jl.entry_id WHERE mp.match_id = m.id AND mp.active = 1))) END AS match,
    CASE WHEN r.id IS NOT NULL THEN json_object('id', r.id, 'statementId', r.statement_id, 'endDate', r.end_date,
      'completedAt', r.completed_at) END AS reconciliation
    FROM pt_bank_lines l JOIN pt_bank_accounts b ON b.id = l.bank_account_id
    LEFT JOIN pt_statements s ON s.id = l.statement_id
    LEFT JOIN pt_match_bank_lines mb ON mb.bank_line_id = l.id AND mb.active = 1
    LEFT JOIN pt_matches m ON m.id = mb.match_id AND m.status = 'approved'
    LEFT JOIN pt_reconciliations r ON r.id = (${bankLineProof})
    WHERE l.id = ?`, id)
  requireThat(line, 'Bank line not found', 404)
  return { ...line, statement: line.statement && JSON.parse(line.statement), match: line.match && JSON.parse(line.match),
    reconciliation: line.reconciliation && JSON.parse(line.reconciliation) }
}

export async function bankLinesView(db: D1Database): Promise<Data> {
  const lines = await all(db, `SELECT l.id, l.bank_account_id, l.posted_date, l.amount_cents, l.description, l.payee, l.source, l.statement_id, l.feed_txn_id, l.removed_at, l.rules_off,l.excluded_at,l.excluded_reason,l.excluded_kind,l.excluded_by,l.exclusion_revision,
      b.name AS bank_name, m.id AS match_id, m.rule_id, m.reconciliation_id, m.approved_by, m.automatic, m.payment_id, m.rule_revision, m.rule_snapshot, json_extract(m.rule_snapshot, '$.name') AS rule_name,(SELECT json_extract(a.permission_snapshot,'$.name') FROM pt_agent_actions a WHERE a.match_id=m.id) AS agent_permission_name
    FROM pt_bank_lines l JOIN pt_bank_accounts b ON b.id = l.bank_account_id
    LEFT JOIN pt_match_bank_lines mb ON mb.bank_line_id = l.id AND mb.active = 1 LEFT JOIN pt_matches m ON m.id = mb.match_id
    WHERE l.removed_at IS NULL OR mb.match_id IS NOT NULL
    ORDER BY l.posted_date DESC, l.id`)
  const matches = [...new Set(lines.map(l => l.match_id).filter(Boolean))] as string[]
  const filedTo = new Map<string, string[]>()
  for (let i = 0; i < matches.length; i += 90) {
    const chunk = matches.slice(i, i + 90)
    const rows = await all(db, `SELECT DISTINCT mp.match_id, a.name FROM pt_match_postings mp JOIN pt_journal_lines bl ON bl.id = mp.journal_line_id
      JOIN pt_journal_lines jl ON jl.entry_id = bl.entry_id AND jl.id <> bl.id JOIN pt_accounts a ON a.id = jl.account_id
      WHERE mp.active = 1 AND mp.match_id IN (${chunk.map(() => '?').join(',')}) ORDER BY a.name`, ...chunk)
    for (const r of rows) filedTo.set(r.match_id, [...(filedTo.get(r.match_id) ?? []), r.name])
  }
  const pending = await all(db, `SELECT p.feed_txn_id AS id, p.txn_date AS posted_date, p.amount_cents, p.description, p.payee, f.bank_account_id, b.name AS bank_name
    FROM pt_feed_pending p JOIN pt_feed_accounts f ON f.id = p.feed_account_id JOIN pt_bank_accounts b ON b.id = f.bank_account_id ORDER BY p.txn_date DESC, p.feed_txn_id`)
  const transfers = new Map((await transferState(db)).map(t => [t.bank_line_id, t]))
  return { suggestions: await lineSuggestions(db, lines), suggestionRates: await suggestionStats(db), recordedPayments: await recordedPaymentCandidates(db, lines), depositProposals: await depositProposals(db, lines), lines: lines.map(l => ({ ...l, rule_snapshot: l.rule_snapshot ? JSON.parse(l.rule_snapshot) : null, transfer: transfers.get(l.id) ?? null, filed_to: l.match_id ? filedTo.get(l.match_id) ?? [] : [] })), pending }
}
