import { ToolRefusal } from '../../modules/agent-door/index.ts'
import { bankStanding } from '../bank-standing'
import { date, type Data } from '../core'
import { all } from '../db'
import { balances as ledgerBalances, trialBalanceTotals } from '../reports'
import { requireEntity } from '../settings'
import { waitingMove } from './move-waiting'
import { missingGrants } from './read-grants'
import { day, id, readTool, schema } from './tools'

const PAGE = 200
const chart = { scope: 'books:inspect', for: 'account names and IDs, accounts at zero and which accounts are banks' }
const statement = { scope: 'statements:read', for: 'the latest statement of each bank account' }
const reconciled = { scope: 'reconciliations:read', for: 'the day each bank account is reconciled through' }

/** The latest statement and completed reconciliation of each bank account on a date, by ledger account. */
async function bankPositions(db: D1Database, asOf: string, granted: readonly string[]) {
  const rows = await all(db, `SELECT b.id, b.account_id, s.id AS statement, s.start_date, s.end_date, s.closing_cents,
      (SELECT max(r.end_date) FROM pt_reconciliations r WHERE r.bank_account_id=b.id AND r.end_date<=?) AS through
    FROM pt_bank_accounts b LEFT JOIN pt_statements s ON s.id=(SELECT id FROM pt_statements
      WHERE bank_account_id=b.id AND end_date<=? ORDER BY end_date DESC, id DESC LIMIT 1)`, asOf, asOf)
  const standing = granted.includes(statement.scope) ? await bankStanding(db, asOf) : null
  return new Map(rows.map(r => [r.account_id, { id: r.id,
    ...(granted.includes(statement.scope) ? { statement: r.statement ? { id: r.statement, start: r.start_date, end: r.end_date, closing: r.closing_cents, difference: standing?.accounts.find(a => a.bankAccountId === r.id)?.difference ?? null } : null } : {}),
    ...(granted.includes(reconciled.scope) ? { reconciledThrough: r.through } : {}) }]))
}

export const balances = readTool({
  name: 'balances.inspect', scope: 'reports:inspect', clause: 'PAN-12', title: 'Read every account balance',
  description: `Read the balance of every ledger account at the end of a day in one call, straight from the trial balance. balance is debits less credits in book currency minor units, so assets and expenses are normally positive and liabilities, equity and income negative. debit and credit are the trial balance totals of the whole chart. Basis is accrual unless you ask for cash. The receivable account is what customers owe after money held for them; pantry.receivables.aging gives both sums. With books:inspect each account has its name and ID, accounts at zero are listed too and bank accounts have a bank entry. With statements:read that shows the latest statement ending by then, whose closing has the same sign as balance and whose difference is that closing less the books on the statement’s last day, and with reconciliations:read the day it is reconciled through. A chart over ${PAGE} accounts comes in pages: while next is present, call again with after set to it.`,
  input: schema({ asOf: day, basis: { enum: ['accrual', 'cash'] }, after: { ...id, description: 'next from the page before' } }, ['asOf']),
}, async (b, { db, scopes: granted }) => {
  const { book_currency: currency } = await requireEntity(db)
  const asOf = date(b.asOf), basis = b.basis ?? 'accrual', named = granted.includes(chart.scope)
  const rows = (await ledgerBalances(db, asOf, undefined, basis)).filter(r => named || r.net !== 0)
  const totals = trialBalanceTotals(rows)
  const from = b.after === undefined ? 0 : rows.findIndex(r => r.code === b.after) + 1
  if (b.after !== undefined && !from) throw new ToolRefusal('page_unavailable', 'No page follows that value.', { next: 'The chart may have changed. Start again without after.' })
  const page = rows.slice(from, from + PAGE)
  const active = new Set((await all(db, 'SELECT id FROM pt_accounts WHERE active=1')).map(a => a.id))
  const banks = named ? await bankPositions(db, asOf, granted) : new Map<string, Data>()
  const accounts = page.map(({ id, code, name, type, subtype, net }) => ({ code, type, balance: net,
    ...(named ? { id, name, subtype, ...(active.has(id) ? {} : { active: false }), ...(banks.has(id) ? { bank: banks.get(id) } : {}) } : {}) }))
  return { count: accounts.length, result: { asOf, basis, currency, unit: 'minor', accounts, accountCount: rows.length,
    debit: totals.debit, credit: totals.credit, balanced: totals.balanced, ...await waitingMove(db),
    ...(from + PAGE < rows.length ? { next: page.at(-1)!.code } : {}), ...missingGrants(granted, [chart, statement, reconciled]) } }
})
