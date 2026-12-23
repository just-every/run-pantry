// Does the money in the books equal the bank's own balance? The billing tool and
// the books can agree on every sale while a bank line nobody entered leaves the
// month wrong, so whoever asks about a month hears this too. Nothing here writes.
import type { Data } from './core'
import { bankDay } from './cutover/opening-bank'
import { all } from './db'
import { statementAccounts } from './missing-costs'

export type BankPosition = {
  bankAccountId: string; name: string; last4: string
  /** The last day a statement covers by the day asked about. Null when no statement is loaded. */
  statementEnd: string | null
  /** The bank's balance less the books' on that day: above zero, the books hold less than the bank. */
  difference: number | null
  linesNotInBooks: { count: number; amount: number }
}
export type BankStanding = { agrees: boolean | null; accounts: BankPosition[]; message: string }

const money = (cents: number) => (Math.abs(cents) / 100).toFixed(2)
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : one + 's'}`

function says(a: BankPosition, to: string, proven: boolean) {
  const name = `${a.name} …${a.last4}`
  if (!a.statementEnd) return `${name} has no statement up to ${to}, so nothing shows whether its balance is right.`
  const lines = a.linesNotInBooks, out = []
  if (a.difference && proven) out.push(`${name} is reconciled to ${a.statementEnd}. The books hold ${money(a.difference)} ${a.difference > 0 ? 'less' : 'more'} than the bank for entries that were not on a statement by then, such as checks on their way.`)
  else if (a.difference) out.push(`On ${a.statementEnd} the books hold ${money(a.difference)} ${a.difference > 0 ? 'less' : 'more'} than the bank in ${name}.`)
  if (lines.count) out.push(`${a.difference ? '' : name + ': '}${plural(lines.count, 'statement line')} not in the books, ${money(lines.amount)} ${lines.amount < 0 ? 'out' : 'in'} on balance.`)
  if (a.difference && !proven && a.difference !== lines.amount) out.push(`${lines.count ? 'The rest is' : 'It is'} money entered here that the statement does not show, such as a payment on its way or one entered twice, or a wrong opening balance.`)
  if (a.statementEnd < to) out.push(`${out.length ? 'It' : name} has no statement after ${a.statementEnd}.`)
  return out.join(' ')
}

/** Every bank and card account against its latest statement by a day. `agrees` is null when nothing differs but a statement is missing.
 * A completed reconciliation has shown what was still on its way, so that difference is none as long as the books of that day stand. */
export async function bankStanding(db: D1Database, to: string): Promise<BankStanding | null> {
  const accounts = (await statementAccounts(db)).filter(a => a.opening_date <= to)
  if (!accounts.length) return null
  const rows = await all(db, `SELECT b.id, s.end_date, s.closing_cents, (SELECT COALESCE(SUM(l.debit_cents - l.credit_cents), 0) FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id
        WHERE e.status = 'posted' AND l.account_id = b.account_id AND ${bankDay} <= s.end_date) AS books,
      (SELECT book_cents FROM pt_reconciliations WHERE statement_id = s.id) AS proven, waiting.n AS count, waiting.amount
    FROM pt_bank_accounts b JOIN pt_statements s ON s.id = (SELECT id FROM pt_statements WHERE bank_account_id = b.id AND end_date <= ?1 ORDER BY end_date DESC, id DESC LIMIT 1)
    LEFT JOIN (SELECT x.bank_account_id, COUNT(*) AS n, SUM(x.amount_cents) AS amount FROM pt_bank_lines x WHERE x.removed_at IS NULL AND x.excluded_at IS NULL
      AND x.posted_date <= (SELECT MAX(end_date) FROM pt_statements WHERE bank_account_id = x.bank_account_id AND end_date <= ?1)
      AND NOT EXISTS (SELECT 1 FROM pt_match_bank_lines m WHERE m.bank_line_id = x.id AND m.active = 1) GROUP BY x.bank_account_id) waiting ON waiting.bank_account_id = b.id
    WHERE b.id IN (SELECT value FROM json_each(?2))`, to, JSON.stringify(accounts.map(a => a.id)))
  // A signed move opened each account from its last reconciled statement, so that one stands until Pantry has its own.
  rows.push(...await all(db, `SELECT b.id, b.opening_date AS end_date, b.opening_cents AS closing_cents, (SELECT COALESCE(SUM(l.debit_cents - l.credit_cents), 0) FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id
        WHERE e.status = 'posted' AND l.account_id = b.account_id AND ${bankDay} <= b.opening_date) AS books
    FROM pt_bank_accounts b WHERE b.id IN (SELECT value FROM json_each(?1)) AND EXISTS (SELECT 1 FROM pt_cutovers c WHERE c.status = 'accepted' AND c.cutover_date >= b.opening_date)`,
    JSON.stringify(accounts.filter(a => !rows.some(r => r.id === a.id)).map(a => a.id))))
  const positions = accounts.map((a: Data): BankPosition => {
    const row = rows.find(r => r.id === a.id)
    return { bankAccountId: a.id, name: a.name, last4: a.number_last4, statementEnd: row?.end_date ?? null, difference: row ? row.closing_cents - row.books : null,
      linesNotInBooks: { count: row?.count ?? 0, amount: row?.amount ?? 0 } }
  })
  const proven = new Set(rows.filter(r => r.proven === r.books).map(r => r.id))
  const off = positions.some(p => p.difference && !proven.has(p.bankAccountId) || p.linesNotInBooks.count), whole = positions.every(p => p.statementEnd === to)
  const message = positions.map(p => says(p, to, proven.has(p.bankAccountId))).filter(Boolean).join(' ')
  return { agrees: off ? false : whole ? true : null, accounts: positions,
    message: message ? `${message}${off ? ' The month is not right yet: pantry.match.record with the statementId and pantry.costs.inspect show what is missing.' : ''}` : 'The books hold what the bank says in every account.' }
}
