// Settles one payout line a reference could not: against the sale, credit or
// bill it belongs to, with any difference on a named account, or against an
// account alone. A dispute the company lost is settled the same way.
import { authority, who } from '../access'
import type { Command } from '../context'
import { date, requireThat, type Data } from '../core'
import { assertOpen, audit, one, run, type Sql } from '../db'
import { sendingSettings } from '../delivery'
import { planningReads } from '../planning-reads'
import { businessDay } from '../time-zone'
import { clearingAccounts } from './accounts'
import { Books, type Target } from './match'
import { calendar, clearingEntry, closeDispute, lineRow, postTarget, undoDifference } from './post'
import { plain, type LineType, type PayoutLine } from './shape'
import { payoutView } from './view'

async function waitingLine(db: D1Database, lineId: string) {
  const row = await one(db, `SELECT i.*, e.reversed_by_id, e.source_id AS dispute_sale, p.arrival_date, undo.entry_date AS reversed_on FROM pt_stripe_clearing_items i LEFT JOIN pt_journal_entries e ON e.id = i.entry_id LEFT JOIN pt_journal_entries undo ON undo.id = e.reversed_by_id
 LEFT JOIN pt_stripe_payouts p ON p.id = i.payout_id WHERE i.id = ? AND i.account_id LIKE 'payouts:%'`, lineId)
  requireThat(row, 'Payout line not found', 404)
  const lost = row.type === 'dispute' && row.status === 'posted' && !row.reversed_by_id
  return { row, lost, settled: !lost && row.status !== 'held' && !row.reversed_by_id }
}

/** What the line settles and the difference left for the account. */
async function decision(db: D1Database, b: Data) {
  const { row, lost, settled } = await waitingLine(db, b.lineId), amount = Math.abs(row.amount_cents), account = b.accountId ?? null
  requireThat([b.invoiceId, b.creditId, b.billId].filter(Boolean).length <= 1 && (b.invoiceId || b.creditId || b.billId || account), 'Name one invoice, credit or bill, or an account')
  if (settled) return { row, lost, settled, target: null, difference: 0, account }
  if (account) requireThat(await one(db, "SELECT 1 FROM pt_accounts WHERE id = ? AND active = 1 AND subtype NOT IN ('bank', 'receivable', 'payable')", account), 'Settle to an income, expense or other account: choose an active income or expense account')
  const books = await Books.read(db, [], { invoices: [b.invoiceId, row.dispute_sale].filter(Boolean), credits: b.creditId ? [b.creditId] : [], bills: b.billId ? [b.billId] : [] })
  // With an account, the record settles in full and the rest is the difference.
  const share = (open: number, what: string) => {
    requireThat(open > 0, `${what} has nothing open`, 409)
    requireThat(account || amount <= open, `${what} has ${plain(open)} open`, 409)
    return account ? open : amount
  }
  const into = row.amount_cents > 0
  let target: Target | null = null
  if (b.invoiceId) {
    const sale = books.sales.get(b.invoiceId)
    requireThat(sale && into, 'Choose an issued invoice for money received', 409)
    const part = share(sale.open + sale.credited, sale.number)
    target = { kind: 'sale', sale, apply: Math.min(part, sale.open), amount: part }
  } else if (b.creditId) {
    const credit = books.credits.find(c => c.id === b.creditId), sale = credit && books.sales.get(credit.invoiceId)
    requireThat(credit && sale && !into && (!lost || sale.id === row.dispute_sale), lost ? 'Choose a credit of the disputed sale' : 'Choose an issued credit for money sent back', 409)
    const part = share(credit.available, credit.number)
    requireThat(part <= sale.returnable, `The money received for ${sale.number} is less than this refund`, 409)
    target = { kind: 'refund', sale, source: { kind: 'credit', id: credit.id, number: credit.number, date: credit.date }, amount: part }
  } else if (b.billId) {
    const bill = books.bills.find(x => x.id === b.billId)
    requireThat(bill && !into && row.type !== 'dispute', 'Choose a posted bill for money the processor took', 409)
    target = { kind: 'bill', bill, amount: share(bill.open, bill.number) }
  }
  return { row, lost, settled, target, difference: row.amount_cents - (target ? into ? target.amount : -target.amount : 0), account }
}

export const resolveLine: Command = { need: 'post', async run(c, b) {
  const db = planningReads(c.db), { row, lost, settled, target, difference, account } = await decision(db, b), view = () => payoutView(c.db, row.payout_id)
  if (settled) return { ...await view(), existing: true }
  const reading = { ...c, db }, provider = row.account_id.slice('payouts:'.length), today = businessDay((await sendingSettings(db)).time_zone)
  const days = await calendar(db, [row.arrival_date ?? row.event_date, today]), earliest = [row.event_date, row.reversed_on ?? ''].sort().at(-1)!, on = b.date ? date(b.date) : days.on(earliest)
  requireThat(on >= earliest, 'Date this on or after the payout line')
  await assertOpen(db, on)
  const { statements: opened, ...clearing } = await clearingAccounts(db, c.actor, provider, row.event_date)
  const line: PayoutLine = { id: row.id, type: row.type as LineType, date: on, gross: row.amount_cents, fee: row.fee_cents, feeTax: null, refs: [], description: '', paid: null }
  const statements: Sql[] = [authority(c.actor, 'post'), ...opened, ...await undoDifference(reading, row, on)], memo = `Payout line ${row.id}: ${b.reason}`.slice(0, 500)
  // The disputed money leaves its own account first, so the settlement below is the same as any other line's.
  if (lost) statements.push(...clearingEntry(c, clearing, on, -row.amount_cents, clearing.disputesId, `Dispute lost · ${row.id}`, row.dispute_sale).statements)
  const posted = target ? await postTarget(reading, { payoutId: row.payout_id, clearing, days }, line, target) : null
  const rest = difference ? clearingEntry(c, clearing, posted && posted.day > on ? posted.day : on, difference, account!, memo, row.id) : null
  statements.push(...posted?.statements ?? [], ...rest?.statements ?? [])
  const entryId = (posted ?? rest)!.entryId
  if (!lost) statements.push(...lineRow(row.account_id, row.payout_id, { ...line, date: row.event_date }, row.currency, { entryId, differenceId: posted ? rest?.entryId : undefined }, ''))
  // A dispute settled here is over, whether or not its sale was known when it opened.
  statements.push(...(row.type === 'dispute' ? closeDispute(row.id, entryId) : []),
    audit(who(c.actor), 'payout.resolve', 'stripe-item', row.id, { payout: row.payout_id, reason: b.reason, difference: target ? difference : 0 }))
  await run(c.db, statements)
  return { ...await view(), existing: false }
} }

export async function describeResolution(db: D1Database, b: Data) {
  const { row, lost, settled, target, difference, account } = await decision(planningReads(db), b)
  const what = target ? target.kind === 'bill' ? 'bill ' + target.bill.number : target.kind === 'refund' ? 'credit ' + target.source.number : 'invoice ' + ('sale' in target ? target.sale.number : '') : null
  return { count: 1, value: settled ? 0 : Math.max(Math.abs(row.amount_cents), target?.amount ?? 0, Math.abs(difference)), source: [row.status, row.entry_id, target && 'amount' in target ? target.amount : null, difference],
    description: `${lost ? 'Lost dispute' : 'Payout line'} ${row.id} of ${plain(row.amount_cents)} · ` + (settled ? 'already settled' : [what, difference && `${plain(difference)} to account ${account}`].filter(Boolean).join(' and ')) + ' · ' + b.reason }
}
