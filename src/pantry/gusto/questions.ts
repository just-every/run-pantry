// A payroll that waits for a person. While Pantry holds one, somebody may post it by
// hand. Pantry names such entries and asks; it never posts the wages again on a guess.
import { pantry } from '../access'
import { moneyText, type Data } from '../core'
import { all, guard, type Sql } from '../db'

const WHERE = 'Settings › Payroll (Gusto)'
const reversed = '(SELECT reversed_by_id FROM pt_journal_entries WHERE id = p.entry_id)'

/** Posted entries near a payroll's pay date that no other payroll uses and that may record it.
 *  Work held for a locked month is dated later, so the days after count further. `alike` has the payroll's own amounts. */
export async function handEntries(db: D1Database, g: Data, p: Data): Promise<Data[]> {
  const rows = await all(db, `SELECT * FROM (SELECT e.id, e.number, e.entry_date AS date, e.memo,
      SUM(CASE WHEN l.account_id = ?1 THEN l.debit_cents - l.credit_cents ELSE 0 END) AS wages,
      SUM(CASE WHEN a.type = 'expense' THEN l.debit_cents - l.credit_cents ELSE 0 END) AS cost,
      SUM(CASE WHEN l.account_id = b.account_id THEN l.credit_cents - l.debit_cents ELSE 0 END) AS paid
    FROM pt_journal_entries e JOIN pt_journal_lines l ON l.entry_id = e.id JOIN pt_accounts a ON a.id = l.account_id
    LEFT JOIN pt_bank_accounts b ON b.id = ?2
    WHERE e.status = 'posted' AND e.reversed_by_id IS NULL AND (e.id = ?6 OR e.source_kind IN ('manual', 'bank') AND e.prepared_by <> ?3
      AND e.entry_date BETWEEN date(?4, '-5 days') AND date(?4, '+45 days')
      AND NOT EXISTS (SELECT 1 FROM pt_gusto_payrolls x WHERE x.entry_id = e.id AND x.uuid <> ?5))
    GROUP BY e.id) ORDER BY abs(julianday(date) - julianday(?4)), number`,
  g.wages_account_id, g.bank_account_id, pantry('gusto').email, p.check_date, p.uuid, p.entry_id ?? null)
  const is = (n: number, ...amounts: number[]) => n > 0 && amounts.includes(n)
  return rows.map((e): Data => ({ ...e, alike: is(e.wages, p.gross_cents) || is(e.cost, p.gross_cents, p.gross_cents + p.employer_tax_cents) || is(e.paid, p.debit_cents, p.net_cents, p.gross_cents) }))
    .filter(e => e.alike || e.wages > 0 || e.id === p.entry_id).sort((a, b) => Number(b.alike) - Number(a.alike)).slice(0, 20)
}

export const mayRecord = (entries: Data[]) => `May already be in the books: ${entries.map(e => `entry ${e.number} of ${e.date}`).join('; ')}. Say under ${WHERE} which entry records it, or post it there`

const FIGURES = [['gross_cents', 'gross pay'], ['employer_tax_cents', 'employer taxes'], ['withheld_cents', 'withheld'], ['net_cents', 'net pay'], ['debit_cents', 'bank debit']] as const
/** What Gusto says now about a posted payroll, beside what was posted, or '' while they agree. */
export function changedSince(posted: Data, current: Data) {
  const said = [...posted.check_date === current.check_date ? [] : [`pay date ${current.check_date}, posted ${posted.check_date}`],
    ...FIGURES.filter(([key]) => posted[key] !== current[key]).map(([key, name]) => `${name} ${moneyText(current[key])}, posted ${moneyText(posted[key])}`)]
  return said.length ? `Gusto changed this payroll after it was posted: ${said.join('; ')}. Entry ${posted.entry_number} stays as it is. If Gusto is right, reverse entry ${posted.entry_number}, then post the payroll again under ${WHERE}. If the books are right already, choose the entry that records it there` : ''
}
const GONE = 'Gusto no longer lists this payroll'
export const goneSince = (posted: Data) => `${GONE}. Entry ${posted.entry_number} still records it: gross pay ${moneyText(posted.gross_cents)}, bank debit ${moneyText(posted.debit_cents)}. If the payroll was cancelled, reverse entry ${posted.entry_number}. If it was paid, keep the entry under ${WHERE}`
/** Gusto dropped it and its entry was reversed: nothing is left to do. */
export const cancelled = `(p.reason LIKE '${GONE}%' AND ${reversed} IS NOT NULL)`

/** Whether a person said that this payroll's entry records it. Theirs need not split the amounts as Pantry does. */
export const namedEntry = "EXISTS (SELECT 1 FROM pt_audit d WHERE d.action = 'gusto.payroll-decide' AND d.subject_kind = 'gusto-payroll' AND d.subject_id = p.uuid AND json_extract(d.detail, '$.entryId') = p.entry_id)"

/** The entry an answer names still stands and records no other payroll. */
export const entryFree = (entryId: string, uuid: string): Sql =>
  guard("EXISTS (SELECT 1 FROM pt_journal_entries WHERE id = ? AND status = 'posted' AND reversed_by_id IS NULL) AND NOT EXISTS (SELECT 1 FROM pt_gusto_payrolls WHERE entry_id = ? AND uuid <> ?)", entryId, entryId, uuid)

/** Payrolls that wait for an answer, each with its `question`; `live` when an entry still records it. Reversing that entry asks again. */
export async function payrollQuestions(db: D1Database): Promise<Data[]> {
  const rows = await all(db, `SELECT p.*, e.number AS entry_number, p.status = 'booked' AND ${reversed} IS NULL AS live FROM pt_gusto_payrolls p LEFT JOIN pt_journal_entries e ON e.id = p.entry_id
    WHERE (p.status = 'held' OR p.reason <> '' OR ${reversed} IS NOT NULL) AND NOT ${cancelled} ORDER BY p.check_date, p.uuid`)
  return rows.map(p => ({ ...p, question: p.status === 'held' || p.live ? p.reason
    : `Entry ${p.entry_number}, which recorded this payroll, was reversed. Say under ${WHERE} which entry records it now, or post it there` }))
}
