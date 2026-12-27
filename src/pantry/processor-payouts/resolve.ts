// Settles one payout line a reference could not: against the sale, credit or
// bill it belongs to, with any difference on a named account, or against an
// account alone. A dispute the company lost is settled the same way.
import { authority, who } from '../access'
import { accountNames, settledRecords } from '../agent-door/owner-words'
import type { Command } from '../context'
import { date, requireThat, type Data } from '../core'
import { assertOpen, audit, one, run, type Sql } from '../db'
import { sendingSettings } from '../delivery'
import { planningReads } from '../planning-reads'
import { businessDay } from '../time-zone'
import { writeOffLimit } from '../write-offs'
import { clearingAccounts } from './accounts'
import { takeHeld } from './held'
import { Books, targetId, type Target } from './match'
import { calendar, clearingEntry, closeDispute, lineRow, postTarget, undoDifference } from './post'
import { claimOf, refundIdentity, reviewRefund, reviewSale } from './refund-identity'
import { previousLine, savedReferences } from './line-references'
import { paymentLimit } from './payment-evidence'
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
  requireThat([b.invoiceId, b.creditId, b.billId, b.receiptId, b.refundId].filter(Boolean).length <= 1 && (b.invoiceId || b.creditId || b.billId || b.receiptId || b.refundId || account), 'Name one invoice, credit, bill, receipt or refund, or an account')
  if (settled) return { row, lost, settled, target: null, fence: null, difference: 0, account }
  if (account) requireThat(await one(db, "SELECT 1 FROM pt_accounts WHERE id = ? AND active = 1 AND subtype NOT IN ('bank', 'receivable', 'payable')", account), 'Settle to an income, expense or other account: choose an active income or expense account')
  const refund = row.type === 'refund', history = await savedReferences(db, row.payout_id)
  const { refs, review } = previousLine(row, history)
  requireThat(!review && (!history.hints.has(row.id) || refundIdentity(refs).refund), reviewRefund, 409)
  const books = await Books.read(db, row.account_id, refs, { invoices: [b.invoiceId, row.dispute_sale].filter(Boolean), credits: b.creditId ? [b.creditId] : [], bills: b.billId ? [b.billId] : [], held: [b.receiptId, b.refundId].filter(Boolean), payout: row.payout_id })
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
    requireThat(!sale.currency, `${sale.number} was sold in ${sale.currency}. Record its receipt with pantry.receipt.record and foreignAmount, then give receiptId`, 409)
    const part = share(sale.open + sale.credited, sale.number)
    target = { kind: 'sale', sale, apply: Math.min(part, sale.open), amount: part }
  } else if (b.creditId) {
    const credit = books.credits.find(c => c.id === b.creditId), sale = credit && books.sales.get(credit.invoiceId)
    requireThat(credit && sale && !into && (!lost || sale.id === row.dispute_sale), lost ? 'Choose a credit of the disputed sale' : 'Choose an issued credit for money sent back', 409)
    // A billing tool sends a credit with the refund of the same sale that uses it up. That refund is this money, so it is taken as it is.
    const back = credit.available < amount ? books.held.filter(h => h.kind === 'refund' && h.amount === amount && (row.type === 'refund' ? h.creditId === credit.id : h.invoices.includes(sale.id))) : []
    const held = back.length === 1 ? back[0] : refund ? undefined : back.find(h => h.date === credit.date)
    if (held) target = { kind: 'held', held, amount }
    else {
      requireThat(!sale.currency, `${sale.number} was sold in ${sale.currency}. Record its refund with pantry.refund.record and foreignAmount, then give refundId`, 409)
      const part = share(credit.available, credit.number)
      requireThat(part <= sale.returnable, `The money received for ${sale.number} is less than this refund`, 409)
      target = { kind: 'refund', sale, source: { kind: 'credit', id: credit.id, number: credit.number, date: credit.date }, amount: part }
    }
  } else if (b.billId) {
    const bill = books.bills.find(x => x.id === b.billId)
    requireThat(bill && !into && row.type !== 'dispute', 'Choose a posted bill for money the processor took', 409)
    target = { kind: 'bill', bill, amount: share(bill.open, bill.number) }
  } else if (b.receiptId || b.refundId) {
    const held = books.held.find(h => h.id === (b.receiptId ?? b.refundId) && h.kind === (b.receiptId ? 'receipt' : 'refund'))
    requireThat(held, 'That receipt or refund is reversed, matched to a bank statement line, or already explains another payout line', 409)
    requireThat(into === (held.kind === 'receipt') && row.type !== 'fees' && (row.type !== 'dispute_won'), 'Choose a receipt for money received and a refund for money sent back', 409)
    requireThat(!held.own || held.own.intent === row.payment_intent, 'Pantry’s Stripe connection recorded this receipt under another payment ID', 409)
    requireThat(account || held.amount === amount, `The ${held.kind} is ${plain(held.amount)} and the line is ${plain(amount)}. Give an accountId for the difference`, 409)
    target = { kind: 'held', held, amount: held.amount }
  }
  if (row.type === 'sale') {
    const receipt = target?.kind === 'held' ? target.held : undefined
    const invoice = target?.kind === 'sale' ? target.sale : undefined
    requireThat(!books.saleConflict(refs, amount, invoice, receipt) && books.receiptsFor(refs).every(h => h === receipt), reviewSale, 409)
  }
  if (refund) {
    for (const [id, saved] of history.saved) books.claims.push(...claimOf(id, saved))
    const held = target?.kind === 'held' ? target.held : undefined
    const evidence = books.refundEvidence(refs, row.id, { creditId: b.creditId, held })
    requireThat(!evidence.disagrees && !evidence.doubt && evidence.held === held, reviewRefund, 409)
    if (evidence.refund || evidence.credit || evidence.identity.intent || evidence.sale?.shop)
      requireThat(held || target?.kind === 'refund', reviewRefund, 409)
    if (target?.kind === 'refund') requireThat(!paymentLimit(target.sale, evidence.identity, Math.max(amount, target.amount)), reviewRefund, 409)
    // A shop's credit is one refund. What another line returned of it was that refund.
    requireThat(target?.kind !== 'refund' || !evidence.credit?.shop?.payment || !evidence.credit.returned, reviewRefund, 409)
    // The payment alone cannot distinguish two credits of the same shop sale.
    if ((b.creditId || held) && (evidence.refund || evidence.credit?.shop?.payment || evidence.sale?.shop?.payment)) {
      const id = evidence.refund?.local
      requireThat(id && (evidence.credit?.shop?.payment?.local === id || held?.refs.includes(id)), reviewRefund, 409)
    }
  }
  return { row, lost, settled, target, refs, disputed: books.sales.get(row.dispute_sale), fence: [books.fence, history.fence], difference: row.amount_cents - (target ? into ? target.amount : -target.amount : 0), account }
}

