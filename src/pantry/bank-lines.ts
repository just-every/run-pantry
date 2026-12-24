import { lineSuggestions, suggestionStats } from './line-suggestions'
// Bank lines across accounts, newest first, as the Transactions screen shows
// them: how each was filed (by a person, by a rule, or not yet), where it came
// from (file or feed), and the feed's pending transactions beside them.
import type { Data } from './core'
import { all } from './db'
import { recordedPaymentCandidates } from './recorded-payments'
import { depositProposals } from './automatch'
import { transferState } from './transfers'

export async function bankLineRecords(db: D1Database, bankLineId?: string) {
  const filter = bankLineId === undefined ? [] : [bankLineId]
  return all(db, `SELECT l.id, l.bank_account_id, l.posted_date, l.amount_cents, l.description, l.payee, l.source, l.statement_id, l.feed_txn_id, l.removed_at, l.rules_off,l.excluded_at,l.excluded_reason,l.excluded_kind,l.excluded_by,l.exclusion_revision,
      b.name AS bank_name, m.id AS match_id, m.rule_id, m.reconciliation_id, m.approved_by, m.automatic, m.payment_id, m.rule_revision, m.rule_snapshot, json_extract(m.rule_snapshot, '$.name') AS rule_name,(SELECT json_extract(a.permission_snapshot,'$.name') FROM pt_agent_actions a WHERE a.match_id=m.id) AS agent_permission_name,
      s.id IS NOT NULL AS expense_eligible, e.revision AS expense_revision, e.customer_id AS expense_customer_id,
      e.project_id AS expense_project_id, e.description AS expense_description, e.markup_bps AS expense_markup_bps,
      e.charge_cents AS expense_charge_cents, il.invoice_id AS expense_invoice_id,
      e.bank_match_id IS m.id AND e.cost_cents = -l.amount_cents AS expense_current
    FROM pt_bank_lines l JOIN pt_bank_accounts b ON b.id = l.bank_account_id
    LEFT JOIN pt_match_bank_lines mb ON mb.bank_line_id = l.id AND mb.active = 1 LEFT JOIN pt_matches m ON m.id = mb.match_id
    LEFT JOIN pt_billable_bank_expenses s ON s.id = l.id
    LEFT JOIN pt_billable_expenses e ON e.bank_line_id = l.id
    LEFT JOIN pt_invoice_lines il ON il.billable_expense_id = e.id
    WHERE (l.removed_at IS NULL OR mb.match_id IS NOT NULL) ${filter.length ? 'AND l.id = ?' : ''}
    ORDER BY l.posted_date DESC, l.id`, ...filter)
}

/** A line excluded as a duplicate is no money the bank moved. One excluded as personal is. */
export const notRepeated = (line: string) => `NOT (${line}.excluded_at IS NOT NULL AND ${line}.excluded_kind = 'duplicate')`

/** CSV lines that an earlier file may already hold in other words, each with the lines it may repeat. They wait until a person
 *  answers, files the line or excludes it; restoring an excluded one asks again. */
export async function possibleRepeats(db: D1Database): Promise<Data[]> {
  const rows = await all(db, `SELECT l.id, l.bank_account_id, l.posted_date, l.amount_cents, l.description, COALESCE(l.exclusion_revision, l.id) AS revision, b.name AS bank_name,
      (SELECT json_group_array(json_object('id', o.id, 'posted_date', o.posted_date, 'amount_cents', o.amount_cents, 'description', o.description)) FROM json_each(a.detail, '$.lines') x JOIN pt_bank_lines o ON o.id = x.value WHERE o.removed_at IS NULL) AS candidates
    FROM pt_audit a JOIN pt_bank_lines l ON l.id = a.subject_id JOIN pt_bank_accounts b ON b.id = l.bank_account_id
    WHERE a.action = 'statement.possible-duplicate' AND l.rules_off = 1 AND l.removed_at IS NULL AND l.excluded_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM pt_match_bank_lines m WHERE m.bank_line_id = l.id AND m.active = 1)
      AND NOT EXISTS (SELECT 1 FROM pt_transfer_halves h WHERE h.bank_line_id = l.id AND h.status IN ('pending', 'exception', 'paired'))
      AND NOT EXISTS (SELECT 1 FROM pt_audit d WHERE d.action = 'feed.duplicate-decide' AND d.subject_id = l.id AND json_extract(d.detail, '$.decision') = 'distinct')
    ORDER BY l.posted_date, l.id`)
  return rows.map(r => ({ ...r, date: r.posted_date, state: 'doubtful', candidates: JSON.parse(r.candidates) }))
}

export async function bankLinesView(db: D1Database): Promise<Data> {
  const lines = await bankLineRecords(db)
  const matches = [...new Set(lines.map(l => l.match_id).filter(Boolean))] as string[]
  // The opening entry holds every account of the old books, so a payment that was on its way at the move names it as a whole.
  const filedTo = new Map<string, string[]>()
  for (let i = 0; i < matches.length; i += 90) {
    const chunk = matches.slice(i, i + 90)
    const rows = await all(db, `SELECT DISTINCT mp.match_id, CASE WHEN e.source_kind = 'opening' THEN 'Opening balances' ELSE a.name END AS name FROM pt_match_postings mp JOIN pt_journal_lines bl ON bl.id = mp.journal_line_id
      JOIN pt_journal_entries e ON e.id = bl.entry_id JOIN pt_journal_lines jl ON jl.entry_id = bl.entry_id AND jl.id <> bl.id JOIN pt_accounts a ON a.id = jl.account_id
      WHERE mp.active = 1 AND mp.match_id IN (${chunk.map(() => '?').join(',')}) ORDER BY name`, ...chunk)
    for (const r of rows) filedTo.set(r.match_id, [...(filedTo.get(r.match_id) ?? []), r.name])
  }
  const pending = await all(db, `SELECT p.feed_txn_id AS id, p.txn_date AS posted_date, p.amount_cents, p.description, p.payee, f.bank_account_id, b.name AS bank_name
    FROM pt_feed_pending p JOIN pt_feed_accounts f ON f.id = p.feed_account_id JOIN pt_bank_accounts b ON b.id = f.bank_account_id ORDER BY p.txn_date DESC, p.feed_txn_id`)
  const transfers = new Map((await transferState(db)).map(t => [t.bank_line_id, t])), repeats = new Set((await possibleRepeats(db)).map(l => l.id))
  return { suggestions: await lineSuggestions(db, lines), suggestionRates: await suggestionStats(db), recordedPayments: await recordedPaymentCandidates(db, lines), depositProposals: await depositProposals(db, lines), lines: lines.map(l => ({ ...l, rule_snapshot: l.rule_snapshot ? JSON.parse(l.rule_snapshot) : null, transfer: transfers.get(l.id) ?? null, may_repeat: repeats.has(l.id), filed_to: l.match_id ? filedTo.get(l.match_id) ?? [] : [] })), pending }
}