export const resolveLine: Command = { need: 'post', async run(c, b) {
  const db = planningReads(c.db), { row, lost, settled, target, refs, difference, account, fence } = await decision(db, b), view = () => payoutView(c.db, row.payout_id)
  if (settled) return { ...await view(), existing: true }
  // What a customer still owed, or the company owed a supplier, is given up here like any other write-off, within the owner's
  // limit. A person who approved this very call has decided it.
  const givenUp = target && row.amount_cents > 0 === (target.kind !== 'bill') ? target.amount - Math.abs(row.amount_cents) : 0
  const decided = 'business' in c.actor && !!c.actor.business?.approvers.length
  if (givenUp > 0 && !decided) {
    const limit = await writeOffLimit(db)
    requireThat(givenUp <= limit, `This would give up ${plain(givenUp)}, and the owner's write-off limit is ${plain(limit)}`, 409)
  }
  const reading = { ...c, db }, provider = row.account_id.slice('payouts:'.length), today = businessDay((await sendingSettings(db)).time_zone)
  // A record already in the books keeps its day, so the account it sits in is right at every month end.
  const days = await calendar(db, [row.arrival_date ?? row.event_date, ...(target?.kind === 'held' ? [target.held.date] : []), today]), earliest = [row.event_date, row.reversed_on ?? ''].sort().at(-1)!, on = b.date ? date(b.date) : days.on(earliest)
  requireThat(on >= earliest, 'Date this on or after the payout line')
  await assertOpen(db, on)
  const { statements: opened, ...clearing } = await clearingAccounts(db, c.actor, provider, row.event_date)
  const line: PayoutLine = { id: row.id, type: row.type as LineType, date: on, gross: row.amount_cents, fee: row.fee_cents, feeTax: null, refs: refs!, description: '', paid: null }
  const statements: Sql[] = [authority(c.actor, 'post'), ...fence!, ...opened, ...await undoDifference(reading, row, on)], memo = `Payout line ${row.id}: ${b.reason}`.slice(0, 500)
  // The disputed money leaves its own account first, so the settlement below is the same as any other line's.
  if (lost) statements.push(...clearingEntry(c, clearing, on, -row.amount_cents, clearing.disputesId, `Dispute lost · ${row.id}`, row.dispute_sale).statements)
  const posted = target?.kind === 'held' ? takeHeld(reading, clearing, target.held, { id: row.id, signed: row.amount_cents }, days.on(on, target.held.date), account)
    : target ? await postTarget(reading, { payoutId: row.payout_id, clearing, days }, line, target) : null
  // A held record books its difference in the entry that moves it.
  const rest = difference && target?.kind !== 'held' ? clearingEntry(c, clearing, posted && posted.day > on ? posted.day : on, difference, account!, memo, row.id) : null
  statements.push(...posted?.statements ?? [], ...rest?.statements ?? [])
  const entryId = (posted ?? rest)!.entryId
  if (!lost) statements.push(...lineRow(row.account_id, row.payout_id, { ...line, date: row.event_date }, row.currency, { entryId, differenceId: posted ? posted.differenceId ?? rest?.entryId : undefined }, ''))
  // A dispute settled here is over, whether or not its sale was known when it opened.
  statements.push(...(row.type === 'dispute' ? closeDispute(row.id, entryId) : []),
    audit(who(c.actor), 'payout.resolve', 'stripe-item', row.id, { payout: row.payout_id, reason: b.reason, difference: target ? difference : 0 }))
  await run(c.db, statements)
  return { ...await view(), existing: false }
} }

export async function describeResolution(db: D1Database, b: Data) {
  const { row, lost, settled, target, refs, disputed, difference, account } = await decision(planningReads(db), b)
  const { refund, intent } = refundIdentity(refs ?? [])
  // A lost dispute settled to an account alone still names the sale it was about.
  const about: Target | null = target ?? (lost && disputed ? { kind: 'dispute', sale: disputed, amount: 0 } : null), what = about && (await settledRecords(db, [about]))(about)
  return { count: 1, value: settled ? 0 : Math.max(Math.abs(row.amount_cents), target?.amount ?? 0, Math.abs(difference)),
    source: [row.status, row.entry_id, target?.amount ?? null, difference, row.id, target && targetId(target), refs ?? []],
    description: `Settle a ${lost ? 'lost dispute' : 'card payout line'} of ${row.event_date}`, sumLabel: 'Settled',
    facts: ['Reason: ' + b.reason, [`The line: ${plain(row.amount_cents)}, ${row.id}`, refund?.full, intent?.full].filter(Boolean).join(', '), settled && 'Already settled', what && (target ? 'Against ' : 'The disputed sale: ') + what,
      !settled && difference && `${plain(difference)}, account ${(await accountNames(db, [account]))(account)}`] }
}
